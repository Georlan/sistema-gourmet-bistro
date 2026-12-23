"""Print queue invalidation from write commits, not polling guesses."""

import datetime
import json
import os
import select
import uuid

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.database import Base
from app.models import PrintAgentToken, PrintJob, Restaurante
from app.routes.print_agents import _claim_pending_jobs, hash_token, release_job_batch, ReleaseJobsRequest
from app.services.operational_realtime_bus import CHANNEL
from app.services.print_monitor_events import queue_print_monitor_update
from app.services.printing import enqueue_print_job
from app.websocket_manager import manager


def test_print_hints_coalesce_and_discard_savepoints_before_outer_commit(monkeypatch):
    delivered = []
    monkeypatch.setattr(manager, "broadcast_sync", lambda msg, rid, target_audience: delivered.append((msg, rid, target_audience)))
    engine = create_engine("sqlite:///:memory:")
    try:
        with Session(engine) as db:
            with db.begin():
                with db.begin_nested() as discarded:
                    queue_print_monitor_update(db, 99001)
                    discarded.rollback()
                with db.begin_nested():
                    queue_print_monitor_update(db, 99001)
                    queue_print_monitor_update(db, 99002)
                queue_print_monitor_update(db, 99001)
                assert delivered == []
            assert delivered == [
                ({"event": "print_monitor_updated"}, 99001, "internal"),
                ({"event": "print_monitor_updated"}, 99002, "internal"),
            ]
            with db.begin():
                queue_print_monitor_update(db, 99001)
            assert len(delivered) == 3
            db.begin()
            queue_print_monitor_update(db, 99002)
            db.rollback()
            assert len(delivered) == 3
    finally:
        engine.dispose()


def test_postgres_enqueue_claim_release_notifies_once_only_after_commit():
    raw_url = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw_url)
    assert url.host in {"localhost", "127.0.0.1"}
    assert url.database == "koma_print_test"
    schema = "print_monitor_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})

    @event.listens_for(engine, "connect")
    def local_search_path(connection, _record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    sessions = sessionmaker(bind=engine, autoflush=False)
    connection = admin.raw_connection()
    listener = connection.driver_connection
    listener.autocommit = True
    with listener.cursor() as cursor:
        cursor.execute(f"LISTEN {CHANNEL}")

    def receive(timeout):
        if not listener.notifies and select.select([listener], [], [], timeout)[0]:
            listener.poll()
        if not listener.notifies:
            return None
        envelope = json.loads(listener.notifies.pop(0).payload)
        assert envelope["origin"] is None
        assert envelope["audience"] == "internal"
        assert envelope["message"] == {"event": "print_monitor_updated"}
        return envelope["restaurante_id"]

    def enqueue(db, tenant, key):
        return enqueue_print_job(
            db, restaurante_id=tenant, document_type="producao", destination="COZINHA",
            source_type="pedido", source_id=key, idempotency_key=key,
            payload_text="Disposable fixture", printing_allowed=True,
        )

    try:
        with admin.begin() as db:
            db.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintJob.__table__, PrintAgentToken.__table__])
        with sessions.begin() as db:
            db.add_all([Restaurante(id=99001, nome="QA print 1"), Restaurante(id=99002, nome="QA print 2")])
            db.flush()
            db.add(PrintAgentToken(id="lab-agent", restaurante_id=99001, agent_id="lab",
                                   token_hash=hash_token("lab-only"), ativo=True, is_primary=True))

        with sessions.begin() as db:
            with db.begin_nested() as discarded:
                enqueue(db, 99001, "rolled-back")
                discarded.rollback()
            first = enqueue(db, 99001, "first")
            enqueue(db, 99001, "second")
            assert enqueue(db, 99001, "first").id == first.id
            enqueue(db, 99002, "other-tenant")
            assert receive(0.05) is None
        assert {receive(2), receive(2)} == {99001, 99002}
        assert receive(0.05) is None

        with sessions() as db:
            assert db.query(PrintJob).filter_by(source_id="rolled-back").count() == 0
            enqueue(db, 99001, "duplicate-tx-notify")
            db.rollback()
            assert receive(0.05) is None

        with sessions() as db:
            assert enqueue(db, 99001, "first") is not None
            db.commit()
            assert receive(0.05) is None

        now = datetime.datetime.now(datetime.timezone.utc)
        with sessions() as db:
            agent = db.get(PrintAgentToken, "lab-agent")
            claimed = _claim_pending_jobs(db, agent, now, limit=2)
            assert {job["source_id"] for job in claimed} == {"first", "second"}
        assert receive(2) == 99001
        assert receive(0.05) is None

        with sessions() as db:
            agent = db.get(PrintAgentToken, "lab-agent")
            assert _claim_pending_jobs(db, agent, now, limit=2) == []
        assert receive(0.05) is None

        with sessions() as db:
            agent = db.get(PrintAgentToken, "lab-agent")
            job_ids = [job["id"] for job in claimed]
            assert set(release_job_batch(ReleaseJobsRequest(job_ids=job_ids), agent, db)["released_job_ids"]) == set(job_ids)
        assert receive(2) == 99001
        assert receive(0.05) is None
    finally:
        listener.close()
        connection.close()
        engine.dispose()
        with admin.begin() as db:
            db.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()
