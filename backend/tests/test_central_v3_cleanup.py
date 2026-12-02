"""Regressões focais da limpeza de dados e UX da KÔMA Central (v3)."""
from __future__ import annotations

import datetime
import secrets
import uuid

import pytest
from fastapi.testclient import TestClient

from app.central_control_models import ManagedDevice
from app.database import Base, SessionLocal, engine
from app.models import IntegrationOutbox, RestaurantPaymentAccount, Restaurante
from app.main import app
from app.security import create_access_token
from app.services.super_admin_reports import build_overview_action_queue

client = TestClient(app)


@pytest.fixture(autouse=True)
def _ensure_tables_and_env(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", secrets.token_urlsafe(48))
    monkeypatch.setenv("SUPERADMIN_USERNAME", "founder-v3@example.test")
    Base.metadata.create_all(bind=engine)


def _founder_headers() -> dict[str, str]:
    token = create_access_token(
        subject="founder-v3@example.test",
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def test_super_admin_tenants_detects_pagbank_connection():
    slug = f"pagbank-v3-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        rest = Restaurante(nome="Quentinha PagBank QA", slug=slug, plano="pro", saas_status="active")
        db.add(rest)
        db.commit()
        db.refresh(rest)
        rid = int(rest.id)

        acc = RestaurantPaymentAccount(
            restaurante_id=rid,
            provider="pagbank",
            provider_environment="production",
            status="active",
            provider_user_id=f"pb-{uuid.uuid4().hex[:8]}",
            _access_token="encrypted-placeholder",
            _webhook_secret="secret-placeholder",
        )
        db.add(acc)
        db.commit()

    res = client.get("/api/super-admin/restaurantes", headers=_founder_headers())
    assert res.status_code == 200, res.text
    rows = [r for r in res.json() if str(r.get("id")) == str(rid)]
    assert len(rows) == 1
    assert rows[0]["onlinePaymentStatus"] == "connected"
    assert rows[0]["onlinePaymentProvider"] == "pagbank"


def test_overview_action_queue_filters_outbox_dead_letter_noise_and_old_incidents():
    slug = f"queue-v3-{uuid.uuid4().hex[:6]}"
    now = datetime.datetime.now(datetime.timezone.utc)
    with SessionLocal() as db:
        rest = Restaurante(nome="Restaurante Fila Limpa", slug=slug, plano="pro", saas_status="active")
        db.add(rest)
        db.commit()
        db.refresh(rest)
        rid = int(rest.id)

        # Noise 1: customer_status dead_letter with 0 attempts
        db.add(
            IntegrationOutbox(
                restaurante_id=rid,
                event_id=f"evt-{uuid.uuid4().hex[:10]}",
                event_name="koma.whatsapp.customer_status",
                aggregate_type="customer_whatsapp",
                aggregate_id=f"agg-{uuid.uuid4().hex[:8]}",
                payload={"order_id": 1},
                status="dead_letter",
                attempts=0,
                max_attempts=5,
                last_error="Aviso expirado, revogado ou não liberado",
                created_at=now,
            )
        )
        # Noise 2: old failed event (> 7 days)
        db.add(
            IntegrationOutbox(
                restaurante_id=rid,
                event_id=f"evt-{uuid.uuid4().hex[:10]}",
                event_name="koma.order.created",
                aggregate_type="order",
                aggregate_id=f"agg-{uuid.uuid4().hex[:8]}",
                payload={"order_id": 2},
                status="failed",
                attempts=5,
                max_attempts=5,
                last_error="Timeout antigo",
                created_at=now - datetime.timedelta(days=10),
            )
        )
        db.commit()

        queue = build_overview_action_queue(db)
        tenant_items = [item for item in queue["items"] if str(item.get("tenantId")) == str(rid)]
        assert not any("dead_letter" in item["title"].lower() for item in tenant_items)
        assert not any("koma.whatsapp.customer_status" in item["title"].lower() for item in tenant_items)
        assert not any("timeout antigo" in item["detail"].lower() for item in tenant_items)


def test_devices_inventory_active_only_filters_revoked_and_inactive_tenants():
    slug_active = f"dev-act-{uuid.uuid4().hex[:6]}"
    slug_susp = f"dev-susp-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        r_active = Restaurante(nome="Loja Ativa Dev", slug=slug_active, plano="pro", saas_status="active")
        r_susp = Restaurante(nome="Loja Suspensa Dev", slug=slug_susp, plano="pro", saas_status="suspended")
        db.add_all([r_active, r_susp])
        db.commit()
        db.refresh(r_active)
        db.refresh(r_susp)

        d_keep = ManagedDevice(
            id=str(uuid.uuid4()),
            restaurante_id=int(r_active.id),
            device_uid=f"win-keep-{uuid.uuid4().hex[:6]}",
            friendly_name="Caixa Ativo",
            device_type="print_agent_pc",
            os_family="windows",
            app_name="koma-agent",
            link_state="active",
            observed_state="working",
        )
        d_revoked = ManagedDevice(
            id=str(uuid.uuid4()),
            restaurante_id=int(r_active.id),
            device_uid=f"win-rev-{uuid.uuid4().hex[:6]}",
            friendly_name="Caixa Revogado",
            device_type="print_agent_pc",
            os_family="windows",
            app_name="koma-agent",
            link_state="revoked",
            observed_state="offline",
        )
        d_susp = ManagedDevice(
            id=str(uuid.uuid4()),
            restaurante_id=int(r_susp.id),
            device_uid=f"win-susp-{uuid.uuid4().hex[:6]}",
            friendly_name="Caixa Loja Suspensa",
            device_type="print_agent_pc",
            os_family="windows",
            app_name="koma-agent",
            link_state="active",
            observed_state="offline",
        )
        db.add_all([d_keep, d_revoked, d_susp])
        db.commit()
        uid_keep = d_keep.device_uid
        uid_revoked = d_revoked.device_uid
        uid_susp = d_susp.device_uid

    res = client.get("/api/super-admin/devices?active_only=true", headers=_founder_headers())
    assert res.status_code == 200, res.text
    uids = {item["device_uid"] for item in res.json()["items"]}
    assert uid_keep in uids
    assert uid_revoked not in uids
    assert uid_susp not in uids


def test_account_type_classification_and_queue_filtering():
    slug_real = f"real-v3-{uuid.uuid4().hex[:6]}"
    slug_test = f"test-v3-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        r_real = Restaurante(
            nome="Cliente Real Sem Operacao",
            slug=slug_real,
            plano="pocket",
            saas_status="active",
            account_type="real",
        )
        r_test = Restaurante(
            nome="Conta Teste Fila",
            slug=slug_test,
            plano="pro",
            saas_status="active",
            account_type="test",
        )
        db.add_all([r_real, r_test])
        db.commit()
        db.refresh(r_real)
        db.refresh(r_test)
        rid_real = int(r_real.id)
        rid_test = int(r_test.id)

        d_test = ManagedDevice(
            id=str(uuid.uuid4()),
            restaurante_id=rid_test,
            device_uid=f"dev-test-{uuid.uuid4().hex[:6]}",
            friendly_name="Impressora Teste",
            device_type="print_agent_pc",
            os_family="windows",
            app_name="koma-agent",
            link_state="active",
            observed_state="offline",
            is_primary=True,
        )
        db.add(d_test)
        db.commit()

        q_default = build_overview_action_queue(db, include_test=False)
        q_with_test = build_overview_action_queue(db, include_test=True)
        assert not any(str(item.get("tenantId")) == str(rid_test) for item in q_default["items"])
        assert any(str(item.get("tenantId")) == str(rid_test) for item in q_with_test["items"])

    res = client.get("/api/super-admin/restaurantes", headers=_founder_headers())
    assert res.status_code == 200, res.text
    by_id = {str(r["id"]): r for r in res.json()}
    assert by_id[str(rid_real)]["accountType"] == "real"
    assert by_id[str(rid_real)]["operationalStage"] == "not_started"
    assert by_id[str(rid_test)]["accountType"] == "test"

    patch_res = client.patch(
        f"/api/super-admin/restaurantes/{rid_test}/account-type",
        json={"account_type": "internal_demo", "reason": "Classificação de validação"},
        headers=_founder_headers(),
    )
    assert patch_res.status_code == 200, patch_res.text
    assert patch_res.json()["accountType"] == "internal_demo"
