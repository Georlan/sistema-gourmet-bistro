from datetime import datetime, timedelta, timezone
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func

from app.database import SessionLocal, TenantScopeError
from app.main import app
from app.models import (
    Comanda, ExternalOrderReference, IfoodInboxEvent, Lancamento, MarketplaceMerchantBinding,
    MarketplacePaymentMapping, Restaurante, Usuario,
)
from app.security import create_access_token
from test_marketplace_inbox_consumer import pg17_envs  # noqa: F401

PATH = "/api/integracoes/canais/ifood/operacao"
NOW = datetime(2027, 1, 1, 20, tzinfo=timezone.utc)

def seed(sessions, *, environment="test", active=True, authorized=True):
    suffix = uuid.uuid4().hex
    rid = 100_000 + int(suffix[:6], 16)
    mid = str(uuid.uuid4())
    with sessions() as db:
        db.add(Restaurante(id=rid, nome="Operação sintética", plano="premium"))
        db.flush()
        admin = Usuario(restaurante_id=rid, nome="Admin", email=f"{suffix}@local.test",
                        senha_hash="x", role="admin", cargo="admin", status="ativo")
        waiter = Usuario(restaurante_id=rid, nome="Garçom", email=f"g-{suffix}@local.test",
                         senha_hash="x", role="garcom", cargo="garcom", status="ativo")
        db.add_all([admin, waiter])
        db.flush()
        db.add(MarketplaceMerchantBinding(restaurante_id=rid, provider="ifood", merchant_id=mid,
            active=active, environment=environment, authorization_status="authorized" if authorized else "pending",
            authorized_modules={"order": authorized, "events": authorized}))
        aid, wid = str(admin.id), str(waiter.id)
        db.commit()
    return rid, mid, aid, wid


def add_event(db, rid, mid, status, age, attempts=0, ack=False):
    ts = NOW - timedelta(hours=age)
    db.add(IfoodInboxEvent(restaurante_id=rid, merchant_id=mid, event_id=str(uuid.uuid4()),
        order_id="private-order-id", code="PLC", full_code="PLACED", occurred_at=ts, received_at=ts,
        acknowledged_at=ts + timedelta(seconds=3) if ack else None, processing_status=status,
        attempts=attempts, last_error="private raw message",
        completed_at=ts + timedelta(seconds=4) if status == "completed" else None))


def add_reference(db, rid, mid, aid, *, legacy=False):
    order_id = str(uuid.uuid4())
    launch_id = str(uuid.uuid4())
    created = NOW - timedelta(hours=5 if legacy else 1)
    db.add(Comanda(id=order_id, restaurante_id=rid, garcom_id=aid, numero_pedido=2 if legacy else 1,
                   criado_em=created, onboarding_test=True))
    db.flush()
    if not legacy:
        db.add(Lancamento(id=launch_id, restaurante_id=rid, comanda_id=order_id, garcom_id=aid,
                          timestamp=created, status="aceito", origem="caixa"))
        db.flush()
    db.add(ExternalOrderReference(restaurante_id=rid, provider="ifood", merchant_id=mid,
        external_order_id="legacy-private-reference" if legacy else "private-reference",
        internal_order_id=order_id if legacy else launch_id,
        raw_payload={"pii": "should-not-be-returned"}, created_at=NOW - timedelta(minutes=60 if legacy else 30)))


def prepare(sessions):
    a = seed(sessions)
    b = seed(sessions, environment="production")
    rid, mid, aid, _ = a
    with sessions(restaurante_id=rid) as db:
        for status, age, attempts, ack in [
            ("pending", 48, 0, False), ("pending", 2, 2, True),
            ("processing", 3, 1, True), ("needs_review", 4, 1, True),
            ("dead_letter", 5, 3, True), ("completed", 1, 1, True),
        ]:
            add_event(db, rid, mid, status, age, attempts, ack)
        add_event(db, rid, str(uuid.uuid4()), "dead_letter", 0)
        add_reference(db, rid, mid, aid)
        add_reference(db, rid, mid, aid, legacy=True)
        # A newer reference without a corresponding order must not prove a comanda.
        db.add(ExternalOrderReference(restaurante_id=rid, provider="ifood", merchant_id=mid,
            external_order_id="orphan-private-reference", internal_order_id=str(uuid.uuid4()),
            created_at=NOW - timedelta(minutes=20)))
        db.commit()
    foreign_comanda = str(uuid.uuid4())
    foreign_launch = str(uuid.uuid4())
    with sessions(restaurante_id=b[0]) as db:
        add_event(db, b[0], b[1], "dead_letter", 0)
        db.add(Comanda(id=foreign_comanda, restaurante_id=b[0], garcom_id=b[2],
                       numero_pedido=1, criado_em=NOW, onboarding_test=True))
        db.flush()
        db.add(Lancamento(id=foreign_launch, restaurante_id=b[0], comanda_id=foreign_comanda,
                          garcom_id=b[2], timestamp=NOW, status="aceito", origem="caixa"))
        db.commit()
    with sessions(restaurante_id=rid) as db:
        for other_id in (foreign_launch, foreign_comanda):
            db.add(ExternalOrderReference(restaurante_id=rid, provider="ifood", merchant_id=mid,
                external_order_id=str(uuid.uuid4()), internal_order_id=other_id,
                created_at=NOW-timedelta(minutes=25)))
        db.commit()
    return a, b


def assert_snapshot(result):
    assert result["authorization_state"] == "authorized"
    assert result["binding_environment"] == "test"
    assert result["worker_status"] == "not_proven"
    assert result["evidence_environment"] == "unverified"
    assert result["queue"]["pending_count"] == 2
    assert result["queue"]["retry_pending_count"] == 1
    assert result["queue"]["processing_count"] == 1
    assert result["queue"]["needs_review_count"] == 1
    assert result["queue"]["dead_letter_count"] == 1
    assert result["queue"]["oldest_pending_age_seconds"] == 48 * 3600
    assert result["window_metrics"]["sampled_count"] == 5
    assert result["last_received_at"] == (NOW - timedelta(hours=1)).isoformat()
    assert result["last_acknowledged_at"] == (NOW - timedelta(hours=1) + timedelta(seconds=3)).isoformat()
    assert result["last_reference_at"] == (NOW - timedelta(minutes=20)).isoformat()
    assert result["last_linked_order_at"] == (NOW - timedelta(hours=1)).isoformat()
    assert "private" not in str(result) and "should-not-be-returned" not in str(result)


def test_snapshot_exact_merchant_all_backlog_and_no_heartbeat():
    from app.services.ifood_operational_snapshot import operational_snapshot
    a, b = prepare(SessionLocal)
    with SessionLocal(restaurante_id=a[0]) as db:
        assert_snapshot(operational_snapshot(db, restaurant_id=a[0], now=NOW))
        with pytest.raises(TenantScopeError, match="tenant"):
            operational_snapshot(db, restaurant_id=b[0], now=NOW)
    with SessionLocal(restaurante_id=b[0]) as db:
        result = operational_snapshot(db, restaurant_id=b[0], now=NOW)
        assert result["binding_environment"] == "production"
        assert result["evidence_environment"] == "unverified"
        assert result["queue"]["dead_letter_count"] == 1
        assert result["last_linked_order_at"] is None


def test_operational_route_requires_permission_and_never_writes():
    client = TestClient(app)
    a, b = prepare(SessionLocal)
    def headers(user, rid, role="admin"):
        return {"Authorization": f"Bearer {create_access_token(user, rid, role=role)}"}
    assert client.get(PATH).status_code in (401, 403)
    assert client.get(PATH, headers=headers(a[3], a[0], "garcom")).status_code == 403
    with SessionLocal(restaurante_id=a[0]) as db:
        before = db.query(func.count(MarketplacePaymentMapping.id)).scalar()
    response = client.get(PATH, headers=headers(a[2], a[0]))
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    assert response.json()["queue"]["pending_count"] == 2
    assert client.get(PATH, headers=headers(b[2], b[0])).json()["queue"]["pending_count"] == 0
    with SessionLocal(restaurante_id=a[0]) as db:
        assert db.query(func.count(MarketplacePaymentMapping.id)).scalar() == before


def test_ambiguity_pending_and_inactive_have_no_evidence():
    from app.services.ifood_operational_snapshot import operational_snapshot
    a = seed(SessionLocal, active=False, authorized=False)
    with SessionLocal(restaurante_id=a[0]) as db:
        add_event(db, a[0], a[1], "completed", 1, ack=True)
        db.commit()
        result = operational_snapshot(db, restaurant_id=a[0], now=NOW)
        assert result["authorization_state"] == "pending"
        assert result["queue"] is None
        assert result["last_received_at"] is None
        db.add(MarketplaceMerchantBinding(restaurante_id=a[0], provider="ifood", merchant_id=str(uuid.uuid4()),
            active=True, environment="production", authorization_status="authorized",
            authorized_modules={"events": True, "order": True}))
        db.commit()
        result = operational_snapshot(db, restaurant_id=a[0], now=NOW)
        assert result["authorization_state"] == "ambiguous"
        assert result["queue"] is None


def test_pg17_observability_exact_merchant_and_tenant(pg17_envs):
    from app.services.ifood_operational_snapshot import operational_snapshot
    a, b = prepare(pg17_envs["owner_sessions"])
    with pg17_envs["runtime_sessions"](restaurante_id=a[0]) as db:
        assert_snapshot(operational_snapshot(db, restaurant_id=a[0], now=NOW))
        with pytest.raises(TenantScopeError, match="tenant"):
            operational_snapshot(db, restaurant_id=b[0], now=NOW)

def test_sample_limit_does_not_hide_old_pending_or_other_merchant():
    from app.services.marketplace_inbox_consumer import summarize_inbox_metrics
    a, _ = prepare(SessionLocal)
    with SessionLocal(restaurante_id=a[0]) as db:
        first = summarize_inbox_metrics(db, restaurant_id=a[0], merchant_id=a[1], limit=2, now=NOW)
        assert first["sampled_count"] == 2
        assert first["sample_truncated"] is True
        assert first["dead_letter_count"] == 0
        all_rows = summarize_inbox_metrics(db, restaurant_id=a[0], merchant_id=a[1], now=NOW)
        assert all_rows["sample_truncated"] is False
        assert all_rows["dead_letter_count"] == 1


def test_snapshot_fails_closed_when_binding_changes_during_read(monkeypatch):
    from app.services import ifood_operational_snapshot as module
    a = seed(SessionLocal)
    original = module.summarize_inbox_metrics

    def simulate_revocation(db, **kwargs):
        result = original(db, **kwargs)
        binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=a[0]).one()
        binding.active = False
        binding.authorization_status = "not_connected"
        db.flush()
        return result

    monkeypatch.setattr(module, "summarize_inbox_metrics", simulate_revocation)
    with SessionLocal(restaurante_id=a[0]) as db:
        result = module.operational_snapshot(db, restaurant_id=a[0], now=NOW)
        assert result["authorization_state"] == "changed"
        assert result["queue"] is None
        db.rollback()


def test_authorized_inactive_and_without_any_movement_are_distinct():
    from app.services.ifood_operational_snapshot import operational_snapshot
    a = seed(SessionLocal, active=False)
    with SessionLocal(restaurante_id=a[0]) as db:
        snapshot = operational_snapshot(db, restaurant_id=a[0], now=NOW)
        assert snapshot["authorization_state"] == "authorized_inactive"
        assert snapshot["queue"] is None
        assert snapshot["worker_status"] == "not_proven"
        binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=a[0]).one()
        binding.active = True
        db.commit()
        snapshot = operational_snapshot(db, restaurant_id=a[0], now=NOW)
        assert snapshot["authorization_state"] == "authorized"
        assert snapshot["queue"]["pending_count"] == 0
        assert snapshot["last_received_at"] is None
        assert snapshot["worker_status"] == "not_proven"
