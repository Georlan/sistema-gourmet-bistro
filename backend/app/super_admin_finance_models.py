"""Owner finances are global, separate from restaurant operational data."""
import datetime as dt
import uuid
from sqlalchemy import Column, Date, DateTime, ForeignKeyConstraint, Integer, JSON, Numeric, String, UniqueConstraint
from sqlalchemy.orm import declarative_base
from .config import settings

FinanceBase = declarative_base()
FINANCE_SCHEMA = None if settings.DATABASE_URL.startswith('sqlite') else 'koma_internal'


class OwnerFinanceMonth(FinanceBase):
    __tablename__ = 'super_admin_finance_months'
    __table_args__ = {'schema': FINANCE_SCHEMA}
    period = Column(String(7), primary_key=True)
    costs = Column(JSON, nullable=False)
    actor = Column(String(254), nullable=False)
    reason = Column(String(1000), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))


class OwnerFinanceAudit(FinanceBase):
    __tablename__ = 'super_admin_finance_audit'
    __table_args__ = {'schema': FINANCE_SCHEMA}
    id = Column(String(36), primary_key=True)
    period = Column(String(7), nullable=False, index=True)
    before_data = Column(JSON, nullable=True)
    after_data = Column(JSON, nullable=False)
    actor = Column(String(254), nullable=False)
    reason = Column(String(1000), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))


class SaaSCompanyReceipt(FinanceBase):
    """Idempotent ledger of KÔMA company receipts and cash reversals."""

    __tablename__ = 'super_admin_company_receipts'
    __table_args__ = (
        UniqueConstraint('provider', 'external_reference', name='uq_company_receipts_provider_ref'),
        {'schema': FINANCE_SCHEMA},
    )

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, nullable=False, index=True)
    source_type = Column(String(32), nullable=False)  # mp_recurring_payment | asaas_subscription_refund | vip_onboarding | addon_module | manual_adjustment
    provider = Column(String(32), nullable=False)  # mercado_pago | asaas | pix | manual
    external_reference = Column(String(128), nullable=False)
    plan_code = Column(String(20), nullable=True)
    payment_method = Column(String(32), nullable=False)  # pix | credit_card | account_money | other
    status = Column(String(24), nullable=False, default='paid')  # open | paid | overdue | refunded
    competence_period = Column(String(7), nullable=False, index=True)
    gross_amount = Column(Numeric(12, 2), nullable=False)
    fee_amount = Column(Numeric(12, 2), nullable=True)
    net_amount = Column(Numeric(12, 2), nullable=True)
    received_at = Column(DateTime(timezone=True), nullable=True)
    due_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))


class SaaSBillingWebhookEvent(FinanceBase):
    """Idempotent inbox of SaaS billing webhook events (Asaas/Mercado Pago)."""

    __tablename__ = 'saas_billing_webhook_events'
    __table_args__ = (
        UniqueConstraint('provider', 'provider_event_id', name='uq_saas_webhook_events_provider_event_id'),
        {'schema': FINANCE_SCHEMA},
    )

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    provider = Column(String(32), nullable=False)
    provider_event_id = Column(String(128), nullable=False)
    event_type = Column(String(64), nullable=False)
    provider_payment_id = Column(String(128), nullable=True, index=True)
    provider_customer_id = Column(String(100), nullable=True)
    external_reference = Column(String(128), nullable=True, index=True)
    restaurante_id = Column(Integer, nullable=True, index=True)
    invoice_id = Column(String(36), nullable=True)
    processing_status = Column(String(32), nullable=False, default='received')  # received | processed | ignored | disputed | failed
    processing_reason = Column(String(255), nullable=True)
    payload_summary = Column(JSON, nullable=True)
    received_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))
    processed_at = Column(DateTime(timezone=True), nullable=True)


class SaaSTariffRevision(FinanceBase):
    """Append-only draft of the tariff catalog and candidate offer quotes."""

    __tablename__ = "saas_tariff_revisions"
    __table_args__ = (
        UniqueConstraint("version", "effective_from", name="uq_saas_tariff_revisions_version_date"),
        {"schema": FINANCE_SCHEMA},
    )

    version = Column(String(64), primary_key=True)
    effective_from = Column(Date, nullable=False)
    catalog_version = Column(String(64), nullable=False)
    tariff_snapshot = Column(JSON, nullable=False)
    offer_snapshot = Column(JSON, nullable=False)
    actor = Column(String(254), nullable=False)
    reason = Column(String(500), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))


class SaaSTariffApproval(FinanceBase):
    """A separate decision preserves the original draft unmodified."""

    __tablename__ = "saas_tariff_approvals"
    __table_args__ = (
        ForeignKeyConstraint(
            ["version", "effective_from"],
            [f"{FINANCE_SCHEMA+'.' if FINANCE_SCHEMA else ''}saas_tariff_revisions.version",
             f"{FINANCE_SCHEMA+'.' if FINANCE_SCHEMA else ''}saas_tariff_revisions.effective_from"],
            name="fk_tariff_approval_revision_date",
        ),
        UniqueConstraint("effective_from", name="uq_saas_tariff_approvals_effective_from"),
        {"schema": FINANCE_SCHEMA},
    )

    version = Column(String(64), primary_key=True)
    effective_from = Column(Date, nullable=False)
    actor = Column(String(254), nullable=False)
    reason = Column(String(500), nullable=False)
    approved_at = Column(DateTime(timezone=True), nullable=False, default=lambda: dt.datetime.now(dt.timezone.utc))
