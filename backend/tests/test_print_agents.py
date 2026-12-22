"""
Tests for print agent authentication, atomic claiming, anti-duplication, and stuck job recovery.
"""
import hashlib
import pytest
import datetime
from types import SimpleNamespace
from fastapi.testclient import TestClient
from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import create_engine, event, text
from sqlalchemy.pool import QueuePool
from sqlalchemy.orm import sessionmaker

from app.database import Base, get_db, current_restaurante_id, tenant_session_scope
from app.models import Restaurante, Usuario, PrintAgentToken, PrintJob
from app.routes import print_agents as print_agents_route
from app.routes.print_agents import hash_token
from app.security import create_access_token, get_current_user
from app.support_models import SupportOperatorUser, SupportSession
from app.main import app

OTHER_TENANT = 840_021
DB_FILE = "./test_print_agents.db"
SQLALCHEMY_DATABASE_URL = f"sqlite:///{DB_FILE}"
engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 30}
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def test_uncertain_transport_failure_is_terminal_without_consuming_retry_budget():
    with TestingSessionLocal() as db:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        job.status = "claimed"
        job.agent_id = agent.agent_id
        job.attempts = 0
        db.commit()
        result = print_agents_route.fail_job(
            job.id, print_agents_route.FailJobRequest(error="Conferir papel", failure_kind="transport_uncertain"),
            BackgroundTasks(), agent, db,
        )
        assert result["status"] == "failed"
        assert result["attempts"] == 1


@pytest.mark.parametrize("action", ["complete", "complete-batch", "fail", "retryable-fail"])
def test_print_ack_releases_request_connection_before_background_tasks(action):
    with TestingSessionLocal() as db:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        job.status = "claimed"
        job.agent_id = agent.agent_id
        job.attempts = 0 if action == "retryable-fail" else print_agents_route.MAX_ATTEMPTS - 1
        db.commit()
        background = BackgroundTasks()
        if action == "complete-batch":
            result = print_agents_route.complete_job_batch(
                print_agents_route.CompleteJobsRequest(jobs=[{"job_id": "job-1001"}]),
                background, agent, db,
            )
            assert result["confirmed_job_ids"] == ["job-1001"]
        elif action == "complete":
            result = print_agents_route.complete_job("job-1001", print_agents_route.CompleteJobRequest(), background, agent, db)
            assert result["status"] == "printed"
        else:
            result = print_agents_route.fail_job("job-1001", print_agents_route.FailJobRequest(error="test failure"), background, agent, db)
            assert result["status"] == ("pending" if action == "retryable-fail" else "failed")
        assert background.tasks
        assert not db.in_transaction(), "Expired ORM fields must not reopen SQL after ack commit"
        assert engine.pool.checkedout() == 0
        with TestingSessionLocal() as verify:
            stored = verify.query(PrintJob).filter_by(id="job-1001").one()
            assert stored.status == ("pending" if action == "retryable-fail" else "failed" if action == "fail" else "printed")


@pytest.mark.parametrize(
    "payload_text",
    [
        "TOTAL DO PEDIDO: R$ 42,00",
        "TOTAL DESTE PEDIDO: R$ 99,90",
    ],
)
def test_print_reference_does_not_treat_brl_total_as_order_number(payload_text):
    job = SimpleNamespace(
        payload_text=payload_text,
        source_type="pedido",
        source_id="pedido-sem-numero",
        document_type="producao",
    )

    reference = print_agents_route._print_job_reference(job)

    assert reference["label"] == "Pedido"
    assert reference["order_number"] is None


def test_print_reference_keeps_legacy_identity_with_explicit_hash():
    job = SimpleNamespace(
        payload_text="PEDIDO: #9516\nTOTAL DO PEDIDO: R$ 42,00",
        source_type="pedido",
        source_id="pedido-9516",
        document_type="producao",
    )

    reference = print_agents_route._print_job_reference(job)

    assert reference["label"] == "Pedido #9516"
    assert reference["order_number"] == "9516"


def test_agent_token_hash_never_matches_the_raw_secret():
    raw_token = "koma_ag_test_token"

    assert hash_token(raw_token) != raw_token
    assert hash_token(raw_token) == hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def override_get_db():
    try:
        db = TestingSessionLocal()
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def setup_database(monkeypatch):
    print_agents_route._clear_invalid_agent_token_cache()
    print_agents_route._clear_print_queue_maintenance_cache()
    print_agents_route._clear_print_history_maintenance_cache()
    def test_session_local(**kwargs):
        kwargs.pop("restaurante_id", None)
        return TestingSessionLocal()

    monkeypatch.setattr(
        print_agents_route,
        "SessionLocal",
        test_session_local,
    )
    token_var = current_restaurante_id.set(OTHER_TENANT)
    try:
        app.dependency_overrides[get_db] = override_get_db
        Base.metadata.drop_all(bind=engine)
        Base.metadata.create_all(bind=engine)
        db = TestingSessionLocal()

        db.merge(Restaurante(id=OTHER_TENANT, nome="Print Test Bistro", plano="bistro"))
        db.merge(Restaurante(id=2, nome="Print Test Bistro 2", plano="bistro"))
        db.flush()

        db.add(Usuario(
            id="2",
            restaurante_id=2,
            nome="Admin Restaurante 2",
            email="admin2@teste.local",
            cargo="admin",
            status="ativo",
        ))
        db.add(Usuario(
            id="garcom-2",
            restaurante_id=2,
            nome="Garçom Restaurante 2",
            email="garcom2@teste.local",
            cargo="garcom",
            status="ativo",
        ))

        # Agente 1 (principal) e Agente 2 (secundário)
        t1 = hash_token("token_agent_1")
        t2 = hash_token("token_agent_2")
        db.add(PrintAgentToken(id="a1", restaurante_id=OTHER_TENANT, agent_id="agent-box-1", token_hash=t1, ativo=True, is_primary=True))
        db.add(PrintAgentToken(id="a2", restaurante_id=OTHER_TENANT, agent_id="agent-box-2", token_hash=t2, ativo=True, is_primary=False))

        # Print Job pendente
        db.add(PrintJob(
            id="job-1001",
            restaurante_id=OTHER_TENANT,
            document_type="ticket_cozinha",
            destination="COZINHA",
            source_type="comanda",
            source_id="cmd-1",
            payload_text="1x X-Salada",
            status="pending",
            idempotency_key="idemp:1001"
        ))
        db.add(PrintJob(
            id="job-2001",
            restaurante_id=2,
            document_type="ticket_cozinha",
            destination="COZINHA",
            source_type="comanda",
            source_id="cmd-2",
            payload_text="1x Pedido tenant 2",
            status="pending",
            idempotency_key="idemp:2001"
        ))

        db.commit()
        db.close()
        yield
    finally:
        print_agents_route._clear_invalid_agent_token_cache()
        print_agents_route._clear_print_queue_maintenance_cache()
        print_agents_route._clear_print_history_maintenance_cache()
        current_restaurante_id.reset(token_var)
        import os
        try:
            engine.dispose()
            os.remove(DB_FILE)
        except Exception:
            pass


def jwt_headers(user_id: str, restaurante_id: int, role: str) -> dict[str, str]:
    token = create_access_token(
        subject=user_id,
        restaurante_id=restaurante_id,
        role=role,
    )
    return {"Authorization": f"Bearer {token}"}


def mark_agent_printer_ready(agent_id: str) -> None:
    now = datetime.datetime.now(datetime.timezone.utc)
    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id=agent_id).one()
        agent.last_seen_at = now
        agent.diagnostics_updated_at = now
        agent.printer_diagnostics = {
            "adapter": "linux",
            "platform": "linux",
            "capabilities": ["connect_usb"],
            "default_printer": "G250",
            "printers": [
                {
                    "name": "G250",
                    "connection": "usb",
                    "uri": "usb://GERTEC/G250",
                    "is_default": True,
                    "available": True,
                    "present": True,
                    "configured": True,
                }
            ],
            "error": None,
        }
        db.commit()
    finally:
        db.close()


def test_print_queue_recovery_probe_is_throttled_per_tenant():
    print_agents_route._clear_print_queue_maintenance_cache()
    assert print_agents_route._should_run_print_queue_maintenance(OTHER_TENANT, now_monotonic=100.0) is True
    assert print_agents_route._should_run_print_queue_maintenance(OTHER_TENANT, now_monotonic=101.0) is False
    assert print_agents_route._should_run_print_queue_maintenance(2, now_monotonic=101.0) is True
    assert print_agents_route._should_run_print_queue_maintenance(OTHER_TENANT, now_monotonic=131.0) is True


def test_print_history_maintenance_is_coalesced_per_tenant():
    print_agents_route._clear_print_history_maintenance_cache()
    background = BackgroundTasks()
    now = datetime.datetime.now(datetime.timezone.utc)

    print_agents_route._schedule_print_history_maintenance(background, OTHER_TENANT, now)
    print_agents_route._schedule_print_history_maintenance(background, OTHER_TENANT, now)
    print_agents_route._schedule_print_history_maintenance(background, 2, now)

    assert len(background.tasks) == 2


def test_invalid_agent_token_is_negative_cached_to_avoid_db_hammering():
    """A mesma credencial revogada consulta o banco só uma vez por janela de cache."""
    statements = []

    def capture_statement(_conn, _cursor, statement, _params, _context, _executemany):
        normalized = str(statement).lower()
        if "from print_agent_tokens" in normalized and "token_hash" in normalized:
            statements.append(normalized)

    event.listen(engine, "before_cursor_execute", capture_statement)
    try:
        client = TestClient(app)
        for _ in range(3):
            response = client.post(
                "/api/print-agents/jobs/claim-batch?limit=10",
                headers={"X-Agent-Token": "revoked-stale-agent-token"},
            )
            assert response.status_code == 401
    finally:
        event.remove(engine, "before_cursor_execute", capture_statement)

    assert len(statements) == 1


def test_atomic_claim_job_success():
    """Agente 1 faz o claim com sucesso."""
    mark_agent_printer_ready("a1")
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    resp = client.post("/api/print-agents/jobs/job-1001/claim", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["id"] == "job-1001"


def test_concurrent_claim_second_agent_gets_conflict():
    """Agente 2 tentando o claim do mesmo job já assumido deve receber HTTP 409 Conflict."""
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    client = TestClient(app)
    headers1 = {"X-Agent-Token": "token_agent_1"}
    headers2 = {"X-Agent-Token": "token_agent_2"}

    # Agente 1 assume o job
    resp1 = client.post("/api/print-agents/jobs/job-1001/claim", headers=headers1)
    assert resp1.status_code == 200

    # Agente 2 tenta assumir o mesmo job
    resp2 = client.post("/api/print-agents/jobs/job-1001/claim", headers=headers2)
    assert resp2.status_code == 409, f"Esperado 409 Conflict, obteve {resp2.status_code}"
    assert "já foi assumido" in resp2.json()["detail"]


def test_preassigned_pending_job_can_only_be_claimed_by_target_agent():
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    db = TestingSessionLocal()
    try:
        db.add(
            PrintJob(
                id="job-target-agent-2",
                restaurante_id=OTHER_TENANT,
                document_type="producao",
                destination="COZINHA",
                source_type="teste",
                source_id="targeted-test",
                payload_text="TESTE LOCAL",
                status="pending",
                agent_id="agent-box-2",
                idempotency_key="idemp:target-agent-2",
            )
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    agent1 = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_1"},
    )
    assert agent1.status_code == 200
    assert "job-target-agent-2" not in {item["id"] for item in agent1.json()}

    agent2 = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_2"},
    )
    assert agent2.status_code == 200
    assert "job-target-agent-2" in {item["id"] for item in agent2.json()}


def test_local_hardware_action_requires_explicit_agent_id():
    response = TestClient(app).post(
        "/api/print-agents/actions/connect-usb",
        headers=jwt_headers("2", 2, "admin"),
        json={},
    )

    assert response.status_code == 422


def test_shadow_simulator_feed_starts_now_and_never_claims_jobs():
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    initial = client.get(
        "/api/print-agents/simulator/agent-feed",
        headers=headers,
    )
    assert initial.status_code == 200
    assert initial.json()["items"] == []
    cursor = initial.json()["cursor"]
    cursor_at = datetime.datetime.fromisoformat(cursor["created_at"])

    db = TestingSessionLocal()
    try:
        db.add(
            PrintJob(
                id="job-shadow-new",
                restaurante_id=OTHER_TENANT,
                document_type="producao",
                destination="COZINHA",
                source_type="pedido",
                source_id="pedido-shadow",
                payload_text="PEDIDO #742\n1x X-Salada",
                status="pending",
                idempotency_key="idemp:shadow:new",
                created_at=cursor_at + datetime.timedelta(milliseconds=1),
            )
        )
        db.commit()
    finally:
        db.close()

    observed = client.get(
        "/api/print-agents/simulator/agent-feed",
        headers=headers,
        params={
            "after_created_at": cursor["created_at"],
            "after_id": cursor["id"],
        },
    )

    assert observed.status_code == 200
    items = observed.json()["items"]
    assert [item["id"] for item in items] == ["job-shadow-new"]
    assert items[0]["reference"] == "Pedido #742"
    assert items[0]["server_observed_latency_ms"] >= 0
    assert items[0]["physical_completion_tracking"] is False

    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-shadow-new").one()
        assert job.status == "pending"
        assert job.claimed_at is None
        assert job.agent_id is None
        assert job.printed_at is None
    finally:
        db.close()


def test_shadow_simulator_feed_rejects_invalid_cursor():
    response = TestClient(app).get(
        "/api/print-agents/simulator/agent-feed",
        headers={"X-Agent-Token": "token_agent_1"},
        params={"after_created_at": "not-a-date"},
    )

    assert response.status_code == 400


def test_claim_next_reserves_job_in_one_request():
    """Busca e claim acontecem juntos, com telemetria da fila."""
    mark_agent_printer_ready("a1")
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    response = client.post(
        "/api/print-agents/jobs/claim-next",
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["id"] == "job-1001"
    assert payload["queue_latency_ms"] >= 0
    assert payload["claimed_at"]

    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        assert job.status == "claimed"
        assert job.agent_id == "agent-box-1"
    finally:
        db.close()


def test_claim_next_expires_old_job_instead_of_printing_it(monkeypatch):
    """Uma reconexão não pode imprimir pedidos abandonados horas antes."""
    monkeypatch.setattr(
        print_agents_route,
        "PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS",
        60,
    )
    mark_agent_printer_ready("a1")
    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        job.created_at = (
            datetime.datetime.now(datetime.timezone.utc)
            - datetime.timedelta(minutes=5)
        )
        db.commit()
    finally:
        db.close()

    response = TestClient(app).post(
        "/api/print-agents/jobs/claim-next",
        headers={"X-Agent-Token": "token_agent_1"},
    )

    assert response.status_code == 200
    assert response.json() is None
    db = TestingSessionLocal()
    try:
        expired = db.query(PrintJob).filter_by(id="job-1001").one()
        assert expired.status == "cancelled"
        assert expired.agent_id is None
        assert expired.last_error.startswith("Expirado")
    finally:
        db.close()


def test_print_monitor_expires_only_authenticated_restaurant_jobs(monkeypatch):
    """A limpeza automática continua estritamente limitada ao tenant logado."""
    monkeypatch.setattr(
        print_agents_route,
        "PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS",
        60,
    )
    old_time = (
        datetime.datetime.now(datetime.timezone.utc)
        - datetime.timedelta(minutes=5)
    )
    db = TestingSessionLocal()
    try:
        db.query(PrintJob).filter(
            PrintJob.id.in_(["job-1001", "job-2001"])
        ).update({"created_at": old_time}, synchronize_session=False)
        db.commit()
    finally:
        db.close()

    response = TestClient(app).get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 200
    assert response.json()["expired_jobs"] == 1
    db = TestingSessionLocal()
    try:
        tenant_1 = db.query(PrintJob).filter_by(id="job-1001").one()
        assert tenant_1.status == "pending"
        tenant_token = current_restaurante_id.set(2)
        try:
            tenant_2 = db.query(PrintJob).filter_by(id="job-2001").one()
        finally:
            current_restaurante_id.reset(tenant_token)
        assert tenant_2.status == "cancelled"
    finally:
        db.close()


def test_claim_next_never_delivers_same_job_to_second_agent():
    """O segundo agente não recebe o job já reservado atomicamente."""
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    client = TestClient(app)
    headers1 = {"X-Agent-Token": "token_agent_1"}
    headers2 = {"X-Agent-Token": "token_agent_2"}

    first = client.post(
        "/api/print-agents/jobs/claim-next",
        headers=headers1,
    )
    second = client.post(
        "/api/print-agents/jobs/claim-next",
        headers=headers2,
    )

    assert first.status_code == 200
    assert first.json()["id"] == "job-1001"
    assert second.status_code == 200
    assert second.json() is None


def test_claim_batch_reserves_fifo_without_duplicate():
    """Uma rajada usa uma reserva HTTP e mantém a ordem da fila."""
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    now = datetime.datetime.now(datetime.timezone.utc)
    db = TestingSessionLocal()
    try:
        first = db.query(PrintJob).filter_by(id="job-1001").one()
        first.created_at = now
        for index in range(2, 4):
            db.add(
                PrintJob(
                    id=f"job-batch-{index}",
                    restaurante_id=OTHER_TENANT,
                    document_type="producao",
                    destination="COZINHA",
                    source_type="comanda",
                    source_id=f"cmd-{index}",
                    payload_text=f"Pedido {index}",
                    status="pending",
                    idempotency_key=f"idemp:batch:{index}",
                    created_at=now + datetime.timedelta(seconds=index),
                )
            )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    first_response = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_1"},
    )
    second_response = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_2"},
    )

    assert first_response.status_code == 200
    assert [
        job["id"]
        for job in first_response.json()
    ] == ["job-1001", "job-batch-2", "job-batch-3"]
    assert second_response.status_code == 200
    assert second_response.json() == []


def test_complete_batch_is_idempotent_and_agent_scoped():
    """A resposta perdida pode ser repetida sem duplicar a impressão."""
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    client = TestClient(app)
    claimed = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_1"},
    )
    assert claimed.status_code == 200
    assert [job["id"] for job in claimed.json()] == ["job-1001"]

    body = {
        "jobs": [
            {
                "job_id": "job-1001",
                "printer_name": "G250",
            }
        ]
    }
    first = client.post(
        "/api/print-agents/jobs/complete-batch",
        headers={"X-Agent-Token": "token_agent_1"},
        json=body,
    )
    repeated = client.post(
        "/api/print-agents/jobs/complete-batch",
        headers={"X-Agent-Token": "token_agent_1"},
        json=body,
    )
    wrong_agent = client.post(
        "/api/print-agents/jobs/complete-batch",
        headers={"X-Agent-Token": "token_agent_2"},
        json=body,
    )

    assert first.status_code == 200
    assert first.json()["confirmed_job_ids"] == ["job-1001"]
    assert repeated.status_code == 200
    assert repeated.json()["confirmed_job_ids"] == ["job-1001"]
    assert wrong_agent.status_code == 200
    assert wrong_agent.json()["confirmed_job_ids"] == []
    assert wrong_agent.json()["rejected_job_ids"] == ["job-1001"]

    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        assert job.status == "printed"
        assert job.printer_name == "G250"
        assert job.printed_at is not None
    finally:
        db.close()


def test_release_batch_returns_only_unprinted_jobs_to_queue():
    mark_agent_printer_ready("a1")
    client = TestClient(app)
    claimed = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10",
        headers={"X-Agent-Token": "token_agent_1"},
    )
    assert claimed.status_code == 200

    response = client.post(
        "/api/print-agents/jobs/release-batch",
        headers={"X-Agent-Token": "token_agent_1"},
        json={"job_ids": ["job-1001"]},
    )

    assert response.status_code == 200
    assert response.json()["released_job_ids"] == ["job-1001"]
    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        assert job.status == "pending"
        assert job.agent_id is None
        assert job.claimed_at is None
        assert job.attempts == 0
    finally:
        db.close()


def test_stuck_targeted_test_keeps_original_agent_assignment():
    db = TestingSessionLocal()
    try:
        stuck_time = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=10)
        db.add(
            PrintJob(
                id="job-stuck-targeted",
                restaurante_id=OTHER_TENANT,
                document_type="producao",
                destination="COZINHA",
                source_type="teste_extremo_cardapio",
                source_id="targeted-stuck",
                payload_text="TESTE LOCAL",
                status="claimed",
                claimed_at=stuck_time,
                agent_id="agent-box-2",
                idempotency_key="idemp:stuck-targeted",
            )
        )
        db.commit()

        released = print_agents_route._release_stuck_jobs(
            db,
            OTHER_TENANT,
            datetime.datetime.now(datetime.timezone.utc),
        )
        db.commit()
        job = db.get(PrintJob, "job-stuck-targeted")

        assert released >= 1
        assert job.status == "pending"
        assert job.claimed_at is None
        assert job.agent_id == "agent-box-2"
    finally:
        db.close()


def test_stuck_job_recovery():
    """Jobs em 'claimed' há mais de 5min são liberados automaticamente no /jobs/next."""
    mark_agent_printer_ready("a1")
    db = TestingSessionLocal()
    stuck_time = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=10)
    db.add(PrintJob(
        id="job-stuck-999",
        restaurante_id=OTHER_TENANT,
        document_type="ticket_caixa",
        destination="FECHAMENTO",
        source_type="comanda",
        source_id="cmd-2",
        payload_text="1x Coca-Cola",
        status="claimed",
        claimed_at=stuck_time,
        agent_id="agent-dead",
        idempotency_key="idemp:stuck999"
    ))
    db.commit()
    db.close()

    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    resp = client.get("/api/print-agents/jobs/next", headers=headers)
    assert resp.status_code == 200
    # O job travado deve ter sido liberado para 'pending' e retornado
    next_job = resp.json()
    assert next_job is not None


def test_only_heartbeat_updates_agent_last_seen():
    """Heartbeat registra presença e o último diagnóstico limitado do agente."""
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    next_response = client.get("/api/print-agents/jobs/next", headers=headers)
    assert next_response.status_code == 200

    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        assert agent.last_seen_at is None
    finally:
        db.close()

    heartbeat_response = client.post(
        "/api/print-agents/heartbeat",
        headers=headers,
        json={
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "default_printer": "G250",
                "printers": [
                    {
                        "name": "G250",
                        "connection": "usb",
                        "uri": "usb://GERTEC/G250",
                        "is_default": True,
                        "available": True,
                        "present": True,
                        "configured": True,
                    }
                ],
            }
        },
    )
    assert heartbeat_response.status_code == 200

    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        assert agent.last_seen_at is not None
        assert agent.diagnostics_updated_at is not None
        assert agent.printer_diagnostics["printers"][0]["name"] == "G250"
        assert (
            agent.printer_diagnostics["printers"][0]["connection"]
            == "usb"
        )
        assert agent.printer_diagnostics["printers"][0]["present"] is True
        assert agent.printer_diagnostics["printers"][0]["configured"] is True
    finally:
        db.close()


def test_stable_legacy_agent_prints_after_multiple_freshness_windows(monkeypatch):
    """Stable installed Windows reports must still consume jobs after >90s."""
    real_datetime = datetime.datetime
    start = real_datetime.now(datetime.timezone.utc)

    class Clock(real_datetime):
        current = start

        @classmethod
        def now(cls, tz=None):
            return cls.current if tz else cls.current.replace(tzinfo=None)

    monkeypatch.setattr(print_agents_route, "datetime", SimpleNamespace(
        **{**vars(datetime), "datetime": Clock},
    ))
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}
    report = {
        "diagnostics": {
            "adapter": "windows", "platform": "windows",
            "agent_version": "2026.09.27.1", "default_printer": "POS80 Printer",
            "printers": [{
                "name": "POS80 Printer", "connection": "usb", "uri": "USB001",
                "present": True, "configured": True, "available": True,
                "connected": False,
            }],
        },
    }
    # No sleeping, production credentials, device calls or real tenant data.
    for seconds in range(0, 181, 5):
        Clock.current = start + datetime.timedelta(seconds=seconds)
        assert client.post("/api/print-agents/heartbeat", headers=headers, json=report).status_code == 200
        with TestingSessionLocal() as db:
            agent = db.query(PrintAgentToken).filter_by(id="a1").one()
            assert print_agents_route._agent_printer_state(agent, Clock.current)["printer_dispatchable"]

    claim = client.post("/api/print-agents/jobs/claim-batch", headers=headers)
    assert claim.status_code == 200
    assert [job["id"] for job in claim.json()] == ["job-1001"]
    assert client.post("/api/print-agents/jobs/claim-batch", headers=headers).json() == []
    for _ in range(2):
        complete = client.post("/api/print-agents/jobs/job-1001/complete", headers=headers, json={"printer_name": "POS80 Printer"})
        assert complete.status_code == 200
        assert complete.json()["status"] == "printed"
    assert client.post("/api/print-agents/jobs/claim-batch", headers=headers).json() == []
    with TestingSessionLocal() as db:
        assert db.query(PrintJob).filter_by(id="job-1001").one().status == "printed"
    other_tenant = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            assert db.query(PrintJob).filter_by(id="job-2001").one().status == "pending"
    finally:
        current_restaurante_id.reset(other_tenant)


@pytest.mark.parametrize("age_seconds,diagnostics_age_seconds,send_diagnostics,expected_commits", [
    (5, 5, True, 0),
    (25, 25, True, 1),
    (100, 100, True, 1),
    (100, 100, False, 1),
    (5, 100, True, 1),
])
def test_heartbeat_keeps_unchanged_printer_report_fresh_without_idle_commits(
    monkeypatch, age_seconds, diagnostics_age_seconds, send_diagnostics, expected_commits,
):
    now = datetime.datetime.now(datetime.timezone.utc)
    previous = now - datetime.timedelta(seconds=age_seconds)
    previous_diagnostics = now - datetime.timedelta(seconds=diagnostics_age_seconds)
    report = print_agents_route.PrinterDiagnosticsReport(
        adapter="linux", platform="linux", default_printer="G250",
        printers=[{
            "name": "G250", "connection": "usb", "present": True,
            "configured": True, "available": True,
        }],
    )
    with TestingSessionLocal() as db:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        agent.last_seen_at = previous
        agent.diagnostics_updated_at = previous_diagnostics
        agent.printer_diagnostics = report.model_dump()
        db.commit()
        commit = db.commit
        committed = []

        def record_commit():
            committed.append(True)
            commit()

        monkeypatch.setattr(db, "commit", record_commit)
        print_agents_route.agent_heartbeat(
            BackgroundTasks(),
            print_agents_route.HeartbeatRequest(
                diagnostics=report if send_diagnostics else None,
            ),
            agent, db,
        )
        assert len(committed) == expected_commits

    with TestingSessionLocal() as db:
        stored = db.query(PrintAgentToken).filter_by(id="a1").one()
        updated = print_agents_route._as_utc(stored.diagnostics_updated_at)
        if send_diagnostics and expected_commits:
            assert updated >= now
        else:
            assert updated == previous_diagnostics
        state = print_agents_route._agent_printer_state(stored, now)
        assert state["printer_ready"] is send_diagnostics


def test_heartbeat_accepts_bluetooth_spp_diagnostics_without_marking_usb_ready():
    client = TestClient(app)
    headers = {"X-Agent-Token": "token_agent_1"}

    response = client.post(
        "/api/print-agents/heartbeat",
        headers=headers,
        json={
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "default_printer": None,
                "printers": [
                    {
                        "name": "KA-1445",
                        "connection": "bluetooth",
                        "uri": "bluetooth://86:67:7A:6B:30:C4",
                        "address": "86:67:7A:6B:30:C4",
                        "is_default": False,
                        "available": False,
                        "present": False,
                        "configured": True,
                        "paired": True,
                        "trusted": True,
                        "connected": False,
                        "spp": True,
                    }
                ],
            }
        },
    )

    assert response.status_code == 200

    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        printer = agent.printer_diagnostics["printers"][0]
        assert printer["name"] == "KA-1445"
        assert printer["connection"] == "bluetooth"
        assert printer["paired"] is True
        assert printer["trusted"] is True
        assert printer["spp"] is True
        state = print_agents_route._agent_printer_state(
            agent,
            datetime.datetime.now(datetime.timezone.utc),
        )
        assert state["printer_ready"] is False
        assert state["physical_printer_present"] is False
        assert state["ready_printer_count"] == 0
        assert state["supports_usb_commands"] is False
    finally:
        db.close()


def test_heartbeat_broadcasts_only_when_presence_or_printer_changes(monkeypatch):
    events = []

    async def capture_broadcast(message, *args, **kwargs):
        events.append((message, args, kwargs))

    monkeypatch.setattr(
        print_agents_route.manager,
        "broadcast",
        capture_broadcast,
    )
    client = TestClient(app)
    diagnostics = {
        "adapter": "linux",
        "platform": "linux",
        "default_printer": "G250",
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "uri": "usb://GERTEC/G250",
                "is_default": True,
                "available": True,
                "present": True,
                "configured": True,
            }
        ],
    }

    first = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "token_agent_1"},
        json={"diagnostics": diagnostics},
    )
    second = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "token_agent_1"},
        json={"diagnostics": diagnostics},
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert len(events) == 1
    message, _, kwargs = events[0]
    assert message == {"event": "print_monitor_updated"}
    assert kwargs["restaurante_id"] == OTHER_TENANT
    assert kwargs["target_audience"] == "internal"


def test_legacy_heartbeat_without_body_remains_accepted():
    client = TestClient(app)

    response = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "token_agent_1"},
    )

    assert response.status_code == 200


def test_claim_next_keeps_job_pending_without_physical_printer():
    client = TestClient(app)

    response = client.post(
        "/api/print-agents/jobs/claim-next",
        headers={"X-Agent-Token": "token_agent_1"},
    )

    assert response.status_code == 200
    assert response.json() is None
    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter_by(id="job-1001").one()
        assert job.status == "pending"
        assert job.agent_id is None
    finally:
        db.close()


def test_print_test_is_rejected_without_physical_printer():
    client = TestClient(app)

    response = client.post(
        "/api/print-agents/jobs/inject",
        headers=jwt_headers("2", 2, "admin"),
        json={
            "source_type": "teste_painel",
            "source_id": "teste-sem-usb",
            "payload_text": "TESTE REAL DO KÔMA PRINT",
        },
    )

    assert response.status_code == 409
    assert "nenhuma impressora física" in response.json()["detail"]


def test_print_test_is_enqueued_with_recent_ready_printer():
    now = datetime.datetime.now(datetime.timezone.utc)
    db = TestingSessionLocal()
    try:
        agent = PrintAgentToken(
            id="a-ready-tenant-2",
            restaurante_id=2,
            agent_id="agent-ready-tenant-2",
            token_hash=hash_token("ready-token"),
            ativo=True,
            last_seen_at=now,
            diagnostics_updated_at=now,
            printer_diagnostics={
                "adapter": "linux",
                "platform": "linux",
                "printers": [
                    {
                        "name": "G250",
                        "connection": "usb",
                        "uri": "usb://GERTEC/G250",
                        "is_default": True,
                        "available": True,
                        "present": True,
                        "configured": True,
                    }
                ],
            },
        )
        db.add(agent)
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    response = client.post(
        "/api/print-agents/jobs/inject",
        headers=jwt_headers("2", 2, "admin"),
        json={
            "source_type": "teste_painel",
            "source_id": "teste-com-usb",
            "payload_text": "TESTE REAL DO KÔMA PRINT",
        },
    )

    assert response.status_code == 200
    assert response.json()["status"] == "enqueued"


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        (
            "/api/print-agents/jobs/inject",
            {"payload_text": "teste sem permissão"},
        ),
        (
            "/api/print-agents/register",
            {"agent_id": "agent-sem-permissao"},
        ),
        (
            "/api/print-agents/jobs/job-2001/reprint",
            None,
        ),
    ],
)
def test_admin_print_routes_reject_garcom(path, payload):
    client = TestClient(app)
    headers = jwt_headers("garcom-2", 2, "garcom")

    response = client.post(path, headers=headers, json=payload)

    assert response.status_code == 403


def test_inject_uses_tenant_from_authenticated_user_id_2():
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")

    response = client.post(
        "/api/print-agents/jobs/inject",
        headers=headers,
        json={"payload_text": "pedido do restaurante 2"},
    )

    assert response.status_code == 200
    assert response.json()["restaurante_id"] == 2

    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        job = db.query(PrintJob).filter(PrintJob.id == response.json()["job_id"]).one()
        assert job.restaurante_id == 2
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)


def test_inject_rejects_cross_tenant_override_for_user_id_2():
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")

    response = client.post(
        "/api/print-agents/jobs/inject",
        headers=headers,
        json={
            "restaurante_id": OTHER_TENANT,
            "payload_text": "tentativa de cruzar tenant",
        },
    )

    assert response.status_code == 403


def test_register_and_reprint_stay_in_authenticated_tenant_2():
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")

    register_response = client.post(
        "/api/print-agents/register",
        headers=headers,
        json={"agent_id": "agent-restaurante-2"},
    )
    assert register_response.status_code == 200
    assert register_response.json()["restaurante_id"] == 2

    cross_tenant_response = client.post(
        "/api/print-agents/jobs/job-1001/reprint",
        headers=headers,
    )
    assert cross_tenant_response.status_code == 404

    reprint_response = client.post(
        "/api/print-agents/jobs/job-2001/reprint",
        headers=headers,
    )
    assert reprint_response.status_code == 200

    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        reprint = db.query(PrintJob).filter(
            PrintJob.id == reprint_response.json()["new_job_id"]
        ).one()
        assert reprint.restaurante_id == 2
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)


def test_monitor_manual_reprint_coalesces_live_and_recent_copy_but_allows_later_copy():
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")
    path = "/api/print-agents/jobs/job-2001/reprint"

    def request_copy(path_override=path):
        response = client.post(path_override, headers=headers)
        assert response.status_code == 200
        return response.json()

    first = request_copy()
    assert first["status"] == "created"  # even while the automatic original is pending
    assert first["new_job_id"] != "job-2001"
    expected_reuse = {**first, "status": "already_queued"}
    assert request_copy() == expected_reuse
    tenant = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            original = db.get(PrintJob, "job-2001")
            copy = db.get(PrintJob, first["new_job_id"])
            assert original.status == "pending"
            for attr in (
                "restaurante_id", "document_type", "destination", "source_type",
                "source_id", "payload_text",
            ):
                assert getattr(copy, attr) == getattr(original, attr)

        for status in ("claimed", "printing", "printed"):
            with TestingSessionLocal() as db:
                copy = db.get(PrintJob, first["new_job_id"])
                copy.status = status
                if status == "printed":
                    copy.printed_at = datetime.datetime.now(datetime.timezone.utc)
                db.commit()
            assert request_copy() == expected_reuse

        # Selecting the fresh copy directly must not bypass the cooldown.
        manual_copy_path = f'/api/print-agents/jobs/{first["new_job_id"]}/reprint'
        assert request_copy(manual_copy_path) == expected_reuse
        with TestingSessionLocal() as db:
            copy = db.get(PrintJob, first["new_job_id"])
            copy.printed_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(
                seconds=91,
            )
            db.commit()

        later = request_copy(manual_copy_path)
        assert later["status"] == "created"
        assert later["new_job_id"] != first["new_job_id"]
        assert request_copy() == {**later, "status": "already_queued"}
        with TestingSessionLocal() as db:
            assert db.query(PrintJob).filter(
                PrintJob.restaurante_id == 2,
                PrintJob.idempotency_key.startswith("reprint:"),
            ).count() == 2
    finally:
        current_restaurante_id.reset(tenant)


def test_monitor_manual_reprint_keeps_tenants_destinations_and_changed_payloads_distinct():
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")
    source_id = "cmd-2"
    payload = "1x Pedido tenant 2"
    for tenant, job_id, destination, content, key in (
        (OTHER_TENANT, "other-tenant-manual-copy", "COZINHA", payload, "reprint:legacy:1"),
        (2, "other-destination-original", "BAR", payload, "original:bar"),
        (2, "other-content-original", "COZINHA", "2x Pedido tenant 2", "original:changed"),
    ):
        current_tenant = current_restaurante_id.set(tenant)
        try:
            with TestingSessionLocal() as db:
                db.add(PrintJob(
                    id=job_id, restaurante_id=tenant, document_type="ticket_cozinha",
                    destination=destination, source_type="comanda", source_id=source_id,
                    payload_text=content, idempotency_key=key, status="pending",
                ))
                db.commit()
        finally:
            current_restaurante_id.reset(current_tenant)

    seen = set()
    for job_id in ("job-2001", "other-destination-original", "other-content-original"):
        path = f"/api/print-agents/jobs/{job_id}/reprint"
        created = client.post(path, headers=headers)
        assert created.status_code == 200
        data = created.json()
        assert data["status"] == "created"
        assert data["new_job_id"] not in seen
        seen.add(data["new_job_id"])

        duplicate = client.post(path, headers=headers)
        assert duplicate.status_code == 200
        assert duplicate.json() == {**data, "status": "already_queued"}


def test_monitor_reprints_keep_distinct_actions_and_deduplicate_exact_replay():
    client = TestClient(app)
    path = "/api/print-agents/jobs/job-2001/reprint"
    headers = jwt_headers("2", 2, "admin")
    key_a = "print-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
    key_b = "print-bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
    def post(key, url=path):
        return client.post(url, headers={**headers, "Idempotency-Key": key})

    first = post(key_a)
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "created"
    second = post(key_b)
    assert second.status_code == 200, second.text
    assert second.json()["status"] == "created"
    assert first.json()["new_job_id"] != second.json()["new_job_id"]
    assert post(key_a).json() == {**first.json(), "status": "already_requested"}
    assert post(key_b).json() == {**second.json(), "status": "already_requested"}
    assert post("unsafe").status_code == 422
    assert post(key_a, "/api/print-agents/jobs/job-1001/reprint").status_code == 404

    tenant = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            original = db.get(PrintJob, "job-2001")
            for result in (first, second):
                copy = db.get(PrintJob, result.json()["new_job_id"])
                assert (copy.source_id, copy.payload_text, copy.destination) == (
                    original.source_id, original.payload_text, original.destination,
                )
            original.payload_text = ""
            db.commit()
    finally:
        current_restaurante_id.reset(tenant)
    assert post(key_a).json() == {**first.json(), "status": "already_requested"}
    assert post("print-cccccccc-cccc-4ccc-accc-cccccccccccc").status_code == 410


@pytest.mark.parametrize("source", ["teste_extremo_cardapio", "teste_extremo_garcom", "teste_impressao"])
def test_historical_tests_are_not_reprinted_as_generic_jobs(source):
    original = "job-2001"
    tenant = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            job = db.get(PrintJob, original)
            job.source_type = source
            job.status = "failed"
            job.agent_id = "agent-target-device"
            db.commit()
    finally:
        current_restaurante_id.reset(tenant)
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")
    blocked = client.post(f"/api/print-agents/jobs/{original}/reprint", headers=headers)
    assert blocked.status_code == 410
    retried = client.post("/api/print-agents/jobs/retry-batch", headers=headers, json={"job_ids": [original]})
    assert retried.status_code == 200
    assert retried.json()["retried_job_ids"] == ([original] if source == "teste_impressao" else [])


@pytest.mark.parametrize("hour,minute", [(15, 0), (3, 3)])
def test_print_monitor_reports_tenant_health_delays_and_spooler_state(monkeypatch, hour, minute):
    from types import SimpleNamespace

    now = datetime.datetime(2026, 12, 22, hour, minute, tzinfo=datetime.timezone.utc)

    class MonitorClock(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz is not None else now.replace(tzinfo=None)

    monkeypatch.setattr(print_agents_route, "datetime", SimpleNamespace(
        datetime=MonitorClock, timedelta=datetime.timedelta, timezone=datetime.timezone,
        time=datetime.time,
    ))
    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        # O job da fixture também precisa usar o relógio do cenário.
        db.get(PrintJob, "job-2001").created_at = now
        db.add(PrintAgentToken(
            id="agent-online-2",
            restaurante_id=2,
            agent_id="desktop-caixa-2",
            token_hash=hash_token("online-agent-token"),
            ativo=True,
            last_seen_at=now - datetime.timedelta(seconds=20),
            printer_diagnostics={
                "adapter": "linux",
                "platform": "linux",
                "default_printer": "G250",
                "printers": [
                    {
                        "name": "G250",
                        "connection": "usb",
                        "uri": "usb://GERTEC/G250",
                        "is_default": True,
                        "available": True,
                    }
                ],
                "error": None,
            },
            diagnostics_updated_at=now - datetime.timedelta(seconds=20),
        ))
        db.add(PrintAgentToken(
            id="agent-offline-2",
            restaurante_id=2,
            agent_id="desktop-antigo-2",
            token_hash=hash_token("offline-agent-token"),
            ativo=True,
            last_seen_at=now - datetime.timedelta(minutes=10),
        ))
        db.add(PrintJob(
            id="job-delayed-2",
            restaurante_id=2,
            document_type="producao",
            destination="COZINHA",
            source_type="pedido",
            source_id="pedido-atrasado",
            payload_text="1x pedido atrasado",
            status="pending",
            idempotency_key="idemp:delayed:2",
            created_at=now - datetime.timedelta(minutes=5),
        ))
        db.add(PrintJob(
            id="job-printed-2",
            restaurante_id=2,
            document_type="fechamento",
            destination="FECHAMENTO",
            source_type="comanda",
            source_id="mesa-2",
            payload_text=(
                "KÔMA\n"
                "PEDIDO: #305                 MESA: 3\n"
                "TOTAL GERAL DA MESA: R$ 42,00"
            ),
            status="printed",
            idempotency_key="idemp:printed:2",
            agent_id="desktop-caixa-2",
            printer_name="G250",
            created_at=now - datetime.timedelta(minutes=2),
            printed_at=now - datetime.timedelta(minutes=1),
        ))
        db.add(PrintJob(
            id="job-production-reference-2",
            restaurante_id=2,
            document_type="producao",
            destination="COZINHA",
            source_type="pedido",
            source_id="c-98929afa",
            payload_text=(
                "KÔMA\n"
                "PED #9516                       MESA 2\n"
                "CONSUMO NO LOCAL"
            ),
            status="cancelled",
            idempotency_key="idemp:reference:2",
            created_at=now - datetime.timedelta(minutes=3),
        ))
        db.add(PrintJob(
            id="job-auto-origin-2",
            restaurante_id=2,
            document_type="producao",
            destination="BAR",
            source_type="lancamento",
            source_id="l-auto-origin-2",
            payload_text="PEDIDO #50\nVIA: BAR",
            status="pending",
            idempotency_key="universal:auto:l-auto-origin-2:bar",
            created_at=now - datetime.timedelta(seconds=30),
        ))
        db.add(PrintJob(
            id="job-manual-reprint-origin-2",
            restaurante_id=2,
            document_type="producao",
            destination="COZINHA",
            source_type="reimpressao",
            source_id="c-manual-reprint-2",
            payload_text="PEDIDO #43\nREIMPRESSÃO",
            status="pending",
            idempotency_key=(
                "universal:reimpressao:c-manual-reprint-2:"
                "cozinha:20260920202952000000"
            ),
            created_at=now - datetime.timedelta(seconds=20),
        ))
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    client = TestClient(app)
    response = client.get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["summary"]["online_agents"] == 1
    assert payload["summary"]["active_agents"] == 2
    assert payload["summary"]["delayed"] == 1
    assert payload["physical_completion_tracking"] is False
    assert payload["summary"]["queue_origins"]["automatic"] >= 1
    assert payload["summary"]["queue_origins"]["manual_reprint"] >= 1

    queue_jobs = {job["id"]: job for job in payload["queue_jobs"]}
    assert queue_jobs["job-auto-origin-2"]["origin_kind"] == "automatic"
    assert queue_jobs["job-auto-origin-2"]["origin_label"] == "Automática"
    assert queue_jobs["job-auto-origin-2"]["is_reprint"] is False
    assert (
        queue_jobs["job-manual-reprint-origin-2"]["origin_kind"]
        == "manual_reprint"
    )
    assert (
        queue_jobs["job-manual-reprint-origin-2"]["origin_label"]
        == "Reimpressão manual"
    )
    assert queue_jobs["job-manual-reprint-origin-2"]["is_reprint"] is True

    agent_ids = {agent["agent_id"] for agent in payload["agents"]}
    assert agent_ids == {"desktop-caixa-2", "desktop-antigo-2"}
    online_agent = next(
        agent
        for agent in payload["agents"]
        if agent["agent_id"] == "desktop-caixa-2"
    )
    assert (
        online_agent["printer_diagnostics"]["printers"][0]["name"]
        == "G250"
    )
    assert online_agent["diagnostics_updated_at"] is not None

    jobs = {job["id"]: job for job in payload["jobs"]}
    assert queue_jobs["job-2001"]["delayed"] is False
    assert "job-1001" not in jobs
    # Active queue spans local midnight; the legacy jobs list is day-scoped.
    assert queue_jobs["job-delayed-2"]["delayed"] is True
    assert queue_jobs["job-delayed-2"]["status"] == "pending"
    if hour == 3:
        assert "job-delayed-2" not in jobs
    assert jobs["job-printed-2"]["display_status"] == "spooler_accepted"
    assert jobs["job-printed-2"]["physical_confirmation"] == "not_available"
    assert jobs["job-printed-2"]["can_reprint"] is True
    assert jobs["job-printed-2"]["reference"] == "Pedido #305 · Mesa 3"
    assert jobs["job-printed-2"]["order_number"] == "305"
    assert jobs["job-printed-2"]["table_number"] == "3"
    assert (
        jobs["job-production-reference-2"]["reference"]
        == "Pedido #9516 · Mesa 2"
    )
    latest_success = payload["latest_spooler_success"]
    assert latest_success["job_id"] == "job-printed-2"
    assert latest_success["reference"] == "Pedido #305 · Mesa 3"
    assert latest_success["printer_name"] == "G250"
    assert latest_success["printed_at"] == jobs["job-printed-2"]["printed_at"]
    assert 0 <= latest_success["age_seconds"] < 120


def test_print_monitor_rejects_waiter():
    client = TestClient(app)

    response = client.get(
        "/api/print-agents/monitor",
        headers=jwt_headers("garcom-2", 2, "garcom"),
    )

    assert response.status_code == 403


def test_admin_can_connect_usb_and_agent_reports_result():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        db.add(PrintAgentToken(
            id="agent-command-2",
            restaurante_id=2,
            agent_id="desktop-command-2",
            token_hash=hash_token("command-agent-token"),
            ativo=True,
            last_seen_at=now,
            printer_diagnostics={
                "adapter": "linux",
                "platform": "linux",
                "capabilities": ["connect_usb"],
                "printers": [],
                "default_printer": None,
                "error": None,
            },
            diagnostics_updated_at=now,
        ))
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    client = TestClient(app)
    requested = client.post(
        "/api/print-agents/actions/connect-usb",
        headers=jwt_headers("2", 2, "admin"),
        json={
            "agent_id": "desktop-command-2",
            "printer_name": "G250",
            "printer_uri": "usb://GERTEC/G250",
        },
    )

    assert requested.status_code == 200
    command = requested.json()["command"]
    assert command["action"] == "connect_usb"
    assert command["printer_name"] == "G250"

    heartbeat = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "command-agent-token"},
        json={},
    )
    assert heartbeat.status_code == 200
    assert heartbeat.json()["command"]["id"] == command["id"]

    completed = client.post(
        f"/api/print-agents/actions/{command['id']}/complete",
        headers={"X-Agent-Token": "command-agent-token"},
        json={
            "success": True,
            "code": "usb_connected",
            "message": "Impressora USB conectada e pronta para uso.",
            "printer_name": "G250",
            "diagnostics": {
                "adapter": "linux",
                "platform": "linux",
                "capabilities": ["connect_usb"],
                "default_printer": "G250",
                "printers": [
                    {
                        "name": "G250",
                        "connection": "usb",
                        "uri": "usb://GERTEC/G250",
                        "is_default": True,
                        "available": True,
                        "present": True,
                        "configured": True,
                    }
                ],
                "error": None,
            },
        },
    )
    assert completed.status_code == 200

    repeated = client.post(
        f"/api/print-agents/actions/{command['id']}/complete",
        headers={"X-Agent-Token": "command-agent-token"},
        json={
            "success": True,
            "code": "usb_connected",
            "message": "Impressora USB conectada e pronta para uso.",
            "printer_name": "G250",
        },
    )
    assert repeated.status_code == 200
    assert repeated.json()["status"] == "already_completed"

    monitor = client.get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )
    assert monitor.status_code == 200
    agent = next(
        item
        for item in monitor.json()["agents"]
        if item["agent_id"] == "desktop-command-2"
    )
    assert agent["pending_command"] is None
    assert agent["last_command_result"]["id"] == command["id"]
    assert agent["last_command_result"]["success"] is True
    assert agent["printer_ready"] is True


def test_admin_can_request_isolated_bluetooth_test_without_usb_readiness():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        db.add(PrintAgentToken(
            id="agent-bluetooth-2",
            restaurante_id=2,
            agent_id="desktop-bluetooth-2",
            token_hash=hash_token("bluetooth-agent-token"),
            ativo=True,
            last_seen_at=now,
            printer_diagnostics={
                "agent_version": "2026.09.22.2",
                "adapter": "linux",
                "platform": "linux",
                "capabilities": ["connect_usb", "test_bluetooth"],
                "default_printer": "KA-1445",
                "printers": [
                    {
                        "name": "KA-1445",
                        "connection": "bluetooth",
                        "uri": "bluetooth://86:67:7A:6B:30:C4",
                        "address": "86:67:7A:6B:30:C4",
                        "cups_queue": "Kapbom",
                        "is_default": True,
                        "available": True,
                        "present": True,
                        "configured": True,
                        "paired": True,
                        "trusted": True,
                        "connected": False,
                        "reachable": True,
                        "spp": True,
                    }
                ],
                "error": None,
            },
            diagnostics_updated_at=now,
        ))
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    client = TestClient(app)
    requested = client.post(
        "/api/print-agents/actions/test-bluetooth",
        headers=jwt_headers("2", 2, "admin"),
        json={
            "agent_id": "desktop-bluetooth-2",
            "printer_name": "KA-1445",
            "printer_uri": "bluetooth://86:67:7A:6B:30:C4",
        },
    )

    assert requested.status_code == 200
    command = requested.json()["command"]
    assert command["action"] == "test_bluetooth"
    assert command["printer_name"] == "KA-1445"

    heartbeat = client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "bluetooth-agent-token"},
        json={},
    )
    assert heartbeat.status_code == 200
    assert heartbeat.json()["command"]["id"] == command["id"]

    completed = client.post(
        f"/api/print-agents/actions/{command['id']}/complete",
        headers={"X-Agent-Token": "bluetooth-agent-token"},
        json={
            "success": True,
            "code": "bluetooth_test_sent",
            "message": "Teste Bluetooth enviado ao sistema de impressão.",
            "printer_name": "KA-1445",
            "diagnostics": {
                "agent_version": "2026.09.22.2",
                "adapter": "linux",
                "platform": "linux",
                "capabilities": ["connect_usb", "test_bluetooth"],
                "default_printer": "KA-1445",
                "printers": [
                    {
                        "name": "KA-1445",
                        "connection": "bluetooth",
                        "uri": "bluetooth://86:67:7A:6B:30:C4",
                        "address": "86:67:7A:6B:30:C4",
                        "cups_queue": "Kapbom",
                        "is_default": True,
                        "available": True,
                        "present": True,
                        "configured": True,
                        "paired": True,
                        "trusted": True,
                        "connected": False,
                        "reachable": True,
                        "spp": True,
                    }
                ],
                "error": None,
            },
        },
    )
    assert completed.status_code == 200

    monitor = client.get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )
    assert monitor.status_code == 200
    agent = next(
        item
        for item in monitor.json()["agents"]
        if item["agent_id"] == "desktop-bluetooth-2"
    )
    assert agent["supports_bluetooth_test"] is True
    assert agent["printer_ready"] is True
    assert agent["physical_printer_present"] is True
    assert agent["last_command_result"]["success"] is True


def test_usb_connection_rejects_legacy_agent_without_command_support():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        db.add(PrintAgentToken(
            id="legacy-agent-2",
            restaurante_id=2,
            agent_id="legacy-desktop-2",
            token_hash=hash_token("legacy-agent-token"),
            ativo=True,
            last_seen_at=now,
            printer_diagnostics={
                "adapter": "linux",
                "platform": "linux",
                "printers": [],
                "default_printer": None,
                "error": None,
            },
            diagnostics_updated_at=now,
        ))
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).post(
        "/api/print-agents/actions/connect-usb",
        headers=jwt_headers("2", 2, "admin"),
        json={"agent_id": "legacy-desktop-2"},
    )

    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "conexão USB" in detail
    assert "agente" not in detail.casefold()
    assert "versão" not in detail.casefold()
    assert "desatualizado" not in detail.casefold()


def test_print_monitor_expires_usb_command_without_agent_heartbeat(
    monkeypatch,
):
    monkeypatch.setattr(
        print_agents_route,
        "AGENT_COMMAND_TIMEOUT_SECONDS",
        1,
    )
    now = datetime.datetime.now(datetime.timezone.utc)
    command_id = "usb_stale_command"
    tenant_token = current_restaurante_id.set(2)
    db = TestingSessionLocal()
    try:
        db.add(PrintAgentToken(
            id="stale-command-agent-2",
            restaurante_id=2,
            agent_id="stale-command-desktop-2",
            token_hash=hash_token("stale-command-token"),
            ativo=True,
            last_seen_at=now,
            printer_diagnostics={
                "adapter": "linux",
                "platform": "linux",
                "capabilities": ["connect_usb"],
                "printers": [],
                "default_printer": None,
                "error": None,
            },
            diagnostics_updated_at=now,
            pending_command={
                "id": command_id,
                "action": "connect_usb",
                "requested_at": (
                    now - datetime.timedelta(seconds=5)
                ).isoformat(),
            },
            command_requested_at=(
                now - datetime.timedelta(seconds=5)
            ),
        ))
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 200
    assert response.json()["command_timeout_seconds"] == 1
    agent = next(
        item
        for item in response.json()["agents"]
        if item["agent_id"] == "stale-command-desktop-2"
    )
    assert agent["pending_command"] is None
    assert agent["last_command_result"]["id"] == command_id
    assert agent["last_command_result"]["code"] == "command_expired"
    assert agent["last_command_result"]["success"] is False


def test_usb_connection_action_is_tenant_scoped_and_rejects_waiter():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(OTHER_TENANT)
    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        agent.last_seen_at = now
        db.commit()
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    client = TestClient(app)
    cross_tenant = client.post(
        "/api/print-agents/actions/connect-usb",
        headers=jwt_headers("2", 2, "admin"),
        json={"agent_id": "agent-box-1"},
    )
    waiter = client.post(
        "/api/print-agents/actions/connect-usb",
        headers=jwt_headers("garcom-2", 2, "garcom"),
        json={},
    )

    assert cross_tenant.status_code == 404
    assert waiter.status_code == 403


@pytest.fixture
def print_history_noon(monkeypatch):
    # The rolling minute fixtures must stay inside one operational day,
    # including when CI runs immediately after midnight in São Paulo.
    now = datetime.datetime(2026, 1, 15, 15, tzinfo=datetime.timezone.utc)

    class HistoryDateTime(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz else now.replace(tzinfo=None)

    clock = SimpleNamespace(**vars(datetime))
    clock.datetime = HistoryDateTime
    monkeypatch.setattr(print_agents_route, "datetime", clock)
    return now


def test_print_monitor_shows_only_the_latest_20_jobs_from_today(print_history_noon):
    now = print_history_noon
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            existing = db.query(PrintJob).filter_by(id="job-2001").one()
            existing.created_at = now - datetime.timedelta(minutes=1)
            for index in range(25):
                db.add(
                    PrintJob(
                        id=f"job-today-{index:02d}",
                        restaurante_id=2,
                        document_type="fechamento",
                        destination="FECHAMENTO",
                        source_type="comanda",
                        source_id=f"mesa-{index}",
                        payload_text=f"MESA {index}",
                        status="printed",
                        idempotency_key=f"idemp:today:{index}",
                        created_at=now - datetime.timedelta(
                            minutes=index + 2
                        ),
                        printed_at=now - datetime.timedelta(
                            minutes=index + 1
                        ),
                    )
                )
            db.add(
                PrintJob(
                    id="job-yesterday",
                    restaurante_id=2,
                    document_type="fechamento",
                    destination="FECHAMENTO",
                    source_type="comanda",
                    source_id="mesa-antiga",
                    payload_text="MESA ANTIGA",
                    status="printed",
                    idempotency_key="idemp:yesterday",
                    created_at=now - datetime.timedelta(days=1),
                    printed_at=now - datetime.timedelta(days=1),
                )
            )
            db.commit()
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["history_limit"] == 20
    assert len(payload["jobs"]) == 20
    assert "job-yesterday" not in {
        job["id"]
        for job in payload["jobs"]
    }


def test_print_monitor_keeps_recovery_queue_separate_from_history():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            db.add_all([
                PrintJob(
                    id="job-recovery-pending",
                    restaurante_id=2,
                    document_type="producao",
                    destination="COZINHA",
                    source_type="pedido",
                    source_id="pending",
                    payload_text="PENDENTE",
                    status="pending",
                    idempotency_key="recovery:pending",
                    created_at=now - datetime.timedelta(hours=4),
                ),
                PrintJob(
                    id="job-recovery-failed",
                    restaurante_id=2,
                    document_type="producao",
                    destination="COZINHA",
                    source_type="pedido",
                    source_id="failed",
                    payload_text="FALHOU",
                    status="failed",
                    attempts=3,
                    idempotency_key="recovery:failed",
                    created_at=now - datetime.timedelta(hours=3),
                ),
            ])
            db.commit()
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).get(
        "/api/print-agents/monitor",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["queue_limit"] == 50
    queue_ids = [job["id"] for job in payload["queue_jobs"]]
    assert "job-recovery-pending" in queue_ids
    assert "job-recovery-failed" in queue_ids
    assert "job-recovery-pending" not in {
        job["id"] for job in payload["history_jobs"]
    }


def test_retry_batch_reuses_failed_job_without_creating_duplicate():
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            db.add(
                PrintJob(
                    id="job-retry-original",
                    restaurante_id=2,
                    document_type="producao",
                    destination="COZINHA",
                    source_type="pedido",
                    source_id="retry",
                    payload_text="CUPOM REAL",
                    status="failed",
                    attempts=3,
                    agent_id="agent-box-2",
                    idempotency_key="retry:original",
                )
            )
            db.commit()
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).post(
        "/api/print-agents/jobs/retry-batch",
        headers=jwt_headers("2", 2, "admin"),
        json={"job_ids": ["job-retry-original"]},
    )

    assert response.status_code == 200
    assert response.json()["retried_job_ids"] == ["job-retry-original"]
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            job = db.query(PrintJob).filter_by(id="job-retry-original").one()
            assert job.status == "pending"
            assert job.attempts == 0
            assert job.agent_id is None
            assert db.query(PrintJob).filter_by(
                idempotency_key="retry:original"
            ).count() == 1
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)


def test_history_maintenance_compacts_old_payloads_but_keeps_queue(print_history_noon):
    now = print_history_noon
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            for index in range(23):
                db.add(
                    PrintJob(
                        id=f"job-retention-{index:02d}",
                        restaurante_id=2,
                        document_type="fechamento",
                        destination="FECHAMENTO",
                        source_type="comanda",
                        source_id=f"mesa-{index}",
                        payload_text=f"CUPOM COMPLETO {index}",
                        status="printed",
                        idempotency_key=f"idemp:retention:{index}",
                        created_at=now - datetime.timedelta(minutes=index),
                        printed_at=now - datetime.timedelta(minutes=index),
                    )
                )
            db.add(
                PrintJob(
                    id="job-retention-yesterday",
                    restaurante_id=2,
                    document_type="fechamento",
                    destination="FECHAMENTO",
                    source_type="comanda",
                    source_id="mesa-yesterday",
                    payload_text="CUPOM DE ONTEM",
                    status="printed",
                    idempotency_key="idemp:retention:yesterday",
                    created_at=now - datetime.timedelta(days=1),
                    printed_at=now - datetime.timedelta(days=1),
                )
            )
            db.add(
                PrintJob(
                    id="job-expired-tombstone",
                    restaurante_id=2,
                    document_type="fechamento",
                    destination="FECHAMENTO",
                    source_type="comanda",
                    source_id="mesa-expired",
                    payload_text="",
                    status="printed",
                    idempotency_key="idemp:retention:expired",
                    created_at=now - datetime.timedelta(days=8),
                    printed_at=now - datetime.timedelta(days=8),
                )
            )
            db.commit()
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)

    print_agents_route._run_print_history_maintenance(2, now)

    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            terminal_jobs = (
                db.query(PrintJob)
                .filter(
                    PrintJob.restaurante_id == 2,
                    PrintJob.status == "printed",
                )
                .all()
            )
            retained_payloads = [
                job
                for job in terminal_jobs
                if job.payload_text
            ]
            assert len(retained_payloads) == 20
            assert (
                db.query(PrintJob)
                .filter_by(id="job-retention-yesterday")
                .one()
                .payload_text
                == ""
            )
            assert (
                db.query(PrintJob)
                .filter_by(id="job-expired-tombstone")
                .first()
                is None
            )
            pending = db.query(PrintJob).filter_by(id="job-2001").one()
            assert pending.status == "pending"
            assert pending.payload_text == "1x Pedido tenant 2"
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)


def test_compacted_print_can_no_longer_be_reprinted():
    tenant_token = current_restaurante_id.set(2)
    try:
        db = TestingSessionLocal()
        try:
            job = db.query(PrintJob).filter_by(id="job-2001").one()
            job.status = "printed"
            job.payload_text = ""
            db.commit()
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)

    response = TestClient(app).post(
        "/api/print-agents/jobs/job-2001/reprint",
        headers=jwt_headers("2", 2, "admin"),
    )

    assert response.status_code == 410



def test_audited_support_can_diagnose_but_cannot_pair_or_change_print_primary():
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_context = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            db.add(SupportSession(
                id="print-support-session", restaurante_id=2, operator="support@koma.test",
                reason="Validação isolada do acesso de suporte à impressão.",
                duration_minutes=30, token_jti="print-support-jti", status="active",
                expires_at=now + datetime.timedelta(minutes=30),
            ))
            db.add_all([
                PrintAgentToken(id="support-proof-primary", restaurante_id=2, agent_id="qa-restaurant-primary",
                    token_hash=hash_token("qa-primary-fixture"), ativo=True, is_primary=True),
                PrintAgentToken(id="support-proof-secondary", restaurante_id=2, agent_id="qa-restaurant-secondary",
                    token_hash=hash_token("qa-secondary-fixture"), ativo=True, is_primary=False),
            ])
            db.commit()

        def agents():
            with TestingSessionLocal() as db:
                rows = db.query(PrintAgentToken).filter_by(restaurante_id=2).all()
                return {row.agent_id: (row.is_primary, row.token_hash) for row in rows}

        before = agents()
        signed_token = create_access_token(
            subject="support:support@koma.test",
            restaurante_id=2,
            role="admin",
            extra_claims={
                "support_mode": True, "support_session_id": "print-support-session",
                "jti": "print-support-jti",
            },
        )
        support_headers = {"Authorization": f"Bearer {signed_token}"}
        cli = TestClient(app)
        monitoring = cli.get("/api/print-agents/monitor", headers=support_headers)
        assert monitoring.status_code == 200, monitoring.text
        assert monitoring.json()["summary"]["primary_agent_id"] == "qa-restaurant-primary"
        assert {row["id"] for row in monitoring.json()["queue_jobs"]} == {"job-2001"}
        simulator = cli.get("/api/print-agents/simulator/sources", headers=support_headers)
        assert simulator.status_code == 200, simulator.text
        assert [row["id"] for row in simulator.json()["items"]] == ["job-2001"]

        for path, payload in (
            ("register", {"agent_id": "qa-office-support", "is_primary": True}),
            ("set-primary", {"agent_id": "qa-restaurant-secondary"}),
            ("transfer-primary", {"agent_id": "qa-restaurant-secondary",
                                  "previous_agent_id": "qa-restaurant-primary",
                                  "old_agent_stopped_and_queue_checked": True,
                                  "no_other_print_routes_on_previous_agent": True}),
        ):
            rejected = cli.post(f"/api/print-agents/{path}", headers=support_headers, json=payload)
            assert rejected.status_code == 403, rejected.text
            assert "somente para diagnóstico" in rejected.json()["detail"]
            assert agents() == before

        admin = jwt_headers("2", 2, "admin")
        registered = cli.post("/api/print-agents/register", headers=admin, json={"agent_id": "qa-new-device"})
        assert registered.status_code == 200, registered.text
        assert registered.json()["is_primary"] is False
        changed = cli.post(
            "/api/print-agents/set-primary", headers=admin, json={"agent_id": "qa-restaurant-secondary"},
        )
        assert changed.status_code == 200, changed.text
        assert agents()["qa-restaurant-secondary"] == (True, before["qa-restaurant-secondary"][1])
        assert agents()["qa-restaurant-primary"] == (False, before["qa-restaurant-primary"][1])
    finally:
        current_restaurante_id.reset(tenant_context)



def test_print_simulator_sources_reject_restaurant_admin():
    response = TestClient(app).get(
        "/api/print-agents/simulator/sources",
        headers=jwt_headers("2", 2, "admin"),
    )
    assert response.status_code == 403
    assert "Modo Suporte interno" in response.json()["detail"]


def test_print_simulator_sources_are_support_only_tenant_scoped_and_read_only():
    support_user = SupportOperatorUser(
        operator="owner@koma.test",
        restaurante_id=2,
        session_id="support-print-simulator",
        reason="Homologação interna do simulador térmico",
    )
    app.dependency_overrides[get_current_user] = lambda: support_user
    tenant_token = current_restaurante_id.set(2)
    try:
        client = TestClient(app)
        response = client.get("/api/print-agents/simulator/sources")
        assert response.status_code == 200, response.text
        items = response.json()["items"]
        assert [item["id"] for item in items] == ["job-2001"]
        assert "payload_text" not in items[0]

        detail = client.get(
            "/api/print-agents/simulator/sources/job-2001",
        )
        assert detail.status_code == 200, detail.text
        payload = detail.json()
        assert payload["payload_text"] == "1x Pedido tenant 2"
        assert payload["physical_completion_tracking"] is False

        cross_tenant = client.get(
            "/api/print-agents/simulator/sources/job-1001",
        )
        assert cross_tenant.status_code == 404

        db = TestingSessionLocal()
        try:
            job = db.query(PrintJob).filter_by(id="job-2001").one()
            assert job.status == "pending"
            assert job.agent_id is None
        finally:
            db.close()
    finally:
        current_restaurante_id.reset(tenant_token)
        app.dependency_overrides.pop(get_current_user, None)


def test_print_simulator_sources_reject_waiter():
    response = TestClient(app).get(
        "/api/print-agents/simulator/sources",
        headers=jwt_headers("garcom-2", 2, "garcom"),
    )
    assert response.status_code == 403


def test_generic_printer_readiness_across_transports():
    now = datetime.datetime.now(datetime.timezone.utc)
    base_agent = PrintAgentToken(
        id="test-agent-transports",
        restaurante_id=OTHER_TENANT,
        agent_id="agent-transports",
        ativo=True,
        last_seen_at=now,
        diagnostics_updated_at=now,
    )

    # 1. USB presente e pronto
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "available": True,
                "present": True,
                "configured": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is True
    assert state["physical_printer_present"] is True
    assert state["ready_printer_count"] == 1

    # 2. USB desconectado (present=False)
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "G250",
                "connection": "usb",
                "available": False,
                "present": False,
                "configured": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is False
    assert state["physical_printer_present"] is False
    assert state["ready_printer_count"] == 0

    # 3. Bluetooth SPP fisicamente conectado
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "address": "86:67:7A:6B:30:C4",
                "paired": True,
                "trusted": True,
                "spp": True,
                "connected": True,
                "available": True,
                "present": True,
                "configured": True,
                "dispatchable": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is True
    assert state["physical_printer_present"] is True
    assert state["ready_printer_count"] == 1
    assert state["printer_dispatchable"] is True

    # 4. Bluetooth pareado, mas desligado/inacessível
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "KA-1445",
                "connection": "bluetooth",
                "address": "86:67:7A:6B:30:C4",
                "paired": True,
                "trusted": True,
                "spp": True,
                "connected": False,
                "reachable": False,
                "available": False,
                "present": False,
                "configured": True,
                "dispatchable": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is False
    assert state["physical_printer_present"] is False
    assert state["ready_printer_count"] == 0
    assert state["printer_dispatchable"] is True
    assert state["dispatchable_printer_count"] == 1

    # 5. Bluetooth sem SPP
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "Fone-BT",
                "connection": "bluetooth",
                "address": "AA:BB:CC:DD:EE:FF",
                "paired": True,
                "spp": False,
                "connected": False,
                "available": False,
                "present": False,
                "configured": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is False
    assert state["physical_printer_present"] is False
    assert state["ready_printer_count"] == 0
    assert state["printer_dispatchable"] is False

    # 6. Rede TCP presente
    base_agent.printer_diagnostics = {
        "printers": [
            {
                "name": "Cozinha-IP",
                "connection": "network",
                "uri": "socket://192.168.1.200:9100",
                "available": True,
                "present": True,
                "configured": True,
            }
        ]
    }
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is True
    assert state["physical_printer_present"] is True
    assert state["ready_printer_count"] == 1
    assert state["printer_dispatchable"] is True


@pytest.mark.parametrize("platform", ["linux", "android"])
def test_idle_paired_bluetooth_can_claim_without_being_reported_connected(platform):
    now = datetime.datetime.now(datetime.timezone.utc)
    tenant_token = current_restaurante_id.set(OTHER_TENANT)
    db = TestingSessionLocal()
    try:
        agent = db.query(PrintAgentToken).filter_by(id="a1").one()
        agent.last_seen_at = now
        agent.diagnostics_updated_at = now
        agent.printer_diagnostics = {
            "adapter": "android_bluetooth_spp" if platform == "android" else "linux",
            "platform": platform,
            "printers": [
                {
                    "name": "KA-1445",
                    "connection": "bluetooth",
                    "uri": "bluetooth://86:67:7A:6B:30:C4",
                    "address": "86:67:7A:6B:30:C4",
                    "available": False,
                    "present": False,
                    "configured": True,
                    "dispatchable": True,
                    "paired": True,
                    "trusted": True,
                    "connected": False,
                    "spp": True,
                }
            ],
        }
        db.commit()
        state = print_agents_route._agent_printer_state(agent, now)
        assert state["printer_dispatchable"] is True
        assert state["physical_printer_present"] is False
        assert state["printer_ready"] is False
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)

    client = TestClient(app)
    response = client.post(
        "/api/print-agents/jobs/claim-next",
        headers={"X-Agent-Token": "token_agent_1"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload is not None
    assert payload["id"] == "job-1001"


def test_heartbeat_accepts_structured_endpoints_and_destinations():
    now = datetime.datetime.now(datetime.timezone.utc)
    base_agent = SimpleNamespace(
        last_seen_at=now,
        diagnostics_updated_at=now,
        printer_diagnostics={
            "endpoints": [
                {
                    "id": "ep-g250-usb",
                    "name": "G250",
                    "display_name": "G250 Balcão",
                    "transport": "usb_direct",
                    "address": "/dev/usb/lp0",
                    "protocol": "escpos",
                },
                {
                    "id": "ep-ka1445-bt",
                    "name": "KA-1445",
                    "display_name": "KA-1445 Cozinha",
                    "transport": "bluetooth_rfcomm",
                    "address": "86:67:7A:6B:30:C4",
                    "protocol": "escpos",
                },
            ],
            "destinations": {
                "PADRAO": "ep-g250-usb",
                "COZINHA": "ep-ka1445-bt",
            },
            "printers": [
                {
                    "name": "G250",
                    "connection": "usb",
                    "available": True,
                    "present": True,
                    "configured": True,
                }
            ],
        },
    )
    state = print_agents_route._agent_printer_state(base_agent, now)
    assert state["printer_ready"] is True
    assert len(base_agent.printer_diagnostics["endpoints"]) == 2
    assert base_agent.printer_diagnostics["destinations"]["COZINHA"] == "ep-ka1445-bt"


def test_agent_token_tenant_cache_eliminates_pre_tenant_lookup_and_honors_immediate_revocation():
    client = TestClient(app)
    statements: list[str] = []

    def capture_sql(_conn, _cursor, statement, _parameters, _context, _executemany):
        normalized = " ".join(statement.split())
        if "print_agent_tokens" in normalized:
            statements.append(normalized)

    event.listen(engine, "before_cursor_execute", capture_sql)
    try:
        # Cold request: discovers tenant via raw SQL + loads ORM PrintAgentToken + 1 UPDATE (no post-commit refresh SELECT!)
        statements.clear()
        cold = client.post(
            "/api/print-agents/heartbeat",
            headers={"X-Agent-Token": "token_agent_1"},
        )
        assert cold.status_code == 200
        cold_selects = [s for s in statements if s.upper().startswith("SELECT")]
        assert len(cold_selects) == 2

        # Warm request: tenant routing hint cached -> binds tenant directly and queries print_agent_tokens only ONCE
        statements.clear()
        warm = client.post(
            "/api/print-agents/heartbeat",
            headers={"X-Agent-Token": "token_agent_1"},
        )
        assert warm.status_code == 200
        assert len(statements) == 1
        assert statements[0].upper().startswith("SELECT")

        # Immediate revocation check: even with warm cache, deactivating the token in DB must reject on next request
        tenant_token = current_restaurante_id.set(OTHER_TENANT)
        db = TestingSessionLocal()
        try:
            agent = db.query(PrintAgentToken).filter_by(id="a1").one()
            agent.ativo = False
            db.commit()
        finally:
            db.close()
            current_restaurante_id.reset(tenant_token)

        revoked = client.post(
            "/api/print-agents/heartbeat",
            headers={"X-Agent-Token": "token_agent_1"},
        )
        assert revoked.status_code == 401
    finally:
        event.remove(engine, "before_cursor_execute", capture_sql)



def test_missing_agent_token_emits_safe_diagnostic(caplog):
    """Authentication failures must be diagnosable without leaking credentials."""
    with caplog.at_level("WARNING", logger="koma.print_agents"):
        response = TestClient(app).post("/api/print-agents/heartbeat", json={})
    assert response.status_code == 401
    assert "reason=missing_token" in caplog.text
    assert "X-Agent-Token" not in caplog.text


def test_invalid_agent_token_emits_safe_diagnostic(caplog):
    with caplog.at_level("WARNING", logger="koma.print_agents"):
        response = TestClient(app).post(
            "/api/print-agents/heartbeat",
            headers={"X-Agent-Token": "koma_ag_test_never_registered"},
            json={},
        )
    assert response.status_code == 401
    assert "reason=unknown_or_revoked_token" in caplog.text
    assert "koma_ag_test_never_registered" not in caplog.text


def test_repeated_registration_preserves_both_machine_tokens_and_claim_is_atomic():
    """A second installation with a reused legacy ID must not revoke the first."""
    client = TestClient(app)
    headers = jwt_headers("2", 2, "admin")

    first = client.post(
        "/api/print-agents/register",
        headers=headers,
        json={"agent_id": "agent-local"},
    )
    assert first.status_code == 200
    first_data = first.json()
    assert first_data["agent_id"] == "agent-local"
    first_auth = {"X-Agent-Token": first_data["agent_token"]}
    assert client.post("/api/print-agents/heartbeat", headers=first_auth).status_code == 200

    second = client.post(
        "/api/print-agents/register",
        headers=headers,
        json={"agent_id": "agent-local"},
    )
    assert second.status_code == 200
    second_data = second.json()
    assert second_data["agent_id"] != first_data["agent_id"]
    assert second_data["agent_id"].startswith("agent-local-")
    assert second_data["agent_token"] != first_data["agent_token"]
    second_auth = {"X-Agent-Token": second_data["agent_token"]}

    tenant_ctx = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            original = db.query(PrintAgentToken).filter_by(
                restaurante_id=2, agent_id="agent-local",
            ).one()
            replacement = db.query(PrintAgentToken).filter_by(
                restaurante_id=2, agent_id=second_data["agent_id"],
            ).one()
            assert original.token_hash == hash_token(first_data["agent_token"])
            assert original.ativo is True
            assert original.is_primary is True
            assert replacement.token_hash == hash_token(second_data["agent_token"])
            assert replacement.ativo is True
            assert replacement.is_primary is False
    finally:
        current_restaurante_id.reset(tenant_ctx)
    assert client.post("/api/print-agents/heartbeat", headers=first_auth).status_code == 200
    assert client.post("/api/print-agents/heartbeat", headers=second_auth).status_code == 200

    primary_claim = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10", headers=first_auth,
    )
    secondary_claim = client.post(
        "/api/print-agents/jobs/claim-batch?limit=10", headers=second_auth,
    )
    assert primary_claim.status_code == secondary_claim.status_code == 200
    primary_ids = {job["id"] for job in primary_claim.json()}
    secondary_ids = {job["id"] for job in secondary_claim.json()}
    assert not primary_ids.intersection(secondary_ids)
    assert "job-1001" not in primary_ids | secondary_ids  # other tenant


def test_equal_agent_ids_in_different_tenants_do_not_rotate_credentials():
    client = TestClient(app)
    response = client.post(
        "/api/print-agents/register",
        headers=jwt_headers("2", 2, "admin"),
        json={"agent_id": "agent-box-1"},  # the other tenant already uses this ID
    )
    assert response.status_code == 200
    assert response.json()["agent_id"] == "agent-box-1"
    assert client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": "token_agent_1"},
    ).status_code == 200
    assert client.post(
        "/api/print-agents/heartbeat",
        headers={"X-Agent-Token": response.json()["agent_token"]},
    ).status_code == 200


def test_tenant_verification_miss_is_temporary_and_does_not_cache_valid_token(monkeypatch):
    """Identity found by the trusted lookup must never become a permanent 401
    just because tenant RLS verification momentarily returned no row."""
    raw_token = "koma_ag_tenant_verification_race"
    token_hash = hash_token(raw_token)

    class Result:
        def mappings(self):
            return self

        def first(self):
            return {"id": "a1", "restaurante_id": OTHER_TENANT}

    class Query:
        def filter(self, *args):
            return self

        def first(self):
            return None

    class Session:
        def get_bind(self):
            return SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))

        def execute(self, *args, **kwargs):
            return Result()

        def query(self, *args):
            return Query()

    monkeypatch.setattr(
        print_agents_route, "bind_session_to_tenant", lambda db, tenant: None,
    )
    with pytest.raises(HTTPException) as error:
        next(print_agents_route.get_current_agent(
            x_agent_token=raw_token, authorization=None, db=Session(),
        ))
    assert error.value.status_code == 503
    assert error.value.headers["Retry-After"] == "5"
    assert not print_agents_route._invalid_agent_token_is_cached(token_hash)
    assert print_agents_route._get_cached_agent_token_tenant(token_hash) is None


def test_invalid_agent_polling_logs_aggregate_without_leaking_tokens(caplog):
    client = TestClient(app)
    secret = "koma_ag_unknown_polling_test"
    with caplog.at_level("WARNING", logger="koma.print_agents"):
        for _ in range(12):
            resp = client.post(
                "/api/print-agents/jobs/claim-batch",
                headers={"X-Agent-Token": secret},
            )
            assert resp.status_code == 401
    assert caplog.text.count("reason=unknown_or_revoked_token") == 1
    assert caplog.text.count("reason=cached_invalid_token") == 1
    assert "attempts=1" in caplog.text
    assert secret not in caplog.text


def test_events_sse_auth_diagnostics_and_bearer_fallback(caplog):
    client = TestClient(app)
    secret = "koma_ag_unknown_events_token"

    with caplog.at_level("WARNING"):
        resp_missing = client.get("/api/print-agents/events")
        assert resp_missing.status_code == 401

        resp_unknown = client.get(
            "/api/print-agents/events",
            headers={"X-Agent-Token": secret},
        )
        assert resp_unknown.status_code == 401

        resp_cached = client.get(
            "/api/print-agents/events",
            headers={"X-Agent-Token": secret},
        )
        assert resp_cached.status_code == 401

        resp_bearer_unknown = client.get(
            "/api/print-agents/events",
            headers={"Authorization": f"Bearer {secret}"},
        )
        assert resp_bearer_unknown.status_code == 401

    assert "reason=missing_token channel=events" in caplog.text
    assert "reason=unknown_or_revoked_token channel=events" in caplog.text
    assert secret not in caplog.text


def test_job_ack_ownership_mismatch_returns_409_conflict():
    mark_agent_printer_ready("a1")
    mark_agent_printer_ready("a2")
    client = TestClient(app)
    headers1 = {"X-Agent-Token": "token_agent_1"}
    headers2 = {"X-Agent-Token": "token_agent_2"}

    # Agente 1 assume o job
    resp_claim = client.post("/api/print-agents/jobs/job-1001/claim", headers=headers1)
    assert resp_claim.status_code == 200

    # Agente 2 tenta completar o job de outro agente -> 409 Conflict
    resp_complete = client.post(
        "/api/print-agents/jobs/job-1001/complete",
        headers=headers2,
        json={"printer_name": "POS80"},
    )
    assert resp_complete.status_code == 409
    assert "outro agente" in resp_complete.json()["detail"]

    # Agente 2 tenta falhar o job de outro agente -> 409 Conflict
    resp_fail = client.post(
        "/api/print-agents/jobs/job-1001/fail",
        headers=headers2,
        json={"error": "wrong agent"},
    )
    assert resp_fail.status_code == 409
    assert "outro agente" in resp_fail.json()["detail"]


def test_invalid_agent_auth_returns_retry_after_and_logs_client_metadata(caplog):
    print_agents_route._clear_invalid_agent_token_cache()
    client = TestClient(app)
    bad_token = "koma_ag_obsolete_token_probe"
    expected_prefix = print_agents_route.hash_token(bad_token)[:8]

    with caplog.at_level("WARNING", logger="koma.print_agents"):
        resp = client.post(
            "/api/print-agents/heartbeat",
            headers={
                "X-Agent-Token": bad_token,
                "CF-Connecting-IP": "203.0.113.42",
                "User-Agent": "KomaPrintAgent/2026.09.27.1",
            },
        )
        assert resp.status_code == 401
        assert resp.headers.get("Retry-After") == "60"

        # Subsequent hit within TTL uses cache and returns Retry-After: 60
        resp_cached = client.post(
            "/api/print-agents/jobs/claim-batch",
            headers={
                "X-Agent-Token": bad_token,
                "CF-Connecting-IP": "203.0.113.42",
                "User-Agent": "KomaPrintAgent/2026.09.27.1",
            },
        )
        assert resp_cached.status_code == 401
        assert resp_cached.headers.get("Retry-After") == "60"

    assert f"token_prefix={expected_prefix}" in caplog.text
    assert "client_ip=203.0.113.42" in caplog.text
    assert "user_agent=KomaPrintAgent/2026.09.27.1" in caplog.text
    assert bad_token not in caplog.text


def test_ip_and_user_agent_sanitization():
    # Valid IPs
    assert print_agents_route._sanitize_ip("203.0.113.42") == "203.0.113.42"
    assert print_agents_route._sanitize_ip("203.0.113.42:8080") == "203.0.113.42"
    assert print_agents_route._sanitize_ip("[2001:db8::1]:8080") == "2001:db8::1"
    assert print_agents_route._sanitize_ip("::1") == "::1"

    # Invalid / spoofed IPs
    assert print_agents_route._sanitize_ip("not_an_ip") == "invalid"
    assert print_agents_route._sanitize_ip("203.0.113.42\r\nInjected: True") == "invalid"
    assert print_agents_route._sanitize_ip("999.999.999.999") == "invalid"
    assert print_agents_route._sanitize_ip("") == "unknown"
    assert print_agents_route._sanitize_ip(None) == "unknown"

    # User Agent sanitization
    assert print_agents_route._sanitize_user_agent("KomaPrintAgent/2026.09.27.1") == "KomaPrintAgent/2026.09.27.1"
    assert print_agents_route._sanitize_user_agent("Agent\r\nInjected: Log") == "Agent  Injected: Log"
    assert print_agents_route._sanitize_user_agent("A" * 120) == "A" * 80
    assert print_agents_route._sanitize_user_agent("") == "unknown"
    assert print_agents_route._sanitize_user_agent(None) == "unknown"


def test_aggregated_cache_log_does_not_attribute_to_single_origin(caplog):
    with caplog.at_level("WARNING", logger="koma.print_agents"):
        print_agents_route._cached_invalid_auth_last_log_at = 0.0
        print_agents_route._cached_invalid_auth_suppressed = 15
        print_agents_route._log_cached_invalid_agent_token()

    log_entry = [r.message for r in caplog.records if "cached_invalid_token" in r.message]
    assert len(log_entry) == 1
    assert "attempts=16" in log_entry[0]
    assert "client_ip=" not in log_entry[0]
    assert "token_prefix=" not in log_entry[0]
    assert "user_agent=" not in log_entry[0]


def test_register_returns_primary_and_restaurant_name_for_first_mobile_device():
    """First mobile Bluetooth pairing on a fresh tenant becomes primary and exposes store name."""
    client = TestClient(app)
    with TestingSessionLocal() as db:
        db.add(Restaurante(id=3, nome="Lanchonete Mobile", plano="pro"))
        db.add(Usuario(id="admin-3", restaurante_id=3, nome="Admin 3", email="admin3@teste.local", cargo="admin", status="ativo"))
        db.commit()

    headers_3 = jwt_headers("admin-3", 3, "admin")
    first = client.post(
        "/api/print-agents/register",
        headers=headers_3,
        json={"agent_id": "android-bt-first", "is_primary": False},
    )
    assert first.status_code == 200, first.text
    first_data = first.json()
    assert first_data["restaurante_id"] == 3
    assert first_data["is_primary"] is True
    assert first_data["restaurant_name"] == "Lanchonete Mobile"

    second = client.post(
        "/api/print-agents/register",
        headers=headers_3,
        json={"agent_id": "android-bt-second", "is_primary": False},
    )
    assert second.status_code == 200, second.text
    assert second.json()["is_primary"] is False
    assert second.json()["restaurant_name"] == "Lanchonete Mobile"

    # Cross-tenant isolation: tenant 2 cannot promote tenant 3's device
    headers_2 = jwt_headers("2", 2, "admin")
    cross_promote = client.post(
        "/api/print-agents/set-primary",
        headers=headers_2,
        json={"agent_id": "android-bt-second"},
    )
    assert cross_promote.status_code == 404





def test_destination_configuration_requires_exact_eligible_tenant_pair_and_cas():
    cli = TestClient(app)
    url = "/api/print-agents/destination-routes"
    headers = jwt_headers("2", 2, "admin")
    now = datetime.datetime.now(datetime.timezone.utc)
    with TestingSessionLocal() as db:
        for tenant, agent, endpoint in (
            (2, "qa-local", "endpoint-local"), (2, "qa-peer", "endpoint-peer"),
            (OTHER_TENANT, "qa-outside", "endpoint-outside"),
        ):
            db.add(PrintAgentToken(
                id=agent, restaurante_id=tenant, agent_id=agent,
                token_hash=hash_token(agent), ativo=True, last_seen_at=now,
                diagnostics_updated_at=now, printer_diagnostics={
                    "capabilities": ["explicit_print_endpoint"],
                    "endpoints": [{"id": endpoint, "name": "Same display name", "dispatchable": True,
                                   "options": {"paper_width_mm": 80}}],
                    "printers": [{"name":"Same display name", "connection":"usb", "available":True,
                                  "present":True, "configured":True}],
                },
            ))
        local = db.new
        # Same friendly label cannot pair cross-tenant, and a ready 58mm
        # endpoint cannot enter this initial 80mm-only routing pilot.
        qa_local = next(row for row in local if isinstance(row, PrintAgentToken) and row.id == "qa-local")
        qa_local.printer_diagnostics["endpoints"].append({
            "id":"narrow", "name":"POS58", "dispatchable":True,
            "options":{"paper_width_mm":58},
        })
        db.commit()
    empty = cli.get(url, headers=headers)
    assert empty.status_code == 200, empty.text
    snapshot = empty.json()
    assert snapshot["revision"] == 0 and snapshot["routes"] == []
    assert set(row["agent_id"] for row in snapshot["endpoints"]) == {"qa-local", "qa-peer"}
    narrow = next(row for row in snapshot["endpoints"] if row["printer_endpoint_id"] == "narrow")
    assert narrow["eligible"] is False and narrow["reason"] == "paper_profile_unsupported"
    assert cli.get(url, headers=jwt_headers("garcom-2", 2, "garcom")).status_code == 403

    route = {"destination":"BAR", "agent_id":"qa-local", "printer_endpoint_id":"endpoint-local"}
    foreign = {"destination":"BAR", "agent_id":"qa-outside", "printer_endpoint_id":"endpoint-outside"}
    mislabeled = {**route, "printer_endpoint_id": "Same display name"}
    for invalid in (foreign, mislabeled, {**route, "printer_endpoint_id":"endpoint-peer"}, {**route, "printer_endpoint_id":"narrow"}):
        assert cli.put(url, headers=headers, json={"revision":0, "routes":[invalid]}).status_code == 422

    approved = cli.put(url, headers=headers, json={"revision":0, "routes":[route]})
    assert approved.status_code == 200, approved.text
    assert approved.json()["revision"] == 1 and approved.json()["routes"] == [route]
    assert cli.put(url, headers=headers, json={"revision":0, "routes":[]}).status_code == 409
    assert cli.put(url, headers=headers, json={"revision":1, "routes":[route, route]}).status_code == 422
    tenant_context = current_restaurante_id.set(2)
    try:
        with TestingSessionLocal() as db:
            db.get(PrintAgentToken, "qa-local").last_seen_at = now - datetime.timedelta(minutes=3)
            db.commit()
    finally:
        current_restaurante_id.reset(tenant_context)
    added = {"destination":"ENTREGA", "agent_id":"qa-peer", "printer_endpoint_id":"endpoint-peer"}
    preserved = cli.put(url, headers=headers, json={"revision":1, "routes":[route, added]})
    assert preserved.status_code == 200, preserved.text
    assert preserved.json()["revision"] == 2 and preserved.json()["routes"] == [route, added]
    assert next(row for row in preserved.json()["endpoints"] if row["agent_id"] == "qa-local")["eligible"] is False

    with TestingSessionLocal() as db:
        db.add(PrintJob(
            id="unconfirmed-route-failure", restaurante_id=2, document_type="producao",
            destination="BAR", source_type="pedido", source_id="prior-bar-order",
            status="failed", payload_text="Cupom anterior", attempts=1,
            idempotency_key="explicit:prior-bar-order", printer_route_agent_id="qa-local",
            printer_endpoint_id="endpoint-local", created_at=now, claimed_at=now,
            last_error="Confira o papel.",
        ))
        db.commit()
    assert cli.put(url, headers=headers, json={"revision":2, "routes":[]}).status_code == 409
    with TestingSessionLocal() as db:
        with tenant_session_scope(db, 2):
            old_failure = db.get(PrintJob, "unconfirmed-route-failure")
            old = now - datetime.timedelta(seconds=print_agents_route.PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS + 1)
            old_failure.created_at = old
            old_failure.claimed_at = old
            db.commit()

    removed = cli.put(url, headers=headers, json={"revision":2, "routes":[]})
    assert removed.status_code == 200, removed.text
    assert removed.json()["revision"] == 3 and removed.json()["routes"] == []
    with TestingSessionLocal() as db:
        with tenant_session_scope(db, 2):
            old_failure = db.get(PrintJob, "unconfirmed-route-failure")
            assert old_failure.status == "failed"
            assert old_failure.printer_endpoint_id == "endpoint-local"


def test_legacy_agent_endpoints_cannot_claim_explicit_route_even_on_same_installation():
    client = TestClient(app)
    auth = {"X-Agent-Token": "qa-local-dedicated"}
    now = datetime.datetime.now(datetime.timezone.utc)
    with TestingSessionLocal() as db:
        db.add(PrintAgentToken(
            id="qa-dedicated", restaurante_id=2, agent_id="qa-dedicated", is_primary=True,
            token_hash=hash_token("qa-local-dedicated"), ativo=True, last_seen_at=now,
            diagnostics_updated_at=now, printer_diagnostics={
                "capabilities":["explicit_print_endpoint"],
                "endpoints":[{"id":"qa-ep", "name":"POS80", "dispatchable":True,
                              "options":{"paper_width_mm":80}}],
                "printers":[{"name":"POS80", "connection":"usb", "available":True,
                             "present":True, "configured":True}],
            },
        ))
        db.get(Restaurante, 2).print_destination_routing = {
            "revision": 1, "routes":{"COZINHA":{"agent_id":"qa-dedicated","printer_endpoint_id":"qa-ep"}},
        }
        db.commit()
    tenant_context = current_restaurante_id.set(None)
    try:
        assert client.get("/api/print-agents/jobs/next", headers=auth).json() is None
        assert client.post("/api/print-agents/jobs/claim-next", headers=auth).json() is None
        assert client.post("/api/print-agents/jobs/claim-batch", headers=auth).json() == []
        direct = client.post("/api/print-agents/jobs/job-2001/claim", headers=auth)
        assert direct.status_code == 409, direct.text
        claimed = client.post("/api/print-agents/jobs/claim-batch?explicit_endpoint=true", headers=auth)
        assert claimed.status_code == 200, claimed.text
        assert [(row["id"], row["printer_endpoint_id"]) for row in claimed.json()] == [("job-2001", "qa-ep")]
        assert client.post("/api/print-agents/jobs/job-2001/claim", headers=auth).status_code == 409
    finally:
        current_restaurante_id.reset(tenant_context)


def test_central_table_check_reuses_agent_transaction_with_single_pool_slot():
    engine = create_engine("sqlite://", poolclass=QueuePool, pool_size=1, max_overflow=0, pool_timeout=0.01)
    Session = sessionmaker(bind=engine)
    try:
        with engine.begin() as connection:
            connection.execute(text("CREATE TABLE managed_devices (id INTEGER PRIMARY KEY)"))

        with Session() as db:
            # The authenticated agent has already borrowed the sole connection.
            db.execute(text("SELECT 1"))
            probes = []
            def record_probe(conn, cursor, statement, parameters, context, executemany):
                if statement.upper().startswith("PRAGMA"):
                    probes.append(statement)
            event.listen(engine, "before_cursor_execute", record_probe)
            assert print_agents_route._central_table_exists(db, "managed_devices") is True
            count = len(probes)
            assert count > 0
            assert print_agents_route._central_table_exists(db, "managed_devices") is True
            assert len(probes) == count
            assert print_agents_route._central_table_exists(db, "remote_device_commands") is False
    finally:
        engine.dispose()


def test_archived_failures_do_not_hide_work_or_allow_recovery(print_history_noon):
    now = print_history_noon
    cutoff = now - datetime.timedelta(seconds=print_agents_route.PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS)
    with TestingSessionLocal() as db:
        with tenant_session_scope(db, 2):
            db.query(PrintJob).filter_by(id="job-2001").update({"created_at": now})
            db.commit()
        for job_id, created_at, payload, tenant in (
            ("old-failure", cutoff - datetime.timedelta(seconds=1), "Cupom", 2),
            ("compacted-failure", now, "", 2),
            ("recent-failure", now, "Cupom", 2),
            ("other-failure", now, "Cupom", OTHER_TENANT),
        ):
            db.add(PrintJob(
                id=job_id, restaurante_id=tenant, document_type="producao",
                destination="COZINHA", source_type="pedido", source_id=job_id,
                payload_text=payload, status="failed", attempts=3,
                last_error="Sem papel", idempotency_key=f"history:{job_id}",
                created_at=created_at,
            ))
        db.commit()
    headers = jwt_headers("2", 2, "admin")
    client = TestClient(app)
    res = client.get("/api/print-agents/monitor", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert [job["id"] for job in body["queue_jobs"]] == ["job-2001", "recent-failure"]
    assert body["failed_retry_window_seconds"] == 6 * 60 * 60
    assert body["summary"]["failed"] == 1
    assert body["summary"]["failed_today"] == 3
    history = {job["id"]: job for job in body["history_jobs"]}
    for job_id in ("old-failure", "compacted-failure"):
        assert history[job_id]["display_status"] == "failed_archived"
        assert history[job_id]["last_error"] == "Sem papel"
        assert history[job_id]["can_retry"] is False
        assert history[job_id]["can_reprint"] is False
    assert client.post("/api/print-agents/jobs/old-failure/reprint", headers=headers).status_code == 410
    retry = client.post("/api/print-agents/jobs/retry-batch", headers=headers, json={
        "job_ids": ["old-failure", "compacted-failure", "recent-failure", "other-failure"],
    })
    assert retry.status_code == 200, retry.text
    assert retry.json() == {
        "status": "queued", "retried_job_ids": ["recent-failure"],
        "ignored_job_ids": ["old-failure", "compacted-failure", "other-failure"],
    }
    with TestingSessionLocal() as db:
        assert db.get(PrintJob, "other-failure").status == "failed"
        with tenant_session_scope(db, 2):
            assert db.get(PrintJob, "old-failure").status == "failed"
            assert db.get(PrintJob, "recent-failure").status == "pending"


def test_print_history_keeps_recent_failures_over_midnight_and_old_diagnostics(print_history_noon):
    # 00:15 operational time in Fortaleza, not a UTC date transition.
    now = print_history_noon.replace(hour=3, minute=15)
    rows = (
        ("yesterday-active-failure", now - datetime.timedelta(minutes=30)),
        ("yesterday-archived-failure", now - datetime.timedelta(hours=7)),
    )
    with TestingSessionLocal() as db:
        for job_id, created_at in rows:
            db.add(PrintJob(
                id=job_id, restaurante_id=2, document_type="producao", destination="COZINHA",
                source_type="pedido", source_id=job_id, payload_text="CUPOM",
                status="failed", idempotency_key=f"history:{job_id}", last_error="Sem papel",
                created_at=created_at, attempts=3,
            ))
        db.commit()
    print_agents_route._run_print_history_maintenance(2, now)
    with TestingSessionLocal() as db:
        with tenant_session_scope(db, 2):
            active = db.get(PrintJob, rows[0][0])
            archived = db.get(PrintJob, rows[1][0])
            assert active.payload_text == "CUPOM"
            assert archived.status == "failed"
            assert archived.payload_text == ""
            assert archived.last_error == "Sem papel"
            assert archived.idempotency_key == f"history:{rows[1][0]}"


def test_repeated_post_transport_failure_remains_terminal_and_preserves_diagnosis():
    with TestingSessionLocal() as db:
        agent = db.get(PrintAgentToken, "a1")
        job = db.get(PrintJob, "job-1001")
        job.status = "printing"
        job.agent_id = agent.agent_id
        db.commit()
        first = print_agents_route.fail_job(
            job.id, print_agents_route.FailJobRequest(error="Confira o papel"),
            BackgroundTasks(), agent, db,
        )
        retry = print_agents_route.fail_job(
            job.id, print_agents_route.FailJobRequest(error="Resposta anterior perdida"),
            BackgroundTasks(), agent, db,
        )
        assert first == retry
        assert first["status"] == "failed"
        assert first["attempts"] == 1
        assert db.get(PrintJob, "job-1001").last_error == "Confira o papel"
