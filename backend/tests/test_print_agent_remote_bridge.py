"""Bridge tests for Print Agent v2 protocol, legacy v1 compatibility, and SmartPOS heartbeat."""

from __future__ import annotations

import datetime
import sys
import uuid
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.central_control_models import ManagedDevice, RemoteDeviceCommand
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.main import app
from app.models import PrintAgentToken, PrintJob, Restaurante, Usuario
from app.routes import print_agents as print_agents_route
from app.routes import smartpos as smartpos_route
from app.routes.print_agents import (
    _clear_invalid_agent_token_cache,
    _get_cached_agent_token_tenant,
    _invalid_agent_token_is_cached,
    hash_token,
)
from app.security import create_access_token
from app.services.remote_command_engine import issue_command, revoke_device_access

PRINT_AGENT_DIR = Path(__file__).resolve().parents[2] / "print-agent"
if str(PRINT_AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(PRINT_AGENT_DIR))

from remote_commands import compute_command_hmac, derive_agent_hmac_key, verify_remote_command  # noqa: E402

client = TestClient(app)


@pytest.fixture(autouse=True)
def _ensure_tables():
    _clear_invalid_agent_token_cache()
    Base.metadata.create_all(bind=engine)
    for model in (ManagedDevice, RemoteDeviceCommand):
        model.__table__.create(bind=engine, checkfirst=True)
    yield
    _clear_invalid_agent_token_cache()


def _create_tenant_and_agent(
    *,
    tenant_id: int,
    agent_id: str,
    raw_token: str,
    is_primary: bool = True,
) -> tuple[str, str]:
    token_id = f"pat-{uuid.uuid4().hex[:12]}"
    user_id = f"usr-{uuid.uuid4().hex[:10]}"
    with SessionLocal() as db:
        if db.query(Restaurante).filter(Restaurante.id == tenant_id).first() is None:
            db.add(Restaurante(id=tenant_id, nome=f"Restaurante Bridge {tenant_id}", plano="bistro"))
            db.commit()
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            db.add(
                Usuario(
                    id=user_id,
                    restaurante_id=tenant_id,
                    nome=f"Operador {tenant_id}",
                    email=f"op-{tenant_id}-{uuid.uuid4().hex[:6]}@teste.local",
                    cargo="gerente",
                    role="gerente",
                    status="ativo",
                )
            )
            db.add(
                PrintAgentToken(
                    id=token_id,
                    restaurante_id=tenant_id,
                    agent_id=agent_id,
                    token_hash=hash_token(raw_token),
                    ativo=True,
                    is_primary=is_primary,
                )
            )
            db.commit()
    return token_id, user_id


def test_legacy_v1_heartbeat_preserves_shape_coalescing_and_ignores_v2_incompatible_command():
    tenant_id = 9401
    raw_token = f"koma_ag_v1_{uuid.uuid4().hex}"
    token_id, _ = _create_tenant_and_agent(
        tenant_id=tenant_id,
        agent_id="legacy-pc-1",
        raw_token=raw_token,
    )

    # First legacy v1 heartbeat (no protocol_version, no device_uid)
    r1 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={
            "diagnostics": {
                "adapter": "windows",
                "platform": "windows",
                "printers": [
                    {
                        "name": "Epson TM-T20",
                        "connection": "usb",
                        "available": True,
                        "present": True,
                        "configured": True,
                        "is_default": True,
                    }
                ],
                "default_printer": "Epson TM-T20",
                "capabilities": ["connect_usb"],
            }
        },
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["status"] == "ok"
    assert "remote_commands" not in body1

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            device = (
                db.query(ManagedDevice)
                .filter(ManagedDevice.print_agent_token_id == token_id)
                .one()
            )
            assert device.link_state == "active"
            assert device.observed_state == "working"
            assert device.protocol_version == 1
            # Inject an incompatible min_protocol_version=2 command directly
            cmd = RemoteDeviceCommand(
                id=str(uuid.uuid4()),
                restaurante_id=tenant_id,
                device_id=device.id,
                command_type="request_diagnostics",
                params_json={},
                status="pending",
                actor_username="founder@test",
                actor_role="founder",
                correlation_id="corr-v1-test",
                idempotency_key=f"ikey-{uuid.uuid4().hex}",
                nonce=uuid.uuid4().hex,
                signature_hmac="a" * 64,
                min_protocol_version=2,
                priority=50,
                expires_at=datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5),
            )
            db.add(cmd)
            db.commit()

    # Legacy v1 agent sends another heartbeat: must NOT fail or receive incompatible v2 command
    r2 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={},
    )
    assert r2.status_code == 200
    body2 = r2.json()
    assert body2["status"] == "ok"
    assert "remote_commands" not in body2


def test_v2_heartbeat_reconciles_signed_commands_config_and_print_queue_isolation():
    tenant_id = 9402
    raw_token = f"koma_ag_v2_{uuid.uuid4().hex}"
    token_id, _ = _create_tenant_and_agent(
        tenant_id=tenant_id,
        agent_id="modern-pc-2",
        raw_token=raw_token,
    )

    hb1 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={
            "protocol_version": 2,
            "app_name": "koma-print-agent",
            "app_version": "2026.12.02.1",
            "os_family": "linux",
            "os_version": "6.8",
            "device_uid": "pa-modern-pc-002",
            "capabilities": ["request_diagnostics", "sync_config", "collect_sanitized_logs"],
            "applied_config_rev": 0,
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "printers": [],
                "capabilities": ["connect_usb"],
            },
        },
    )
    assert hb1.status_code == 200
    data1 = hb1.json()
    assert data1["protocol_version"] == 2
    assert data1["remote_commands"] == []
    device_id = data1["device_id"]

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            device = db.query(ManagedDevice).filter(ManagedDevice.id == device_id).one()
            # No ready printer reported -> degraded
            assert device.observed_state == "degraded"
            device.desired_config_rev = 3
            device.desired_config_json = {"polling_profile": "fast", "paper_width": 80}
            issued, _ = issue_command(
                db,
                restaurante_id=tenant_id,
                device_id=device_id,
                command_type="sync_config",
                params={"polling_profile": "fast", "paper_width": 80, "desired_config_rev": 3},
                actor_username="founder@koma.test",
                actor_role="founder",
                idempotency_key=f"sync-{uuid.uuid4().hex}",
            )
            # Enqueue a real PrintJob to verify remote queue never blocks print FIFO
            db.add(
                PrintJob(
                    id=f"pj-{uuid.uuid4().hex[:10]}",
                    restaurante_id=tenant_id,
                    document_type="producao",
                    destination="COZINHA",
                    source_type="pedido",
                    source_id="ped-9402",
                    payload_text="PEDIDO #9402\n1x Prato Executivo",
                    status="pending",
                    idempotency_key=f"pj-ikey-{uuid.uuid4().hex}",
                )
            )
            db.commit()
            issued_id = issued.id

    # Send diagnostics with a ready printer -> transitions to working & enables FIFO claim
    hb_ready = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={
            "protocol_version": 2,
            "device_uid": "pa-modern-pc-002",
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "printers": [
                    {
                        "name": "Epson Cozinha",
                        "connection": "usb",
                        "available": True,
                        "present": True,
                        "configured": True,
                        "is_default": True,
                    }
                ],
                "default_printer": "Epson Cozinha",
                "capabilities": ["connect_usb"],
            },
        },
    )
    assert hb_ready.status_code == 200
    body_ready = hb_ready.json()
    assert body_ready["config_sync_needed"] is True
    assert body_ready["desired_config_rev"] == 3
    assert body_ready["desired_config"] == {"polling_profile": "fast", "paper_width": 80}
    assert len(body_ready["remote_commands"]) == 1
    rc = body_ready["remote_commands"][0]
    assert rc["id"] == issued_id

    # Claim print batch immediately succeeds without interference from remote queue
    claim = client.post(
        "/api/print-agents/jobs/claim-batch?limit=5",
        headers={"X-Agent-Token": raw_token},
    )
    assert claim.status_code == 200
    assert len(claim.json()) == 1

    # Verify the HMAC produced by backend remote_command_engine matches print-agent verifier!
    ok, code, _ = verify_remote_command(rc, agent_token=raw_token)
    assert ok is True, f"HMAC mismatch: {code}"
    assert rc["signature_hmac"] == compute_command_hmac(rc, derive_agent_hmac_key(raw_token))

    # Ack + complete v2 command
    ack_res = client.post(
        f"/api/print-agents/v2/commands/{issued_id}/ack",
        headers={"X-Agent-Token": raw_token},
    )
    assert ack_res.status_code == 200
    assert ack_res.json()["status"] == "running"

    complete_res = client.post(
        f"/api/print-agents/v2/commands/{issued_id}/complete",
        headers={"X-Agent-Token": raw_token},
        json={
            "success": True,
            "result_code": "config_applied",
            "result_message": "Configuração aplicada (rev 3).",
            "evidence": {"applied_config_rev": 3, "applied_config_hash": "abc123"},
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "printers": [
                    {
                        "name": "Epson Cozinha",
                        "connection": "usb",
                        "available": True,
                        "present": True,
                        "configured": True,
                        "is_default": True,
                    }
                ],
                "default_printer": "Epson Cozinha",
                "capabilities": ["connect_usb"],
            },
        },
    )
    assert complete_res.status_code == 200
    assert complete_res.json()["command_status"] == "succeeded"

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            device = db.query(ManagedDevice).filter(ManagedDevice.id == device_id).one()
            assert device.applied_config_rev == 3
            assert device.observed_state == "working"


def test_revoked_device_or_token_rejects_401_and_invalidates_caches():
    tenant_id = 9403
    raw_token = f"koma_ag_rev_{uuid.uuid4().hex}"
    token_id, _ = _create_tenant_and_agent(
        tenant_id=tenant_id,
        agent_id="revokable-pc-3",
        raw_token=raw_token,
    )

    hb = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={"protocol_version": 2, "device_uid": "pa-revoke-003"},
    )
    assert hb.status_code == 200
    device_id = hb.json()["device_id"]
    token_hash = hash_token(raw_token)
    assert _get_cached_agent_token_tenant(token_hash) is not None

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            revoke_device_access(
                db,
                restaurante_id=tenant_id,
                device_id=device_id,
                reason="Computador desligado do caixa",
                actor_username="founder@koma.test",
            )
            db.commit()

    assert _get_cached_agent_token_tenant(token_hash) is None
    assert _invalid_agent_token_is_cached(token_hash) is True

    rejected = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": raw_token},
        json={"protocol_version": 2},
    )
    assert rejected.status_code == 401


def test_cross_tenant_v2_command_ack_and_complete_blocked():
    t1_token = f"koma_ag_t1_{uuid.uuid4().hex}"
    t2_token = f"koma_ag_t2_{uuid.uuid4().hex}"
    _create_tenant_and_agent(tenant_id=9404, agent_id="agent-t1", raw_token=t1_token)
    _create_tenant_and_agent(tenant_id=9405, agent_id="agent-t2", raw_token=t2_token)

    hb1 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": t1_token},
        json={"protocol_version": 2, "device_uid": "pa-t1"},
    )
    hb2 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": t2_token},
        json={"protocol_version": 2, "device_uid": "pa-t2"},
    )
    assert hb1.status_code == 200 and hb2.status_code == 200
    dev1_id = hb1.json()["device_id"]

    with SessionLocal() as db:
        with tenant_session_scope(db, 9404):
            cmd1, _ = issue_command(
                db,
                restaurante_id=9404,
                device_id=dev1_id,
                command_type="request_diagnostics",
                params={},
                actor_username="founder@koma.test",
                actor_role="founder",
                idempotency_key=f"xt-{uuid.uuid4().hex}",
            )
            db.commit()
            cmd1_id = cmd1.id

    # Tenant 2 agent cannot ack or complete tenant 1's command
    r_ack = client.post(
        f"/api/print-agents/v2/commands/{cmd1_id}/ack",
        headers={"X-Agent-Token": t2_token},
    )
    assert r_ack.status_code == 404

    r_comp = client.post(
        f"/api/print-agents/v2/commands/{cmd1_id}/complete",
        headers={"X-Agent-Token": t2_token},
        json={"success": True, "result_code": "ok", "result_message": "hijack"},
    )
    assert r_comp.status_code == 404


def test_smartpos_device_heartbeat_coalescing_isolation_and_desired_config():
    tenant_id = 9406
    _, user_id = _create_tenant_and_agent(
        tenant_id=tenant_id,
        agent_id="unused-agent-9406",
        raw_token=f"koma_ag_unused_{uuid.uuid4().hex}",
    )
    jwt = create_access_token(
        user_id,
        restaurante_id=tenant_id,
        role="gerente",
    )

    payload = {
        "device_uid": "POS-GPOS780-01",
        "app_version": "0.4.0",
        "manufacturer": "Gertec",
        "model": "GPOS780",
        "sdk_version": 30,
        "has_plugpag": True,
        "os_version": "11",
        "applied_config_rev": 0,
        "capabilities": ["smartpos_plugpag", "request_diagnostics"],
    }
    res1 = client.post(
        "/auth/smartpos/device/heartbeat",
        headers={"Authorization": f"Bearer {jwt}"},
        json=payload,
    )
    assert res1.status_code == 200
    body1 = res1.json()
    assert body1["status"] == "ok"
    assert body1["restaurante_id"] == tenant_id
    device_id = body1["device_id"]
    assert device_id

    # Update desired_config on server and verify next heartbeat returns it
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            dev = db.query(ManagedDevice).filter(ManagedDevice.id == device_id).one()
            assert dev.device_type == "smartpos_terminal"
            assert dev.os_family == "android"
            assert dev.observed_state == "unverified"
            assert dev.last_working_at is None  # Heartbeat proves communication only.
            first_seen = dev.last_seen_at
            dev.desired_config_rev = 2
            dev.desired_config_json = {"polling_profile": "balanced"}
            db.commit()

    # Immediate repeat within 20s coalesces last_seen_at write while still returning desired_config
    res2 = client.post(
        "/auth/smartpos/device/heartbeat",
        headers={"Authorization": f"Bearer {jwt}"},
        json=payload,
    )
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["desired_config_rev"] == 2
    assert body2["config_sync_needed"] is True
    assert body2["desired_config"] == {"polling_profile": "balanced"}

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            dev = db.query(ManagedDevice).filter(ManagedDevice.id == device_id).one()
            assert dev.last_seen_at == first_seen

    # Also verify device_router exposes /api/smartpos/device/heartbeat with tenant scope
    mini_app = FastAPI()
    mini_app.include_router(smartpos_route.device_router)

    @mini_app.middleware("http")
    async def _bind_tenant(request, call_next):
        with SessionLocal() as _db:
            with tenant_session_scope(_db, tenant_id):
                return await call_next(request)

    mini_client = TestClient(mini_app)
    res_api = mini_client.post(
        "/api/smartpos/device/heartbeat",
        headers={"Authorization": f"Bearer {jwt}"},
        json={**payload, "device_uid": "WAITER-PHONE-02", "has_plugpag": False},
    )
    assert res_api.status_code == 200
    assert res_api.json()["restaurante_id"] == tenant_id

    # Revoked SmartPOS device gets 403
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            dev = db.query(ManagedDevice).filter(ManagedDevice.id == device_id).one()
            dev.link_state = "revoked"
            db.commit()

    res_revoked = client.post(
        "/auth/smartpos/device/heartbeat",
        headers={"Authorization": f"Bearer {jwt}"},
        json=payload,
    )
    assert res_revoked.status_code == 403


def test_disabled_replaced_device_cannot_consume_queue_with_cached_token():
    tenant_id = 9498
    raw_token = f"koma_ag_disabled_{uuid.uuid4().hex}"
    token_id, _ = _create_tenant_and_agent(tenant_id=tenant_id, agent_id="disabled-old-pc", raw_token=raw_token)
    headers = {"X-Agent-Token": raw_token}
    hb = client.post("/api/print-agents/heartbeat", headers=headers, json={"protocol_version": 2, "device_uid": "disabled-old-pc"})
    assert hb.status_code == 200
    assert _get_cached_agent_token_tenant(hash_token(raw_token)) is not None
    with SessionLocal() as db, tenant_session_scope(db, tenant_id):
        dev = db.query(ManagedDevice).filter(ManagedDevice.id == hb.json()["device_id"]).one()
        dev.link_state = "disabled"
        db.commit()
    assert client.post("/api/print-agents/heartbeat", headers=headers, json={"protocol_version": 2}).status_code == 403
    assert client.post("/api/print-agents/jobs/claim-batch", headers=headers, json={"limit": 1}).status_code == 403
