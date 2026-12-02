"""Real PostgreSQL serialization: ACK and cancellation cannot both win a delivered command."""
from __future__ import annotations

import datetime as dt
import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.central_control_models import ManagedDevice, RemoteDeviceCommand
from app.models import PrintAgentToken, Restaurante, SuperAdminAuditLog
from app.services.remote_command_engine import RemoteCommandError, ack_command, cancel_command

PG_URL = os.getenv("KOMA_CENTRAL_PG_TEST_URL", "")
pytestmark = pytest.mark.skipif(not PG_URL, reason="Requires an explicit temporary PostgreSQL test database.")
TENANT = 97981


@pytest.fixture()
def command_race_db():
    url = make_url(PG_URL)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"localhost", "127.0.0.1", "::1"}, "Only local disposable PostgreSQL is permitted."
    assert "test" in (url.database or "").lower(), "Use a database explicitly named for tests."
    admin_engine = create_engine(url, pool_size=4)
    schema = "central_command_race_" + uuid.uuid4().hex
    with admin_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = admin_engine.execution_options(schema_translate_map={None: schema})
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    try:
        for table in (Restaurante.__table__, PrintAgentToken.__table__, ManagedDevice.__table__,
                      RemoteDeviceCommand.__table__, SuperAdminAuditLog.__table__):
            table.create(engine)
        with sessions() as db:
            db.add(Restaurante(id=TENANT, nome="Isolated command concurrency", slug="isolated-command-concurrency", plano="pro"))
            db.flush()
            device = ManagedDevice(restaurante_id=TENANT, device_uid="isolated-command-race", friendly_name="Isolated PC",
                device_type="print_agent_pc", os_family="linux", app_name="koma-print-agent", protocol_version=2)
            db.add(device)
            db.flush()
            command = RemoteDeviceCommand(restaurante_id=TENANT, device_id=device.id, command_type="restart_component",
                params_json={"component": "print_agent"}, status="delivered", actor_username="isolated-founder",
                actor_role="founder", correlation_id="race", idempotency_key="race", nonce=uuid.uuid4().hex,
                signature_hmac="isolated-unused-signature", expires_at=dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5))
            db.add(command)
            db.commit()
            yield sessions, admin_engine, str(device.id), str(command.id)
    finally:
        with admin_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin_engine.dispose()


def _perform(db, action, device_id, command_id):
    kwargs = dict(restaurante_id=TENANT, device_id=device_id, command_id=command_id)
    if action == "ack":
        return ack_command(db, **kwargs)
    return cancel_command(db, **kwargs, actor_username="isolated-founder", reason="Isolated concurrent cancellation")


@pytest.mark.parametrize("winner", ["ack", "cancel"])
def test_ack_and_cancel_observe_the_committed_winner_under_row_contention(command_race_db, winner):
    sessions, control_engine, device_id, command_id = command_race_db
    first_flushed = threading.Event()
    release_first = threading.Event()
    second_connected = threading.Event()
    contender_pid = []
    loser = "cancel" if winner == "ack" else "ack"

    def first_transaction():
        with sessions() as db:
            command = _perform(db, winner, device_id, command_id)
            # The service flushed its mutation, but this transaction still owns its locks.
            first_flushed.set()
            assert release_first.wait(10), "Test did not release the first transaction."
            db.commit()
            return command.status

    def second_transaction():
        assert first_flushed.wait(10)
        with sessions() as db:
            contender_pid.append(db.execute(text("SELECT pg_backend_pid()")).scalar_one())
            second_connected.set()
            try:
                command = _perform(db, loser, device_id, command_id)
                db.commit()
                return "accepted", command.status
            except RemoteCommandError as exc:
                db.rollback()
                return "denied", exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(first_transaction)
        second = pool.submit(second_transaction)
        try:
            assert first_flushed.wait(10)
            assert second_connected.wait(10)
            # Observe actual lock contention, not a guessed delay. With the buggy code,
            # the contender has already read stale state and blocks at UPDATE instead.
            deadline = time.monotonic() + 5
            blocked = False
            while time.monotonic() < deadline:
                with control_engine.connect() as conn:
                    blocked = conn.execute(text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                        {"pid": contender_pid[0]}).scalar()
                if blocked:
                    break
                time.sleep(0.01)
            assert blocked, "The second transaction never contended on the held command/device row."
        finally:
            release_first.set()
        assert first.result(timeout=10) == ("running" if winner == "ack" else "canceled")
        assert second.result(timeout=10) == ("denied", "command_already_running" if winner == "ack" else "command_canceled")

    with sessions() as db:
        command = db.get(RemoteDeviceCommand, command_id)
        assert command.status == ("running" if winner == "ack" else "canceled")
        assert db.query(SuperAdminAuditLog).count() == int(winner == "cancel")
