"""Testes de integração e contrato do Agente 1 (KÔMA Central Backend)."""
from __future__ import annotations

import datetime
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.central_control_models import (
    DeviceAppRelease,
    ManagedDevice,
    RemoteDeviceCommand,
    SuperAdminIncidentState,
)
from app.database import SessionLocal, engine, tenant_session_scope
from app.main import app
from app.models import (
    PrintAgentToken,
    PrintJob,
    Restaurante,
    SuperAdminAuditLog,
)
from app.routes import super_admin
from app.routes.print_agents import (
    _invalid_agent_token_is_cached,
    _clear_invalid_agent_token_cache,
    hash_token,
)
from app.routes.super_admin_onboarding import resolve_onboarding_release_readiness
from app.security import create_access_token, get_password_hash
from app.services.remote_command_engine import (
    RemoteCommandError,
    ack_command,
    complete_command,
    issue_command,
    reconcile_device_poll,
    replace_device_safe,
    revoke_device_access,
    sign_remote_command,
    validate_command_params,
    verify_remote_command_signature,
)
from app.services.sanitized_ops_notifier import (
    build_sanitized_ops_event,
    mask_operational_text,
    notify_ops_channels,
)
from app.services.super_admin_rbac import create_super_admin_token
from app.support_models import SupportSession

client = TestClient(app)
SUPERADMIN_USERNAME = "central-backend-founder@example.test"
SUPERADMIN_PASSWORD = "founder-password-test"


@pytest.fixture(autouse=True)
def _setup_central_tables_and_env(monkeypatch):
    super_admin.superadmin_login_rate_limiter.history.clear()
    _clear_invalid_agent_token_cache()
    monkeypatch.setenv("SUPERADMIN_USERNAME", SUPERADMIN_USERNAME)
    monkeypatch.setenv("SUPERADMIN_PASSWORD_HASH", get_password_hash(SUPERADMIN_PASSWORD))
    for model in (ManagedDevice, RemoteDeviceCommand, SuperAdminIncidentState, DeviceAppRelease):
        model.__table__.create(bind=engine, checkfirst=True)
    yield
    super_admin.superadmin_login_rate_limiter.history.clear()
    _clear_invalid_agent_token_cache()


def _founder_headers() -> dict[str, str]:
    token = create_access_token(
        subject=SUPERADMIN_USERNAME,
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def _role_headers(role: str) -> dict[str, str]:
    token = create_access_token(
        subject=SUPERADMIN_USERNAME,
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_role": role},
    )
    return {"Authorization": f"Bearer {token}"}


def _create_test_tenant(tenant_id: int, nome: str, slug: str) -> None:
    with SessionLocal() as db:
        existing = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
        if existing is None:
            db.add(Restaurante(id=tenant_id, nome=nome, slug=slug, plano="pro", saas_status="active"))
            db.commit()


def _cleanup_test_tenant(tenant_id: int) -> None:
    with SessionLocal() as db:
        for tbl in (
            "remote_device_commands",
            "managed_devices",
            "super_admin_incident_states",
            "support_sessions",
            "print_jobs",
            "print_agent_tokens",
            "super_admin_audit_logs",
        ):
            db.execute(text(f"DELETE FROM {tbl} WHERE restaurante_id = :tid"), {"tid": tenant_id})
        db.execute(text("DELETE FROM restaurantes WHERE id = :tid"), {"tid": tenant_id})
        db.commit()


def test_remote_command_catalog_rejects_arbitrary_shell_eval_and_untrusted_urls():
    # Catálogo válido
    params = validate_command_params("request_diagnostics", {"include_spooler": True})
    assert params["include_spooler"] is True

    # Comando fora do catálogo
    with pytest.raises(RemoteCommandError) as exc:
        validate_command_params("run_shell", {"cmd": "ls -la"})
    assert exc.value.code == "unsupported_command_type"

    # Extra fields proibidos
    with pytest.raises(RemoteCommandError):
        validate_command_params("request_diagnostics", {"shell": "rm -rf /"})

    # Padrões de shell / eval bloqueados
    with pytest.raises(RemoteCommandError):
        validate_command_params("restart_component", {"component": "print_agent", "reason": "$(whoami)"})

    with pytest.raises(RemoteCommandError):
        validate_command_params("update_print_config", {"printer_name": "EPSON; rm -rf /"})

    # URL fora da allowlist bloqueada em request_app_update
    with pytest.raises(RemoteCommandError):
        validate_command_params(
            "request_app_update",
            {
                "app_name": "koma-print",
                "version": "2.1.0",
                "download_url": "https://evil.example.com/payload.exe",
                "sha256": "a" * 64,
            },
        )

    # URL oficial allowlisted aceita
    valid_update = validate_command_params(
        "request_app_update",
        {
            "app_name": "koma-print",
            "version": "2.1.0",
            "download_url": "https://github.com/Georlan/koma-print-distribution/releases/download/v2.1.0/koma-print.zip",
            "sha256": "b" * 64,
        },
    )
    assert valid_update["version"] == "2.1.0"


def test_hmac_sign_verify_and_command_lifecycle_with_legacy_v1_and_reconcile():
    tid = 9701
    _create_test_tenant(tid, "Restaurante Cmd Engine", "rest-cmd-engine")
    token_id = str(uuid.uuid4())
    raw_token = "kpa_test_secret_token_9701"
    token_h = hash_token(raw_token)
    dev_v2_id = str(uuid.uuid4())
    dev_v1_id = str(uuid.uuid4())

    try:
        with SessionLocal() as db:
            with tenant_session_scope(db, tid):
                db.add(
                    PrintAgentToken(
                        id=token_id,
                        restaurante_id=tid,
                        agent_id="pc-caixa-v2",
                        token_hash=token_h,
                        ativo=True,
                        is_primary=True,
                    )
                )
                db.flush()
                db.add(
                    ManagedDevice(
                        id=dev_v2_id,
                        restaurante_id=tid,
                        device_uid="uid-pc-v2",
                        friendly_name="Caixa Principal",
                        device_type="print_agent_pc",
                        os_family="windows",
                        app_name="koma-print-agent",
                        app_version="2.0.0",
                        protocol_version=2,
                        capabilities_json=["request_diagnostics", "sync_config", "collect_sanitized_logs", "update_print_config"],
                        link_state="active",
                        observed_state="working",
                        is_primary=True,
                        desired_config_json={"polling_profile": "economic", "paper_width": 80},
                        desired_config_rev=2,
                        applied_config_rev=1,
                        print_agent_token_id=token_id,
                    )
                )
                db.add(
                    ManagedDevice(
                        id=dev_v1_id,
                        restaurante_id=tid,
                        device_uid="uid-pc-v1",
                        friendly_name="Caixa Legado v1",
                        device_type="print_agent_pc",
                        os_family="windows",
                        app_name="koma-print-agent",
                        app_version="1.0.0",
                        protocol_version=1,
                        capabilities_json=[],
                        link_state="active",
                        observed_state="working",
                    )
                )
                db.commit()

                # 1. Agente legado v1 recebe erro explícito sem corromper fila em comando v2
                with pytest.raises(RemoteCommandError) as exc_v1:
                    issue_command(
                        db,
                        restaurante_id=tid,
                        device_id=dev_v1_id,
                        command_type="collect_sanitized_logs",
                        params={"lines": 50},
                        actor_username=SUPERADMIN_USERNAME,
                        idempotency_key="v1-incompat",
                    )
                assert exc_v1.value.code == "incompatible_agent_version"
                assert db.query(RemoteDeviceCommand).filter(RemoteDeviceCommand.device_id == dev_v1_id).count() == 0

                # 2. Idempotência e prioridade >= 50 no dispositivo v2
                cmd1, replayed1 = issue_command(
                    db,
                    restaurante_id=tid,
                    device_id=dev_v2_id,
                    command_type="sync_config",
                    params={"polling_profile": "economic", "paper_width": 80},
                    actor_username=SUPERADMIN_USERNAME,
                    idempotency_key="idem-sync-1",
                    priority=10,  # deve ser limitado a >= 50
                )
                assert replayed1 is False
                assert cmd1.priority >= 50
                cmd1_dup, replayed2 = issue_command(
                    db,
                    restaurante_id=tid,
                    device_id=dev_v2_id,
                    command_type="sync_config",
                    params={"polling_profile": "economic", "paper_width": 80},
                    actor_username=SUPERADMIN_USERNAME,
                    idempotency_key="idem-sync-1",
                )
                assert replayed2 is True
                assert cmd1_dup.id == cmd1.id

                # 3. Comando expirado inserido no banco deve expirar no reconcile
                expired_cmd_id = str(uuid.uuid4())
                past_exp = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)).replace(microsecond=0)
                db.add(
                    RemoteDeviceCommand(
                        id=expired_cmd_id,
                        restaurante_id=tid,
                        device_id=dev_v2_id,
                        command_type="request_diagnostics",
                        params_json={},
                        status="pending",
                        actor_username=SUPERADMIN_USERNAME,
                        actor_role="founder",
                        correlation_id="corr-exp",
                        idempotency_key="idem-exp-1",
                        nonce="nonceexp123",
                        signature_hmac=sign_remote_command(
                            command_id=expired_cmd_id,
                            restaurante_id=tid,
                            device_id=dev_v2_id,
                            command_type="request_diagnostics",
                            nonce="nonceexp123",
                            min_protocol_version=1,
                            expires_at=past_exp,
                            params={},
                            signing_secret=token_h,
                        ),
                        min_protocol_version=1,
                        priority=50,
                        expires_at=past_exp,
                    )
                )
                db.commit()

                dev_v2 = db.query(ManagedDevice).filter(ManagedDevice.id == dev_v2_id).one()
                poll = reconcile_device_poll(
                    db,
                    restaurante_id=tid,
                    device=dev_v2,
                    token_hash=token_h,
                )
                assert expired_cmd_id in poll["expired_command_ids"]
                assert len(poll["remote_commands"]) == 1
                delivered_cmd = poll["remote_commands"][0]
                assert delivered_cmd["id"] == cmd1.id
                assert poll["config_sync_needed"] is True
                assert poll["desired_config_rev"] == 2
                assert poll["applied_config_rev"] == 1

                # Verifica assinatura usando exatamente o sha256(raw_token) como o print-agent faria
                assert verify_remote_command_signature(
                    signature_hmac=delivered_cmd["signature_hmac"],
                    command_id=delivered_cmd["id"],
                    restaurante_id=tid,
                    device_id=dev_v2_id,
                    command_type=delivered_cmd["command_type"],
                    nonce=delivered_cmd["nonce"],
                    min_protocol_version=delivered_cmd["min_protocol_version"],
                    expires_at=delivered_cmd["expires_at"],
                    params=delivered_cmd["params"],
                    signing_secret=token_h,
                )

                # 4. Ack + Complete com sanitização e atualização de applied_config_rev
                acked = ack_command(db, restaurante_id=tid, device_id=dev_v2_id, command_id=cmd1.id, nonce=cmd1.nonce)
                assert acked.status == "running"
                completed = complete_command(
                    db,
                    restaurante_id=tid,
                    device_id=dev_v2_id,
                    command_id=cmd1.id,
                    succeeded=True,
                    result_code="ok",
                    evidence={"email": "vazou@teste.com", "note": "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig"},
                    applied_config_rev=2,
                    applied_config={"polling_profile": "economic", "paper_width": 80},
                )
                db.commit()
                assert completed.status == "succeeded"
                assert completed.evidence_json["email"] == "[REDACTED_PII]"
                assert "[TOKEN_REDACTED]" in completed.evidence_json["note"]
                db.refresh(dev_v2)
                assert dev_v2.applied_config_rev == 2
                assert dev_v2.last_working_at is None  # Config ACK is not operational/physical evidence.

                # 5. Revogação imediata server-side + invalidação de token
                revoked = revoke_device_access(
                    db,
                    restaurante_id=tid,
                    device_id=dev_v2_id,
                    actor_username=SUPERADMIN_USERNAME,
                    reason="Máquina comprometida",
                )
                db.commit()
                assert revoked["link_state"] == "revoked"
                assert revoked["physical_uninstall_performed"] is False
                assert _invalid_agent_token_is_cached(token_h) is True
                tok_row = db.query(PrintAgentToken).filter(PrintAgentToken.id == token_id).one()
                assert tok_row.ativo is False
    finally:
        _cleanup_test_tenant(tid)


def test_devices_endpoints_rbac_impact_preview_and_replace():
    tid = 9702
    _create_test_tenant(tid, "Restaurante Devices API", "rest-devices-api")
    founder = _founder_headers()
    ai_agent = _role_headers("ai_agent")

    try:
        # Registrar 3 dispositivos: primário antigo, substituto novo, e secundário intocado
        r1 = client.post(
            f"/api/super-admin/devices/{tid}/register",
            headers=founder,
            json={
                "device_uid": "pc-old-01",
                "friendly_name": "PC Caixa Antigo",
                "device_type": "print_agent_pc",
                "os_family": "windows",
                "protocol_version": 2,
                "is_primary": True,
            },
        )
        assert r1.status_code == 201, r1.text
        old_id = r1.json()["id"]

        r2 = client.post(
            f"/api/super-admin/devices/{tid}/register",
            headers=founder,
            json={
                "device_uid": "pc-new-02",
                "friendly_name": "PC Caixa Novo",
                "device_type": "print_agent_pc",
                "os_family": "windows",
                "protocol_version": 2,
                "is_primary": False,
            },
        )
        assert r2.status_code == 201, r2.text
        new_id = r2.json()["id"]

        r3 = client.post(
            f"/api/super-admin/devices/{tid}/register",
            headers=founder,
            json={
                "device_uid": "pos-03",
                "friendly_name": "Maquininha Balcão",
                "device_type": "smartpos_terminal",
                "os_family": "android",
                "protocol_version": 2,
                "is_primary": False,
            },
        )
        assert r3.status_code == 201, r3.text
        other_id = r3.json()["id"]

        # ai_agent pode ler inventário, mas recebe 403 ao emitir comando ou revogar
        assert client.get(f"/api/super-admin/devices?tenant_id={tid}", headers=ai_agent).status_code == 200
        assert (
            client.post(
                f"/api/super-admin/devices/{tid}/{old_id}/commands",
                headers=ai_agent,
                json={"command_type": "request_diagnostics", "params": {}},
            ).status_code
            == 403
        )
        assert (
            client.post(
                f"/api/super-admin/devices/{tid}/{old_id}/revoke",
                headers=ai_agent,
                json={"reason": "Tentativa agente IA", "confirm_impact": True},
            ).status_code
            == 403
        )

        # Dry run de comando sensível retorna prévia sem criar comando
        dry = client.post(
            f"/api/super-admin/devices/{tid}/{old_id}/commands",
            headers=founder,
            json={"command_type": "restart_component", "params": {"component": "print_agent"}, "dry_run": True},
        )
        assert dry.status_code == 200
        assert dry.json()["dry_run"] is True
        assert dry.json()["sensitive"] is True

        # Sem confirm_impact retorna 409
        no_conf = client.post(
            f"/api/super-admin/devices/{tid}/{old_id}/commands",
            headers=founder,
            json={"command_type": "restart_component", "params": {"component": "print_agent"}},
        )
        assert no_conf.status_code == 409

        # Com confirm_impact cria comando + cancelamento funciona
        issued = client.post(
            f"/api/super-admin/devices/{tid}/{old_id}/commands",
            headers=founder,
            json={
                "command_type": "restart_component",
                "params": {"component": "print_agent"},
                "confirm_impact": True,
                "impact_confirmation_token": dry.json()["impact_preview"]["impact_confirmation_token"],
            },
        )
        assert issued.status_code == 200
        cmd_id = issued.json()["command"]["id"]
        canceled = client.post(
            f"/api/super-admin/devices/{tid}/{old_id}/commands/{cmd_id}/cancel",
            headers=founder,
            json={"reason": "Operador desistiu do reinício"},
        )
        assert canceled.status_code == 200
        assert canceled.json()["command"]["status"] == "canceled"

        # PATCH desired_config incrementa desired_config_rev
        patched = client.patch(
            f"/api/super-admin/devices/{tid}/{new_id}",
            headers=founder,
            json={"desired_config": {"paper_width": 80, "polling_profile": "balanced"}},
        )
        assert patched.status_code == 200
        assert patched.json()["desired_config_rev"] == 1
        assert patched.json()["config_in_sync"] is False

        # Troca segura transfere is_primary sem afetar o SmartPOS (other_id)
        replace_url = f"/api/super-admin/devices/{tid}/{old_id}/replace"
        replace_payload = {"replacement_device_id": new_id, "reason": "Troca de computador do caixa"}
        preview = client.post(replace_url, headers=founder, json={**replace_payload, "dry_run": True})
        assert preview.status_code == 200, preview.text
        replaced = client.post(
            f"/api/super-admin/devices/{tid}/{old_id}/replace",
            headers=founder,
            json={**replace_payload, "confirm_impact": True, "impact_confirmation_token": preview.json()["impact_preview"]["impact_confirmation_token"]},
        )
        assert replaced.status_code == 200
        assert replaced.json()["transferred_primary"] is True

        detail_new = client.get(f"/api/super-admin/devices/{tid}/{new_id}", headers=founder).json()
        detail_other = client.get(f"/api/super-admin/devices/{tid}/{other_id}", headers=founder).json()
        assert detail_new["is_primary"] is True
        assert detail_other["link_state"] == "active"

        # Capabilities matrix + Releases
        matrix = client.get("/api/super-admin/devices/capabilities-matrix", headers=founder)
        assert matrix.status_code == 200
        assert "smartpos_terminal" in matrix.json()["platforms"]

        bad_rel = client.post(
            "/api/super-admin/devices/releases",
            headers=founder,
            json={
                "app_name": "koma-print",
                "platform": "windows",
                "version": "9.9.9",
                "sha256": "c" * 64,
                "download_url": "https://attacker.example.net/malware.exe",
            },
        )
        assert bad_rel.status_code == 422

        rel_ver = f"2.5.{uuid.uuid4().hex[:6]}"
        good_rel = client.post(
            "/api/super-admin/devices/releases",
            headers=founder,
            json={
                "app_name": "koma-print",
                "platform": "windows",
                "version": rel_ver,
                "sha256": "d" * 64,
                "download_url": f"https://releases.komafood.com.br/print/v{rel_ver}/koma-print.zip",
            },
        )
        assert good_rel.status_code == 201, good_rel.text
        assert client.get("/api/super-admin/devices/releases", headers=founder).status_code == 200
    finally:
        with SessionLocal() as db:
            db.execute(text("DELETE FROM device_app_releases WHERE sha256 = :s"), {"s": "d" * 64})
            db.commit()
        _cleanup_test_tenant(tid)


def test_ghost_agent_alert_downgraded_and_ack_resolve_playbooks_and_context():
    tid = 9703
    _create_test_tenant(tid, "Restaurante Playbooks", "rest-playbooks")
    founder = _founder_headers()
    now = datetime.datetime.now(datetime.timezone.utc)
    ghost_id = str(uuid.uuid4())
    recent_id = str(uuid.uuid4())
    job_id = str(uuid.uuid4())
    stale_sess_id = uuid.uuid4().hex

    try:
        with SessionLocal() as db:
            with tenant_session_scope(db, tid):
                # Agente não primário sem heartbeat há 20 dias (alerta fantasma)
                db.add(
                    PrintAgentToken(
                        id=ghost_id,
                        restaurante_id=tid,
                        agent_id="ghost-legacy-pc",
                        token_hash=hash_token("ghost-raw-9703"),
                        ativo=True,
                        is_primary=False,
                        last_seen_at=now - datetime.timedelta(days=20),
                    )
                )
                # Agente recente sem heartbeat há 30 minutos (continua HIGH!)
                db.add(
                    PrintAgentToken(
                        id=recent_id,
                        restaurante_id=tid,
                        agent_id="recent-pc",
                        token_hash=hash_token("recent-raw-9703"),
                        ativo=True,
                        is_primary=False,
                        last_seen_at=now - datetime.timedelta(minutes=30),
                    )
                )
                db.add(
                    PrintJob(
                        id=job_id,
                        restaurante_id=tid,
                        document_type="producao",
                        destination="COZINHA",
                        source_type="pedido",
                        source_id="ped-9703",
                        payload_text="Teste histórico preservado",
                        status="failed",
                        attempts=2,
                        idempotency_key=f"pj-{job_id}",
                        last_error="Sem papel",
                    )
                )
                db.add(
                    SupportSession(
                        id=stale_sess_id,
                        restaurante_id=tid,
                        operator="support-old",
                        reason="Sessão expirada",
                        duration_minutes=15,
                        token_jti=uuid.uuid4().hex,
                        status="active",
                        started_at=now - datetime.timedelta(hours=2),
                        expires_at=now - datetime.timedelta(hours=1),
                    )
                )
                db.commit()

        grouped = client.get(f"/api/super-admin/incidents/grouped?tenant_id={tid}", headers=founder)
        assert grouped.status_code == 200, grouped.text
        gdata = grouped.json()
        assert gdata["stale_legacy_count"] >= 1

        all_items = client.get(f"/api/super-admin/incidents?tenant_id={tid}", headers=founder).json()
        ghost_inc = next(i for i in all_items if i["evidence"].get("token_id") == ghost_id)
        recent_inc = next(i for i in all_items if i["evidence"].get("token_id") == recent_id)
        assert ghost_inc["severity"] == "low"
        assert ghost_inc["action_type"] == "deactivate_stale_agents"
        assert recent_inc["severity"] == "high"

        # Ack não resolve
        ack_res = client.post(
            f"/api/super-admin/incidents/{tid}/{recent_inc['id']}/ack",
            headers=founder,
            json={"notes": "Equipe verificando cabo"},
        )
        assert ack_res.status_code == 200
        assert ack_res.json()["state"] == "acknowledged"

        # Resolve exige evidência >= 10 chars
        bad_resolve = client.post(
            f"/api/super-admin/incidents/{tid}/{recent_inc['id']}/resolve",
            headers=founder,
            json={"evidence": "ok"},
        )
        assert bad_resolve.status_code == 422

        good_resolve = client.post(
            f"/api/super-admin/incidents/{tid}/{recent_inc['id']}/resolve",
            headers=founder,
            json={"evidence": "Agente reconectado e impressão de teste confirmada no balcão."},
        )
        assert good_resolve.status_code == 200
        assert good_resolve.json()["state"] == "resolved"

        # Playbook deactivate_stale_agents desativa ghost preservando histórico
        pb_ghost = client.post(
            "/api/super-admin/incidents/playbooks/execute",
            headers=founder,
            json={
                "tenant_id": tid,
                "playbook_key": "deactivate_stale_agents",
                "reason": "Limpeza de agente legado substituído há 20 dias",
            },
        )
        assert pb_ghost.status_code == 200, pb_ghost.text
        assert pb_ghost.json()["changes"]["deactivated_count"] == 1

        with SessionLocal() as db:
            ghost_row = db.query(PrintAgentToken).filter(PrintAgentToken.id == ghost_id).one()
            assert ghost_row.ativo is False  # registro preservado!
            assert db.query(PrintJob).filter(PrintJob.id == job_id).one_or_none() is not None

        # Playbooks adicionais
        assert (
            client.post(
                "/api/super-admin/incidents/playbooks/execute",
                headers=founder,
                json={"tenant_id": tid, "playbook_key": "retry_failed_print_jobs", "reason": "Reenviar fila"},
            ).json()["changes"]["retried_count"]
            == 1
        )
        assert (
            client.post(
                "/api/super-admin/incidents/playbooks/execute",
                headers=founder,
                json={"tenant_id": tid, "playbook_key": "clear_stale_support_sessions", "reason": "Limpar sessões"},
            ).json()["changes"]["expired_count"]
            == 1
        )
        link_pb = client.post(
            "/api/super-admin/incidents/playbooks/execute",
            headers=founder,
            json={
                "tenant_id": tid,
                "playbook_key": "verify_support_link",
                "target_id": "online_entrega",
                "reason": "Validar deep-link de entrega",
            },
        )
        assert link_pb.status_code == 200
        assert link_pb.json()["changes"]["ir_path"] == "/ir/online_entrega"

        # Support context + /ir/ preservation + Global search
        ctx = client.get(f"/api/super-admin/support/restaurantes/{tid}/context", headers=founder)
        assert ctx.status_code == 200, ctx.text
        assert ctx.json()["tenant"]["id"] == tid
        assert ctx.json()["links"]["search"] == "/super-admin/search"
        assert "/ir/online_entrega" in ctx.json()["links"]["suggested_ir_targets"]

        start_ir = client.post(
            f"/api/super-admin/support/{tid}/start",
            headers=founder,
            json={"reason": "Suporte direcionado para entrega", "target": "online_entrega"},
        )
        assert start_ir.status_code == 200
        assert start_ir.json()["support_url"] == "/ir/online_entrega?support=1"
        assert start_ir.json()["ir_target_url"] == "/ir/online_entrega"

        search = client.get("/api/super-admin/search?q=Playbooks", headers=founder)
        assert search.status_code == 200
        assert any(t["id"] == tid for t in search.json()["tenants"])
    finally:
        _cleanup_test_tenant(tid)


def test_onboarding_release_readiness_never_contradicts_4_of_4_and_blocked():
    # Caso contraditório antigo: 4/4 completo, blockers=[], trialStarted=False, readyForRelease=False
    contradictory_snapshot = {
        "progress": {"completed": 4, "total": 4, "percent": 100},
        "steps": {"profile": True, "hours": True, "catalog": True, "operations": True},
        "operations": {"blockers": []},
        "onboarding": {"mode": "administrative", "provisionalPreparation": False},
        "readiness": {
            "configurationComplete": True,
            "trialStarted": False,
            "operationReleased": False,
            "readyToOperate": False,
            "blockers": [],
        },
        "readyForRelease": False,
    }
    readiness, ready_for_release, release_status = resolve_onboarding_release_readiness(
        contradictory_snapshot,
        subscription=None,
    )
    assert ready_for_release is False
    assert release_status == "blocked"
    assert len(readiness["blockers"]) >= 1
    assert "trial" in readiness["blockers"]


def test_sanitized_ops_notifier_masks_all_pii_and_secrets(monkeypatch):
    monkeypatch.delenv("KOMA_OPS_SLACK_WEBHOOK_URL", raising=False)
    monkeypatch.delenv("KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL", raising=False)

    sample_header_val = "kpa-teste-" + ("0" * 10)
    sample_query_val = "tokenteste" + ("0" * 6)
    raw = (
        "Cliente João cpf 123.456.789-00 cnpj 12.345.678/0001-99 email dona@loja.com "
        f"tel 85999887766 X-Agent-Token={sample_header_val} "
        f"https://koma.test/cb?token={sample_query_val}"
    )
    masked = mask_operational_text(raw)
    assert "123.456.789-00" not in masked
    assert "12.345.678/0001-99" not in masked
    assert "dona@loja.com" not in masked
    assert "85999887766" not in masked
    assert sample_header_val not in masked
    assert sample_query_val not in masked

    ev = build_sanitized_ops_event(
        event_type="incident.detected",
        severity="high",
        summary=raw,
        tenant_id=77,
        details={"email": "privado@teste.com", "access_token": sample_query_val},
    )
    assert ev["pii_sanitized"] is True
    assert ev["details"]["email"] == "[REDACTED]"
    assert ev["details"]["access_token"] == "[REDACTED]"

    res = notify_ops_channels(event_type="incident.detected", severity="high", summary=raw, tenant_id=77)
    assert res["skipped"] is True
    assert res["reason"] == "webhook_not_configured"
