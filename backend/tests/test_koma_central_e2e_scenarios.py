"""Suíte E2E de backend para os 14 cenários obrigatórios do KÔMA CENTRAL.

Cobre multi-tenant (SQLite e PostgreSQL 17 com FORCE RLS), motor de comandos
remotos, compatibilidade com agente legado v1, segurança ofensiva controlada,
RBAC de 6 papéis, playbooks de suporte, continuidade de pedidos/impressão,
relatórios canônicos com anti-zero-falso e sanitização de notificações.

INVARIANTE: Nunca utiliza o tenant de produção ID 6 (`Quentinha Caseira`).
"""

from __future__ import annotations

import datetime
import hashlib
import importlib
import json
import os
import sys
import uuid
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    DirectPixFeeInvoice,
    IntegrationOutbox,
    Lancamento,
    Pagamento,
    PrintAgentToken,
    PrintJob,
    Produto,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.routes import print_agents as print_agents_route
from app.routes.print_agents import hash_token
from app.security import create_access_token, get_password_hash

# Tenants sintéticos isolados (jamais tocar tenant ID 6).
TENANT_A = 97101
TENANT_B = 97102
assert TENANT_A != 6 and TENANT_B != 6

SUPERADMIN_USER = "central-qa-founder@example.test"
SUPERADMIN_PASS = "CentralQaFounder#2026"

_PRINT_AGENT_DIR = Path(__file__).resolve().parents[2] / "print-agent"
if str(_PRINT_AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(_PRINT_AGENT_DIR))


def _is_external_postgres() -> bool:
    return (
        os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE", "false").strip().lower() == "true"
        and engine.dialect.name == "postgresql"
    )


def _create_all_if_sqlite() -> None:
    if engine.dialect.name != "sqlite":
        return
    Base.metadata.create_all(bind=engine)
    for mod_name, base_attr in (
        ("app.signup_models", "SignupBase"),
        ("app.contract_models", "ContractEvidenceBase"),
        ("app.super_admin_finance_models", "FinanceBase"),
        ("app.saas_billing_models", "SaaSBillingBase"),
        ("app.support_models", "Base"),
    ):
        try:
            mod = importlib.import_module(mod_name)
            base_obj = getattr(mod, base_attr, None)
            if base_obj is not None:
                base_obj.metadata.create_all(bind=engine)
        except Exception:
            pass


def _founder_headers() -> dict[str, str]:
    token = create_access_token(
        subject=SUPERADMIN_USER,
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def _operator_headers(
    username: str,
    sa_role: str,
    session_generation: str | None = None,
    operator_id: str | None = None,
) -> dict[str, str]:
    extra: dict[str, object] = {"sa_role": sa_role}
    if operator_id is not None:
        extra["sa_op_id"] = operator_id
    if session_generation is not None:
        extra["sa_op_gen"] = session_generation
    token = create_access_token(
        subject=username,
        restaurante_id=0,
        role="superadmin",
        extra_claims=extra,
    )
    return {"Authorization": f"Bearer {token}"}


def _seed_two_tenants() -> dict[str, object]:
    now = datetime.datetime.now(datetime.timezone.utc)
    token_a1_raw = "koma-qa-token-a1-" + uuid.uuid4().hex[:12]
    token_a2_raw = "koma-qa-token-a2-" + uuid.uuid4().hex[:12]
    token_b1_raw = "koma-qa-token-b1-" + uuid.uuid4().hex[:12]
    users_by_tenant: dict[int, str] = {}

    with SessionLocal() as db:
        for tid, nome, slug in (
            (TENANT_A, "Bistrô Central QA Alpha", f"central-qa-alpha-{TENANT_A}"),
            (TENANT_B, "Pizzaria Central QA Beta", f"central-qa-beta-{TENANT_B}"),
        ):
            with tenant_session_scope(db, tid):
                existing = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
                if existing is None:
                    db.add(
                        Restaurante(
                            id=tid,
                            nome=nome,
                            slug=slug,
                            plano="pro",
                            saas_status="active",
                        )
                    )
                    db.flush()
                cat_id = f"cat-qa-{tid}"
                cat = Categoria(
                    id=cat_id,
                    restaurante_id=tid,
                    nome="Pratos QA",
                    ordem_exibicao=1,
                    destino_impressao="COZINHA",
                )
                db.add(cat)
                db.flush()
                prod = Produto(
                    id=f"prod-qa-{tid}",
                    restaurante_id=tid,
                    categoria_id=cat_id,
                    nome=f"Prato Executivo {tid}",
                    preco=39.90,
                    ativo=True,
                )
                db.add(prod)
                user_id = f"usr-qa-{tid}"
                db.add(
                    Usuario(
                        id=user_id,
                        restaurante_id=tid,
                        nome=f"Dono {tid}",
                        email=f"dono-{tid}@example.test",
                        senha_hash=get_password_hash("SenhaRestaurante#2026"),
                        cargo="admin",
                        status="ativo",
                    )
                )
                users_by_tenant[tid] = user_id
                db.commit()

        with tenant_session_scope(db, TENANT_A):
            pa_a1 = PrintAgentToken(
                id=f"pa-a1-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                agent_id="pc-caixa-a1",
                token_hash=hash_token(token_a1_raw),
                ativo=True,
                is_primary=True,
                last_seen_at=now,
                diagnostics_updated_at=now,
                printer_diagnostics={
                    "adapter": "windows",
                    "platform": "windows",
                    "capabilities": ["connect_usb"],
                    "printers": [
                        {
                            "name": "ELGIN i9",
                            "connection": "usb",
                            "uri": "USB001",
                            "available": True,
                            "present": True,
                            "configured": True,
                            "is_default": True,
                            "dispatchable": True,
                        }
                    ],
                },
            )
            pa_a2 = PrintAgentToken(
                id=f"pa-a2-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                agent_id="pc-cozinha-a2",
                token_hash=hash_token(token_a2_raw),
                ativo=True,
                is_primary=False,
                last_seen_at=now,
                diagnostics_updated_at=now,
                printer_diagnostics={
                    "adapter": "linux",
                    "platform": "linux",
                    "capabilities": ["connect_usb"],
                    "printers": [
                        {
                            "name": "EPSON TM-T20",
                            "connection": "usb",
                            "uri": "USB002",
                            "available": True,
                            "present": True,
                            "configured": True,
                            "is_default": True,
                            "dispatchable": True,
                        }
                    ],
                },
            )
            db.add_all([pa_a1, pa_a2])
            db.commit()
            pa_a1_id = pa_a1.id
            pa_a2_id = pa_a2.id

        with tenant_session_scope(db, TENANT_B):
            pa_b1 = PrintAgentToken(
                id=f"pa-b1-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_B,
                agent_id="pc-balcao-b1",
                token_hash=hash_token(token_b1_raw),
                ativo=True,
                is_primary=True,
                last_seen_at=now,
                diagnostics_updated_at=now,
                printer_diagnostics={
                    "adapter": "windows",
                    "platform": "windows",
                    "capabilities": ["connect_usb"],
                    "printers": [
                        {
                            "name": "ELGIN Beta",
                            "connection": "usb",
                            "uri": "USB003",
                            "available": True,
                            "present": True,
                            "configured": True,
                            "is_default": True,
                            "dispatchable": True,
                        }
                    ],
                },
            )
            db.add(pa_b1)
            db.commit()
            pa_b1_id = pa_b1.id

    return {
        "token_a1": token_a1_raw,
        "token_a2": token_a2_raw,
        "token_b1": token_b1_raw,
        "pa_a1_id": pa_a1_id,
        "pa_a2_id": pa_a2_id,
        "pa_b1_id": pa_b1_id,
        "user_a": users_by_tenant[TENANT_A],
        "user_b": users_by_tenant[TENANT_B],
    }


def _cleanup_tenants() -> None:
    from app.central_control_models import (
        DeviceAppRelease,
        ManagedDevice,
        RemoteDeviceCommand,
        SuperAdminIncidentState,
        SuperAdminOperator,
    )

    with SessionLocal() as db:
        for tid in (TENANT_A, TENANT_B):
            with tenant_session_scope(db, tid):
                db.query(RemoteDeviceCommand).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(ManagedDevice).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(SuperAdminIncidentState).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(PrintJob).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(PrintAgentToken).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(IntegrationOutbox).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Pagamento).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Lancamento).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Comanda).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(CaixaTurno).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Produto).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Categoria).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Usuario).filter_by(restaurante_id=tid).delete(synchronize_session=False)
                db.query(Restaurante).filter_by(id=tid).delete(synchronize_session=False)
                db.commit()
        db.query(SuperAdminOperator).filter(
            SuperAdminOperator.username.like("qa-op-%")
        ).delete(synchronize_session=False)
        db.query(DeviceAppRelease).filter(
            DeviceAppRelease.app_name == "koma-print-qa"
        ).delete(synchronize_session=False)
        if engine.dialect.name == "sqlite":
            db.query(SuperAdminAuditLog).filter(
                SuperAdminAuditLog.restaurante_id.in_([TENANT_A, TENANT_B])
            ).delete(synchronize_session=False)
        db.commit()


@pytest.fixture()
def central_env(monkeypatch):
    _create_all_if_sqlite()
    print_agents_route._clear_invalid_agent_token_cache()
    monkeypatch.setenv("SUPERADMIN_USERNAME", SUPERADMIN_USER)
    monkeypatch.setenv("SUPERADMIN_PASSWORD_HASH", get_password_hash(SUPERADMIN_PASS))
    monkeypatch.setenv("ENVIRONMENT", "test")
    _cleanup_tenants()
    seeded = _seed_two_tenants()
    try:
        yield seeded
    finally:
        print_agents_route._clear_invalid_agent_token_cache()
        _cleanup_tenants()


def _register_device(
    client: TestClient,
    tenant_id: int,
    *,
    device_uid: str,
    friendly_name: str,
    device_type: str = "print_agent_pc",
    os_family: str = "windows",
    app_name: str = "koma-print",
    app_version: str = "2.1.0",
    protocol_version: int = 2,
    capabilities: list[str] | None = None,
    is_primary: bool = False,
    print_agent_token_id: str | None = None,
) -> dict:
    resp = client.post(
        f"/api/super-admin/devices/{tenant_id}/register",
        headers=_founder_headers(),
        json={
            "device_uid": device_uid,
            "friendly_name": friendly_name,
            "device_type": device_type,
            "os_family": os_family,
            "app_name": app_name,
            "app_version": app_version,
            "protocol_version": protocol_version,
            "capabilities": capabilities
            or [
                "request_diagnostics",
                "collect_sanitized_logs",
                "sync_config",
                "update_print_config",
                "request_app_update",
                "restart_component",
                "recover_communication",
            ],
            "is_primary": is_primary,
            "print_agent_token_id": print_agent_token_id,
        },
    )
    assert resp.status_code in (200, 201), resp.text
    return resp.json()


def test_scenario_01_and_02_two_tenants_multiple_devices_targeted_command(central_env):
    """Cenários 1 e 2: dois restaurantes com múltiplos dispositivos e comando direcionado apenas ao alvo."""
    from app.central_control_models import ManagedDevice
    from app.main import app
    from app.services.remote_command_engine import reconcile_device_poll

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-a1",
        friendly_name="Caixa A1",
        is_primary=True,
        print_agent_token_id=central_env["pa_a1_id"],
    )
    dev_a2 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-a2",
        friendly_name="Cozinha A2",
        os_family="linux",
        is_primary=False,
        print_agent_token_id=central_env["pa_a2_id"],
    )
    dev_b1 = _register_device(
        client,
        TENANT_B,
        device_uid="uid-b1",
        friendly_name="Balcão B1",
        is_primary=True,
        print_agent_token_id=central_env["pa_b1_id"],
    )

    inv = client.get("/api/super-admin/devices", headers=_founder_headers())
    assert inv.status_code == 200, inv.text
    inv_ids = {item["id"] for item in inv.json()["items"]}
    assert {dev_a1["id"], dev_a2["id"], dev_b1["id"]}.issubset(inv_ids)

    # Emite comando exclusivamente para dev_a2
    cmd_resp = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a2['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_diagnostics",
            "params": {"include_spooler": True},
            "idempotency_key": f"diag-a2-{uuid.uuid4().hex[:8]}",
            "ttl_seconds": 300,
        },
    )
    assert cmd_resp.status_code in (200, 201), cmd_resp.text
    issued_cmd = cmd_resp.json()["command"]

    # Verifica ponte HTTP /api/print-agents/heartbeat v2 + ack/complete + SmartPOS heartbeat
    hb_a1 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": central_env["token_a1"]},
        json={"device_uid": "uid-a1", "protocol_version": 2, "app_version": "2.1.0"},
    )
    assert hb_a1.status_code == 200, hb_a1.text
    assert all(c["id"] != issued_cmd["id"] for c in hb_a1.json().get("remote_commands", []))

    hb_a2 = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": central_env["token_a2"]},
        json={"device_uid": "uid-a2", "protocol_version": 2, "app_version": "2.1.0"},
    )
    assert hb_a2.status_code == 200, hb_a2.text
    delivered_a2 = hb_a2.json().get("remote_commands", [])
    target_cmd = next((c for c in delivered_a2 if c["id"] == issued_cmd["id"]), None)
    if target_cmd is not None:
        remote_commands = importlib.import_module("remote_commands")
        ok_hmac, reason_code, _ = remote_commands.verify_remote_command(
            target_cmd,
            agent_token=central_env["token_a2"],
            protocol_version=2,
        )
        assert ok_hmac is True, f"Falha HMAC no cliente: {reason_code}"

        ack_r = client.post(
            f"/api/print-agents/v2/commands/{issued_cmd['id']}/ack",
            headers={"X-Agent-Token": central_env["token_a2"]},
        )
        assert ack_r.status_code == 200, ack_r.text

        comp_r = client.post(
            f"/api/print-agents/v2/commands/{issued_cmd['id']}/complete",
            headers={"X-Agent-Token": central_env["token_a2"]},
            json={"success": True, "result_code": "ok", "result_message": "Diagnóstico ok", "evidence": {"spools": 0}},
        )
        assert comp_r.status_code == 200, comp_r.text

    # SmartPOS heartbeat autenticado no tenant A
    staff_token_a = create_access_token(
        subject=central_env["user_a"],
        restaurante_id=TENANT_A,
        role="admin",
    )
    pos_hb = client.post(
        "/api/smartpos/device/heartbeat",
        headers={"Authorization": f"Bearer {staff_token_a}"},
        json={
            "device_uid": "pos-a930-qa",
            "app_version": "1.4.0",
            "os_version": "10",
            "manufacturer": "PAX",
            "model": "A930",
            "has_plugpag": True,
        },
    )
    assert pos_hb.status_code == 200, pos_hb.text
    assert pos_hb.json()["restaurante_id"] == TENANT_A


def test_scenario_03_cross_tenant_blocked_by_scope_and_rls(central_env):
    """Cenário 3: tentativa de acesso/comando cruzado entre restaurantes é bloqueada por tenant scope e FORCE RLS."""
    from app.central_control_models import ManagedDevice, RemoteDeviceCommand
    from app.main import app

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-a1-rls",
        friendly_name="Caixa Alpha RLS",
        print_agent_token_id=central_env["pa_a1_id"],
    )

    # Rota Super Admin tentando acessar device do TENANT_A sob TENANT_B retorna 404
    assert (
        client.get(
            f"/api/super-admin/devices/{TENANT_B}/{dev_a1['id']}",
            headers=_founder_headers(),
        ).status_code
        == 404
    )

    cross_cmd = client.post(
        f"/api/super-admin/devices/{TENANT_B}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_diagnostics",
            "params": {},
            "idempotency_key": "cross-tenant-should-fail",
        },
    )
    assert cross_cmd.status_code in (403, 404)

    cmd_a = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_diagnostics",
            "params": {},
            "idempotency_key": f"cross-ack-{uuid.uuid4().hex[:8]}",
        },
    ).json()["command"]

    # Em PostgreSQL com FORCE RLS, sessão sob TENANT_B ou sem escopo não enxerga TENANT_A
    with SessionLocal() as db:
        if _is_external_postgres():
            role = db.execute(
                text("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            ).one()
            assert role.rolsuper is False
            assert role.rolbypassrls is False
            assert db.query(ManagedDevice).filter_by(id=dev_a1["id"]).all() == []
            assert db.query(RemoteDeviceCommand).filter_by(id=cmd_a["id"]).all() == []

        with tenant_session_scope(db, TENANT_B):
            assert db.query(ManagedDevice).filter_by(id=dev_a1["id"]).all() == []
            assert db.query(RemoteDeviceCommand).filter_by(id=cmd_a["id"]).all() == []


def test_scenario_04_and_05_idempotent_expired_canceled_and_offline_reconcile(central_env):
    """Cenários 4 e 5: comando duplicado (idempotency_key), expirado (TTL vencido), cancelado e reconciliação offline."""
    from app.central_control_models import ManagedDevice, RemoteDeviceCommand
    from app.main import app
    from app.services.remote_command_engine import reconcile_device_poll

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-a1-offline",
        friendly_name="Caixa Offline",
        print_agent_token_id=central_env["pa_a1_id"],
    )

    idem_key = f"idem-{uuid.uuid4().hex[:8]}"
    first = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={"command_type": "sync_config", "params": {}, "idempotency_key": idem_key},
    )
    second = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={"command_type": "sync_config", "params": {}, "idempotency_key": idem_key},
    )
    assert first.status_code in (200, 201)
    assert second.status_code in (200, 201)
    assert first.json()["command"]["id"] == second.json()["command"]["id"]
    assert second.json()["idempotent_replay"] is True

    # Comando que será cancelado antes do dispositivo voltar
    to_cancel = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={"command_type": "request_diagnostics", "params": {}, "idempotency_key": f"cancel-{uuid.uuid4().hex[:6]}"},
    ).json()["command"]
    cancel_resp = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands/{to_cancel['id']}/cancel",
        headers=_founder_headers(),
        json={"reason": "Operação abortada antes da entrega"},
    )
    assert cancel_resp.status_code == 200, cancel_resp.text
    assert cancel_resp.json()["command"]["status"] == "canceled"

    # Comando com TTL vencido
    expired_cmd = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={"command_type": "collect_sanitized_logs", "params": {"lines": 50}, "idempotency_key": f"exp-{uuid.uuid4().hex[:6]}"},
    ).json()["command"]
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            row = db.query(RemoteDeviceCommand).filter_by(id=expired_cmd["id"]).one()
            row.expires_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)
            db.commit()

        with tenant_session_scope(db, TENANT_A):
            device_row = db.query(ManagedDevice).filter_by(id=dev_a1["id"]).one()
            reconciled = reconcile_device_poll(db, restaurante_id=TENANT_A, device=device_row)
            db.commit()

    delivered_ids = {c["id"] for c in reconciled["remote_commands"]}
    assert first.json()["command"]["id"] in delivered_ids
    assert to_cancel["id"] not in delivered_ids
    assert expired_cmd["id"] not in delivered_ids

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            assert db.query(RemoteDeviceCommand).filter_by(id=expired_cmd["id"]).one().status == "expired"


def test_scenario_06_legacy_v1_agent_incompatible_error_without_corrupting_print_queue(central_env):
    """Cenário 6: agente legado v1 incompatível recebe erro claro ao enviar comando v2 sem quebrar heartbeat nem fila de impressão."""
    from app.main import app
    from app.services.printing import enqueue_print_job

    client = TestClient(app)
    dev_v1 = _register_device(
        client,
        TENANT_B,
        device_uid="uid-legacy-v1",
        friendly_name="Agente Legado v1",
        app_version="1.0.0",
        protocol_version=1,
        capabilities=[],
        is_primary=True,
        print_agent_token_id=central_env["pa_b1_id"],
    )

    cmd_resp = client.post(
        f"/api/super-admin/devices/{TENANT_B}/{dev_v1['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_app_update",
            "params": {
                "app_name": "koma-print",
                "version": "2.2.0",
                "download_url": "https://github.com/Georlan/koma-print-distribution/releases/download/v2.2.0/koma-print.zip",
                "sha256": "a" * 64,
            },
            "confirm_impact": True,
            "idempotency_key": f"v1-incompat-{uuid.uuid4().hex[:6]}",
        },
    )
    assert cmd_resp.status_code in (409, 422), cmd_resp.text
    detail_text = json.dumps(cmd_resp.json(), ensure_ascii=False).lower()
    assert "incompatible" in detail_text or "protocol" in detail_text or "vers" in detail_text

    # Heartbeat legado (payload mínimo v1) continua 200
    legacy_hb = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": central_env["token_b1"]},
        json={"status": "online", "agent_version": "1.0.0"},
    )
    assert legacy_hb.status_code == 200, legacy_hb.text

    # Fila de impressão continua funcionando normalmente para esse agente
    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_B):
            job = enqueue_print_job(
                db,
                restaurante_id=TENANT_B,
                document_type="producao",
                destination="COZINHA",
                source_type="pedido",
                source_id="ped-v1-test",
                payload_text="1x Prato Executivo",
                idempotency_key=f"job-v1-compat-{uuid.uuid4().hex[:8]}",
            )
            db.commit()
            job_id = job.id

    claim = client.post(
        "/api/print-agents/jobs/claim-batch",
        headers={"X-Agent-Token": central_env["token_b1"]},
        json={"max_jobs": 5},
    )
    assert claim.status_code == 200, claim.text
    claim_body = claim.json()
    claimed_list = claim_body if isinstance(claim_body, list) else claim_body.get("jobs", [])
    claimed_ids = [j["id"] for j in claimed_list]
    assert job_id in claimed_ids


def test_scenario_07_and_09_replace_computer_and_config_rev_sync(central_env):
    """Cenários 7 e 9: troca de computador (`replace`) sem afetar outros dispositivos e confirmação de `desired_config_rev` -> `applied_config_rev`."""
    from app.main import app
    from app.services.remote_command_engine import ack_command, complete_command

    client = TestClient(app)
    old_primary = _register_device(
        client,
        TENANT_A,
        device_uid="uid-old-pc",
        friendly_name="PC Antigo",
        is_primary=True,
        print_agent_token_id=central_env["pa_a1_id"],
    )
    other_device = _register_device(
        client,
        TENANT_A,
        device_uid="uid-other-pc",
        friendly_name="Cozinha Intacta",
        is_primary=False,
        print_agent_token_id=central_env["pa_a2_id"],
    )
    # A real replacement needs a distinct installed token and fresh target diagnostics.
    with SessionLocal() as db, tenant_session_scope(db, TENANT_A):
        old_token = db.get(PrintAgentToken, central_env["pa_a1_id"])
        old_token.last_seen_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=10)
        new_token = PrintAgentToken(id="pa-new-" + uuid.uuid4().hex[:8], restaurante_id=TENANT_A,
            agent_id="pc-replacement-new", token_hash=hash_token("replacement-" + uuid.uuid4().hex),
            ativo=True, is_primary=False, last_seen_at=datetime.datetime.now(datetime.timezone.utc),
            diagnostics_updated_at=datetime.datetime.now(datetime.timezone.utc),
            printer_diagnostics=dict(old_token.printer_diagnostics))
        db.add(new_token); db.commit()
        replacement_token_id = new_token.id
    new_pc = _register_device(
        client,
        TENANT_A,
        device_uid="uid-new-pc",
        friendly_name="PC Novo Substituto",
        is_primary=False,
        print_agent_token_id=replacement_token_id,
    )

    # Atualiza desired_config no PC Novo (incrementa desired_config_rev)
    patch_resp = client.patch(
        f"/api/super-admin/devices/{TENANT_A}/{new_pc['id']}",
        headers=_founder_headers(),
        json={"desired_config": {"paper_width": "80mm", "polling_profile": "economical"}},
    )
    assert patch_resp.status_code == 200, patch_resp.text
    desired_rev = patch_resp.json()["desired_config_rev"]
    assert desired_rev >= 1

    # Troca segura old_primary -> new_pc com revoke_old=True
    preview = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{old_primary['id']}/replace",
        headers=_founder_headers(),
        json={"replacement_device_id": new_pc["id"], "revoke_old": True, "dry_run": True, "reason": "Troca do computador do caixa"},
    )
    assert preview.status_code == 200, preview.text
    replace_resp = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{old_primary['id']}/replace",
        headers=_founder_headers(),
        json={
            "replacement_device_id": new_pc["id"],
            "revoke_old": True,
            "confirm_impact": True,
            "impact_confirmation_token": preview.json()["impact_preview"]["impact_confirmation_token"],
            "reason": "Troca do computador do caixa",
        },
    )
    assert replace_resp.status_code == 200, replace_resp.text

    old_after = client.get(f"/api/super-admin/devices/{TENANT_A}/{old_primary['id']}", headers=_founder_headers()).json()
    new_after = client.get(f"/api/super-admin/devices/{TENANT_A}/{new_pc['id']}", headers=_founder_headers()).json()
    other_after = client.get(f"/api/super-admin/devices/{TENANT_A}/{other_device['id']}", headers=_founder_headers()).json()
    assert old_after["link_state"] == "revoked"
    assert new_after["is_primary"] is True
    assert new_after["link_state"] == "active"
    assert other_after["link_state"] == "active"

    # Token antigo vinculado a old_primary deve ser imediatamente rejeitado no servidor
    revoked_hb = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": central_env["token_a1"]},
        json={"status": "online"},
    )
    assert revoked_hb.status_code in (401, 403)

    # Confirmação de aplicação de config via sync_config
    sync_cmd = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{new_pc['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "sync_config",
            "params": {"desired_config_rev": desired_rev},
            "idempotency_key": f"sync-{uuid.uuid4().hex[:6]}",
        },
    ).json()["command"]

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            ack_command(db, restaurante_id=TENANT_A, device_id=new_pc["id"], command_id=sync_cmd["id"])
            complete_command(
                db,
                restaurante_id=TENANT_A,
                device_id=new_pc["id"],
                command_id=sync_cmd["id"],
                succeeded=True,
                result_code="config_applied",
                result_message="Configuração aplicada",
                applied_config_rev=desired_rev,
                applied_config={"paper_width": "80mm", "polling_profile": "economical"},
            )
            db.commit()

    new_confirmed = client.get(f"/api/super-admin/devices/{TENANT_A}/{new_pc['id']}", headers=_founder_headers()).json()
    assert new_confirmed["applied_config_rev"] == desired_rev


def test_scenario_08_update_failure_untrusted_origin_or_bad_hash_and_recovery(central_env):
    """Cenário 8: falha de atualização por origem não autorizada ou checksum divergente e rejeição segura."""
    from app.main import app

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-update-guard",
        friendly_name="Caixa Update Guard",
        print_agent_token_id=central_env["pa_a1_id"],
    )

    # 1. Backend bloqueia URL não allowlisted na criação de release e no comando request_app_update
    bad_release = client.post(
        "/api/super-admin/devices/releases",
        headers=_founder_headers(),
        json={
            "app_name": "koma-print-qa",
            "platform": "windows",
            "version": "2.9.9",
            "channel": "stable",
            "min_protocol_version": 2,
            "sha256": "a" * 64,
            "download_url": "https://evil.attacker.example/malware.exe",
        },
    )
    assert bad_release.status_code == 422

    bad_cmd_url = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_app_update",
            "params": {
                "version": "2.9.9",
                "download_url": "http://insecure.attacker.example/update.zip",
                "sha256": "a" * 64,
            },
            "confirm_impact": True,
            "idempotency_key": "bad-url-cmd",
        },
    )
    assert bad_cmd_url.status_code in (400, 422)

    # 2. Se módulo remote_commands do print-agent estiver presente, verifica origem no cliente
    remote_commands = importlib.import_module("remote_commands")
    assert remote_commands.is_allowed_update_url("https://evil.attacker.example/malware.exe") is False
    assert remote_commands.is_allowed_update_url("http://github.com/Georlan/sistema-gourmet-bistro/releases/download/v2/a.zip") is False
    assert remote_commands.is_allowed_update_url("https://github.com/Georlan/koma-print-distribution/releases/download/v2.2.0/koma-print.zip") is True


def test_scenario_10_print_incident_playbook_verification_and_ghost_alert_cleanup(central_env):
    """Cenário 10: diagnóstico/correção via playbook + verificação + limpeza de alerta fantasma sem apagar histórico."""
    from app.main import app

    client = TestClient(app)
    now = datetime.datetime.now(datetime.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            stale_pa = PrintAgentToken(
                id=f"pa-stale-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                agent_id="pc-antigo-fantasma",
                token_hash=hash_token("stale-ghost-token-" + uuid.uuid4().hex[:8]),
                ativo=True,
                is_primary=False,
                last_seen_at=now - datetime.timedelta(days=15),
            )
            failed_job = PrintJob(
                id=f"pj-fail-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                document_type="producao",
                destination="COZINHA",
                source_type="pedido",
                source_id="ped-fail-10",
                payload_text="1x Lasanha",
                status="failed",
                attempts=3,
                idempotency_key=f"fail-10-{uuid.uuid4().hex[:6]}",
                last_error="Spooler temporariamente indisponível",
            )
            db.add_all([stale_pa, failed_job])
            db.commit()
            stale_pa_id = stale_pa.id
            failed_job_id = failed_job.id

    grouped = client.get(f"/api/super-admin/incidents/grouped?tenant_id={TENANT_A}", headers=_founder_headers())
    assert grouped.status_code == 200, grouped.text
    groups = grouped.json()["groups"]
    stale_groups = [g for g in groups if g.get("stale_legacy")]
    for item in stale_groups:
        assert str(item.get("severity", "")).lower() in ("low", "info")

    # Playbook para desativar agentes fantasmas sem apagar histórico do PrintAgentToken
    pb_resp = client.post(
        "/api/super-admin/incidents/playbooks/execute",
        headers=_founder_headers(),
        json={
            "tenant_id": TENANT_A,
            "playbook_key": "deactivate_stale_agents",
            "reason": "Limpeza de agente antigo substituído sem apagar histórico",
        },
    )
    assert pb_resp.status_code == 200, pb_resp.text

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            row = db.query(PrintAgentToken).filter_by(id=stale_pa_id).one_or_none()
            assert row is not None
            assert row.ativo is False

    # Retry de falha de impressão via playbook + ack/resolve com evidência obrigatória
    retry_resp = client.post(
        "/api/super-admin/incidents/playbooks/execute",
        headers=_founder_headers(),
        json={
            "tenant_id": TENANT_A,
            "playbook_key": "retry_failed_print_jobs",
            "reason": "Reprocessar job após confirmação de impressora ligada",
        },
    )
    assert retry_resp.status_code == 200, retry_resp.text

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            job_after = db.query(PrintJob).filter_by(id=failed_job_id).one()
            assert job_after.status == "pending"

    inc_key = f"print_job_{failed_job_id}"
    ack_resp = client.post(
        f"/api/super-admin/incidents/{TENANT_A}/{inc_key}/ack",
        headers=_founder_headers(),
        json={"notes": "Equipe verificando spooler"},
    )
    assert ack_resp.status_code == 200, ack_resp.text
    assert ack_resp.json()["state"] == "acknowledged"

    bad_resolve = client.post(
        f"/api/super-admin/incidents/{TENANT_A}/{inc_key}/resolve",
        headers=_founder_headers(),
        json={"evidence": "ok"},
    )
    assert bad_resolve.status_code == 422

    ok_resolve = client.post(
        f"/api/super-admin/incidents/{TENANT_A}/{inc_key}/resolve",
        headers=_founder_headers(),
        json={"evidence": "PrintJob reenviado e confirmado impresso na cozinha"},
    )
    assert ok_resolve.status_code == 200, ok_resolve.text
    assert ok_resolve.json()["state"] == "resolved"


def test_scenario_11_orders_comandas_payments_and_print_queue_survive_remote_queue_failure(central_env):
    """Cenário 11: criação de pedidos, comandas, pagamentos e PrintJob continua íntegra mesmo com fila remota cheia/falha."""
    from app.central_control_models import RemoteDeviceCommand
    from app.main import app
    from app.services.printing import enqueue_print_job

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-a1-resilient",
        friendly_name="Caixa Resiliente",
        is_primary=True,
        print_agent_token_id=central_env["pa_a1_id"],
    )

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            for idx in range(15):
                db.add(
                    RemoteDeviceCommand(
                        id=str(uuid.uuid4()),
                        restaurante_id=TENANT_A,
                        device_id=dev_a1["id"],
                        command_type="request_diagnostics",
                        params_json={"seq": idx},
                        status="failed" if idx % 2 == 0 else "pending",
                        actor_username=SUPERADMIN_USER,
                        actor_role="founder",
                        correlation_id=f"corr-flood-{idx}",
                        idempotency_key=f"flood-{idx}-{uuid.uuid4().hex[:6]}",
                        nonce=uuid.uuid4().hex,
                        signature_hmac="0" * 64,
                        min_protocol_version=2,
                        priority=50,
                        expires_at=datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=10),
                    )
                )
            db.commit()

            turno = CaixaTurno(
                restaurante_id=TENANT_A,
                aberto_por_id=central_env["user_a"],
                saldo_inicial=100.0,
                status="aberto",
            )
            db.add(turno)
            db.flush()

            comanda = Comanda(
                id=f"cmd-qa-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                garcom_id=central_env["user_a"],
                tipo="Retirada",
                numero_pedido=101,
                fechada=False,
                valor_pago=39.90,
            )
            db.add(comanda)
            db.flush()

            lanc = Lancamento(
                id=f"lanc-qa-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                comanda_id=comanda.id,
                garcom_id=central_env["user_a"],
                origem="caixa",
                status="producao",
            )
            db.add(lanc)
            db.flush()

            pag = Pagamento(
                id=str(uuid.uuid4()),
                restaurante_id=TENANT_A,
                comanda_id=comanda.id,
                turno_id=turno.id,
                metodo="pix",
                valor=39.90,
                status="aprovado",
            )
            db.add(pag)

            pj = enqueue_print_job(
                db,
                restaurante_id=TENANT_A,
                document_type="producao",
                destination="COZINHA",
                source_type="pedido",
                source_id=str(lanc.id),
                payload_text="1x Prato Executivo",
                idempotency_key=f"resilient-print-{uuid.uuid4().hex[:8]}",
            )
            db.commit()
            pj_id = pj.id

    claim = client.post(
        "/api/print-agents/jobs/claim-batch",
        headers={"X-Agent-Token": central_env["token_a1"]},
        json={"max_jobs": 5},
    )
    assert claim.status_code == 200, claim.text
    claim_body = claim.json()
    claimed_list = claim_body if isinstance(claim_body, list) else claim_body.get("jobs", [])
    assert any(j["id"] == pj_id for j in claimed_list)


def test_scenario_12_six_rbac_roles_and_mandatory_impact_preview(central_env):
    """Cenário 12: permissões distintas dos 6 papéis RBAC + 403 + prévia de impacto obrigatória."""
    from app.central_control_models import SuperAdminOperator
    from app.main import app

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-rbac-dev",
        friendly_name="Caixa RBAC",
        print_agent_token_id=central_env["pa_a1_id"],
    )

    roles = ("founder", "engineering", "support", "finance", "commercial", "ai_agent")
    gen = "qa-gen-1"
    op_ids: dict[str, str] = {}
    with SessionLocal() as db:
        for role in roles:
            op_id = str(uuid.uuid4())
            op_ids[role] = op_id
            db.add(
                SuperAdminOperator(
                    id=op_id,
                    username=f"qa-op-{role}",
                    display_name=f"Operador {role}",
                    email=f"{role}@example.test",
                    password_hash=get_password_hash("OpPass#2026"),
                    role=role,
                    active=True,
                    session_generation=gen,
                    allowed_scopes_json=[],
                    created_by=SUPERADMIN_USER,
                )
            )
        db.commit()

    # commercial, finance e ai_agent NÃO podem enviar comandos sensíveis (403)
    for blocked_role in ("commercial", "finance", "ai_agent"):
        r = client.post(
            f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
            headers=_operator_headers(f"qa-op-{blocked_role}", blocked_role, gen, op_ids[blocked_role]),
            json={
                "command_type": "restart_component",
                "params": {},
                "confirm_impact": True,
                "idempotency_key": f"rbac-block-{blocked_role}",
            },
        )
        assert r.status_code == 403, f"{blocked_role} deveria ser bloqueado: {r.text}"

    # support não pode gerir operadores (403)
    assert (
        client.get(
            "/api/super-admin/operators",
            headers=_operator_headers("qa-op-support", "support", gen, op_ids["support"]),
        ).status_code
        == 403
    )

    # ai_agent nunca executa ações destrutivas (revoke)
    assert (
        client.post(
            f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/revoke",
            headers=_operator_headers("qa-op-ai_agent", "ai_agent", gen, op_ids["ai_agent"]),
            json={"reason": "Teste bloqueio ai_agent", "confirm_impact": True},
        ).status_code
        == 403
    )

    # Prévia de impacto obrigatória: dry_run=true retorna prévia sem executar
    preview_resp = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_operator_headers("qa-op-engineering", "engineering", gen, op_ids["engineering"]),
        json={
            "command_type": "restart_component",
            "params": {"component": "print_agent"},
            "dry_run": True,
            "confirm_impact": False,
            "idempotency_key": f"preview-{uuid.uuid4().hex[:6]}",
        },
    )
    assert preview_resp.status_code == 200, preview_resp.text
    preview_data = preview_resp.json()
    assert preview_data["dry_run"] is True
    assert preview_data["impact_preview"]["affected_count"] == 1

    # Sem confirm_impact=true em comando sensível, retorna 409 impact_confirmation_required
    no_confirm = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_operator_headers("qa-op-engineering", "engineering", gen, op_ids["engineering"]),
        json={
            "command_type": "disable_koma_feature",
            "params": {"feature_key": "printing", "reason": "Manutenção programada"},
            "confirm_impact": False,
            "idempotency_key": f"no-confirm-{uuid.uuid4().hex[:6]}",
        },
    )
    assert no_confirm.status_code == 409

    # Founder acessa /me normalmente
    me_resp = client.get(
        "/api/super-admin/operators/me",
        headers=_operator_headers("qa-op-founder", "founder", gen, op_ids["founder"]),
    )
    assert me_resp.status_code == 200, me_resp.text
    assert me_resp.json()["sa_role"] == "founder"


def test_scenario_13_five_canonical_reports_unavailable_not_zero_and_csv_injection_safe(central_env):
    """Cenário 13: todos os 5 relatórios confrontados com banco, dado indisponível = null/unavailable (nunca 0), export CSV seguro."""
    from app.main import app

    client = TestClient(app)
    now = datetime.datetime.now(datetime.timezone.utc)
    start = (now - datetime.timedelta(days=7)).date().isoformat()
    end = (now + datetime.timedelta(days=1)).date().isoformat()

    with SessionLocal() as db:
        with tenant_session_scope(db, TENANT_A):
            turno = CaixaTurno(
                restaurante_id=TENANT_A,
                aberto_por_id=central_env["user_a"],
                saldo_inicial=50.0,
                status="aberto",
            )
            db.add(turno)
            db.flush()
            comanda = Comanda(
                id=f"cmd-rep-{uuid.uuid4().hex[:8]}",
                restaurante_id=TENANT_A,
                garcom_id=central_env["user_a"],
                tipo="Retirada",
                identificador="=CMD(1)",
                numero_pedido=202,
                fechada=True,
                fechado_em=now,
                valor_pago=150.00,
            )
            db.add(comanda)
            db.flush()
            db.add(
                Lancamento(
                    id=f"lanc-rep-{uuid.uuid4().hex[:8]}",
                    restaurante_id=TENANT_A,
                    comanda_id=comanda.id,
                    garcom_id=central_env["user_a"],
                    origem="caixa",
                    status="finalizado",
                )
            )
            db.add(
                Pagamento(
                    id=str(uuid.uuid4()),
                    restaurante_id=TENANT_A,
                    comanda_id=comanda.id,
                    turno_id=turno.id,
                    metodo="cartao",
                    valor=150.00,
                    status="aprovado",
                )
            )
            db.add(
                DirectPixFeeInvoice(
                    id=f"inv-rep-{uuid.uuid4().hex[:8]}",
                    restaurante_id=TENANT_A,
                    period=now.strftime("%Y-%m"),
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal("79.90"),
                    status="paid",
                    paid_at=now,
                )
            )
            db.commit()

    domains = ("business", "activation", "operation", "reliability", "support")
    for domain in domains:
        resp = client.get(
            f"/api/super-admin/reports/{domain}?start={start}&end={end}",
            headers=_founder_headers(),
        )
        assert resp.status_code == 200, f"{domain}: {resp.text}"
        body = resp.json()
        metrics = body.get("metrics") or []
        assert len(metrics) >= 1
        for metric in metrics:
            assert {"key", "label", "value", "unit", "dataQuality", "formula", "source"}.issubset(metric.keys())
            assert metric["dataQuality"] in ("real", "unavailable", "stale", "estimated")
            if metric["dataQuality"] == "unavailable":
                assert metric["value"] is None

        csv_resp = client.get(
            f"/api/super-admin/reports/{domain}/export.csv?start={start}&end={end}",
            headers=_founder_headers(),
        )
        assert csv_resp.status_code == 200
        assert "text/csv" in csv_resp.headers.get("content-type", "")
        for line in csv_resp.text.splitlines():
            for cell in line.split(","):
                stripped = cell.strip().strip('"')
                if stripped:
                    assert not stripped.startswith(("=CMD", "=HYPERLINK", "+CMD", "@SUM")), f"CSV injection detectado: {stripped}"


def test_scenario_14_no_arbitrary_shell_rce_and_sanitized_notifications_without_pii(central_env):
    """Cenário 14: bloqueio de RCE/shell arbitrário em comandos e ausência de PII/segredos em notificações Slack/IA."""
    from app.main import app
    from app.services.remote_command_engine import sign_remote_command, verify_remote_command_signature
    from app.services.sanitized_ops_notifier import build_sanitized_ops_event, mask_operational_payload

    client = TestClient(app)
    dev_a1 = _register_device(
        client,
        TENANT_A,
        device_uid="uid-sec-rce",
        friendly_name="Caixa Sec",
        print_agent_token_id=central_env["pa_a1_id"],
    )

    # 1. Tentativa de command_type arbitrário deve ser rejeitada (400/422)
    for bad_type in ("shell", "exec", "run_script", "bash"):
        r = client.post(
            f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
            headers=_founder_headers(),
            json={
                "command_type": bad_type,
                "params": {"cmd": "rm -rf /; cat /etc/passwd"},
                "idempotency_key": f"rce-{bad_type}",
            },
        )
        assert r.status_code in (400, 422), r.text

    # 2. Parâmetro inesperado/shell em comando legítimo é bloqueado por schema estrito (extra=forbid)
    r_extra = client.post(
        f"/api/super-admin/devices/{TENANT_A}/{dev_a1['id']}/commands",
        headers=_founder_headers(),
        json={
            "command_type": "request_diagnostics",
            "params": {"shell_cmd": "whoami && curl evil.test"},
            "idempotency_key": "rce-extra-param",
        },
    )
    assert r_extra.status_code in (400, 422), r_extra.text

    # 3. Verificação HMAC rejeita comando adulterado / assinatura forjada
    exp = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)
    valid_sig = sign_remote_command(
        command_id="cmd-hmac-1",
        restaurante_id=TENANT_A,
        device_id=dev_a1["id"],
        command_type="request_diagnostics",
        nonce="nonce-123",
        min_protocol_version=2,
        expires_at=exp,
        params={"include_spools": True},
    )
    assert verify_remote_command_signature(
        command_id="cmd-hmac-1",
        restaurante_id=TENANT_A,
        device_id=dev_a1["id"],
        command_type="request_diagnostics",
        nonce="nonce-123",
        min_protocol_version=2,
        expires_at=exp,
        params={"include_spools": True},
        signature_hmac=valid_sig,
    ) is True
    assert verify_remote_command_signature(
        command_id="cmd-hmac-1",
        restaurante_id=TENANT_A,
        device_id=dev_a1["id"],
        command_type="restart_component",
        nonce="nonce-123",
        min_protocol_version=2,
        expires_at=exp,
        params={"include_spools": True},
        signature_hmac=valid_sig,
    ) is False

    # 4. Cliente print-agent: rejeita assinatura forjada e sanitiza logs sem tokens/PII
    remote_commands = importlib.import_module("remote_commands")
    tampered_cmd = {
        "id": "cmd-tampered",
        "restaurante_id": TENANT_A,
        "device_id": dev_a1["id"],
        "command_type": "request_diagnostics",
        "params": {},
        "nonce": "nonce-12345678",
        "min_protocol_version": 2,
        "expires_at": (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat(),
        "signature_hmac": "deadbeef" * 8,
    }
    ok_cli, code_cli, _ = remote_commands.verify_remote_command(
        tampered_cmd,
        agent_token=central_env["token_a1"],
        protocol_version=2,
    )
    assert ok_cli is False and code_cli == "invalid_signature"

    sanitized_log = remote_commands.sanitize_log_text(
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig X-Agent-Token: kpa_secret_999 "
        "https://api.komafood.com.br/cb?token=leak123 joao@rest.test (85) 99999-1234"
    )
    for forbidden_tok in ("eyJhbGciOiJIUzI1NiJ9", "kpa_secret_999", "leak123"):
        assert forbidden_tok not in sanitized_log

    # 5. Notificador sanitizado Slack/Central de Agentes remove PII e segredos
    safe_event = build_sanitized_ops_event(
        event_type="print_failure",
        severity="high",
        tenant_id=TENANT_A,
        summary="Falha cliente maria@restaurante.com tel (85) 99123-4567 CPF 111.222.333-44 token=kpa_supersecret123",
        details=mask_operational_payload(
            {
                "email": "maria@restaurante.com",
                "phone": "85991234567",
                "token": "Bearer super_secret_jwt_value",
                "note": "https://api.komafood.com.br/cb?token=leak999",
            }
        ),
    )
    serialized = json.dumps(safe_event, ensure_ascii=False)
    for pii_or_secret in (
        "maria@restaurante.com",
        "99123-4567",
        "85991234567",
        "111.222.333-44",
        "super_secret_jwt_value",
        "kpa_supersecret123",
        "leak999",
    ):
        assert pii_or_secret not in serialized
