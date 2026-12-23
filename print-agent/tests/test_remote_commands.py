"""Tests for print-agent protocol v2 remote command verification and safe execution."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock, Thread
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

import sys

AGENT_DIR = Path(__file__).resolve().parents[1]
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from agent import PROTOCOL_VERSION, REMOTE_CAPABILITIES
from api_client import KomaApiClient
from config import AgentConfig
from endpoints import PrinterEndpoint
from remote_commands import (
    RESTART_REQUESTED_EXIT,
    NonceReplayGuard,
    RemoteCommandJournal,
    RemoteCommandExecutor,
    collect_sanitized_logs,
    compute_command_hmac,
    derive_agent_hmac_key,
    sanitize_log_text,
)
from worker import AgentMaintenance


def _signed_command(
    *,
    command_id: str | None = None,
    restaurante_id: int = 1,
    device_id: str = "dev-1",
    command_type: str = "request_diagnostics",
    params: dict | None = None,
    nonce: str = "nonce-12345678",
    min_protocol_version: int = 2,
    expires_delta_seconds: int = 300,
    agent_token: str = "koma_ag_test_token_123",
) -> dict:
    command_id = command_id or f"cmd-{nonce}"
    expires = (
        dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=expires_delta_seconds)
    ).replace(microsecond=0)
    cmd = {
        "id": command_id,
        "command_id": command_id,
        "restaurante_id": restaurante_id,
        "device_id": device_id,
        "command_type": command_type,
        "params": params or {},
        "nonce": nonce,
        "min_protocol_version": min_protocol_version,
        "expires_at": expires.isoformat(),
    }
    cmd["signature_hmac"] = compute_command_hmac(cmd, derive_agent_hmac_key(agent_token))
    return cmd


def test_protocol_version_and_capabilities_declared():
    assert PROTOCOL_VERSION == 2
    assert "request_app_update" not in REMOTE_CAPABILITIES
    for expected in (
        "request_diagnostics",
        "collect_sanitized_logs",
        "sync_config",
        "update_print_config",
        "restart_component",
        "recover_communication",
    ):
        assert expected in REMOTE_CAPABILITIES


def test_verify_rejects_bad_hmac_expired_replayed_incompatible_and_unknown(tmp_path):
    token = "koma_ag_verify_secret"
    cfg = AgentConfig(agent_token=token, config_path=str(tmp_path / "config.json"))
    adapter = MagicMock()
    adapter.get_diagnostics.return_value = {"printers": []}
    guard = NonceReplayGuard(store_path=tmp_path / ".nonces.json")
    executor = RemoteCommandExecutor(
        config=cfg,
        adapter=adapter,
        agent_token=token,
        nonce_guard=guard,
    )

    bad_sig = _signed_command(agent_token=token, nonce="nonce-bad-sig-1")
    bad_sig["signature_hmac"] = "0" * 64
    res_sig = executor.execute(bad_sig)
    assert res_sig["success"] is False
    assert res_sig["result_code"] == "invalid_signature"

    expired = _signed_command(agent_token=token, nonce="nonce-exp-1", expires_delta_seconds=-30)
    res_exp = executor.execute(expired)
    assert res_exp["success"] is False
    assert res_exp["result_code"] == "command_expired"

    incompatible = _signed_command(
        agent_token=token,
        nonce="nonce-proto-9",
        min_protocol_version=9,
    )
    res_proto = executor.execute(incompatible)
    assert res_proto["success"] is False
    assert res_proto["result_code"] == "incompatible_protocol_version"

    unknown = _signed_command(
        agent_token=token,
        nonce="nonce-shell-1",
        command_type="run_shell",
    )
    res_unknown = executor.execute(unknown)
    assert res_unknown["success"] is False
    assert res_unknown["result_code"] == "unsupported_command"

    valid = _signed_command(agent_token=token, nonce="nonce-replay-1")
    res_ok = executor.execute(valid)
    assert res_ok["success"] is True

    # Replay must be rejected even on a fresh executor sharing the persisted nonce store
    executor_reloaded = RemoteCommandExecutor(
        config=cfg,
        adapter=adapter,
        agent_token=token,
        nonce_guard=NonceReplayGuard(store_path=tmp_path / ".nonces.json"),
    )
    res_replay = executor_reloaded.execute(valid)
    assert res_replay["success"] is False
    assert res_replay["result_code"] == "replayed_nonce"


def test_collect_sanitized_logs_strips_tokens_urls_and_pii(tmp_path):
    log_file = tmp_path / "agent.log"
    log_file.write_text(
        "\n".join(
            [
                "2026-12-02 [INFO] Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig",
                "2026-12-02 [INFO] Header X-Agent-Token: koma_ag_super_secret_token_999",
                "2026-12-02 [WARN] GET https://app.komafood.com.br/pair?token=abc123&code=999888",
                "2026-12-02 [INFO] Cliente joao@restaurante.com.br tel (11) 98765-4321 cpf 123.456.789-00 ip 192.168.1.44",
            ]
        ),
        encoding="utf-8",
    )

    sanitized = sanitize_log_text(log_file.read_text(encoding="utf-8"))
    assert "eyJhbGciOiJIUzI1NiJ9" not in sanitized
    assert "koma_ag_super_secret_token_999" not in sanitized
    assert "abc123" not in sanitized
    assert "999888" not in sanitized
    assert "joao@restaurante.com.br" not in sanitized
    assert "98765-4321" not in sanitized
    assert "123.456.789-00" not in sanitized
    assert "192.168.1.44" not in sanitized

    cfg = AgentConfig(agent_token="koma_ag_log_tok", config_path=str(tmp_path / "config.json"))
    executor = RemoteCommandExecutor(
        config=cfg,
        adapter=MagicMock(),
        agent_token="koma_ag_log_tok",
        log_path=log_file,
    )
    cmd = _signed_command(
        agent_token="koma_ag_log_tok",
        command_type="collect_sanitized_logs",
        params={"lines": 10},
        nonce="nonce-logs-1",
    )
    res = executor.execute(cmd)
    assert res["success"] is True
    assert res["result_code"] == "logs_collected"
    joined = "\n".join(res["evidence"]["lines"])
    assert "koma_ag_super_secret_token_999" not in joined
    assert "[REDACTED" in joined


def test_sync_config_applies_allowlist_and_rejects_arbitrary_keys(tmp_path):
    token = "koma_ag_cfg_tok"
    cfg_file = tmp_path / "config.json"
    cfg = AgentConfig(
        agent_token=token,
        config_path=str(cfg_file),
        endpoints=[PrinterEndpoint(id="ep-coz", name="Epson Cozinha", transport="windows_spooler", address="Epson Cozinha")],
    )
    executor = RemoteCommandExecutor(config=cfg, adapter=MagicMock(), agent_token=token)

    bad_cmd = _signed_command(
        agent_token=token,
        command_type="sync_config",
        params={"api_url": "https://evil.example", "desired_config_rev": 2},
        nonce="nonce-cfg-bad",
    )
    bad_res = executor.execute(bad_cmd)
    assert bad_res["success"] is False
    assert bad_res["result_code"] == "invalid_config_param"
    assert cfg.api_url.startswith("https://sistema-gourmet-bistro")

    good_cmd = _signed_command(
        agent_token=token,
        command_type="update_print_config",
        params={
            "desired_config_rev": 5,
            "desired_config": {
                "polling_profile": "eco",
                "paper_width": 58,
                "printer_endpoint_map": {"COZINHA": "ep-coz"},
            },
        },
        nonce="nonce-cfg-good",
    )
    good_res = executor.execute(good_cmd)
    assert good_res["success"] is True
    assert good_res["result_code"] == "config_applied"
    assert good_res["evidence"]["applied_config_rev"] == 5
    assert cfg.poll_interval_seconds == 2.0
    assert cfg.heartbeat_interval_seconds == 30.0
    assert cfg.destinations["COZINHA"] == "ep-coz"
    assert cfg.endpoints[0].options["paper_width_mm"] == 58
    saved = json.loads(cfg_file.read_text(encoding="utf-8"))
    assert saved["applied_config_rev"] == 5


def test_restart_component_and_recover_communication(tmp_path):
    token = "koma_ag_restart_tok"
    cfg = AgentConfig(agent_token=token, config_path=str(tmp_path / "config.json"))
    adapter = MagicMock()
    adapter.get_diagnostics.return_value = {"printers": [{"name": "G250", "available": True}]}
    recovered = []
    restarts = []
    executor = RemoteCommandExecutor(
        config=cfg,
        adapter=adapter,
        agent_token=token,
        on_recover_communication=lambda: (recovered.append(True) or {"retry_budgets_reset": True}),
        on_restart_requested=lambda comp: restarts.append(comp),
    )

    rec_res = executor.execute(
        _signed_command(agent_token=token, command_type="recover_communication", nonce="nonce-rec-1")
    )
    assert rec_res["success"] is True
    assert rec_res["result_code"] == "communication_recovered"
    assert recovered == [True]

    rst_res = executor.execute(
        _signed_command(
            agent_token=token,
            command_type="restart_component",
            params={"component": "agent"},
            nonce="nonce-rst-1",
        )
    )
    assert rst_res["success"] is True
    assert rst_res["result_code"] == "restart_scheduled"
    assert rst_res["evidence"]["exit_code"] == RESTART_REQUESTED_EXIT
    assert executor.restart_pending is True
    assert restarts == ["agent"]


def test_request_app_update_validates_origin_sha256_and_rollback(tmp_path):
    token = "koma_ag_upd_tok"
    cfg = AgentConfig(agent_token=token, config_path=str(tmp_path / "config.json"))
    payload_bytes = b"koma-print-agent-signed-release-fixture"
    good_sha = hashlib.sha256(payload_bytes).hexdigest()

    fake_session = MagicMock()
    good_resp = MagicMock(status_code=200)
    good_resp.iter_content.return_value = [payload_bytes]
    fake_session.get.return_value = good_resp

    executor = RemoteCommandExecutor(
        config=cfg,
        adapter=MagicMock(),
        agent_token=token,
        http_session=fake_session,
        allow_autonomous_update=True,
        on_update_staged=lambda *_args: {"phase": "update_staged"},
    )

    # 1. Untrusted origin
    untrusted = executor.execute(
        _signed_command(
            agent_token=token,
            command_type="request_app_update",
            params={"download_url": "http://evil.example/agent.zip", "sha256": good_sha},
            nonce="nonce-upd-evil",
        )
    )
    assert untrusted["success"] is False
    assert untrusted["result_code"] == "untrusted_source"
    fake_session.get.assert_not_called()

    # 2. Checksum mismatch
    mismatch = executor.execute(
        _signed_command(
            agent_token=token,
            command_type="request_app_update",
            params={
                "download_url": "https://releases.komafood.com.br/print-agent/2.0.0.zip",
                "sha256": "f" * 64,
                "version": "2026.12.03.1",
            },
            nonce="nonce-upd-badsha",
        )
    )
    assert mismatch["success"] is False
    assert mismatch["result_code"] == "checksum_mismatch"

    # 2b. Without autonomous update flag / callback, verified download MUST NOT report success
    disabled_executor = RemoteCommandExecutor(
        config=cfg,
        adapter=MagicMock(),
        agent_token=token,
        http_session=fake_session,
        on_update_staged=None,
    )
    disabled_res = disabled_executor.execute(
        _signed_command(
            agent_token=token,
            command_type="request_app_update",
            params={
                "download_url": "https://github.com/Georlan/koma-print-distribution/releases/download/v2.0/agent.zip",
                "sha256": good_sha,
                "version": "2026.12.03.1",
            },
            nonce="nonce-upd-disabled",
        )
    )
    assert disabled_res["success"] is False
    assert disabled_res["result_code"] in {"autonomous_update_not_enabled", "update_installer_unavailable"}
    assert disabled_res["evidence"]["downloaded"] is False

    # 3. Staging failure triggers rollback
    failing_executor = RemoteCommandExecutor(
        config=cfg,
        adapter=MagicMock(),
        agent_token=token,
        http_session=fake_session,
        allow_autonomous_update=True,
        on_update_staged=lambda _path, _ver: (_ for _ in ()).throw(RuntimeError("swap failed")),
    )
    rolled_back = failing_executor.execute(
        _signed_command(
            agent_token=token,
            command_type="request_app_update",
            params={
                "download_url": "https://github.com/Georlan/koma-print-distribution/releases/download/v2.0/agent.zip",
                "sha256": good_sha,
                "version": "2026.12.03.1",
            },
            nonce="nonce-upd-rollback",
        )
    )
    assert rolled_back["success"] is False
    assert rolled_back["result_code"] == "update_installation_failed"
    assert rolled_back["evidence"]["rolled_back"] is False
    assert rolled_back["evidence"]["requires_reconciliation"] is True

    # 4. Success when origin + sha256 match and autonomous update is enabled with callback
    staged_versions = []
    ok_executor = RemoteCommandExecutor(
        config=cfg,
        adapter=MagicMock(),
        agent_token=token,
        http_session=fake_session,
        allow_autonomous_update=True,
        on_update_staged=lambda path, ver: staged_versions.append((path.is_file(), ver)),
    )
    ok_res = ok_executor.execute(
        _signed_command(
            agent_token=token,
            command_type="request_app_update",
            params={
                "download_url": "https://releases.komafood.com.br/print-agent/2.0.0.zip",
                "sha256": good_sha,
                "version": "2026.12.03.1",
            },
            nonce="nonce-upd-ok",
        )
    )
    assert ok_res["success"] is False
    assert ok_res["result_code"] == "update_installation_pending"
    assert staged_versions == [(True, "2026.12.03.1")]


def test_agent_maintenance_v2_heartbeat_acks_and_completes_remote_command(tmp_path):
    token = "koma_ag_maint_v2"
    cmd = _signed_command(
        command_id="rc-maint-1",
        agent_token=token,
        command_type="request_diagnostics",
        nonce="nonce-maint-1",
    )
    requests_log = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            requests_log.append((self.path, body))
            if self.path == "/api/print-agents/heartbeat":
                resp = json.dumps({"status": "ok", "command": None, "remote_commands": [cmd]}).encode("utf-8")
            else:
                resp = json.dumps({"status": "ok"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    maint = None
    try:
        cfg = AgentConfig(
            api_url=f"http://127.0.0.1:{server.server_port}",
            agent_token=token,
            config_path=str(tmp_path / "config.json"),
            heartbeat_interval_seconds=0.0,
        )
        adapter = SimpleNamespace(
            requires_physical_printer=True,
            get_diagnostics=lambda: {
                "platform": "linux",
                "adapter": "linux",
                "printers": [{"name": "G250", "connection": "usb", "available": True, "present": True, "configured": True}],
            },
        )
        maint = AgentMaintenance(cfg, adapter, Lock())
        maint.client.session.trust_env = False
        maint.tick()

        paths = [path for path, _ in requests_log]
        assert paths == [
            "/api/print-agents/heartbeat",
            "/api/print-agents/v2/commands/rc-maint-1/ack",
            "/api/print-agents/v2/commands/rc-maint-1/complete",
        ]
        hb_body = requests_log[0][1]
        assert hb_body["protocol_version"] == 2
        assert "request_diagnostics" in hb_body["capabilities"]
        complete_body = requests_log[2][1]
        assert complete_body["success"] is True
        assert complete_body["result_code"] == "diagnostics_collected"
    finally:
        if maint is not None:
            maint.client.session.close()
        server.shutdown()
        server.server_close()
        thread.join()


def _executor_with_journal(tmp_path, *, journal=None, **kwargs):
    token = "koma_ag_durable_fixture"
    cfg = AgentConfig(agent_token=token, config_path=str(tmp_path / "config.json"))
    adapter = MagicMock()
    adapter.get_diagnostics.return_value = {"printers": []}
    return RemoteCommandExecutor(
        config=cfg, adapter=adapter, agent_token=token,
        command_journal=journal or RemoteCommandJournal(store_path=tmp_path / "commands.json"),
        **kwargs,
    )


def test_journal_replays_lost_result_after_restart_without_repeating_effect(tmp_path):
    effects = []
    cmd = _signed_command(agent_token="koma_ag_durable_fixture", command_type="restart_component")
    first = _executor_with_journal(tmp_path, on_restart_requested=lambda _component: effects.append(1))
    result = first.execute(cmd)
    assert result["success"] is True
    assert len(first.command_journal.unconfirmed()) == 1
    second = _executor_with_journal(tmp_path, on_restart_requested=lambda _component: effects.append(2))
    assert second.execute(cmd)["journal_replayed"] is True
    assert effects == [1]
    second.command_journal.mark_backend_confirmed(cmd["id"])
    third = _executor_with_journal(tmp_path)
    assert third.command_journal.unconfirmed() == []
    assert third.execute(cmd)["result_code"] == "restart_scheduled"


def test_crash_after_side_effect_leaves_durable_uncertainty_and_never_reexecutes(tmp_path):
    cmd = _signed_command(agent_token="koma_ag_durable_fixture", command_type="restart_component")
    first = _executor_with_journal(tmp_path)
    effects = []
    def interrupted_dispatch(*_args):
        effects.append(1)
        raise SystemExit("simulated power loss")
    first._dispatch_verified = interrupted_dispatch
    with pytest.raises(SystemExit):
        first.execute(cmd)
    restarted = _executor_with_journal(tmp_path, on_restart_requested=lambda _component: effects.append(2))
    outcome = restarted.execute(cmd)
    assert outcome["result_code"] == "execution_outcome_unknown"
    assert outcome["evidence"]["requires_reconciliation"] is True
    assert effects == [1]


def test_journal_refuses_changed_action_or_target_for_an_executed_id(tmp_path):
    executor = _executor_with_journal(tmp_path)
    cmd = _signed_command(agent_token="koma_ag_durable_fixture")
    assert executor.execute(cmd)["success"] is True
    for changes in ({"restaurante_id": 2}, {"device_id": "other"}, {"command_type": "restart_component"}, {"signature_hmac": "0" * 64}):
        changed = {**cmd, **changes}
        assert executor.execute(changed)["result_code"] == "journal_command_mismatch"
    assert executor.adapter.get_diagnostics.call_count == 1


def test_unwritable_journal_blocks_remote_side_effect(tmp_path, monkeypatch):
    journal = RemoteCommandJournal(store_path=tmp_path / "commands.json")
    monkeypatch.setattr(journal, "_save", MagicMock(side_effect=OSError("disk full")))
    executor = _executor_with_journal(tmp_path, journal=journal)
    result = executor.execute(_signed_command(agent_token="koma_ag_durable_fixture"))
    assert result["result_code"] == "journal_unavailable"
    executor.adapter.get_diagnostics.assert_not_called()


def test_journal_never_evicts_unconfirmed_effects(tmp_path):
    journal = RemoteCommandJournal(max_entries=16, store_path=tmp_path / "commands.json")
    executor = _executor_with_journal(tmp_path, journal=journal)
    for index in range(16):
        assert executor.execute(_signed_command(agent_token="koma_ag_durable_fixture", nonce=f"nonce-durable-{index}"))["success"] is True
    refused = executor.execute(_signed_command(agent_token="koma_ag_durable_fixture", nonce="nonce-journal-full"))
    assert refused["result_code"] == "journal_unavailable"
    assert len(journal.unconfirmed()) == 16
    journal.mark_backend_confirmed(journal.unconfirmed()[0]["command_id"])
    assert executor.execute(_signed_command(agent_token="koma_ag_durable_fixture", nonce="nonce-after-reconcile"))["success"] is True
    assert len(journal.unconfirmed()) == 16


def test_corrupt_journal_blocks_only_remote_commands_and_preserves_file(tmp_path):
    path = tmp_path / ".remote_cmd_journal.json"
    path.write_text("invalid-json", encoding="utf-8")
    adapter = SimpleNamespace(requires_physical_printer=False, get_diagnostics=lambda: {"printers": []})
    config = AgentConfig(agent_token="koma_ag_durable_fixture", config_path=str(tmp_path / "config.json"))
    maintenance = AgentMaintenance(config, adapter, Lock())
    result = maintenance.remote_executor.execute(_signed_command(agent_token=config.agent_token))
    assert result["result_code"] == "journal_unavailable"
    assert path.read_text(encoding="utf-8") == "invalid-json"
    assert maintenance.snapshot[0]["printers"] == []


def test_default_config_uses_durable_state_and_never_advertises_unintegrated_installer(tmp_path, monkeypatch):
    monkeypatch.setenv("KOMA_PRINT_AUTONOMOUS_UPDATE_ENABLED", "true")
    config = AgentConfig(agent_token="koma_ag_durable_fixture", config_path="config.json")
    adapter = SimpleNamespace(requires_physical_printer=False, get_diagnostics=lambda: {"printers": []})
    maintenance = AgentMaintenance(config, adapter, Lock())
    assert maintenance.remote_executor.command_journal.store_path == tmp_path / ".remote_cmd_journal.json"
    assert maintenance.remote_executor.nonce_guard.store_path == tmp_path / ".remote_nonces.json"
    assert maintenance.remote_executor.allow_autonomous_update is False
    assert "request_app_update" not in maintenance._build_device_metadata()["capabilities"]


@pytest.mark.parametrize("ack_status", [False, True])
def test_worker_executes_only_after_ack_authorizes_command(tmp_path, ack_status):
    config = AgentConfig(agent_token="koma_ag_durable_fixture", config_path=str(tmp_path / "config.json"))
    adapter = SimpleNamespace(requires_physical_printer=False, get_diagnostics=lambda: {"printers": []})
    maintenance = AgentMaintenance(config, adapter, Lock())
    maintenance.client = MagicMock()
    maintenance.client.ack_remote_command.return_value = ack_status
    maintenance.remote_executor.execute = MagicMock(return_value={"success": True})
    maintenance._process_remote_commands_v2({"remote_commands": [_signed_command(agent_token=config.agent_token)]})
    assert maintenance.remote_executor.execute.call_count == int(ack_status)
    assert maintenance.client.complete_remote_command.call_count == int(ack_status)


@pytest.mark.parametrize("status_code,body,authorized", [
    (409, {"detail": "canceled"}, False),
    (200, {"status": "canceled"}, False),
    (200, {"status": "succeeded"}, False),
    (200, {"status": "running"}, True),
])
def test_remote_ack_conflict_or_terminal_state_never_authorizes_execution(status_code, body, authorized):
    client = KomaApiClient("http://127.0.0.1", "koma_ag_test")
    response = MagicMock(status_code=status_code)
    response.json.return_value = body
    client.session.post = MagicMock(return_value=response)
    assert client.ack_remote_command("cmd-test") is authorized


def _update_fixture(tmp_path, response, **kwargs):
    session = MagicMock()
    session.get.side_effect = response if isinstance(response, list) else None
    session.get.return_value = response
    kwargs.setdefault("allow_autonomous_update", True)
    kwargs.setdefault("on_update_staged", lambda *_args: {"phase": "update_staged"})
    executor = _executor_with_journal(tmp_path, http_session=session, **kwargs)
    data = b"official-package-fixture"
    params = {"download_url": "https://releases.komafood.com.br/print-agent/future.zip",
              "sha256": hashlib.sha256(data).hexdigest(), "version": "2026.12.03.1"}
    return executor, session, params, data


def test_downloader_validates_redirect_before_contacting_untrusted_destination(tmp_path):
    response = MagicMock(status_code=302, headers={"Location": "https://evil.example/payload"})
    executor, session, params, _ = _update_fixture(tmp_path, response)
    result = executor._handle_app_update(params)
    assert result["result_code"] == "untrusted_redirect"
    assert session.get.call_count == 1
    assert session.get.call_args.kwargs["allow_redirects"] is False
    response.iter_content.assert_not_called()


def test_downloader_accepts_official_redirect_but_staging_does_not_prove_installation(tmp_path):
    first = MagicMock(status_code=302, headers={"Location": "https://downloads.komafood.com.br/agent.zip"})
    second = MagicMock(status_code=200)
    executor, session, params, data = _update_fixture(tmp_path, [first, second], allow_autonomous_update=True,
                                                   on_update_staged=lambda *_args: {"phase": "update_staged"})
    second.iter_content.return_value = [data]
    result = executor._handle_app_update(params)
    assert result["success"] is False
    assert result["result_code"] == "update_installation_pending"
    assert result["evidence"]["installed"] is False
    assert session.get.call_count == 2
    assert all(call.kwargs["allow_redirects"] is False for call in session.get.call_args_list)


def test_installer_evidence_waits_for_new_version_heartbeat(tmp_path):
    response = MagicMock(status_code=200)
    executor, _, params, data = _update_fixture(tmp_path, response, allow_autonomous_update=True,
        on_update_staged=lambda *_args: {"installed": True, "phase": "awaiting_version_confirmation", "install_dispatched": True})
    response.iter_content.return_value = [data]
    result = executor._handle_app_update(params)
    assert result["success"] is True
    assert result["result_code"] == "update_applied_awaiting_version_confirmation"
    assert result["evidence"]["phase"] == "awaiting_version_confirmation"


@pytest.mark.parametrize("version", ["2026.12.01.1", "2026.12.02.1", "latest", ""])
def test_automatic_update_rejects_downgrade_or_unverifiable_version_before_download(tmp_path, version):
    executor, session, params, _ = _update_fixture(tmp_path, MagicMock(status_code=200))
    result = executor._handle_app_update({**params, "version": version})
    assert result["result_code"] in {"update_version_not_newer", "invalid_update_version"}
    session.get.assert_not_called()


@pytest.mark.parametrize("component", ["spooler_bridge", "bluetooth_worker", "sync_worker"])
def test_restart_never_reports_success_for_components_without_implementation(tmp_path, component):
    restarts = []
    executor = _executor_with_journal(tmp_path, on_restart_requested=lambda value: restarts.append(value))
    result = executor.execute(_signed_command(agent_token="koma_ag_durable_fixture", command_type="restart_component",
                                             params={"component": component}))
    assert result["success"] is False
    assert result["result_code"] == "invalid_params"
    assert restarts == []


def test_restart_requires_integrated_runtime_callback(tmp_path):
    executor = _executor_with_journal(tmp_path)
    result = executor.execute(_signed_command(agent_token="koma_ag_durable_fixture", command_type="restart_component"))
    assert result["result_code"] == "restart_handler_unavailable"
    assert executor.restart_pending is False


@pytest.mark.parametrize("has_listener", [False, True])
def test_listener_reload_failure_cannot_report_success(tmp_path, has_listener):
    config = AgentConfig(agent_token="koma_ag_durable_fixture", config_path=str(tmp_path / "config.json"))
    adapter = SimpleNamespace(requires_physical_printer=False, get_diagnostics=lambda: {"printers": []})
    maintenance = AgentMaintenance(config, adapter, Lock())
    if has_listener:
        maintenance.wakeup_listener = MagicMock()
        maintenance.wakeup_listener.start.side_effect = OSError("listener failed")
    result = maintenance.remote_executor.execute(_signed_command(agent_token=config.agent_token,
        command_type="restart_component", params={"component": "wakeup_listener"}))
    assert result["success"] is False
    assert result["result_code"] == "execution_error"
