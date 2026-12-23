"""Real row-lock regression; only an explicitly named disposable local DB."""

import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.database import Base, current_restaurante_id
from app.models import PrintJob, Restaurante
from app.routes.print_agents import (
    CompleteJobItem, CompleteJobRequest, CompleteJobsRequest, FailJobRequest, ReleaseJobsRequest,
    complete_job, complete_job_batch, fail_job, release_job_batch, request_reprint,
)


@pytest.mark.parametrize("batch", [False, True])
@pytest.mark.parametrize("delayed_action", ["fail", "release"])
def test_concurrent_callback_waits_for_durable_print_confirmation(batch, delayed_action):
    raw_url = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw_url)
    assert url.host in {"localhost", "127.0.0.1"}
    assert url.database == "koma_print_test"
    schema = "print_ack_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})
    @event.listens_for(engine, "connect")
    def local_search_path(connection, record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    sessions = sessionmaker(bind=engine, autoflush=False)
    completion_loaded = threading.Event()
    completion_committed = threading.Event()
    release_completion = threading.Event()
    competing_attempted = threading.Event()
    competing_loaded = threading.Event()
    competing_pid = None
    agent = SimpleNamespace(restaurante_id=99001, agent_id="test-agent")

    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintJob.__table__])
        with sessions() as db:
            db.add(Restaurante(id=99001, nome="Disposable print regression", plano="pocket"))
            db.flush()
            db.add(PrintJob(
                id="test-job", restaurante_id=99001, document_type="producao",
                destination="COZINHA", source_type="pedido", source_id="test-order",
                payload_text="Controlled regression", status="claimed" if delayed_action == "release" else "printing",
                attempts=0,
                idempotency_key="test-print-ack", agent_id=agent.agent_id,
            ))
            db.commit()

        @event.listens_for(engine, "before_cursor_execute")
        def before_select(connection, cursor, statement, parameters, context, many):
            nonlocal competing_pid
            if (statement.lstrip().startswith("SELECT") and "print_jobs" in statement
                    and threading.current_thread().name.endswith("_1")):
                competing_pid = cursor.connection.get_backend_pid()
                competing_attempted.set()

        @event.listens_for(engine, "after_cursor_execute")
        def after_select(connection, cursor, statement, parameters, context, many):
            if not (statement.lstrip().startswith("SELECT") and "print_jobs" in statement):
                return
            if threading.current_thread().name.endswith("_0"):
                completion_loaded.set()
                assert release_completion.wait(5)
            elif threading.current_thread().name.endswith("_1"):
                competing_loaded.set()
                assert completion_committed.wait(5)

        def confirm():
            with sessions() as db:
                if batch:
                    response = complete_job_batch(
                        CompleteJobsRequest(jobs=[CompleteJobItem(job_id="test-job")]),
                        BackgroundTasks(), agent=agent, db=db,
                    )
                else:
                    response = complete_job("test-job", CompleteJobRequest(), BackgroundTasks(), agent=agent, db=db)
                completion_committed.set()
                return response

        def run_delayed_callback():
            with sessions() as db:
                if delayed_action == "release":
                    return release_job_batch(ReleaseJobsRequest(job_ids=["test-job"]), agent=agent, db=db)
                return fail_job("test-job", FailJobRequest(error="Delayed callback"),
                                BackgroundTasks(), agent=agent, db=db)

        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="print-ack") as executor:
            completed = executor.submit(confirm)
            try:
                assert completion_loaded.wait(5)
                competing = executor.submit(run_delayed_callback)
                assert competing_attempted.wait(5)
                # Keep ACK's lock until PostgreSQL confirms the competing reader
                # is blocked, or it has consumed the old snapshot without a lock.
                waited_for_confirmation = False
                deadline = monotonic() + 4
                with admin.connect() as observer:
                    while not competing_loaded.is_set() and monotonic() < deadline:
                        waited_for_confirmation = bool(observer.scalar(
                            text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"),
                            {"pid": competing_pid},
                        ))
                        if waited_for_confirmation:
                            break
                        competing_loaded.wait(0.01)
                assert waited_for_confirmation or competing_loaded.is_set()
            finally:
                release_completion.set()
            completed.result(timeout=5)
            response = competing.result(timeout=5)

        with sessions() as db:
            job = db.get(PrintJob, "test-job")
            assert job.status == "printed"
            assert job.attempts == 0
            assert job.agent_id == agent.agent_id
            assert job.printed_at is not None
            assert job.last_error is None
        assert waited_for_confirmation
        if delayed_action == "release":
            assert response == {"status": "released", "released_job_ids": []}
        else:
            assert response["status"] == "printed"
            assert response["attempts"] == 0
    finally:
        release_completion.set()
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()



@pytest.mark.parametrize("action_key", [None, "print-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"])
def test_concurrent_monitor_reprint_only_creates_one_copy(action_key):
    raw_url = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw_url)
    assert url.host in {"localhost", "127.0.0.1"}
    assert url.database == "koma_print_test"
    schema = "print_reprint_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})
    sessions = sessionmaker(bind=engine, autoflush=False)
    both_requesting = threading.Barrier(2)
    tenant_id = 99001

    @event.listens_for(engine, "connect")
    def local_search_path(connection, record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    @event.listens_for(engine, "before_cursor_execute")
    def synchronize_reprint_lock(connection, cursor, statement, parameters, context, many):
        if "pg_advisory_xact_lock" in statement:
            both_requesting.wait(timeout=5)

    def reprint():
        tenant_context = current_restaurante_id.set(tenant_id)
        try:
            with sessions() as db:
                return request_reprint(
                    "original-job", current_user=None, db=db, action_key=action_key,
                )
        finally:
            current_restaurante_id.reset(tenant_context)

    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintJob.__table__])
        with sessions() as db:
            db.add(Restaurante(id=tenant_id, nome="Disposable reprint regression", plano="pocket"))
            db.flush()
            db.add(PrintJob(
                id="original-job", restaurante_id=tenant_id, document_type="fechamento",
                destination="FECHAMENTO", source_type="mesa", source_id="1",
                payload_text="Controlled reprint snapshot", status="pending",
                idempotency_key="original-test-key",
            ))
            db.commit()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(reprint)
            second = pool.submit(reprint)
            results = {
                response["status"]: response["new_job_id"]
                for response in (first.result(timeout=10), second.result(timeout=10))
            }
        replay_status = "already_requested" if action_key else "already_queued"
        assert set(results) == {"created", replay_status}
        created_job_id = results["created"]
        assert results[replay_status] == created_job_id
        with sessions() as db:
            assert db.query(PrintJob.id).count() == 2
            assert db.get(PrintJob, created_job_id).status == "pending"
    finally:
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()


@pytest.mark.parametrize("batch", [False, True])
def test_monitor_event_observes_committed_print_in_independent_session(batch, monkeypatch):
    """Neither acknowledgement path may expose 'printed' before it is durable."""
    import asyncio
    from app.routes import print_agents

    raw_url = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw_url)
    assert url.host in {"localhost", "127.0.0.1"}
    assert url.database == "koma_print_test"
    schema = "print_event_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})
    sessions = sessionmaker(bind=engine, autoflush=False)
    agent = SimpleNamespace(restaurante_id=99001, agent_id="fixture-agent")
    published = []

    @event.listens_for(engine, "connect")
    def local_search_path(connection, record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    def verify_publication(message, restaurante_id, *, target_audience):
        with sessions() as observer:
            job = observer.get(PrintJob, "fixture-job")
            published.append((message["event"], restaurante_id, target_audience, job.status))

    async def broadcast(*args, **kwargs):
        verify_publication(*args, **kwargs)

    monkeypatch.setattr(print_agents.manager, "bus", None)
    monkeypatch.setattr(print_agents.manager, "broadcast_sync", verify_publication)
    monkeypatch.setattr(print_agents.manager, "broadcast", broadcast)
    monkeypatch.setattr(print_agents, "_schedule_print_history_maintenance", lambda *_: None)

    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintJob.__table__])
        with sessions() as db:
            db.add(Restaurante(id=99001, nome="Disposable print event", plano="pocket"))
            db.flush()
            db.add(PrintJob(
                id="fixture-job", restaurante_id=99001, document_type="producao",
                destination="COZINHA", source_type="pedido", source_id="fixture-order",
                payload_text="Controlled regression", status="printing", attempts=0,
                idempotency_key="fixture-event", agent_id=agent.agent_id,
            ))
            db.commit()

        def acknowledge():
            background = BackgroundTasks()
            with sessions() as db:
                if batch:
                    complete_job_batch(
                        CompleteJobsRequest(jobs=[CompleteJobItem(job_id="fixture-job")]),
                        background, agent=agent, db=db,
                    )
                else:
                    complete_job("fixture-job", CompleteJobRequest(), background, agent=agent, db=db)
            asyncio.run(background())

        acknowledge()
        acknowledge()  # Lost HTTP reply: a retry must not broadcast a second change.
        assert published == [("print_monitor_updated", 99001, "internal", "printed")]
    finally:
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()


@pytest.mark.parametrize("claim_wins", [True, False])
def test_transfer_serializes_with_pre_authenticated_claim(claim_wins, monkeypatch):
    import datetime
    from fastapi import HTTPException
    from app.models import PrintAgentToken
    from app.routes import print_agents as routes

    configured = os.getenv("PRINT_TEST_DATABASE_URL")
    if not configured:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(configured)
    assert url.host in {"localhost", "127.0.0.1"} and url.database == "koma_print_test"
    schema = "print_move_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})

    @event.listens_for(engine, "connect")
    def local_search_path(connection, record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    sessions = sessionmaker(bind=engine, autoflush=False)
    active_lock = threading.Event()
    release_lock = threading.Event()
    stale_identity = threading.Event()
    second_started = threading.Event()
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_id = 99002
    monkeypatch.setattr(routes, "_should_run_print_queue_maintenance", lambda *_: False)

    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintAgentToken.__table__, PrintJob.__table__])
        with sessions() as db:
            db.add(Restaurante(id=tenant_id, nome="Disposable transfer regression", plano="pocket"))
            db.flush()
            db.add_all([
                PrintAgentToken(id="old-pc", restaurante_id=tenant_id, agent_id="old-pc",
                                token_hash="old-fixture", is_primary=True, ativo=True),
                PrintAgentToken(id="new-pc", restaurante_id=tenant_id, agent_id="new-pc",
                                token_hash="new-fixture", is_primary=False, ativo=True,
                                last_seen_at=now, diagnostics_updated_at=now,
                                printer_diagnostics={"printers": [
                                    {"name": "Synthetic POS80", "connection": "usb", "present": True,
                                     "available": True, "configured": True, "dispatchable": True}
                                ]}),
                PrintJob(id="next-slip", restaurante_id=tenant_id, document_type="producao",
                         destination="COZINHA", source_type="pedido", source_id="fixture",
                         payload_text="Test", idempotency_key="move-fixture", status="pending"),
            ])
            db.commit()

        @event.listens_for(engine, "after_cursor_execute")
        def hold_first_lock(conn, cursor, statement, params, context, many):
            if "print_agent_tokens" not in statement or "FOR " not in statement:
                return
            role = threading.current_thread().name
            if (claim_wins and role == "claim") or (not claim_wins and role == "transfer"):
                active_lock.set()
                assert release_lock.wait(8)

        @event.listens_for(engine, "before_cursor_execute")
        def observe_competing_lock(conn, cursor, statement, params, context, many):
            if "print_agent_tokens" not in statement or "FOR " not in statement:
                return
            role = threading.current_thread().name
            if (claim_wins and role == "transfer") or (not claim_wins and role == "claim"):
                second_started.set()

        def claim():
            token = current_restaurante_id.set(tenant_id)
            threading.current_thread().name = "claim"
            try:
                with sessions() as db:
                    # This is the identity already returned by the HTTP auth dependency.
                    old = db.get(PrintAgentToken, "old-pc")
                    assert old.ativo
                    stale_identity.set()
                    if not claim_wins:
                        assert active_lock.wait(8)
                    try:
                        return routes._claim_pending_jobs(db, old, now, limit=1)
                    except HTTPException as exc:
                        return exc.status_code
            finally:
                current_restaurante_id.reset(token)

        def transfer():
            token = current_restaurante_id.set(tenant_id)
            threading.current_thread().name = "transfer"
            try:
                with sessions() as db:
                    try:
                        return routes.transfer_primary_agent(
                            routes.TransferPrimaryAgentRequest(
                                agent_id="new-pc", previous_agent_id="old-pc",
                                old_agent_stopped_and_queue_checked=True,
                                no_other_print_routes_on_previous_agent=True),
                            BackgroundTasks(), current_user=SimpleNamespace(restaurante_id=tenant_id), db=db)
                    except HTTPException as exc:
                        return exc.status_code
            finally:
                current_restaurante_id.reset(token)

        with ThreadPoolExecutor(max_workers=2) as executor:
            claim_result = executor.submit(claim)
            try:
                assert (active_lock if claim_wins else stale_identity).wait(8)
                transfer_result = executor.submit(transfer)
                assert second_started.wait(8)
            finally:
                release_lock.set()
            if claim_wins:
                assert [job["id"] for job in claim_result.result(timeout=8)] == ["next-slip"]
                assert transfer_result.result(timeout=8) == 409
            else:
                assert transfer_result.result(timeout=8)["status"] == "transferred"
                assert claim_result.result(timeout=8) == 401
        with sessions() as db:
            assert db.get(PrintAgentToken, "old-pc").ativo is claim_wins
            assert db.get(PrintAgentToken, "new-pc").is_primary is not claim_wins
            if not claim_wins:
                new = db.get(PrintAgentToken, "new-pc")
                assert [job["id"] for job in routes._claim_pending_jobs(db, new, now, limit=1)] == ["next-slip"]
    finally:
        engine.dispose()
        with admin.begin() as db:
            db.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()


def test_exact_route_claim_and_change_cannot_split_the_same_pending_job():
    import datetime
    from fastapi import HTTPException
    from app.models import PrintAgentToken
    from app.routes.print_agents import (
        PrintDestinationRoutesRequest, _claim_pending_jobs, _release_stuck_jobs, replace_destination_routes,
    )

    raw_url = os.getenv("PRINT_TEST_DATABASE_URL")
    if not raw_url:
        pytest.skip("Requires disposable local PostgreSQL print-test service")
    url = make_url(raw_url)
    assert url.host in {"localhost", "127.0.0.1"} and url.database == "koma_print_test"
    schema = "print_route_" + uuid.uuid4().hex
    admin = create_engine(url)
    engine = create_engine(url, execution_options={"schema_translate_map": {None: schema}})
    sessions = sessionmaker(bind=engine, autoflush=False)
    now = datetime.datetime.now(datetime.timezone.utc)
    has_claim = threading.Event()
    allow_commit = threading.Event()
    put_attempted = threading.Event()
    put_loaded = threading.Event()
    target = "route-target-agent"

    @event.listens_for(engine, "connect")
    def local_search_path(connection, record):
        with connection.cursor() as cursor:
            cursor.execute(f'SET search_path TO "{schema}", public')
        connection.commit()

    def claim(agent_id, *, explicit=False):
        with sessions() as db:
            return _claim_pending_jobs(db, db.get(PrintAgentToken, agent_id), now,
                                       limit=10, explicit_endpoint=explicit)

    def clear():
        with sessions() as db:
            try:
                replace_destination_routes(
                    PrintDestinationRoutesRequest(revision=1, routes=[]),
                    SimpleNamespace(restaurante_id=99001), db,
                )
            except HTTPException as error:
                return error.status_code
            return 200

    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine, tables=[Restaurante.__table__, PrintJob.__table__, PrintAgentToken.__table__])
        with sessions.begin() as db:
            db.add(Restaurante(id=99001, nome="QA opt-in", print_destination_routing={
                "revision":1, "routes":{"BAR":{"agent_id":target, "printer_endpoint_id":"exact-spool"}},
            }))
            db.flush()
            for agent_id, primary in (("qa-main", True), (target, False)):
                db.add(PrintAgentToken(
                    id=agent_id, restaurante_id=99001, agent_id=agent_id,
                    is_primary=primary, ativo=True, token_hash=agent_id,
                    last_seen_at=now, diagnostics_updated_at=now,
                    printer_diagnostics={
                        "capabilities":["explicit_print_endpoint"],
                        "endpoints":[{"id":"exact-spool","name":"POS80","dispatchable":True,
                                      "options":{"paper_width_mm":80}}],
                        "printers":[{"name":"POS80","connection":"usb","present":True,
                                     "available":True,"configured":True}],
                    },
                ))
            db.add(PrintJob(
                restaurante_id=99001, id="routing-proof-job", source_type="pedido", source_id="synthetic",
                destination="BAR", document_type="producao", payload_text="QA",
                status="pending", idempotency_key="qa-route",
            ))

        assert claim("qa-main", explicit=True) == []  # same endpoint ID on wrong agent
        assert claim(target) == []  # old worker, despite a stale capability report
        with sessions.begin() as db:
            db.get(PrintAgentToken, target).last_seen_at = now - datetime.timedelta(minutes=5)
        assert claim(target, explicit=True) == []  # hold offline, no other printer fallback
        assert claim("qa-main", explicit=True) == []
        with sessions.begin() as db:
            db.get(PrintAgentToken, target).last_seen_at = now

        @event.listens_for(engine, "before_cursor_execute")
        def before_statement(connection, cursor, statement, params, context, many):
            if "restaurantes" in statement and "FOR UPDATE" in statement:
                if threading.current_thread().name.startswith("route-put"):
                    put_attempted.set()

        @event.listens_for(engine, "after_cursor_execute")
        def after_statement(connection, cursor, statement, params, context, many):
            name = threading.current_thread().name
            if name.startswith("route-claim") and "UPDATE " in statement and "FROM candidates" in statement:
                has_claim.set()
                assert allow_commit.wait(5)
            if name.startswith("route-put") and "restaurantes" in statement and "FOR UPDATE" in statement:
                put_loaded.set()

        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="route-claim") as claimant, \
             ThreadPoolExecutor(max_workers=1, thread_name_prefix="route-put") as operator:
            work = claimant.submit(claim, target, explicit=True)
            try:
                assert has_claim.wait(5)
                put = operator.submit(clear)
                assert put_attempted.wait(5)
                assert not put_loaded.wait(.2), "Route update must wait for the claim transaction."
            finally:
                allow_commit.set()
            [routed] = work.result(timeout=5)
            assert (routed["id"], routed["printer_endpoint_id"]) == ("routing-proof-job", "exact-spool")
            assert put.result(timeout=5) == 409
        with sessions() as db:
            job = db.get(PrintJob, "routing-proof-job")
            assert (job.agent_id, job.printer_route_agent_id, job.printer_endpoint_id) == (target, target, "exact-spool")
            assert db.get(Restaurante, 99001).print_destination_routing["revision"] == 1

        # An explicitly unsubmitted release may be reclaimed, but only by
        # the same target. An expired reservation with uncertain ACK is held.
        with sessions() as db:
            release_result = release_job_batch(
                ReleaseJobsRequest(job_ids=["routing-proof-job"]), db.get(PrintAgentToken, target), db,
            )
            assert release_result["released_job_ids"] == ["routing-proof-job"]
        assert claim("qa-main", explicit=True) == []
        [routed_again] = claim(target, explicit=True)
        assert routed_again["printer_endpoint_id"] == "exact-spool"
        with sessions.begin() as db:
            db.get(PrintJob, "routing-proof-job").claimed_at = now - datetime.timedelta(minutes=6)
            db.flush()
            assert _release_stuck_jobs(db, 99001, now) == 1
        assert claim("qa-main", explicit=True) == []
        assert claim(target, explicit=True) == []
        assert clear() == 409
        with sessions() as db:
            held = db.get(PrintJob, "routing-proof-job")
            assert held.status == "failed" and held.printer_endpoint_id == "exact-spool"
            assert "Confira o papel" in held.last_error
    finally:
        allow_commit.set()
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()
