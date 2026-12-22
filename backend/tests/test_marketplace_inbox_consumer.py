"""Testes de consumo durável, concorrência, recuperação e custo da inbox de marketplaces (B7).

Executa contra SQLite e PostgreSQL 17 (incluindo role restrita ``koma_app`` com RLS).
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import os
from threading import Barrier
from typing import Any
import uuid

import pytest
from sqlalchemy import create_engine, event as sa_event, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.adapters.orders.ifood_api import IfoodAPIError
from app.adapters.orders.ifood_event_payload import IfoodOrderEvent
from app.application.orders.commands import CreateOrderCommand, CustomerInput, OrderItemInput
from app.application.orders.marketplace_ingress import (
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from app.application.orders.service import OrderApplicationService
from app.database import Base, SessionLocal, TenantScopeError, TenantSession
from app.domain.orders.types import FulfillmentType, OrderChannel
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ExternalOrderReference,
    IfoodInboxEvent,
    IntegrationOutbox,
    Lancamento,
    MarketplaceMerchantBinding,
    Produto,
    Restaurante,
    Usuario,
)
from app.services.ifood_inbox import store_ifood_events
from app.services.marketplace_inbox_consumer import (
    ClaimedInboxEvent,
    MarketplaceTransientError,
    claim_due_events,
    consume_tenant_inbox,
    discover_due_tenants,
    process_claimed_event,
    reprocess_inbox_event,
    run_inbox_cycle,
)


def _new_rid() -> int:
    return 1_000_000_000 + uuid.uuid4().int % 1_000_000_000


def _seed_tenant(session_factory, *, rid: int, merchant_id: str, active_binding: bool = True) -> dict[str, Any]:
    suffix = uuid.uuid4().hex[:8]
    with session_factory(restaurante_id=rid) as db:
        rest = Restaurante(id=rid, nome=f"Inbox Tenant {suffix}", plano="premium", account_type="test")
        db.add(rest)
        db.flush()

        user = Usuario(
            restaurante_id=rid,
            nome="Operador Caixa",
            email=f"inbox-{suffix}@koma.local",
            senha_hash="x",
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.flush()

        turno = CaixaTurno(
            restaurante_id=rid,
            aberto_por_id=user.id,
            status="aberto",
            saldo_inicial=100.0,
        )
        cat = Categoria(id=f"cat-{suffix}", restaurante_id=rid, nome="Lanches")
        db.add_all([turno, cat])
        db.flush()

        prod = Produto(
            id=f"prod-{suffix}",
            restaurante_id=rid,
            categoria_id=cat.id,
            nome="Burger Inbox",
            preco=30.00,
            ativo=True,
        )
        binding = MarketplaceMerchantBinding(
            id=f"bind-{suffix}",
            restaurante_id=rid,
            provider="ifood",
            merchant_id=merchant_id,
            active=active_binding,
            auto_accept=False,
        )
        db.add_all([prod, binding])
        db.commit()
        return {"rid": rid, "prod_id": prod.id, "merchant_id": merchant_id, "binding_id": binding.id}


def _make_event(
    *,
    merchant_id: str,
    order_id: str | None = None,
    event_id: str | None = None,
    code: str = "PLC",
    full_code: str = "PLACED",
    occurred_at: datetime | None = None,
) -> IfoodOrderEvent:
    return IfoodOrderEvent(
        merchant_id=merchant_id,
        event_id=event_id or f"evt_{uuid.uuid4().hex}",
        order_id=order_id or str(uuid.uuid4()),
        code=code,
        full_code=full_code,
        created_at=occurred_at or datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc),
        category=None,
        sales_channel=None,
    )


def _make_intake(
    *,
    merchant_id: str,
    external_order_id: str,
    product_id: str | None,
    unit_price: Decimal = Decimal("32.50"),
    customer_total: Decimal = Decimal("32.50"),
) -> MarketplaceOrderIntake:
    return MarketplaceOrderIntake(
        provider="ifood",
        merchant_id=merchant_id,
        external_order_id=external_order_id,
        external_display_id="4012",
        customer=CustomerInput(name="Cliente Inbox", phone="11988887777"),
        logistics=MarketplaceOrderLogistics(
            fulfillment=FulfillmentType.PICKUP,
            delivered_by="pickup",
        ),
        items=(
            MarketplaceOrderItem(
                external_item_id="ext-burger-1",
                product_id=product_id,
                quantity=Decimal("1"),
                unit_price=unit_price,
            ),
        ),
        payment=MarketplaceOrderPayment(
            status="prepaid",
            method="ifood_online",
            customer_total=customer_total,
            merchant_payout_expected=Decimal("28.00"),
        ),
    )


def _count_queries(engine):
    queries: list[str] = []

    def _before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    sa_event.listen(engine, "before_cursor_execute", _before_cursor_execute)
    return queries, lambda: sa_event.remove(engine, "before_cursor_execute", _before_cursor_execute)


@pytest.fixture
def pg17_envs():
    pg_url = os.getenv("KOMA_IFOOD_PG_TEST_URL", "postgresql+psycopg2://koma:koma@127.0.0.1:55432/koma_test")
    url = make_url(pg_url)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost"}
    assert "test" in (url.database or "").lower()

    owner_engine = create_engine(url)
    runtime_url = os.getenv("KOMA_IFOOD_PG_RUNTIME_TEST_URL")
    if runtime_url:
        scoped_url = make_url(runtime_url)
        assert (scoped_url.host, scoped_url.port, scoped_url.database) == (url.host, url.port, url.database)
        runtime_engine = create_engine(scoped_url)
    else:
        runtime_engine = create_engine(url, connect_args={"options": "-c role=koma_app"})
    try:
        with runtime_engine.connect() as conn:
            role = conn.execute(
                text(
                    """
                    SELECT rolsuper, rolbypassrls, pg_has_role(current_user, 'koma_app', 'member')
                    FROM pg_roles WHERE rolname = current_user
                    """
                )
            ).one()
            assert role == (False, False, True)
            assert int(conn.scalar(text("SHOW server_version_num"))) // 10000 == 17
    except OperationalError as exc:
        owner_engine.dispose()
        runtime_engine.dispose()
        pytest.skip(f"PostgreSQL 17 de teste indisponível: {exc}")

    try:
        yield {
            "owner_engine": owner_engine,
            "runtime_engine": runtime_engine,
            "owner_sessions": sessionmaker(bind=owner_engine, class_=TenantSession),
            "runtime_sessions": sessionmaker(bind=runtime_engine, class_=TenantSession),
        }
    finally:
        owner_engine.dispose()
        runtime_engine.dispose()


# ── Testes SQLite ─────────────────────────────────────────────────────────────


@pytest.fixture
def isolated_sqlite_sessions(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'marketplace-inbox.db'}")
    try:
        Base.metadata.create_all(engine)
        yield sessionmaker(bind=engine, class_=TenantSession)
    finally:
        engine.dispose()


def test_sqlite_zero_work_budget_avoids_fetcher_and_uses_single_query(isolated_sqlite_sessions):
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    _seed_tenant(isolated_sqlite_sessions, rid=rid, merchant_id=merchant_id)
    now = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)

    # Sem eventos ou apenas eventos futuros/concluídos/em review/lease ativo
    with isolated_sqlite_sessions(restaurante_id=rid) as db:
        future_evt = _make_event(merchant_id=merchant_id)
        done_evt = _make_event(merchant_id=merchant_id)
        review_evt = _make_event(merchant_id=merchant_id)
        active_lease_evt = _make_event(merchant_id=merchant_id)
        store_ifood_events(db, restaurant_id=rid, events=[future_evt, done_evt, review_evt, active_lease_evt])
        db.flush()

        db.get(IfoodInboxEvent, (rid, merchant_id, future_evt.event_id)).next_attempt_at = now + timedelta(seconds=30)
        db.get(IfoodInboxEvent, (rid, merchant_id, done_evt.event_id)).processing_status = "completed"
        db.get(IfoodInboxEvent, (rid, merchant_id, review_evt.event_id)).processing_status = "needs_review"
        lease_row = db.get(IfoodInboxEvent, (rid, merchant_id, active_lease_evt.event_id))
        lease_row.processing_status = "processing"
        lease_row.locked_by = "worker-alive"
        lease_row.locked_at = now - timedelta(seconds=10)
        db.commit()

    fetcher_calls: list[tuple[str, str, str]] = []

    def _fetcher(provider: str, mid: str, oid: str):
        fetcher_calls.append((provider, mid, oid))
        return None

    with isolated_sqlite_sessions(restaurante_id=rid) as db:
        queries, detach = _count_queries(db.get_bind())
        try:
            due = discover_due_tenants(db, now=now, lease_seconds=60)
        finally:
            detach()
        assert due == []
        assert len(queries) == 1

    cycle_res = run_inbox_cycle(isolated_sqlite_sessions, worker_id="worker-0", details_fetcher=_fetcher, now=now)
    assert cycle_res == {}
    assert len(fetcher_calls) == 0


def test_sqlite_end_to_end_fetch_outside_tx_and_single_atomic_commit():
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    order_id = str(uuid.uuid4())
    evt = _make_event(merchant_id=merchant_id, order_id=order_id)
    now = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)

    with SessionLocal(restaurante_id=rid) as db:
        assert store_ifood_events(db, restaurant_id=rid, events=[evt]) == 1
        db.commit()

    tx_state_during_fetch: list[bool] = []

    with SessionLocal(restaurante_id=rid) as db:
        def _fetcher(provider: str, mid: str, oid: str):
            tx_state_during_fetch.append(db.in_transaction())
            return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

        results = consume_tenant_inbox(
            db,
            restaurant_id=rid,
            worker_id="worker-1",
            details_fetcher=_fetcher,
            now=now,
        )

    assert tx_state_during_fetch == [False]
    assert len(results) == 1
    assert results[0].status == "completed"
    assert results[0].created is True

    with SessionLocal(restaurante_id=rid) as db:
        inbox = db.get(IfoodInboxEvent, (rid, merchant_id, evt.event_id))
        assert inbox.processing_status == "completed"
        assert inbox.attempts == 1
        assert inbox.locked_by is None
        assert inbox.locked_at is None
        assert inbox.completed_at is not None

        refs = db.scalars(
            select(ExternalOrderReference).where(
                ExternalOrderReference.restaurante_id == rid,
                ExternalOrderReference.external_order_id == order_id,
            )
        ).all()
        assert len(refs) == 1
        lancamento = db.get(Lancamento, refs[0].internal_order_id)
        assert lancamento is not None
        comanda = db.get(Comanda, lancamento.comanda_id)
        assert comanda is not None
        assert comanda.delivery_status == "pendente"
        outbox = db.scalars(
            select(IntegrationOutbox).where(IntegrationOutbox.restaurante_id == rid)
        ).all()
        assert len(outbox) >= 1


def test_sqlite_duplicate_replay_and_failure_before_after_commit_lease_recovery():
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    order_id = str(uuid.uuid4())
    evt1 = _make_event(merchant_id=merchant_id, order_id=order_id, occurred_at=datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc))
    evt2 = _make_event(merchant_id=merchant_id, order_id=order_id, occurred_at=datetime(2026, 12, 5, 12, 1, tzinfo=timezone.utc))
    t0 = datetime(2026, 12, 5, 12, 5, tzinfo=timezone.utc)

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[evt1, evt2])
        db.commit()

    # Worker-1 reserva evt1 e simula queda antes do commit final
    with SessionLocal(restaurante_id=rid) as db:
        claimed = claim_due_events(db, restaurant_id=rid, worker_id="worker-1", batch_size=1, lease_seconds=60, now=t0)
        assert len(claimed) == 1
        assert claimed[0].event_id == evt1.event_id
        assert claimed[0].attempts == 1

    # Antes de expirar o lease, evt1 não pode ser re-reservado
    with SessionLocal(restaurante_id=rid) as db:
        claimed_2 = claim_due_events(
            db, restaurant_id=rid, worker_id="worker-2", batch_size=1, lease_seconds=60, now=t0 + timedelta(seconds=30)
        )
        assert len(claimed_2) == 1
        assert claimed_2[0].event_id == evt2.event_id

    # Após expirar o lease, worker-2 recupera evt1 e processa; evt2 já completou e deduplica
    t_expired = t0 + timedelta(seconds=61)

    def _fetcher(provider: str, mid: str, oid: str):
        return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

    with SessionLocal(restaurante_id=rid) as db:
        res2 = process_claimed_event(db, claimed_2[0], details_fetcher=_fetcher, now=t0 + timedelta(seconds=31))
        assert res2.status == "completed"
        assert res2.created is True

        reclaimed = claim_due_events(db, restaurant_id=rid, worker_id="worker-2", batch_size=5, lease_seconds=60, now=t_expired)
        assert [c.event_id for c in reclaimed] == [evt1.event_id]
        assert reclaimed[0].attempts == 2

        res1 = process_claimed_event(db, reclaimed[0], details_fetcher=_fetcher, now=t_expired)
        assert res1.status == "completed"
        assert res1.created is False
        assert res1.deduplicated is True

        # Fencing: se worker-1 acordar atrasado com o claim antigo, não sobrescreve
        stale_res = process_claimed_event(db, claimed[0], details_fetcher=_fetcher, now=t_expired + timedelta(seconds=1))
        assert stale_res.status == "lease_lost"

        comandas = db.scalars(select(Comanda).where(Comanda.restaurante_id == rid)).all()
        assert len(comandas) == 1


def test_sqlite_late_status_event_and_cancellation():
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    order_id = str(uuid.uuid4())
    placed = _make_event(merchant_id=merchant_id, order_id=order_id, occurred_at=datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc))
    now = datetime(2026, 12, 5, 12, 5, tzinfo=timezone.utc)

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[placed])
        db.commit()

    fetch_count = 0

    def _fetcher(provider: str, mid: str, oid: str):
        nonlocal fetch_count
        fetch_count += 1
        return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

    with SessionLocal(restaurante_id=rid) as db:
        res = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=_fetcher, now=now)
        assert res[0].status == "completed"
        assert fetch_count == 1

        ref = db.scalars(select(ExternalOrderReference).where(ExternalOrderReference.restaurante_id == rid)).one()
        lancamento = db.get(Lancamento, ref.internal_order_id)
        comanda_id = lancamento.comanda_id
        comanda = db.get(Comanda, comanda_id)
        comanda.delivery_status = "pronto"
        db.commit()

    # Evento atrasado CONFIRMED não regride preparo -> aceito e não chama details_fetcher
    late_cfm = _make_event(
        merchant_id=merchant_id,
        order_id=order_id,
        code="CFM",
        full_code="CONFIRMED",
        occurred_at=datetime(2026, 12, 5, 12, 6, tzinfo=timezone.utc),
    )
    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[late_cfm])
        db.commit()
        res_late = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=_fetcher, now=now)
        assert res_late[0].status == "completed"
        assert fetch_count == 1  # zero chamadas HTTP adicionais
        assert db.get(Comanda, comanda_id).delivery_status == "pronto"

    # Cancelamento válido avança para recusado
    cancel_evt = _make_event(
        merchant_id=merchant_id,
        order_id=order_id,
        code="CAN",
        full_code="CANCELLED",
        occurred_at=datetime(2026, 12, 5, 12, 7, tzinfo=timezone.utc),
    )
    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[cancel_evt])
        db.commit()
        res_can = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=_fetcher, now=now)
        assert res_can[0].status == "completed"
        assert db.get(Comanda, comanda_id).delivery_status == "recusado"


def test_sqlite_cancellation_before_placement_is_retried_after_import():
    rid, merchant_id, order_id = _new_rid(), str(uuid.uuid4()), str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    now = datetime(2026, 12, 5, 12, 5, tzinfo=timezone.utc)
    cancel = _make_event(merchant_id=merchant_id, order_id=order_id, code="CAN", full_code="CANCELLED")
    placed = _make_event(merchant_id=merchant_id, order_id=order_id)

    def fetcher(provider, mid, oid):
        return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[cancel])
        db.commit()
        result = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=fetcher, now=now)
        assert result[0].status == "retry_scheduled"
        store_ifood_events(db, restaurant_id=rid, events=[placed])
        db.commit()
        result = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=fetcher, now=now)
        assert result[0].created
        result = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=fetcher, now=now + timedelta(seconds=11))
        assert result[0].event_id == cancel.event_id
        assert result[0].status == "completed"
        assert db.scalars(select(Comanda).where(Comanda.restaurante_id == rid)).one().delivery_status == "recusado"


def test_sqlite_mismatched_order_details_require_review_without_creating_order():
    rid, merchant_id = _new_rid(), str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    event = _make_event(merchant_id=merchant_id)

    def fetcher(provider, mid, oid):
        return _make_intake(merchant_id=mid, external_order_id="different-order", product_id=env["prod_id"])

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[event])
        db.commit()
        result = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=fetcher)
        assert result[0].status == "needs_review"
        assert db.scalars(select(Comanda).where(Comanda.restaurante_id == rid)).first() is None


def test_sqlite_transient_outage_backoff_dead_letter_and_own_channel_continuity():
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    evt = _make_event(merchant_id=merchant_id)
    t0 = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[evt])
        db.commit()

    def _failing_fetcher(provider: str, mid: str, oid: str):
        raise MarketplaceTransientError("503 upstream iFood timeout")

    # Tentativa 1 -> backoff 10s
    with SessionLocal(restaurante_id=rid) as db:
        r1 = consume_tenant_inbox(
            db, restaurant_id=rid, worker_id="w1", details_fetcher=_failing_fetcher, max_attempts=3, base_backoff_seconds=10, now=t0
        )
        assert r1[0].status == "retry_scheduled"
        row = db.get(IfoodInboxEvent, (rid, merchant_id, evt.event_id))
        assert row.processing_status == "pending"
        assert row.attempts == 1
        assert row.locked_by is None

    # Antes de 10s não há trabalho vencido
    with SessionLocal(restaurante_id=rid) as db:
        assert claim_due_events(db, restaurant_id=rid, worker_id="w1", now=t0 + timedelta(seconds=5)) == []

    # Canal próprio (web_cardapio) continua operando normalmente durante indisponibilidade do iFood
    with SessionLocal(restaurante_id=rid) as db:
        own_order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=rid,
                channel=OrderChannel.WEB_CARDAPIO,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id=env["prod_id"], quantity=Decimal("1")),),
                customer=CustomerInput(name="Cliente Próprio", phone="11955554444"),
                payment_method="dinheiro",
            ),
            commit=True,
        )
        assert own_order.total == Decimal("30.00")

    # Tentativa 2 (t0+10s) -> backoff 20s; Tentativa 3 (t0+30s) -> dead_letter
    with SessionLocal(restaurante_id=rid) as db:
        r2 = consume_tenant_inbox(
            db, restaurant_id=rid, worker_id="w1", details_fetcher=_failing_fetcher, max_attempts=3, base_backoff_seconds=10, now=t0 + timedelta(seconds=10)
        )
        assert r2[0].status == "retry_scheduled"
        r3 = consume_tenant_inbox(
            db, restaurant_id=rid, worker_id="w1", details_fetcher=_failing_fetcher, max_attempts=3, base_backoff_seconds=10, now=t0 + timedelta(seconds=30)
        )
        assert r3[0].status == "dead_letter"
        row = db.get(IfoodInboxEvent, (rid, merchant_id, evt.event_id))
        assert row.processing_status == "dead_letter"
        assert row.attempts == 3


def test_sqlite_permanent_needs_review_and_reprocess_after_fix():
    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant_id)
    evt_unmapped = _make_event(merchant_id=merchant_id)
    evt_mismatch = _make_event(merchant_id=merchant_id)
    now = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)

    with SessionLocal(restaurante_id=rid) as db:
        store_ifood_events(db, restaurant_id=rid, events=[evt_unmapped, evt_mismatch])
        db.commit()

    def _bad_fetcher(provider: str, mid: str, oid: str):
        if oid == evt_unmapped.order_id:
            return _make_intake(merchant_id=mid, external_order_id=oid, product_id=None)
        return _make_intake(
            merchant_id=mid,
            external_order_id=oid,
            product_id=env["prod_id"],
            unit_price=Decimal("30.00"),
            customer_total=Decimal("99.00"),  # diverge
        )

    with SessionLocal(restaurante_id=rid) as db:
        res = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=_bad_fetcher, now=now)
        assert {r.event_id: r.status for r in res} == {
            evt_unmapped.event_id: "needs_review",
            evt_mismatch.event_id: "needs_review",
        }
        # Não queima novas tentativas
        assert claim_due_events(db, restaurant_id=rid, worker_id="w1", now=now + timedelta(hours=1)) == []

    # Reabilita após corrigir de-para
    with SessionLocal(restaurante_id=rid) as db:
        assert reprocess_inbox_event(db, restaurant_id=rid, merchant_id=merchant_id, event_id=evt_unmapped.event_id)

        def _fixed_fetcher(provider: str, mid: str, oid: str):
            return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

        res_fixed = consume_tenant_inbox(db, restaurant_id=rid, worker_id="w1", details_fetcher=_fixed_fetcher, now=now)
        assert len(res_fixed) == 1
        assert res_fixed[0].event_id == evt_unmapped.event_id
        assert res_fixed[0].status == "completed"
        assert res_fixed[0].created is True


# ── Testes PostgreSQL 17 (SKIP LOCKED + koma_app RLS) ─────────────────────────


def test_pg17_concurrent_skip_locked_disjoint_batches_and_rls(pg17_envs):
    owner_sessions = pg17_envs["owner_sessions"]
    runtime_sessions = pg17_envs["runtime_sessions"]
    rid_a, rid_b = _new_rid(), _new_rid()
    mid_a, mid_b = str(uuid.uuid4()), str(uuid.uuid4())
    _seed_tenant(owner_sessions, rid=rid_a, merchant_id=mid_a)
    _seed_tenant(owner_sessions, rid=rid_b, merchant_id=mid_b)

    events_a = [_make_event(merchant_id=mid_a) for _ in range(10)]
    events_b = [_make_event(merchant_id=mid_b) for _ in range(2)]
    with owner_sessions(restaurante_id=rid_a) as db:
        assert store_ifood_events(db, restaurant_id=rid_a, events=events_a) == 10
        db.commit()
    with owner_sessions(restaurante_id=rid_b) as db:
        assert store_ifood_events(db, restaurant_id=rid_b, events=events_b) == 2
        db.commit()

    # A descoberta devolve IDs, enquanto a leitura da inbox continua tenant-scoped.
    with runtime_sessions() as db:
        assert db.scalars(select(IfoodInboxEvent.event_id)).first() is None
        assert {rid_a, rid_b}.issubset(discover_due_tenants(db))

    # Role restrita koma_app com tenant A não pode reservar tenant B
    with runtime_sessions(restaurante_id=rid_a) as db:
        with pytest.raises(TenantScopeError):
            claim_due_events(db, restaurant_id=rid_b, worker_id="w-x")

    # 2 workers concorrentes no tenant A com FOR UPDATE SKIP LOCKED (batch_size=5)
    barrier = Barrier(2)
    now = datetime(2026, 12, 5, 13, 0, tzinfo=timezone.utc)

    def _claim_worker(worker_name: str) -> list[str]:
        with runtime_sessions(restaurante_id=rid_a) as db:
            barrier.wait(timeout=5)
            claimed = claim_due_events(db, restaurant_id=rid_a, worker_id=worker_name, batch_size=5, now=now)
            return [c.event_id for c in claimed]

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_claim_worker, "worker-1")
        f2 = pool.submit(_claim_worker, "worker-2")
        b1 = f1.result(timeout=10)
        b2 = f2.result(timeout=10)

    assert len(b1) == 5
    assert len(b2) == 5
    assert set(b1).isdisjoint(set(b2))
    assert set(b1) | set(b2) == {e.event_id for e in events_a}


def test_pg17_runtime_can_discover_due_tenants_without_reading_unscoped_inbox(pg17_envs):
    owner_sessions = pg17_envs["owner_sessions"]
    runtime_sessions = pg17_envs["runtime_sessions"]
    rid, merchant_id = _new_rid(), str(uuid.uuid4())
    env = _seed_tenant(owner_sessions, rid=rid, merchant_id=merchant_id)
    event = _make_event(merchant_id=merchant_id)
    now = datetime(2026, 12, 5, 14, 0, tzinfo=timezone.utc)

    with runtime_sessions(restaurante_id=rid) as db:
        assert store_ifood_events(db, restaurant_id=rid, events=[event]) == 1
        db.commit()

    with runtime_sessions() as db:
        assert db.scalars(select(IfoodInboxEvent.event_id)).first() is None
        assert rid in discover_due_tenants(db, now=now)
        assert db.execute(text("""
            SELECT has_column_privilege('public.ifood_inbox_events', 'processing_status', 'UPDATE'),
                   has_column_privilege('public.ifood_inbox_events', 'order_id', 'UPDATE')
        """)).one() == (True, False)

    def fetcher(provider, mid, oid):
        if (mid, oid) != (merchant_id, event.order_id):
            return None
        return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

    results = run_inbox_cycle(runtime_sessions, worker_id="scoped-cycle", details_fetcher=fetcher, now=now)
    assert results[rid][0].created
    with runtime_sessions(restaurante_id=rid) as db:
        assert store_ifood_events(db, restaurant_id=rid, events=[event]) == 0
        assert db.scalars(select(Comanda)).one().delivery_status == "pendente"
    with runtime_sessions() as db:
        assert rid not in discover_due_tenants(db, now=now)


def test_pg17_koma_app_e2e_query_counts_and_reprocess(pg17_envs):
    owner_sessions = pg17_envs["owner_sessions"]
    runtime_sessions = pg17_envs["runtime_sessions"]
    runtime_engine = pg17_envs["runtime_engine"]

    rid = _new_rid()
    merchant_id = str(uuid.uuid4())
    env = _seed_tenant(owner_sessions, rid=rid, merchant_id=merchant_id)
    evt_ok = _make_event(merchant_id=merchant_id)
    evt_bad = _make_event(merchant_id=merchant_id)
    now = datetime(2026, 12, 5, 14, 0, tzinfo=timezone.utc)

    with runtime_sessions(restaurante_id=rid) as db:
        assert store_ifood_events(db, restaurant_id=rid, events=[evt_ok, evt_bad]) == 2
        db.commit()

    # 1 query para claim_due_events no PG17 (+ SET LOCAL app.current_restaurante_id no begin)
    with runtime_sessions(restaurante_id=rid) as db:
        queries, detach = _count_queries(runtime_engine)
        try:
            claimed = claim_due_events(db, restaurant_id=rid, worker_id="pg-worker", batch_size=2, now=now)
        finally:
            detach()
        assert len(claimed) == 2
        non_guc_queries = [q for q in queries if "set_config" not in q]
        assert len(non_guc_queries) == 1
        assert "FOR UPDATE SKIP LOCKED" in non_guc_queries[0]

    def _fetcher(provider: str, mid: str, oid: str):
        if oid == evt_bad.order_id:
            raise IfoodAPIError("order", "bad_request", status=400)
        return _make_intake(merchant_id=mid, external_order_id=oid, product_id=env["prod_id"])

    with runtime_sessions(restaurante_id=rid) as db:
        results = [
            process_claimed_event(db, c, details_fetcher=_fetcher, now=now)
            for c in claimed
        ]
        by_evt = {r.event_id: r for r in results}
        assert by_evt[evt_ok.event_id].status == "completed"
        assert by_evt[evt_ok.event_id].created is True
        assert by_evt[evt_bad.event_id].status == "needs_review"

        # Reprocessa evt_bad como koma_app após correção
        assert reprocess_inbox_event(db, restaurant_id=rid, merchant_id=merchant_id, event_id=evt_bad.event_id)
        reclaimed = claim_due_events(db, restaurant_id=rid, worker_id="pg-worker", batch_size=5, now=now)
        assert [c.event_id for c in reclaimed] == [evt_bad.event_id]

        res_fixed = process_claimed_event(
            db,
            reclaimed[0],
            details_fetcher=lambda p, m, o: _make_intake(merchant_id=m, external_order_id=o, product_id=env["prod_id"]),
            now=now,
        )
        assert res_fixed.status == "completed"
        assert res_fixed.created is True


@pytest.mark.parametrize("scenario", ["inactive", "revoked_during_fetch"])
def test_placed_requires_active_merchant_before_and_after_fetch(scenario):
    rid, merchant = _new_rid(), str(uuid.uuid4())
    env = _seed_tenant(SessionLocal, rid=rid, merchant_id=merchant, active_binding=scenario != "inactive")
    event = _make_event(merchant_id=merchant)
    calls = []
    with SessionLocal(restaurante_id=rid) as db:
        binding = db.get(MarketplaceMerchantBinding, env["binding_id"])
        binding.authorization_status = "authorized"
        store_ifood_events(db, restaurant_id=rid, events=[event])
        db.commit()

        def fetch(provider, merchant_id, order_id):
            calls.append((merchant_id, db.in_transaction()))
            with SessionLocal(restaurante_id=rid) as other:
                other.get(MarketplaceMerchantBinding, env["binding_id"]).active = False
                other.commit()
            return _make_intake(merchant_id=merchant_id, external_order_id=order_id, product_id=env["prod_id"])

        results = consume_tenant_inbox(db, restaurant_id=rid, worker_id="qa", details_fetcher=fetch)
        assert calls == ([] if scenario == "inactive" else [(merchant, False)])
        assert [result.status for result in results] == ["needs_review"]
        assert not db.query(ExternalOrderReference).filter_by(restaurante_id=rid).count()
        assert not db.query(Comanda).filter_by(restaurante_id=rid).count()
