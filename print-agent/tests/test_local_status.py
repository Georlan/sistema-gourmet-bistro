import json
from pathlib import PureWindowsPath
from unittest.mock import MagicMock

from agent_runtime import AgentStatus, managed_windows_runtime_id, read_agent_status
from api_client import AgentAuthenticationError
from config import AgentConfig
import main as agent_main
import worker
import pytest


def test_status_distinguishes_on_demand_hardware_from_stale_signal(tmp_path):
    path = tmp_path / "status.json"
    status = AgentStatus("2026.11.24.1", path)
    status.publish("connected", printer="on_demand", now=100)
    snapshot = read_agent_status(path, now=120)
    assert snapshot["state"] == "connected"
    assert snapshot["printer"] == "on_demand"
    assert snapshot["last_contact_at"] == 100
    assert read_agent_status(path, now=191)["state"] == "unknown"
    assert read_agent_status(path, now=191)["printer"] == "unknown"
    status.publish("pairing_required", now=120)
    assert read_agent_status(path, now=1000)["state"] == "pairing_required"


def test_status_does_not_export_secrets_or_guess_when_not_readable(tmp_path):
    path = tmp_path / "status.json"
    assert read_agent_status(path)["state"] == "unknown"
    path.write_text('{"schema":1,"version":"koma_ag_fake","state":["bad"],"updated_at":10,"agent_token":"private"}')
    parsed = read_agent_status(path, now=10)
    assert parsed["version"] is None
    assert parsed["state"] == "unknown"
    assert "private" not in json.dumps(parsed)
    path.write_bytes(b"\xff")
    assert read_agent_status(path)["state"] == "unknown"


def test_status_file_failure_is_non_fatal(tmp_path, monkeypatch):
    path = tmp_path / "status.json"
    reporter = AgentStatus("2026.11.24.1", path)
    monkeypatch.setattr("agent_runtime.os.replace", MagicMock(side_effect=OSError("test")))
    reporter.publish("connected", now=100)
    assert not path.exists()
    assert not list(tmp_path.glob(".status-*"))


def test_maintenance_reports_only_observed_heartbeat_and_no_extra_requests(tmp_path, monkeypatch):
    cfg = AgentConfig(agent_token="koma_ag_synthetic", config_path=str(tmp_path / "config.json"), heartbeat_interval_seconds=0)
    adapter = MagicMock()
    adapter.get_diagnostics.return_value = {"printers": [{
        "name": "Test thermal", "uri": "must not appear",
        "connection": "bluetooth", "configured": True, "paired": True, "spp": True,
        "present": False, "available": False,
    }]}
    client = MagicMock()
    client.heartbeat.side_effect = [None, {}, {"status": "error"}, {"status": "ok"}, AgentAuthenticationError("revoked")]
    monkeypatch.setattr(worker, "KomaApiClient", lambda *_: client)
    monkeypatch.setattr(worker, "bind_single_ready_printer", lambda *_: "")
    path = tmp_path / "status.json"
    reporter = AgentStatus("2026.11.24.1", path)
    maintenance = worker.AgentMaintenance(cfg, adapter, MagicMock(), reporter)
    maintenance.tick()
    assert read_agent_status(path)["state"] == "unreachable"
    maintenance.tick()
    assert read_agent_status(path)["state"] == "unreachable"
    maintenance.tick()
    assert read_agent_status(path)["state"] == "unreachable"
    maintenance.tick()
    assert read_agent_status(path)["state"] == "connected"
    assert read_agent_status(path)["printer"] == "on_demand"
    assert "must not appear" not in path.read_text()
    with pytest.raises(AgentAuthenticationError):
        maintenance.tick()
    assert client.heartbeat.call_count == 5


def test_local_command_skips_config_lock_and_network(monkeypatch, capsys, tmp_path):
    status_dir = tmp_path / "state"
    monkeypatch.setattr("agent_runtime.credentials_path", lambda: status_dir / "credentials.json")
    monkeypatch.setattr(agent_main.AgentConfig, "load", lambda: pytest.fail("should be read-only"))
    monkeypatch.setattr(agent_main, "KomaApiClient", lambda *_: pytest.fail("should not contact backend"))
    monkeypatch.setattr(agent_main.sys, "argv", ["main.py", "--status-json"])
    assert agent_main.main() == 0
    assert json.loads(capsys.readouterr().out)["state"] == "unknown"
    assert not status_dir.exists()


def test_missing_credentials_is_shown_without_opening_pairing(monkeypatch, tmp_path):
    cfg = AgentConfig(agent_token="", config_path=str(tmp_path / "config.json"))
    monkeypatch.setattr(agent_main, "KomaApiClient", lambda *_: pytest.fail("should not contact backend"))
    p = tmp_path / "status.json"
    assert agent_main.run(cfg, AgentStatus("2026.11.24.1", p)) == agent_main.PAIRING_REQUIRED_EXIT
    assert read_agent_status(p)["state"] == "pairing_required"


def test_local_page_reuses_bridge_without_claiming_or_exposing_credentials(tmp_path):
    import requests
    from simulator import start_simulator_server

    path = tmp_path / "status.json"
    AgentStatus("2026.11.24.1", path).publish("connected", printer="ready")
    server = start_simulator_server("QA", status_provider=lambda: read_agent_status(path))
    assert server is not None
    try:
        url = f"http://127.0.0.1:{server.server.server_port}/agent/status"
        with requests.Session() as session:
            session.trust_env = False
            res = session.get(url, timeout=3)
            assert res.status_code == 200
            assert "Conectado ao KÔMA" in res.text and "Impressora pronta" in res.text
            assert "Detalhes para o suporte" in res.text
            assert "agent_token" not in res.text
            assert res.headers["Cache-Control"] == "no-store"
            assert session.get(url, headers={"Host": "example.invalid"}, timeout=3).status_code == 403
            assert session.post(url, timeout=3).status_code == 404
    finally:
        server.close()


def test_real_http_heartbeat_updates_local_status_without_new_calls(tmp_path, monkeypatch):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    calls = []

    class Heartbeat(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers["Content-Length"])
            calls.append((self.path, json.loads(self.rfile.read(length))))
            result = b'{"status":"ok","command":null}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(result)))
            self.end_headers()
            self.wfile.write(result)

        def log_message(self, *_):
            pass

    backend = ThreadingHTTPServer(("127.0.0.1", 0), Heartbeat)
    thread = Thread(target=backend.serve_forever, daemon=True)
    thread.start()
    p = tmp_path / "status.json"
    maintenance = None
    try:
        cfg = AgentConfig(api_url=f"http://127.0.0.1:{backend.server_port}",
                          agent_token="koma_ag_fixture_only", config_path=str(tmp_path / "config.json"))
        adapter = MagicMock(requires_physical_printer=True)
        adapter.get_diagnostics.return_value = {"printers": [{
            "connection": "usb", "configured": True, "present": True, "available": True,
        }]}
        monkeypatch.setattr(worker, "bind_single_ready_printer", lambda *_: "")
        maintenance = worker.AgentMaintenance(cfg, adapter, MagicMock(), AgentStatus("2026.11.24.1", p))
        maintenance.client.session.trust_env = False
        assert read_agent_status(p)["state"] == "unknown"
        maintenance.tick()
        maintenance.tick()
        assert [endpoint for endpoint, _ in calls] == ["/api/print-agents/heartbeat"]
        assert calls[0][1]["diagnostics"]["printers"][0]["available"] is True
        assert read_agent_status(p)["printer"] == "ready"
        assert read_agent_status(p)["state"] == "connected"
        assert "koma_ag_fixture_only" not in p.read_text()
    finally:
        if maintenance is not None:
            maintenance.client.session.close()
        backend.shutdown()
        backend.server_close()
        thread.join()


def test_managed_windows_runtime_identity_is_strict_and_opaque(tmp_path, monkeypatch):
    local = r"C:\Users\Operador QA\AppData\Local"
    runtime = "a1" * 16
    managed = str(PureWindowsPath(local) / "KomaPrintAgent" / "runtimes" / runtime / ".venv" / "Scripts" / "pythonw.exe")
    assert managed_windows_runtime_id(managed, local) == runtime
    assert managed_windows_runtime_id(managed, local + "2") is None
    assert managed_windows_runtime_id(managed.replace("runtimes", "backups"), local) is None
    assert managed_windows_runtime_id(managed.replace(runtime, "user-input"), local) is None
    assert managed_windows_runtime_id(managed.replace("pythonw.exe", "other.exe"), local) is None
    assert managed_windows_runtime_id(managed + r"\other.py", local) is None

    monkeypatch.setattr("agent_runtime.sys.platform", "win32")
    monkeypatch.setattr("agent_runtime.sys.executable", managed)
    monkeypatch.setenv("LOCALAPPDATA", local)
    status = tmp_path / "status.json"
    AgentStatus("2026.11.29.3", status).publish("connected", now=100)
    raw = status.read_text(encoding="utf-8")
    assert json.loads(raw)["runtime_id"] == runtime and "Operador" not in raw
    assert "runtime_id" not in read_agent_status(status, now=100)
