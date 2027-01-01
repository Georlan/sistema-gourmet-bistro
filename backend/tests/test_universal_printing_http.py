import datetime

import pytest
from fastapi.testclient import TestClient

from app.application.printing import PrintingApplicationService, UniversalPrintingError
from app.database import Base, SessionLocal, current_restaurante_id, engine
from app.main import app
from app.models import (
    CaixaTurno,
    Categoria,
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    Lancamento,
    PrintJob,
    Produto,
    Restaurante,
    Usuario,
)
from app.security import create_access_token


TENANT_ID = 2881
USER_ID = "usr-universal-print-2881"
CATEGORY_ID = "cat-universal-print-none"
PRODUCT_ID = "prod-universal-print-water"
COMMAND_ID = "c-universal-print"
LAUNCH_ID = "l-universal-print"

client = TestClient(app)


@pytest.fixture(autouse=True)
def setup_universal_printing_http():
    Base.metadata.create_all(bind=engine)
    tenant_token = current_restaurante_id.set(None)
    db = SessionLocal(restaurante_id=None)
    try:
        from app.scheduled_models import ScheduledOrder
        from app.online_order_control_models import OnlineOrderControl, OnlineOrderOperationalAudit
        from app.models import CaixaTurno
        db.query(OnlineOrderOperationalAudit).filter(OnlineOrderOperationalAudit.restaurante_id == TENANT_ID).delete(synchronize_session=False)
        db.query(OnlineOrderControl).filter(OnlineOrderControl.restaurante_id == TENANT_ID).delete(synchronize_session=False)
        db.query(CaixaTurno).filter(CaixaTurno.restaurante_id == TENANT_ID).delete(synchronize_session=False)
        db.query(ScheduledOrder).filter(ScheduledOrder.restaurante_id == TENANT_ID).delete(synchronize_session=False)
        db.query(PrintJob).filter(PrintJob.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Item).filter(Item.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Lancamento).filter(Lancamento.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Comanda).filter(Comanda.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(ConfiguracaoRestaurante).filter(
            ConfiguracaoRestaurante.restaurante_id == TENANT_ID
        ).delete(synchronize_session=False)
        db.query(Produto).filter(Produto.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Categoria).filter(Categoria.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Usuario).filter(Usuario.restaurante_id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.query(Restaurante).filter(Restaurante.id == TENANT_ID).delete(
            synchronize_session=False
        )
        db.commit()

        db.add(Restaurante(id=TENANT_ID, nome="Bistrô Universal", plano="bistro"))
        db.flush()
        db.add(
            Usuario(
                id=USER_ID,
                restaurante_id=TENANT_ID,
                nome="Admin Impressão",
                email="universal-print@teste.local",
                role="admin",
                status="ativo",
            )
        )
        db.add(
            Categoria(
                id=CATEGORY_ID,
                restaurante_id=TENANT_ID,
                nome="Bebidas sem via própria",
                destino_impressao="NENHUM",
            )
        )
        db.add(
            Produto(
                id=PRODUCT_ID,
                restaurante_id=TENANT_ID,
                categoria_id=CATEGORY_ID,
                nome="Água de Coco",
                preco=5.0,
                ativo=True,
            )
        )
        db.add(
            ConfiguracaoRestaurante(
                restaurante_id=TENANT_ID,
                perm_garcom_print=True,
                impressao_nome_restaurante="Bistrô Universal",
                impressao_nome_posicao="cabecalho",
                taxa_servico_ativa=False,
            )
        )
        now = datetime.datetime(2026, 8, 31, 21, 56, tzinfo=datetime.timezone.utc)
        db.add(
            Comanda(
                id=COMMAND_ID,
                restaurante_id=TENANT_ID,
                garcom_id=USER_ID,
                tipo="Retirada",
                identificador="GEORLAN",
                numero_pedido=901,
                fechada=False,
                criado_em=now,
                delivery_status="producao",
            )
        )
        db.flush()
        db.add(
            Lancamento(
                id=LAUNCH_ID,
                restaurante_id=TENANT_ID,
                comanda_id=COMMAND_ID,
                garcom_id=USER_ID,
                origem="cardapio",
                status="producao",
                timestamp=now,
            )
        )
        db.add(
            Item(
                id="i-universal-print-water",
                restaurante_id=TENANT_ID,
                comanda_id=COMMAND_ID,
                lancamento_id=LAUNCH_ID,
                produto_id=PRODUCT_ID,
                preco_unit=5.0,
                cliente_nome="GEORLAN",
                observacao="",
                status="preparando",
                pago=False,
            )
        )
        db.commit()
        yield
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)


def _headers():
    token = create_access_token(
        subject=USER_ID,
        restaurante_id=TENANT_ID,
        role="admin",
    )
    return {"Authorization": f"Bearer {token}"}


def _jobs():
    db = SessionLocal()
    try:
        return list(
            db.query(PrintJob)
            .filter(PrintJob.restaurante_id == TENANT_ID)
            .order_by(PrintJob.created_at.asc(), PrintJob.id.asc())
            .all()
        )
    finally:
        db.close()


def _without_reprint_marker(text: str) -> str:
    return "\n".join(
        line for line in text.splitlines() if "REIMPRESSÃO" not in line
    ).rstrip()


def test_universal_route_prints_pickup_even_when_every_item_is_nenhum():
    response = client.post(
        "/impressao",
        headers=_headers(),
        json={
            "source_type": "pedido",
            "source_id": LAUNCH_ID,
            "action": "imprimir",
            "idempotency_key": "universal-http-initial-901",
        },
    )

    assert response.status_code == 200, response.text
    jobs = _jobs()
    assert len(jobs) == 1
    job = jobs[0]
    assert job.destination == "COZINHA"
    assert job.document_type == "producao"
    assert "PEDIDO #901" in job.payload_text
    assert "CANAL: BALCÃO" not in job.payload_text
    assert "RETIRADA" in job.payload_text
    assert "ORIGEM: CARDÁPIO ONLINE" in job.payload_text
    assert "ÁGUA DE COCO" in job.payload_text
    assert "TOTAL DO PEDIDO:" in job.payload_text
    assert "REIMPRESSÃO" not in job.payload_text


def test_extreme_online_print_escapes_nul_before_persisting():
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        order = db.get(Comanda, COMMAND_ID)
        order.identificador = "CLIENTE\x00TESTE"
        db.commit()

    response = client.post(
        "/impressao",
        headers=_headers(),
        json={"source_type": "pedido", "source_id": LAUNCH_ID, "action": "imprimir"},
    )

    assert response.status_code == 200, response.text
    (job,) = _jobs()
    assert "\x00" not in job.payload_text
    assert r"CLIENTE\x00TESTE" in job.payload_text


def test_legacy_reprint_alias_uses_same_model_and_only_adds_reprint_marker():
    initial = client.post(
        "/impressao",
        headers=_headers(),
        json={
            "source_type": "pedido",
            "source_id": LAUNCH_ID,
            "action": "imprimir",
            "idempotency_key": "universal-http-base-901",
        },
    )
    assert initial.status_code == 200, initial.text
    original_payload = _jobs()[-1].payload_text

    response = client.post(
        f"/comandas/lancamentos/{LAUNCH_ID}/reimprimir",
        headers=_headers(),
    )

    assert response.status_code == 200, response.text
    reprint_payload = _jobs()[-1].payload_text
    assert "REIMPRESSÃO" in reprint_payload
    assert _without_reprint_marker(reprint_payload) == original_payload.rstrip()


@pytest.mark.parametrize("alias", [
    f"/comandas/lancamentos/{LAUNCH_ID}/reimprimir",
    f"/comandas/{COMMAND_ID}/imprimir-recibo",
])
def test_order_reprints_per_action_survive_queue_maintenance(alias):
    from app.routes.print_agents import _coalesce_pending_reprints

    key_a = "print-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
    key_b = "print-bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
    first = client.post(alias, headers={**_headers(), "Idempotency-Key": key_a})
    second = client.post(alias, headers={**_headers(), "Idempotency-Key": key_b})
    repeated = client.post(alias, headers={**_headers(), "Idempotency-Key": key_a})
    assert first.status_code == second.status_code == repeated.status_code == 200, (
        first.text, second.text, repeated.text,
    )
    first_ids = set(first.json()["job_ids"])
    second_ids = set(second.json()["job_ids"])
    assert first_ids and second_ids and first_ids.isdisjoint(second_ids)
    assert set(repeated.json()["job_ids"]) == first_ids
    assert set(job.id for job in _jobs()) == first_ids | second_ids

    tenant = current_restaurante_id.set(TENANT_ID)
    try:
        with SessionLocal(restaurante_id=TENANT_ID) as db:
            assert _coalesce_pending_reprints(db, TENANT_ID) == 0
            assert db.query(PrintJob).filter(
                PrintJob.id.in_(first_ids | second_ids), PrintJob.status == "pending",
            ).count() == len(first_ids | second_ids)
    finally:
        current_restaurante_id.reset(tenant)


def test_pocket_admin_grant_printing_through_audit_then_print_and_revoke():
    from app.database import tenant_session_scope
    from app.routes.super_admin import get_current_admin
    from app.smartpos_models import RestauranteCapability
    db = SessionLocal()
    try:
        with tenant_session_scope(db, TENANT_ID):
            db.query(Restaurante).filter_by(id=TENANT_ID).one().plano = 'pocket'
            db.commit()
        payload = {'source_type': 'pedido', 'source_id': LAUNCH_ID, 'action': 'imprimir', 'idempotency_key': 'pocket-benefit-print'}
        assert client.post('/impressao', headers=_headers(), json=payload).status_code == 403
        assert _jobs() == []
        app.dependency_overrides[get_current_admin] = lambda: {'user': 'owner@example.test', 'role': 'superadmin'}
        benefit_url = f'/api/super-admin/restaurantes/{TENANT_ID}/capabilities/printing'
        grant = client.patch(benefit_url, json={'mode': 'grant', 'reason': 'Primeiro cliente KÔMA; extra R$ 0'})
        assert grant.status_code == 200, grant.text
        assert grant.json()['plan'] == 'pocket'
        assert grant.json()['effective']['printing'] is True
        printed = client.post('/impressao', headers=_headers(), json=payload)
        assert printed.status_code == 200, printed.text
        assert len(_jobs()) == 1
        assert client.patch(benefit_url, json={'mode': 'revoke', 'reason': 'Encerramento do benefício'}).status_code == 200
        payload['idempotency_key'] = 'pocket-benefit-revoked'
        assert client.post('/impressao', headers=_headers(), json=payload).status_code == 403
        assert len(_jobs()) == 1
    finally:
        with tenant_session_scope(db, TENANT_ID):
            db.query(RestauranteCapability).filter_by(restaurante_id=TENANT_ID).delete()
            db.commit()
        db.close()


@pytest.mark.parametrize("automatic", [False, True])
def test_scheduled_order_prints_on_arrival_with_local_time_and_no_duplicate_at_acceptance(monkeypatch, automatic):
    import datetime
    from app.scheduled_models import ScheduledOrder
    from app.services.scheduled_orders import schedule_order_in_session, release_due_scheduled_orders_in_session
    from app.services.order_read_projection import project_check_details
    from app.routes.orders_core import _operational_online_payment_filter
    from app.application.printing import PrintIntent, PrintSourceType, PrintingApplicationService

    target = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)
    target = target.replace(hour=14, minute=30, second=0, microsecond=0)
    monkeypatch.setattr("app.services.scheduled_orders.validate_schedule_request", lambda *a, **kw: target)
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        check = db.query(Comanda).filter(Comanda.restaurante_id == TENANT_ID, Comanda.id == COMMAND_ID).one()
        from app.online_order_control_models import OnlineOrderControl
        from app.models import CaixaTurno
        db.add(OnlineOrderControl(restaurante_id=TENANT_ID, auto_accept=automatic))
        db.add(CaixaTurno(restaurante_id=TENANT_ID, aberto_por_id=USER_ID, saldo_inicial=0, status="aberto"))
        check.online_payment_status = "pending"
        check.delivery_status = "pendente"
        check.lancamentos[0].status = "pendente"
        db.flush()
        schedule_order_in_session(db, restaurante_id=TENANT_ID, comanda_id=check.id, scheduled_for=target)
        db.commit()
        assert check.online_payment_status is None
        assert check.delivery_status == ("aceito" if automatic else "pendente")
        assert db.query(Comanda).filter(Comanda.id == COMMAND_ID, _operational_online_payment_filter()).count() == 1
        dto = project_check_details(db, [check], TENANT_ID)[0]
        assert dto.scheduled_for is not None
        jobs = db.query(PrintJob).filter(PrintJob.restaurante_id == TENANT_ID).all()
        assert len(jobs) == 1
        assert "PEDIDO AGENDADO" in jobs[0].payload_text
        assert target.strftime("PARA %d/%m/%Y") in jobs[0].payload_text
        assert "AS 11:30" in jobs[0].payload_text
        PrintingApplicationService.request_print(db, PrintIntent(
            restaurant_id=TENANT_ID, source_type=PrintSourceType.ORDER, source_id=COMMAND_ID,
            idempotency_key=f"aceite:pedido:{COMMAND_ID}:producao",
        ))
        record = db.query(ScheduledOrder).filter(ScheduledOrder.restaurante_id == TENANT_ID).one()
        record.scheduled_for = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)
        db.flush()
        assert release_due_scheduled_orders_in_session(db, restaurante_id=TENANT_ID) == 1
        db.commit()
        assert db.query(PrintJob).filter(PrintJob.restaurante_id == TENANT_ID).count() == 1


def _pending_pickup(monkeypatch):
    monkeypatch.setattr('app.routes.orders._agendar_notificacao_whatsapp_status', lambda *a, **kw: None)
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        db.add(CaixaTurno(restaurante_id=TENANT_ID, aberto_por_id=USER_ID, saldo_inicial=0, status="aberto"))
        order = db.get(Comanda, COMMAND_ID)
        order.delivery_status = "pendente"
        order.lancamentos[0].status = "pendente"
        db.commit()


def _accept():
    return client.put(f"/comandas/{COMMAND_ID}/delivery/status",
        params={"status_novo": "producao"}, headers=_headers())


def test_pickup_accept_to_claim_ack_history(monkeypatch):
    _pending_pickup(monkeypatch)
    accepted = _accept()
    assert accepted.status_code == 200, accepted.text
    [job] = _jobs()
    assert job.status == "pending" and job.document_type == "producao"
    assert "ÁGUA DE COCO" in job.payload_text
    assert _accept().status_code == 200
    assert [item.id for item in _jobs()] == [job.id]

    registered = client.post("/api/print-agents/register", headers=_headers(),
                            json={"agent_id":"ephemeral-closure-agent","is_primary":True})
    assert registered.status_code == 200, registered.text
    auth = {"X-Agent-Token": registered.json()["agent_token"]}
    heartbeat = client.post("/api/print-agents/heartbeat", headers=auth, json={
        "diagnostics": {"adapter":"linux", "platform":"linux", "default_printer":"QA-spooler",
                        "printers":[{"name":"QA-spooler","connection":"usb","available":True,
                                     "present":True,"configured":True,"is_default":True}]}
    })
    assert heartbeat.status_code == 200, heartbeat.text
    claimed = client.post('/api/print-agents/jobs/claim-batch', headers=auth)
    assert claimed.status_code == 200, claimed.text
    assert [item["id"] for item in claimed.json()] == [job.id], claimed.text
    acknowledged = client.post('/api/print-agents/jobs/complete-batch', headers=auth,
            json={"jobs":[{"job_id":job.id,"printer_name":"QA-spooler"}]})
    assert acknowledged.status_code == 200, acknowledged.text
    assert acknowledged.json()["confirmed_job_ids"] == [job.id]
    monitor = client.get('/api/print-agents/monitor', headers=_headers())
    assert monitor.status_code == 200, monitor.text
    [history_job] = [item for item in monitor.json()["history_jobs"] if item["id"] == job.id]
    assert history_job["display_status"] == "spooler_accepted"
    assert history_job["physical_confirmation"] == "not_available"
    assert all(item["id"] != job.id for item in monitor.json()["queue_jobs"])


@pytest.mark.parametrize("partial_job", [False, True])
def test_first_accept_transient_core_failure_recovers_one_job(monkeypatch, partial_job):
    _pending_pickup(monkeypatch)
    real = PrintingApplicationService.request_print
    calls = []
    partial_ids = []

    def injected_print(db, intent):
        calls.append(intent)
        if len(calls) == 1:
            if partial_job:
                partial_ids.extend(job.id for job in real(db, intent))
                assert len(partial_ids) == 1
            raise UniversalPrintingError("QA: falha transitória isolada", status_code=500)
        return real(db, intent)
    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(injected_print))

    accepted = _accept()
    assert accepted.status_code == 200, accepted.text
    [job] = _jobs()
    assert job.status == "pending" and job.id not in partial_ids
    assert accepted.json()["impressao_primeira_via_falhou"] is False
    repeated = _accept()
    assert repeated.status_code == 200, repeated.text
    assert len(calls) == 2
    assert [item.id for item in _jobs()] == [job.id]



@pytest.mark.parametrize(("status_code", "expected_attempts"), [(400, 1), (500, 2)])
def test_failed_first_accept_print_is_explicit_but_order_continues(
    monkeypatch, status_code, expected_attempts,
):
    _pending_pickup(monkeypatch)
    calls = []

    def unavailable(db, intent):
        calls.append(intent)
        raise UniversalPrintingError("QA: falha persistente isolada", status_code=status_code)

    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(unavailable))
    accepted = _accept()
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["impressao_primeira_via_falhou"] is True
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        assert db.get(Comanda, COMMAND_ID).delivery_status in {"aceito", "producao"}
    assert _jobs() == []
    assert len(calls) == expected_attempts
    assert _accept().status_code == 200
    assert len(calls) == expected_attempts, "Replay must not print an already accepted order."


def test_first_print_failure_logs_cause_without_private_messages(monkeypatch, caplog):
    _pending_pickup(monkeypatch)

    def unavailable(db, intent):
        raise UniversalPrintingError("private-render", status_code=500) from AttributeError("private-data")

    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(unavailable))
    assert _accept().json()["impressao_primeira_via_falhou"] is True
    assert f"restaurant_id={TENANT_ID} status=500 attempt=2 cause=AttributeError" in caplog.text
    assert "private-render" not in caplog.text
    assert "private-data" not in caplog.text


def _active_print_failure():
    active = client.get("/comandas/delivery/ativos", headers=_headers())
    assert active.status_code == 200, active.text
    [order] = [order for order in active.json() if order["id"] == COMMAND_ID]
    return order.get("impressao_primeira_via_falhou")


def test_first_print_failure_survives_refresh_and_recovery_only_queues_one_original_job(monkeypatch):
    _pending_pickup(monkeypatch)
    with monkeypatch.context() as failure:
        def unavailable(db, intent):
            raise UniversalPrintingError("QA: falha antes de gravar a via", status_code=500)

        failure.setattr(PrintingApplicationService, "request_print", staticmethod(unavailable))
        accepted = _accept()
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["impressao_primeira_via_falhou"] is True
        assert _active_print_failure() is True
        assert _accept().json()["impressao_primeira_via_falhou"] is True
        assert _jobs() == []
        recovery = client.post(
            f"/comandas/{COMMAND_ID}/imprimir-recibo",
            params={"recuperar_primeira_via": True}, headers=_headers(),
        )
        assert recovery.status_code == 500
        assert _active_print_failure() is True

    for _ in range(2):
        recovery = client.post(
            f"/comandas/{COMMAND_ID}/imprimir-recibo",
            params={"recuperar_primeira_via": True}, headers=_headers(),
        )
        assert recovery.status_code == 200, recovery.text
        [original_job] = _jobs()
        assert original_job.status == "pending"
        assert original_job.idempotency_key == f"aceite:pedido:{COMMAND_ID}:producao:cozinha"
        assert "REIMPRESSÃO" not in original_job.payload_text
    assert _active_print_failure() is False
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        assert db.query(Comanda).count() == 1
        assert db.get(Comanda, COMMAND_ID).delivery_status in {"aceito", "producao"}


def test_autoaccept_rolls_back_partial_prints_and_leaves_visible_recovery(monkeypatch):
    from app.online_order_control_models import OnlineOrderControl
    from app.services.online_order_control import auto_accept_online_order_if_enabled

    _pending_pickup(monkeypatch)
    real_print = PrintingApplicationService.request_print

    def write_then_fail(db, intent):
        assert real_print(db, intent)
        raise UniversalPrintingError("QA: falha depois de criar a via", status_code=500)

    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(write_then_fail))
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        order = db.get(Comanda, COMMAND_ID)
        control = OnlineOrderControl(restaurante_id=TENANT_ID, auto_accept=True)
        assert auto_accept_online_order_if_enabled(db, restaurante_id=TENANT_ID, comanda=order, control=control)
        db.commit()
        assert order.delivery_status == "aceito"
        assert not auto_accept_online_order_if_enabled(db, restaurante_id=TENANT_ID, comanda=order, control=control)
    assert _jobs() == []
    assert _active_print_failure() is True


def test_plan_without_printing_does_not_show_failure_or_create_recovery_job(monkeypatch):
    from app.application.printing import PrintIntent, PrintSourceType

    _pending_pickup(monkeypatch)
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        db.get(Restaurante, TENANT_ID).plano = "pocket"
        db.commit()
    render_calls = []

    def broken_renderer(**kwargs):
        render_calls.append(kwargs)
        raise RuntimeError("QA: renderer indisponível em plano sem impressão")

    monkeypatch.setattr("app.application.printing.service.render_canonical_comanda", broken_renderer)
    accepted = _accept()
    assert accepted.status_code == 200, accepted.text
    assert not render_calls, "Um plano sem impressão não deve entrar no renderer."
    assert accepted.json()["impressao_primeira_via_falhou"] is False
    assert _active_print_failure() is False
    assert _jobs() == []
    recovery = client.post(
        f"/comandas/{COMMAND_ID}/imprimir-recibo",
        params={"recuperar_primeira_via": True}, headers=_headers(),
    )
    assert recovery.status_code == 409
    assert _jobs() == []
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        for item in db.get(Comanda, COMMAND_ID).itens:
            item.status = "cancelado"
        assert PrintingApplicationService.request_print(db, PrintIntent(
            restaurant_id=TENANT_ID, source_type=PrintSourceType.ORDER, source_id=COMMAND_ID,
        )) == []
    assert not render_calls


def test_existing_canonical_job_does_not_raise_false_failure_or_duplicate(monkeypatch):
    from app.application.printing import PrintIntent, PrintSourceType

    _pending_pickup(monkeypatch)
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        [job] = PrintingApplicationService.request_print(db, PrintIntent(
            restaurant_id=TENANT_ID,
            source_type=PrintSourceType.ORDER,
            source_id=COMMAND_ID,
            idempotency_key=f"aceite:pedido:{COMMAND_ID}:producao",
        ))
        original_id = job.id
        db.commit()

    def unavailable(db, intent):
        raise UniversalPrintingError("QA: falha depois de já haver via canônica", status_code=500)

    monkeypatch.setattr(PrintingApplicationService, "request_print", staticmethod(unavailable))
    accepted = _accept()
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["impressao_primeira_via_falhou"] is False
    assert _active_print_failure() is False
    recovered = client.post(
        f"/comandas/{COMMAND_ID}/imprimir-recibo",
        params={"recuperar_primeira_via": True}, headers=_headers(),
    )
    assert recovered.status_code == 200
    assert recovered.json()["job_ids"] == [original_id]
    assert [stored.id for stored in _jobs()] == [original_id]


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="Exige o lock de linha real do PostgreSQL")
def test_concurrent_recovery_clicks_share_the_same_original_job(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4

    _pending_pickup(monkeypatch)
    with monkeypatch.context() as failure:
        def unavailable(db, intent):
            raise UniversalPrintingError("QA: primeira via indisponível", status_code=500)

        failure.setattr(PrintingApplicationService, "request_print", staticmethod(unavailable))
        assert _accept().json()["impressao_primeira_via_falhou"] is True

    ready = Barrier(2, timeout=10)

    def recover(_):
        ready.wait()
        return client.post(
            f"/comandas/{COMMAND_ID}/imprimir-recibo",
            params={"recuperar_primeira_via": True},
            headers={**_headers(), "Idempotency-Key": f"print-{uuid4()}"},
        )

    with ThreadPoolExecutor(max_workers=2) as workers:
        first, second = workers.map(recover, range(2))
    assert first.status_code == second.status_code == 200, (first.text, second.text)
    [original] = _jobs()
    assert first.json()["job_ids"] == second.json()["job_ids"] == [original.id]
    assert original.status == "pending"
    assert _active_print_failure() is False


@pytest.mark.parametrize('partial_job', [False, True])
def test_scheduled_print_failure_preserves_order_and_recovers_original_once(monkeypatch, partial_job):
    from app.scheduled_models import ScheduledOrder
    from app.services.scheduled_orders import schedule_order_in_session

    target = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)
    monkeypatch.setattr('app.services.scheduled_orders.validate_schedule_request', lambda *a, **kw: target)
    real_print = PrintingApplicationService.request_print
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        # Since #2040, a closed shift legitimately defers scheduled printing.
        # Exercise first-print failure with an open shift, not the deferral path.
        db.add(CaixaTurno(restaurante_id=TENANT_ID, aberto_por_id=USER_ID, saldo_inicial=0, status="aberto"))
        order = db.get(Comanda, COMMAND_ID)
        order.delivery_status = 'pendente'
        order.lancamentos[0].status = 'pendente'
        db.commit()

    def unavailable(db, intent):
        if partial_job:
            assert real_print(db, intent)
        raise UniversalPrintingError('QA: agendado sem impressão', status_code=500)

    with monkeypatch.context() as failure:
        failure.setattr(PrintingApplicationService, 'request_print', staticmethod(unavailable))
        with SessionLocal(restaurante_id=TENANT_ID) as db:
            schedule_order_in_session(db, restaurante_id=TENANT_ID, comanda_id=COMMAND_ID, scheduled_for=target)
            db.commit()
            assert db.query(Comanda).filter_by(restaurante_id=TENANT_ID).count() == 1
            assert db.query(ScheduledOrder).filter_by(restaurante_id=TENANT_ID).count() == 1
            assert db.get(Comanda, COMMAND_ID).delivery_status == 'pendente'
    assert _jobs() == []
    for _ in range(2):
        recovered = client.post(f'/comandas/{COMMAND_ID}/imprimir-recibo',
            params={'recuperar_primeira_via': True}, headers=_headers())
        assert recovered.status_code == 200, recovered.text
        [job] = _jobs()
        assert recovered.json()['job_ids'] == [job.id]
        assert 'PEDIDO AGENDADO' in job.payload_text
        assert 'REIMPRESSÃO' not in job.payload_text


@pytest.mark.parametrize(
    ("paid", "online_status", "expected", "excluded"),
    [
        (0, None, "A COBRAR: R$ 8,27", "NÃO COBRAR"),
        (3.11, None, "A COBRAR: R$ 5,16", "NÃO COBRAR"),
        (8.27, None, "NÃO COBRAR", "A COBRAR:"),
        (3.11, "approved", "SALDO A CONFERIR: R$ 5,16", "NÃO COBRAR"),
        (8.26, "approved", "SALDO A CONFERIR: R$ 0,01", "NÃO COBRAR"),
        (8.27, "approved", "NÃO COBRAR", "SALDO A CONFERIR:"),
    ],
)
def test_production_receipt_uses_canonical_balance_in_cents(
    paid, online_status, expected, excluded,
):
    with SessionLocal(restaurante_id=TENANT_ID) as db:
        order = db.get(Comanda, COMMAND_ID)
        order.tipo = "Delivery"
        order.delivery_taxa = 4.37
        order.valor_desconto_cupom = 1.10
        order.valor_pago = paid
        if online_status:
            order.online_payment_status = online_status
            order.delivery_forma_pagamento = "pix"
        db.commit()
    payload = {
        "source_type": "pedido",
        "source_id": COMMAND_ID,
        "action": "imprimir",
        "idempotency_key": "balance-in-cents",
    }
    response = client.post("/impressao", headers=_headers(), json=payload)
    assert response.status_code == 200, response.text
    [job] = _jobs()
    assert expected in job.payload_text
    assert excluded not in job.payload_text
    if online_status == "approved":
        assert "VALOR PAGO:" in job.payload_text
        assert "A COBRAR:" not in job.payload_text
    repeated = client.post("/impressao", headers=_headers(), json=payload)
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["job_ids"] == response.json()["job_ids"] == [job.id]
    assert len(_jobs()) == 1
