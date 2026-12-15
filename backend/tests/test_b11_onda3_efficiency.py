from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

from fastapi import HTTPException
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import database as app_db
from app import security as app_security
from app.models import Base, Restaurante, Usuario
from app.session_models import UserSessionVersion
from app.routes import print_agents as pa_routes
from app.services.operational_realtime_bus import CHANNEL, OperationalRealtimeBus
from app.services.public_orders import rate_limit as pg_rate_limit


def test_pg_notify_batch_flushes_once_and_respects_savepoints(monkeypatch):
    flushed: list[tuple[str, list[str]]] = []

    class _FakeBind:
        dialect = SimpleNamespace(name="postgresql")

    monkeypatch.setattr(
        OperationalRealtimeBus,
        "flush_batch",
        staticmethod(lambda session, payloads: flushed.append((session.get_bind().dialect.name, list(payloads)))),
    )

    bus = OperationalRealtimeBus(lambda _env: None)
    engine = create_engine("sqlite:///:memory:")
    try:
        with Session(engine) as db:
            monkeypatch.setattr(db, "get_bind", lambda **kw: _FakeBind())
            with db.begin():
                bus.queue_committed(db, {"event": "outer_1", "restaurante_id": 1})
                with db.begin_nested() as discarded:
                    bus.queue_committed(db, {"event": "rolled_back", "restaurante_id": 1})
                    discarded.rollback()
                with db.begin_nested():
                    bus.queue_committed(db, {"event": "kept_nested", "restaurante_id": 1})
                assert flushed == []
            assert len(flushed) == 1
            dialect_name, payloads = flushed[0]
            assert dialect_name == "postgresql"
            assert len(payloads) == 2
            assert all("rolled_back" not in p for p in payloads)
            assert any("outer_1" in p for p in payloads)
            assert any("kept_nested" in p for p in payloads)
    finally:
        engine.dispose()


def test_flush_batch_executes_single_pg_notify_statement():
    executed: list[tuple[str, dict]] = []

    class _FakeSession:
        def execute(self, stmt, params=None):
            executed.append((str(stmt), dict(params or {})))

    OperationalRealtimeBus.flush_batch(_FakeSession(), ['{"a":1}'])
    assert len(executed) == 1
    assert "pg_notify(:channel, :payload)" in executed[0][0]
    assert executed[0][1] == {"channel": CHANNEL, "payload": '{"a":1}'}

    executed.clear()
    OperationalRealtimeBus.flush_batch(_FakeSession(), ['{"a":1}', '{"b":2}'])
    assert len(executed) == 1
    assert "pg_notify(:channel, p)" in executed[0][0]
    assert executed[0][1]["payloads"] == ['{"a":1}', '{"b":2}']


def test_savepoint_skips_redundant_postgres_tenant_set_config():
    executed: list[tuple[str, dict]] = []

    class _FakeConn:
        dialect = SimpleNamespace(name="postgresql")

        def execute(self, stmt, params=None):
            executed.append((str(stmt), dict(params or {})))

    fake_session = SimpleNamespace(
        _restaurante_id=42,
        bind=SimpleNamespace(dialect=SimpleNamespace(name="postgresql")),
    )

    ctx = app_db.current_restaurante_id.set(42)
    try:
        app_db._set_postgres_tenant_for_transaction(
            fake_session, SimpleNamespace(nested=True), _FakeConn()
        )
        assert executed == []

        app_db._set_postgres_tenant_for_transaction(
            fake_session, SimpleNamespace(nested=False), _FakeConn()
        )
        assert len(executed) == 1
        assert "set_config('app.current_restaurante_id'" in executed[0][0]
        assert executed[0][1] == {"id": "42"}
    finally:
        app_db.current_restaurante_id.reset(ctx)


def test_should_release_auth_transaction_rules():
    def _sync_endpoint():
        return None

    async def _async_endpoint():
        return None

    assert app_security._should_release_auth_transaction(None) is True
    assert app_security._should_release_auth_transaction(
        SimpleNamespace(scope={"endpoint": _async_endpoint})
    ) is True
    assert app_security._should_release_auth_transaction(
        SimpleNamespace(scope={"endpoint": _sync_endpoint})
    ) is False


def test_authenticated_user_preserves_tx_when_release_transaction_false(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(
        engine, tables=[Restaurante.__table__, Usuario.__table__, UserSessionVersion.__table__]
    )
    with Session(engine) as db:
        db.add(Restaurante(id=10, nome="Loja Teste", plano="pro"))
        db.add(
            Usuario(
                id="user-10",
                restaurante_id=10,
                nome="Caixa",
                email="caixa10@example.com",
                senha_hash="hash",
                cargo="caixa",
                status="ativo",
            )
        )
        db.commit()

    rollback_calls = []
    with Session(engine) as db:
        orig_rollback = db.rollback
        monkeypatch.setattr(
            db,
            "rollback",
            lambda: (rollback_calls.append(True), orig_rollback())[1],
        )
        token = app_security.create_access_token(
            "user-10", 10, role="caixa", token_version=1
        )
        ctx = app_db.current_restaurante_id.set(10)
        try:
            user = app_security._authenticated_user_from_token(
                token, db, release_transaction=False
            )
            assert user.id == "user-10"
            assert rollback_calls == []
        finally:
            app_db.current_restaurante_id.reset(ctx)
    engine.dispose()


def test_print_agent_invalid_token_ttl_and_central_table_cache(monkeypatch):
    assert pa_routes.INVALID_AGENT_TOKEN_CACHE_TTL_SECONDS == 1800

    queries: list[str] = []
    bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))
    monkeypatch.setattr(
        pa_routes,
        "sa_inspect",
        lambda _conn: SimpleNamespace(has_table=lambda name: (queries.append(name), True)[1]),
    )

    class _FakePgSession:
        def __init__(self):
            self.info: dict = {}

        def get_bind(self):
            return bind

        def connection(self):
            return object()

    pg_key = (id(bind), "managed_devices")
    pa_routes._pg_central_tables_present.discard(pg_key)
    try:
        assert pa_routes._central_table_exists(_FakePgSession(), "managed_devices") is True
        assert pa_routes._central_table_exists(_FakePgSession(), "managed_devices") is True
        assert queries == ["managed_devices"]
    finally:
        pa_routes._pg_central_tables_present.discard(pg_key)


def test_pg_rate_limit_single_upsert_enforces_limit_without_savepoint():
    executed: list[str] = []
    counts = iter([(1,), (2,), None])

    class _FakeResult:
        def __init__(self, row):
            self._row = row

        def first(self):
            return self._row

    class _FakePgSession:
        def __init__(self):
            self.info: dict = {}

        def get_bind(self):
            return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

        def begin_nested(self):
            raise AssertionError("PG rate limit should not open SAVEPOINT")

        def execute(self, stmt, params=None):
            executed.append(str(stmt))
            return _FakeResult(next(counts))

    db = _FakePgSession()
    pg_rate_limit.consume_rate_limit(
        db,
        restaurante_id=1,
        scope="order_create",
        raw_key="ip:127.0.0.1",
        max_requests=2,
        window_seconds=60,
    )
    pg_rate_limit.consume_rate_limit(
        db,
        restaurante_id=1,
        scope="order_create",
        raw_key="ip:127.0.0.1",
        max_requests=2,
        window_seconds=60,
    )
    with pytest.raises(HTTPException) as exc_info:
        pg_rate_limit.consume_rate_limit(
            db,
            restaurante_id=1,
            scope="order_create",
            raw_key="ip:127.0.0.1",
            max_requests=2,
            window_seconds=60,
        )
    assert exc_info.value.status_code == 429
    assert len(executed) == 3
    assert all("ON CONFLICT ON CONSTRAINT uq_public_rate_limits_tenant_scope_key" in sql for sql in executed)
