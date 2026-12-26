"""Primeiro dia financeiro usando somente SQLite efêmero e dados sintéticos."""
import datetime

import pytest
from sqlalchemy import Boolean, Column, DateTime, Integer, MetaData, String, Table, create_engine
from sqlalchemy.orm import Session

from app.services.financial_read import financial_history_start_day


NOW = datetime.datetime(2026, 12, 26, 14, 30, tzinfo=datetime.timezone(datetime.timedelta(hours=-3)))
TENANT = 9871
OTHER_TENANT = 9872


@pytest.fixture
def ledger():
    # Only columns consumed by the read model are needed. No shared database,
    # auth override, network connection or production credentials are used.
    metadata = MetaData()
    commands = Table(
        "comandas", metadata,
        Column("id", String, primary_key=True),
        Column("restaurante_id", Integer, nullable=False),
        Column("onboarding_test", Boolean, nullable=False),
    )
    payments = Table(
        "pagamentos", metadata,
        Column("id", String, primary_key=True),
        Column("restaurante_id", Integer, nullable=False),
        Column("comanda_id", String, nullable=False),
        Column("status", String, nullable=False),
        Column("criado_em", DateTime, nullable=False),
    )
    refunds = Table(
        "pagamento_estornos", metadata,
        Column("id", String, primary_key=True),
        Column("restaurante_id", Integer, nullable=False),
        Column("pagamento_id", String, nullable=False),
        Column("criado_em", DateTime, nullable=False),
    )
    engine = create_engine("sqlite://")
    metadata.create_all(engine)
    try:
        with Session(engine) as db:
            yield db, commands, payments, refunds
    finally:
        engine.dispose()


def _payment(identifier, day, *, tenant=TENANT, status="aprovado", command=None):
    return {
        "id": identifier,
        "restaurante_id": tenant,
        "comanda_id": command or identifier,
        "status": status,
        "criado_em": datetime.datetime.fromisoformat(day),
    }


def test_history_empty_or_only_future_returns_current_operational_day(ledger):
    db, _, payments, _ = ledger
    assert financial_history_start_day(db, TENANT, now=NOW) == NOW.date()
    db.execute(payments.insert(), [
        _payment("future", "2027-01-01T12:00:00"),
        _payment("pending", "2020-01-01T12:00:00", status="pendente"),
        _payment("cancelled", "2021-01-01T12:00:00", status="cancelado"),
    ])
    assert financial_history_start_day(db, TENANT, now=NOW) == NOW.date()


def test_history_uses_approved_payment_local_date_and_excludes_tenant_and_onboarding(ledger):
    db, commands, payments, _ = ledger
    db.execute(commands.insert(), [
        {"id": "approved", "restaurante_id": TENANT, "onboarding_test": False},
        {"id": "onboarding", "restaurante_id": TENANT, "onboarding_test": True},
        {"id": "other", "restaurante_id": OTHER_TENANT, "onboarding_test": False},
    ])
    db.execute(payments.insert(), [
        # 02:30 UTC belongs to the previous local date in Fortaleza.
        _payment("approved", "2026-08-05T02:30:00"),
        _payment("onboarding", "2019-01-01T12:00:00"),
        _payment("other", "2018-01-01T12:00:00", tenant=OTHER_TENANT),
        _payment("pending", "2017-01-01T12:00:00", status="pendente"),
        _payment("cancelled", "2016-01-01T12:00:00", status="cancelado"),
    ])
    assert financial_history_start_day(db, TENANT, now=NOW) == datetime.date(2026, 8, 4)


def test_history_includes_authoritative_refunds_and_filters_their_onboarding_and_tenant(ledger):
    db, commands, payments, refunds = ledger
    db.execute(commands.insert(), [
        {"id": "sale", "restaurante_id": TENANT, "onboarding_test": False},
        {"id": "onboarding", "restaurante_id": TENANT, "onboarding_test": True},
    ])
    # Like _refunds_in_period, refunds are ledger events; their eligibility is
    # not reinterpreted from the current status of the original payment.
    db.execute(payments.insert(), [
        _payment("sale", "2026-07-01T12:00:00", status="cancelado"),
        _payment("onboarding", "2019-01-01T12:00:00"),
    ])
    db.execute(refunds.insert(), [
        {"id": "refund", "restaurante_id": TENANT, "pagamento_id": "sale", "criado_em": datetime.datetime(2026, 8, 1, 1)},
        {"id": "test-refund", "restaurante_id": TENANT, "pagamento_id": "onboarding", "criado_em": datetime.datetime(2020, 1, 1)},
        {"id": "other-refund", "restaurante_id": OTHER_TENANT, "pagamento_id": "sale", "criado_em": datetime.datetime(2018, 1, 1)},
        {"id": "future-refund", "restaurante_id": TENANT, "pagamento_id": "sale", "criado_em": datetime.datetime(2027, 1, 1)},
    ])
    assert financial_history_start_day(db, TENANT, now=NOW) == datetime.date(2026, 7, 31)


def test_history_keeps_legacy_payments_without_matching_command_and_scopes_joins(ledger):
    db, commands, payments, _ = ledger
    # A command from another tenant must not determine this payment's
    # onboarding status. Legacy unmatched commands follow financial_read.
    db.execute(commands.insert(), [
        {"id": "foreign-command", "restaurante_id": OTHER_TENANT, "onboarding_test": True},
    ])
    db.execute(payments.insert(), [
        _payment("legacy", "2026-09-02T02:00:00", command="missing-command"),
        _payment("scoped", "2026-09-01T02:00:00", command="foreign-command"),
    ])
    assert financial_history_start_day(db, TENANT, now=NOW) == datetime.date(2026, 8, 31)
