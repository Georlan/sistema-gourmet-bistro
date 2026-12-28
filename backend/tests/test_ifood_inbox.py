"""Durability and tenant boundaries of the iFood inbox."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import os
from threading import Barrier
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, insert, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import sessionmaker

from app.adapters.orders.ifood_event_payload import IfoodOrderEvent
from app.database import SessionLocal, TenantScopeError, TenantSession
from app.models import IfoodInboxEvent, Restaurante
from app.services.ifood_inbox import record_polling_ack, store_ifood_events
from app.services.tenant_deprovisioning import build_deprovision_plan, execute_deprovision
from app.services.tenant_first_day_reset import build_tenant_first_day_plan


def _event() -> dict:
    return {
        "merchant_id": str(uuid4()),
        "event_id": f"evt_{uuid4().hex}",
        "order_id": str(uuid4()),
        "code": "PLC",
        "full_code": "PLACED",
        "occurred_at": datetime(2026, 12, 4, 12, tzinfo=timezone.utc),
    }


def _restaurant_id() -> int:
    return 1_000_000_000 + uuid4().int % 1_000_000_000


def _parsed(event):
    payload = dict(event)
    return IfoodOrderEvent(created_at=payload.pop("occurred_at"), category=None, sales_channel=None, **payload)


def store_ifood_event(db, *, restaurant_id, **event):
    return store_ifood_events(db, restaurant_id=restaurant_id, events=[_parsed(event)]) == 1


def _seed(session_factory, *restaurant_ids: int) -> None:
    for restaurant_id in restaurant_ids:
        with session_factory(restaurante_id=restaurant_id) as db:
            db.add(Restaurante(id=restaurant_id, nome="Bancada iFood", plano="pocket", account_type="test"))
            db.commit()


def test_rollback_releases_event_and_replay_keeps_the_first_envelope():
    restaurant_id = _restaurant_id()
    _seed(SessionLocal, restaurant_id)
    event = _event()

    with SessionLocal(restaurante_id=restaurant_id) as db:
        assert store_ifood_event(db, restaurant_id=restaurant_id, **event)
        db.rollback()
    with SessionLocal(restaurante_id=restaurant_id) as db:
        assert store_ifood_event(db, restaurant_id=restaurant_id, **event)
        db.commit()
    with SessionLocal(restaurante_id=restaurant_id) as db:
        changed = {**event, "code": "CAN", "full_code": "CANCELLED"}
        assert not store_ifood_event(db, restaurant_id=restaurant_id, **changed)
        assert db.scalars(select(IfoodInboxEvent.full_code)).one() == "PLACED"


def test_an_explicit_scope_is_required_to_store_an_event():
    restaurant_id, other_restaurant_id = _restaurant_id(), _restaurant_id()
    with SessionLocal() as db:
        with pytest.raises(TenantScopeError):
            store_ifood_event(db, restaurant_id=restaurant_id, **_event())
    with SessionLocal(restaurante_id=other_restaurant_id) as db:
        with pytest.raises(TenantScopeError):
            store_ifood_event(db, restaurant_id=restaurant_id, **_event())


def test_batched_delivery_deduplicates_across_statements_and_commits_as_one_transaction():
    restaurant_id = _restaurant_id()
    _seed(SessionLocal, restaurant_id)
    events = [_parsed(_event()) for _ in range(101)]
    batch = [*events, events[0], events[-1]]
    with SessionLocal(restaurante_id=restaurant_id) as db:
        assert store_ifood_events(db, restaurant_id=restaurant_id, events=batch) == len(events)
        db.rollback()
    with SessionLocal(restaurante_id=restaurant_id) as db:
        assert store_ifood_events(db, restaurant_id=restaurant_id, events=batch) == len(events)
        db.commit()
    with SessionLocal(restaurante_id=restaurant_id) as db:
        assert store_ifood_events(db, restaurant_id=restaurant_id, events=batch) == 0


@pytest.fixture
def pg17_sessions():
    pg_url = os.getenv("KOMA_IFOOD_PG_TEST_URL")
    if not pg_url:
        pytest.skip("Configure KOMA_IFOOD_PG_TEST_URL para PostgreSQL 17 descartável.")
    url = make_url(pg_url)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost"}
    assert "test" in (url.database or "").lower()
    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            role = connection.execute(text("""
                SELECT rolsuper, rolbypassrls, pg_has_role(current_user, 'koma_app', 'member')
                FROM pg_roles WHERE rolname = current_user
            """)).one()
            assert role == (False, False, True)
            assert int(connection.scalar(text("SHOW server_version_num"))) // 10000 == 17
        yield sessionmaker(bind=engine, class_=TenantSession)
    finally:
        engine.dispose()


def test_pg17_concurrent_delivery_keeps_one_event_per_tenant_and_merchant(pg17_sessions):
    restaurant_id, other_restaurant_id = _restaurant_id(), _restaurant_id()
    _seed(pg17_sessions, restaurant_id, other_restaurant_id)
    event = _event()
    gate = Barrier(2)

    def deliver() -> bool:
        with pg17_sessions(restaurante_id=restaurant_id) as db:
            gate.wait(timeout=5)
            inserted = store_ifood_event(db, restaurant_id=restaurant_id, **event)
            db.commit()
            return inserted

    with ThreadPoolExecutor(max_workers=2) as executor:
        deliveries = [executor.submit(deliver) for _ in range(2)]
        assert sorted(delivery.result(timeout=10) for delivery in deliveries) == [False, True]

    with pg17_sessions(restaurante_id=restaurant_id) as db:
        assert store_ifood_event(db, restaurant_id=restaurant_id, **{**event, "merchant_id": str(uuid4())})
        db.commit()
    with pg17_sessions(restaurante_id=other_restaurant_id) as db:
        assert store_ifood_event(db, restaurant_id=other_restaurant_id, **event)
        db.commit()

    for rid, expected_count in ((None, 0), (restaurant_id, 2), (other_restaurant_id, 1)):
        with pg17_sessions(restaurante_id=rid) as db:
            # Raw SQL exercises RLS independently from the ORM tenant filter.
            rows = db.execute(text("SELECT restaurante_id FROM ifood_inbox_events WHERE event_id = :event_id"),
                              {"event_id": event["event_id"]}).scalars().all()
            assert rows == [rid] * expected_count


def test_pg17_force_rls_and_minimum_grants(pg17_sessions):
    restaurant_id, other_restaurant_id = _restaurant_id(), _restaurant_id()
    _seed(pg17_sessions, restaurant_id, other_restaurant_id)
    table = IfoodInboxEvent.__table__

    with pg17_sessions(restaurante_id=restaurant_id) as db:
        assert db.execute(text("""
            SELECT relrowsecurity, relforcerowsecurity FROM pg_class
            WHERE oid = 'public.ifood_inbox_events'::regclass
        """)).one() == (True, True)
        assert db.execute(text("""
            SELECT has_table_privilege('ifood_inbox_events', 'SELECT'),
                   has_table_privilege('ifood_inbox_events', 'INSERT'),
                   has_table_privilege('ifood_inbox_events', 'UPDATE'),
                   has_table_privilege('ifood_inbox_events', 'DELETE')
        """)).one() == (True, True, False, False)
        assert db.execute(text("""
            SELECT has_column_privilege('ifood_inbox_events', 'acknowledged_at', 'UPDATE'),
                   has_column_privilege('ifood_inbox_events', 'order_id', 'UPDATE')
        """)).one() == (True, False)
        assert not db.scalar(text("""
            SELECT EXISTS (
                SELECT 1 FROM pg_class c
                CROSS JOIN LATERAL aclexplode(c.relacl) acl
                LEFT JOIN pg_roles r ON r.oid = acl.grantee
                WHERE c.oid = 'public.ifood_inbox_events'::regclass
                  AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated'))
            )
        """))

        with pytest.raises(ProgrammingError) as error:
            db.execute(insert(table).values(restaurante_id=other_restaurant_id, **_event()))
        assert error.value.orig.pgcode == "42501"


def test_pg17_inbox_inventory_and_qa_purge_respect_tenant_boundaries(pg17_sessions):
    restaurant_id, other_restaurant_id = _restaurant_id(), _restaurant_id()
    _seed(pg17_sessions, restaurant_id, other_restaurant_id)
    event = _event()
    for rid in (restaurant_id, other_restaurant_id):
        with pg17_sessions(restaurante_id=rid) as db:
            assert store_ifood_event(db, restaurant_id=rid, **event)
            db.commit()

    with pg17_sessions(restaurante_id=restaurant_id) as db:
        first_day = build_tenant_first_day_plan(
            db.connection(), tenant_id=restaurant_id, expected_name="Bancada iFood",
        )
        assert first_day.operational_counts["ifood_inbox_events"] == 1

    with pg17_sessions() as db:
        offboarding = build_deprovision_plan(db, restaurant_id, mode="client_offboarding")
        assert offboarding["preservedCounts"]["ifood_inbox_events"] == 1

        purge = build_deprovision_plan(db, restaurant_id, mode="qa_purge")
        assert purge["deleteCounts"]["ifood_inbox_events"] == 1
        assert "ifood_inbox_events" not in purge["preservedCounts"]
        result = execute_deprovision(
            db, restaurant_id, mode="qa_purge", actor="b7-pg17-test",
            reason="Purga do restaurante sintético da bancada iFood",
            expected_fingerprint=purge["fingerprint"],
            confirmation=purge["expectedConfirmation"], cleanup_storage=False,
        )
        assert result["deletedCounts"]["ifood_inbox_events"] == 1
        assert result["verification"]["categories"]["ifood_inbox_events"] == 0

    with pg17_sessions(restaurante_id=other_restaurant_id) as db:
        assert db.scalar(select(IfoodInboxEvent.event_id)) == event["event_id"]


def test_pg17_ack_is_scoped_by_tenant_and_merchant_even_when_event_ids_collide(pg17_sessions):
    a, b = _restaurant_id(), _restaurant_id()
    _seed(pg17_sessions, a, b)
    event = _parsed(_event())
    second = _parsed({**_event(), "event_id": event.event_id})
    for tenant in (a, b):
        with pg17_sessions(restaurante_id=tenant) as db:
            assert store_ifood_events(db, restaurant_id=tenant, events=[event, second]) == 2
            db.commit()
    with pg17_sessions(restaurante_id=a) as db:
        with pytest.raises(TenantScopeError):
            record_polling_ack(db, restaurant_id=b, events=[event])
        record_polling_ack(db, restaurant_id=a, events=[event])
        db.commit()
    for tenant in (a, b):
        with pg17_sessions(restaurante_id=tenant) as db:
            rows = db.scalars(select(IfoodInboxEvent)).all()
            assert len(rows) == 2
            assert {row.merchant_id for row in rows if row.acknowledged_at} == (
                {event.merchant_id} if tenant == a else set()
            )
