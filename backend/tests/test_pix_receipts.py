from datetime import date, timedelta
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import event

from app.config import settings
from app.database import SessionLocal, current_restaurante_id
from app.financial_models import PagamentoEstorno
from app.models import (
    OnlinePaymentIntent,
    Pagamento,
    RestaurantDirectPixConfig,
    RestaurantPaymentAccount,
    Usuario,
)
from app.online_order_control_models import OnlineOrderOperationalAudit
from app.online_payment_refund_models import OnlinePaymentRefund
from app.routes.pix_receipts import _safe_cell
from app.security import ensure_permission
from app.support_models import SupportOperatorUser
from app.timezone_utils import operational_day_bounds_utc
from tests import test_online_payment_pending_review as fixture
from tests.test_online_payment_pending_review import (
    RID_A,
    RID_B,
    _auth_headers,
    _seed_bank_account,
    _seed_pix_intent,
    _seed_shift,
)

isolated_env = fixture.isolated_env
PATH = "/payments/pix-receipts"
DAY = date(2026, 11, 20)
START, END = operational_day_bounds_utc(DAY)
CUSTOM = {"period": "custom", "start": DAY.isoformat(), "end": DAY.isoformat()}


def _get(client, role="caixa", rid=RID_A, **params):
    response = client.get(PATH, params=params, headers=_auth_headers(rid, role))
    assert response.status_code == 200, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def _seed(
    engine,
    shift_id,
    number,
    *,
    rid=RID_A,
    status="approved",
    at=START,
    paid_at=START,
    refunds=(),
    provider="mercado_pago",
    amount="45.13",
    method="pix",
):
    suffix = str(number)
    cmd, iid = _seed_pix_intent(
        engine,
        rid=rid,
        turno_id=shift_id,
        suffix=suffix,
        order_number=number,
        status=status,
        amount=Decimal(amount),
        provider=provider,
        external_payment_id=f"sensitive-{rid}-{number}",
    )
    token = current_restaurante_id.set(rid)
    try:
        with SessionLocal(bind=engine) as db:
            intent = db.get(OnlinePaymentIntent, iid)
            intent.created_at = at
            intent.method = method
            if status == "approved" and paid_at:
                intent.pagamento_id = pid = f"pay-{rid}-{number}"
                intent.approved_at = paid_at
                db.add(
                    Pagamento(
                        id=pid,
                        restaurante_id=rid,
                        comanda_id=cmd,
                        turno_id=shift_id,
                        valor=Decimal(amount),
                        metodo="pix",
                        status="aprovado",
                        criado_em=paid_at,
                    )
                )
                for n, (state, value, when) in enumerate(refunds):
                    key = f"refund-{pid}-{n}"
                    applied = state == "confirmed"
                    if applied:
                        db.add(
                            PagamentoEstorno(
                                id=key,
                                restaurante_id=rid,
                                pagamento_id=pid,
                                turno_id=shift_id,
                                valor=Decimal(value),
                                metodo="pix",
                                motivo="Teste",
                                idempotency_key=key,
                                criado_em=when,
                            )
                        )
                    db.add(
                        OnlinePaymentRefund(
                            id=key,
                            restaurante_id=rid,
                            intent_id=iid,
                            pagamento_id=pid,
                            estorno_id=key if applied else None,
                            provider=provider,
                            status=state,
                            amount=Decimal(value),
                            external_payment_id=intent.external_payment_id,
                            request_fingerprint=key,
                            idempotency_key=key,
                            provider_idempotency_key=key,
                            created_at=when,
                            updated_at=when,
                        )
                    )
            db.commit()
    finally:
        current_restaurante_id.reset(token)


def test_applied_gross_and_event_windows_are_independent_of_history_filters(isolated_env):
    engine, client = isolated_env
    shift = _seed_shift(engine)
    yesterday = START - timedelta(seconds=1)
    _seed(
        engine,
        shift.id,
        1,
        at=yesterday,
        refunds=[
            ("confirmed", "5.11", START),
            ("confirmed", "2.99", END - timedelta(seconds=1)),
            ("requested", "10.11", START),
            ("failed", "3.01", START),
        ],
    )
    _seed(engine, shift.id, 2, at=yesterday, paid_at=yesterday, refunds=[("confirmed", "45.13", START)])
    _seed(engine, shift.id, 3, at=END, paid_at=END)
    _seed(engine, shift.id, 4, paid_at=None)
    _seed(engine, shift.id, 5, status="pending", amount="0.10")
    _seed(engine, shift.id, 6, status="created", amount="0.20")
    _seed(engine, shift.id, 7, status="cancelled")
    _seed(engine, shift.id, 8, status="expired")
    _seed(engine, shift.id, 9, status="rejected")
    _seed(engine, shift.id, 10, status="error")
    _seed(engine, shift.id, 11, method="cartao_credito")
    data = _get(client, **CUSTOM)
    assert data["total"] == 9
    assert data["summary"] == {
        "by_provider": [{"provider": "mercado_pago", "count": 1, "amount": "45.13"}],
        "fee_amount": None,
        "net_amount": None,
        "fee_count": 0,
        "confirmed": {"amount": "45.13", "count": 1},
        "refunded": {"amount": "53.23", "count": 3},
        "awaiting": {"amount": "0.30", "count": 2},
        "cancelled": {"amount": "45.13", "count": 1},
    }
    filtered = _get(client, order_number=1, status="refunded", **CUSTOM)
    assert filtered["total"] == 1
    assert filtered["summary"] == data["summary"]
    assert filtered["items"][0]["refunded_amount"] == "8.10"
    assert len(filtered["items"][0]["refunds"]) == 2
    assert _get(client, status="awaiting", **CUSTOM)["total"] == 2
    assert {r["order_number"] for r in _get(client, status="approved", **CUSTOM)["items"]} == {1, 2}
    assert _get(client, provider="pagbank", **CUSTOM)["items"] == []
    assert _get(client, page=2, page_size=1, **CUSTOM)["items"] == data["items"][1:2]
    assert _get(client, page=20, **CUSTOM)["total"] == 9


def test_export_is_tenant_scoped_masked_and_audited(isolated_env):
    engine, client = isolated_env
    for rid, value in [(RID_A, "10.45"), (RID_B, "99.25")]:
        shift = _seed_shift(engine, rid)
        _seed(engine, shift.id, 101, rid=rid, amount=value)
        _seed(engine, shift.id, 102, rid=rid, provider="direct_pix")
    for role in ("garcom", "cozinha", "atendente"):
        assert client.get(PATH, headers=_auth_headers(RID_A, role)).status_code == 403
    assert client.get(PATH + ".csv", headers=_auth_headers(RID_A, "caixa")).status_code == 403
    assert client.get(PATH, params=CUSTOM).status_code == 401
    data = _get(client, **CUSTOM)
    assert not data["can_export"]
    assert data["total"] == 2
    assert data["summary"]["confirmed"]["amount"] == "55.58"
    assert data["items"][0]["external_ref"] is None  # direto
    assert "sensitive" not in str(data)
    for role in ("admin", "gerente"):
        assert _get(client, role, **CUSTOM)["can_export"]
        response = client.get(
            PATH + ".csv", params={**CUSTOM, "provider": "mercado_pago"}, headers=_auth_headers(RID_A, role)
        )
        assert response.status_code == 200
        assert "no-store" in response.headers["cache-control"]
        assert len(response.text.splitlines()) == 2
        assert "10,45" in response.text and "99,25" not in response.text
        assert "sensitive" not in response.text
        assert "user-" not in response.text
    with SessionLocal(bind=engine) as db:
        audits = (
            db.query(OnlineOrderOperationalAudit)
            .filter_by(restaurante_id=RID_A, action="pix_receipts_csv")
            .all()
        )
        assert len(audits) == 2
        assert {a.actor_user_id for a in audits} == {f"user-{RID_A}-admin", f"user-{RID_A}-gerente"}
        assert all(a.after_data["rows"] == 1 for a in audits)
    assert client.get(PATH + "/audit", headers=_auth_headers(RID_A, "caixa")).status_code == 403
    recent = client.get(PATH + "/audit", headers=_auth_headers(RID_A, "gerente"))
    assert recent.headers["cache-control"] == "private, no-store"
    assert [entry["rows"] for entry in recent.json()["items"]] == [1, 1]
    assert client.get(PATH + "/audit", headers=_auth_headers(RID_B, "admin")).json()["items"] == []

    assert _get(client, rid=RID_B, **CUSTOM)["summary"]["confirmed"]["amount"] == "144.38"


@pytest.mark.parametrize("value", ["=2+2", " +2", "-1", "@cmd", "\t=cmd", "\r=cmd"])
def test_csv_rejects_formulas(value):
    assert _safe_cell(value).startswith("'")


def test_provider_history_manual_and_configuration_states(isolated_env, monkeypatch):
    engine, client = isolated_env
    shift = _seed_shift(engine)
    _seed(engine, shift.id, 1101, provider="pagbank")
    assert _get(client, **CUSTOM)["connection"]["state"] == "disconnected"
    _seed_bank_account(engine, provider="mercado_pago")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "")
    assert _get(client, **CUSTOM)["connection"]["state"] == "incomplete"
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://qa.invalid")
    data = _get(client, **CUSTOM)
    assert data["items"][0]["provider"] == "pagbank"
    assert data["items"][0]["external_ref"] == "••••1101"
    assert data["connection"] == {
        "provider": "mercado_pago",
        "account": "••••pago",
        "state": "active",
        "last_confirmation_at": None,
    }
    _seed(engine, shift.id, 1102)
    assert _get(client, **CUSTOM)["connection"]["last_confirmation_at"] is not None
    with SessionLocal(bind=engine) as db:
        acc = db.query(RestaurantPaymentAccount).filter_by(restaurante_id=RID_A).one()
        acc.status = "error"
        db.commit()
        assert _get(client, **CUSTOM)["connection"]["state"] == "error"
        acc.status = "disconnected"
        db.commit()
        assert _get(client, **CUSTOM)["connection"]["state"] == "disconnected"
        db.add(
            RestaurantDirectPixConfig(
                restaurante_id=RID_A,
                enabled=True,
                key_type="random",
                pix_key="fake-test-key",
                holder_name="Teste",
                city="Fortaleza",
                accepted_by=f"user-{RID_A}-admin",
                accepted_at=START,
                terms_version="direct-pix-v2-zero-commission",
            )
        )
        db.commit()
    data = _get(client, **CUSTOM)
    assert data["connection"]["state"] == "manual"
    assert "fake-test-key" not in str(data)
    assert data["total"] == 2


def test_shift_and_refund_links_preserve_original_payment(isolated_env):
    engine, client = isolated_env
    closed = _seed_shift(engine, status="fechado")
    _seed(engine, closed.id, 1501)
    assert client.get(PATH, params={"period": "shift"}, headers=_auth_headers(RID_A)).status_code == 409
    shift = _seed_shift(engine)
    _seed_bank_account(engine, provider="mercado_pago", status="disconnected")
    _seed(engine, shift.id, 1502, refunds=[("confirmed", "1.02", START)])
    _seed(engine, shift.id, 1503, refunds=[("requested", "1.02", START)])
    _seed(engine, shift.id, 1504, refunds=[("confirmed", "45.13", START)])
    _seed(engine, shift.id, 1505, provider="pagbank")
    assert all(not item["refund_payment_id"] for item in _get(client, period="shift")["items"])
    data = _get(client, role="gerente", period="shift")
    assert data["total"] == 4
    assert data["summary"]["confirmed"] == {"count": 4, "amount": "180.52"}
    assert data["summary"]["refunded"] == {"count": 2, "amount": "46.15"}
    assert [x["refund_payment_id"] for x in data["items"] if x["refund_payment_id"]] == [f"pay-{RID_A}-1502"]
    for params in (
        {"period": "custom"},
        {"period": "custom", "start": "2023-01-01", "end": "2026-01-01"},
        {"provider": "asaas"},
        {"page_size": 101},
        {"order_number": -1},
    ):
        assert client.get(PATH, params=params, headers=_auth_headers(RID_A)).status_code == 422


def test_sql_budget_independent_of_page_size(isolated_env):
    engine, client = isolated_env
    shift = _seed_shift(engine)
    _seed_bank_account(engine, provider="mercado_pago")
    for n in range(20):
        _seed(engine, shift.id, 2001 + n, refunds=[("confirmed", "1.00", START)])
    statements = []

    @event.listens_for(engine, "before_cursor_execute")
    def record_sql(_connection, _cursor, statement, *_):
        statements.append(statement)

    counts = []
    for size in (1, 20):
        statements.clear()
        assert len(_get(client, "admin", page_size=size, **CUSTOM)["items"]) == size
        counts.append(len(statements))
    print("SELECTs com autenticação para 1 e 20 linhas", counts)
    assert counts[0] == counts[1] <= 12
    assert all(sql.strip().startswith(("SELECT", "WITH")) for sql in statements)


@pytest.mark.parametrize("role", ["admin", "gerente", "caixa", "garcom", "cozinha", "atendente"])
def test_pix_permissions_by_action(role):
    actor = Usuario(cargo=role, status="ativo", restaurante_id=RID_A)
    for action in ("consultar_pix", "confirmar_pix", "estornar_pix", "exportar_pix", "referencia_pix"):
        allowed = role in ("admin", "gerente") or (
            role == "caixa" and action in ("consultar_pix", "confirmar_pix", "estornar_pix")
        )
        if allowed:
            assert ensure_permission(actor, "financeiro:" + action) is actor
        else:
            with pytest.raises(HTTPException) as exc:
                ensure_permission(actor, "financeiro:" + action)
            assert exc.value.status_code == 403


def test_support_and_temporary_access_cannot_export():
    support = SupportOperatorUser(operator="QA", restaurante_id=RID_A, session_id="testing", reason="QA")
    temporary = Usuario(cargo="admin", status="ativo", restaurante_id=RID_A, qa_access_expires_at=END)
    for actor in (support, temporary):
        assert ensure_permission(actor, "caixa:operar") is actor
        with pytest.raises(HTTPException) as exc:
            ensure_permission(actor, "financeiro:exportar_pix")
        assert exc.value.status_code == 403
    owner = Usuario(cargo="superadmin", status="ativo", restaurante_id=RID_A)
    assert ensure_permission(owner, "financeiro:exportar_pix") is owner


def test_no_data_and_csv_limit_do_not_create_partial_exports(isolated_env, monkeypatch):
    engine, client = isolated_env
    empty = _get(client)
    assert empty["items"] == [] and empty["total"] == 0
    assert all(
        empty["summary"][key] == {"amount": "0.00", "count": 0}
        for key in ("confirmed", "awaiting", "refunded", "cancelled")
    )
    assert empty["summary"]["by_provider"] == []
    assert empty["summary"]["fee_amount"] is None and empty["summary"]["net_amount"] is None
    shift = _seed_shift(engine)
    _seed(engine, shift.id, 101)
    _seed(engine, shift.id, 102)
    monkeypatch.setattr("app.routes.pix_receipts.EXPORT_LIMIT", 1)
    response = client.get(PATH + ".csv", params=CUSTOM, headers=_auth_headers(RID_A))
    assert response.status_code == 422
    with SessionLocal(bind=engine) as db:
        assert (
            db.query(OnlineOrderOperationalAudit)
            .filter_by(restaurante_id=RID_A, action="pix_receipts_csv")
            .count()
            == 0
        )


def test_historical_order_detail_roles_events_and_tenant(isolated_env):
    from app.models import IntegrationOutbox

    engine, client = isolated_env
    shift = _seed_shift(engine, status="fechado")
    _seed(engine, shift.id, 1234, at=START - timedelta(days=5), paid_at=START - timedelta(days=5))
    _seed(engine, shift.id, 4321, at=START, paid_at=START)
    cid = f"cmd-{RID_A}-1234"
    iid = f"int-{RID_A}-1234"
    path = f"{PATH}/{iid}/detail"
    with SessionLocal(bind=engine) as db:
        for rid in (RID_A, RID_B):
            db.add(
                OnlineOrderOperationalAudit(
                    restaurante_id=rid,
                    action="pix_receipt_reconciled",
                    reason="Teste de consulta",
                    actor_user_id=f"user-{rid}-gerente",
                    after_data={"intent_id": iid},
                )
            )
            for state in ("delivered", "pending"):
                db.add(
                    IntegrationOutbox(
                        restaurante_id=rid,
                        event_name="koma.whatsapp.customer_status",
                        aggregate_type="customer_whatsapp",
                        aggregate_id=cid,
                        event_id=f"{rid}-{state}",
                        status=state,
                        response_status_code=201,
                        processed_at=START,
                        payload={},
                    )
                )
        db.commit()
    result = _get(client, comanda_id=cid, **CUSTOM)
    assert result["total"] == 1 and result["items"][0]["id"] == iid
    assert result["summary"]["confirmed"]["count"] == 1
    assert result["items"][0]["shift_id"] == shift.id
    assert result["items"][0]["channel"] == "Cardápio online"
    assert not _get(client, rid=RID_B, comanda_id=cid, **CUSTOM)["items"]
    assert client.get(path, headers=_auth_headers(RID_B)).status_code == 404
    assert client.get(path, headers=_auth_headers(RID_A, "garcom")).status_code == 403
    for role in ("caixa", "admin", "gerente"):
        response = client.get(path, headers=_auth_headers(RID_A, role))
        assert response.status_code == 200, response.text
        detail = response.json()
        assert detail["items"] == [{"name": "Prato Executivo", "quantity": 1}]
        assert detail["customer"] == "Pedido Teste 1234"
        assert detail["external_id"] == (None if role == "caixa" else f"sensitive-{RID_A}-1234")
        assert detail["external_ref"] == "••••1234"
        assert len(detail["events"]) == 2
        assert {ev["actor"] for ev in detail["events"]} == {None, f"Gerente {RID_A}"}
        assert any("aceito pelo conector" in ev["label"] for ev in detail["events"])
        assert detail["net_amount"] is None
    assert (
        client.get(PATH + "/connection", headers=_auth_headers(RID_A, "caixa")).json() == result["connection"]
    )


def _mp_payload(**overrides):
    return {
        "id": 12345678,
        "status": "approved",
        "external_reference": f"int-{RID_A}-7890",
        "currency_id": "BRL",
        "payment_method_id": "pix",
        "collector_id": 781,
        "transaction_amount": "45.13",
        "fee_details": [{"type": "mercadopago_fee", "fee_payer": "collector", "amount": "0.35"}],
        "transaction_details": {"net_received_amount": "44.78"},
        "money_release_status": "released",
        "money_release_date": "2022-07-11T11:20:00-03:00",
        **overrides,
    }


@pytest.mark.parametrize(
    "fields",
    [
        {"fee_details": []},
        {"fee_details": [{"type": "mercadopago_fee", "fee_payer": "payer", "amount": "0.35"}]},
        {"fee_details": [{"type": "application_fee", "fee_payer": "collector", "amount": "0.35"}]},
        {"transaction_details": {"net_received_amount": "44.79"}},
        {"transaction_details": {"net_received_amount": "NaN"}},
        {"transaction_details": {"net_received_amount": "44.784"}},
        {"payment_method_id": "credit_card"},
        {"currency_id": "USD"},
        {"collector_id": None},
        {"transaction_amount_refunded": 42},
        {"status": "pending"},
    ],
)
def test_mp_ignores_unverified_or_incomplete_fee_evidence(fields):
    from app.services.online_payments.mercado_pago import MercadoPagoProvider

    assert MercadoPagoProvider._map(_mp_payload(**fields)).evidence is None


def test_mp_evidence_replay_seller_scope_and_verified_release(isolated_env):
    from app.services.online_payments.mercado_pago import MercadoPagoProvider
    from app.services.online_payments.provider_evidence import AMOUNTS, RELEASE
    from app.services.online_payments.service import OnlinePaymentService

    engine, client = isolated_env
    shift = _seed_shift(engine)
    _seed_bank_account(engine, provider="mercado_pago")
    _seed(engine, shift.id, 7890, status="pending")
    _seed(engine, shift.id, 7891, provider="pagbank")
    token = current_restaurante_id.set(RID_A)
    try:
        with SessionLocal(bind=engine) as db:
            acct = db.query(RestaurantPaymentAccount).filter_by(restaurante_id=RID_A).one()
            acct.provider_user_id = "781"
            intent = db.get(OnlinePaymentIntent, f"int-{RID_A}-7890")
            intent.external_payment_id = "12345678"
            db.commit()

            def apply(**fields):
                _result, applied = OnlinePaymentService.apply_provider_snapshot_in_session(
                    db,
                    account=acct,
                    intent=intent,
                    payment=MercadoPagoProvider._map(_mp_payload(**fields)),
                )
                db.commit()
                return applied

            assert apply(money_release_status="pending")
            assert not apply(collector_id=777)
            assert not apply(money_release_date="2099-01-02T12:00:00Z")
            assert db.query(OnlineOrderOperationalAudit).filter_by(action=RELEASE).count() == 0
            assert not apply()
            assert not apply()
            assert db.query(OnlineOrderOperationalAudit).filter_by(action=AMOUNTS).count() == 1
            assert db.query(OnlineOrderOperationalAudit).filter_by(action=RELEASE).count() == 1
            assert db.query(Pagamento).filter_by(comanda_id=intent.comanda_id).count() == 1
    finally:
        current_restaurante_id.reset(token)
    data = _get(client, period="shift")
    assert data["summary"]["confirmed"]["count"] == 2
    assert data["summary"]["fee_count"] == 1
    assert data["summary"]["fee_amount"] == "0.35"
    assert data["summary"]["net_amount"] == "44.78"
    rows = {item["provider"]: item for item in data["items"]}
    assert rows["pagbank"]["fee_amount"] is None
    assert rows["mercado_pago"]["released_at"] == "2022-07-11T14:20:00+00:00"
