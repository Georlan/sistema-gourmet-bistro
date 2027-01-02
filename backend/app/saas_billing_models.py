from __future__ import annotations

import datetime
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    UniqueConstraint,
    Numeric,
    String,
    Text,
    text,
    event,
    false,
)

from .contract_models import ContractEvidenceBase
from .database import Base, current_restaurante_id


class SaaSBillingSetup(ContractEvidenceBase):
    """
    Setup ou intenção de cobrança SaaS antes da ativação do restaurante.
    Nasce na fase pública de contratação e armazena o status da configuração
    financeira (ex.: cartão tokenizado no gateway ou autorização de Pix Automático).
    NUNCA armazena PAN completo ou CVV.
    """

    __tablename__ = "saas_billing_setups"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    protocol = Column(String(64), nullable=False, unique=True, index=True)
    contract_acceptance_id = Column(
        String(36),
        ForeignKey("contract_acceptances.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # FK para restaurantes é criada pela migração Alembic explícita. Não declaramos
    # ForeignKey aqui porque a tabela alvo vive em Base.metadata separado por design.
    restaurante_id = Column(Integer, nullable=True, index=True)

    provider = Column(String(32), nullable=False, default="mercado_pago")
    payment_method_type = Column(String(32), nullable=False, default="credit_card")
    # Status: pending | ready | failed | canceled
    status = Column(String(32), nullable=False, default="pending", index=True)

    provider_customer_id = Column(String(100), nullable=True)
    provider_payment_method_reference = Column(String(100), nullable=True)
    provider_subscription_id = Column(String(100), nullable=True)
    billing_cycle = Column(String(16), nullable=True)  # monthly | annual

    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        Index("ix_saas_billing_setups_protocol_status", "protocol", "status"),
        CheckConstraint(
            "status IN ('pending', 'ready', 'failed', 'canceled')",
            name="ck_saas_billing_setups_status",
        ),
        CheckConstraint(
            "provider IN ('mercado_pago', 'asaas', 'manual_pix')",
            name="ck_saas_billing_setups_provider",
        ),
        CheckConstraint(
            "payment_method_type IN ('credit_card', 'pix', 'pix_automatic', 'account_money', 'boleto', 'hosted_invoice')",
            name="ck_saas_billing_setups_payment_method",
        ),
        CheckConstraint(
            "billing_cycle IS NULL OR billing_cycle IN ('monthly', 'annual', 'mensal', 'anual')",
            name="ck_saas_billing_setups_billing_cycle",
        ),
        Index(
            "uq_saas_billing_setups_provider_sub",
            "provider",
            "provider_subscription_id",
            unique=True,
            postgresql_where=text("provider_subscription_id IS NOT NULL"),
            sqlite_where=text("provider_subscription_id IS NOT NULL"),
        ),
    )


class SaaSSubscription(Base):
    """
    Assinatura canônica do tenant KÔMA após a ativação.
    Fonte de verdade sobre período vigente, status e grace period.
    """

    __tablename__ = "saas_subscriptions"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        unique=True,
        index=True,
    )
    provider = Column(String(32), nullable=False, default="mercado_pago")
    provider_customer_id = Column(String(100), nullable=True)
    provider_subscription_id = Column(String(100), nullable=True)
    payer_name = Column(String(160), nullable=True)
    payer_email = Column(String(254), nullable=True)
    payer_tax_id_encrypted = Column(Text, nullable=True)
    payment_method_type = Column(String(32), nullable=True)
    billing_cycle = Column(String(16), nullable=False, default="monthly")
    # onboarding | trialing | active | past_due | canceled | suspended
    status = Column(String(32), nullable=False, default="trialing", index=True)

    trial_started_at = Column(DateTime(timezone=True), nullable=True)
    trial_ends_at = Column(DateTime(timezone=True), nullable=True)
    onboarding_completed_at = Column(DateTime(timezone=True), nullable=True)
    first_charge_eligible_at = Column(DateTime(timezone=True), nullable=True)
    billing_due_day = Column(Integer, nullable=True)
    payment_term_days = Column(Integer, nullable=False, default=0, server_default=text("0"))
    next_emission_at = Column(DateTime(timezone=True), nullable=True)
    grace_days = Column(Integer, nullable=False, default=5, server_default=text("5"))
    current_period_start = Column(DateTime(timezone=True), nullable=True)
    current_period_end = Column(DateTime(timezone=True), nullable=True)
    grace_until = Column(DateTime(timezone=True), nullable=True)
    delinquency_block_enabled = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    delinquency_block_after_at = Column(DateTime(timezone=True), nullable=True)
    # Covers only the exact paid period invalidated by an authoritative Asaas refund.
    asaas_refunded_period_start = Column(DateTime(timezone=True), nullable=True)
    asaas_refunded_period_end = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('onboarding', 'trialing', 'active', 'past_due', 'canceled', 'suspended')",
            name="ck_saas_subscriptions_status",
        ),
        CheckConstraint(
            "provider IN ('mercado_pago', 'asaas', 'manual_pix')",
            name="ck_saas_subscriptions_provider",
        ),
        CheckConstraint(
            "billing_cycle IN ('monthly', 'annual', 'mensal', 'anual')",
            name="ck_saas_subscriptions_billing_cycle",
        ),
        CheckConstraint(
            "payment_method_type IS NULL OR payment_method_type IN ('credit_card', 'pix', 'pix_automatic', 'account_money', 'boleto', 'hosted_invoice')",
            name="ck_saas_subscriptions_payment_method",
        ),
        CheckConstraint(
            "billing_due_day IS NULL OR (billing_due_day >= 1 AND billing_due_day <= 31)",
            name="ck_saas_subscriptions_billing_due_day",
        ),
        CheckConstraint(
            "payment_term_days >= 0 AND payment_term_days <= 60",
            name="ck_saas_subscriptions_payment_term_days",
        ),
        CheckConstraint(
            "grace_days >= 0 AND grace_days <= 60",
            name="ck_saas_subscriptions_grace_days",
        ),
        Index(
            "uq_saas_subscriptions_provider_sub",
            "provider",
            "provider_subscription_id",
            unique=True,
            postgresql_where=text("provider_subscription_id IS NOT NULL"),
            sqlite_where=text("provider_subscription_id IS NOT NULL"),
        ),
    )

class SaaSPlanChange(Base):
    """Mudança de plano tenant-scoped aguardando sincronização financeira e aplicação atômica."""

    __tablename__ = "saas_plan_changes"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    # O aceite global vive em metadata separado; a FK é criada pela migração explícita.
    acceptance_id = Column(String(36), nullable=False, unique=True, index=True)
    source_protocol = Column(String(64), nullable=False)
    source_plan = Column(String(20), nullable=False)
    target_plan = Column(String(20), nullable=False)
    billing_cycle = Column(String(16), nullable=False)
    target_billing_amount = Column(Numeric(12, 2), nullable=False)
    target_marketplace_rate = Column(Numeric(8, 6), nullable=False)
    pricing_version = Column(String(32), nullable=True)

    # pending -> provider_syncing -> provider_synced -> applied
    status = Column(String(32), nullable=False, default="pending", index=True)
    provider_action = Column(String(32), nullable=False, default="none")
    requested_by_user_id = Column(String(64), nullable=False)
    last_error_code = Column(String(64), nullable=True)
    provider_synced_at = Column(DateTime(timezone=True), nullable=True)
    applied_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'provider_syncing', 'provider_synced', 'applied', 'canceled')",
            name="ck_saas_plan_changes_status",
        ),
        CheckConstraint(
            "provider_action IN ('none', 'update_amount', 'cancel', 'verify_pix', 'billing_setup_required')",
            name="ck_saas_plan_changes_provider_action",
        ),
        CheckConstraint(
            "billing_cycle IN ('monthly', 'annual', 'mensal', 'anual')",
            name="ck_saas_plan_changes_billing_cycle",
        ),
        Index(
            "uq_saas_plan_changes_one_active_per_tenant",
            "restaurante_id",
            unique=True,
            postgresql_where=text(
                "status IN ('pending', 'provider_syncing', 'provider_synced')"
            ),
            sqlite_where=text(
                "status IN ('pending', 'provider_syncing', 'provider_synced')"
            ),
        ),
    )


class SaaSCommercialGrant(Base):
    """Condição comercial especial persistente e auditável (ex.: KÔMA Founders)."""

    __tablename__ = "saas_commercial_grants"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    cohort_code = Column(String(32), nullable=False, default="founders_5")
    fixed_monthly_price = Column(Numeric(12, 2), nullable=False)
    free_addon_licenses = Column(Boolean, nullable=False, default=True)
    active = Column(Boolean, nullable=False, default=True, index=True)

    granted_by = Column(String(64), nullable=False)
    reason = Column(Text, nullable=False)
    granted_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    revoked_by = Column(String(64), nullable=True)
    revoke_reason = Column(Text, nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "cohort_code IN ('founders_5')",
            name="ck_saas_commercial_grants_cohort",
        ),
        CheckConstraint(
            "fixed_monthly_price >= 0",
            name="ck_saas_commercial_grants_price",
        ),
        Index(
            "uq_saas_commercial_grants_active_tenant_cohort",
            "restaurante_id",
            "cohort_code",
            unique=True,
            postgresql_where=text("active IS TRUE"),
            sqlite_where=text("active = 1"),
        ),
    )



class SaaSCycleRealignment(Base):
    """Immutable approved proposal; not an active billing adjustment."""

    __tablename__ = "saas_cycle_realignments"
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), nullable=False)
    historical_invoice_id = Column(String(36), ForeignKey("direct_pix_fee_invoices.id"), nullable=False)
    revision = Column(String(64), nullable=False)
    status = Column(String(40), nullable=False, default="approved_pending_integration")
    plan = Column(JSON, nullable=False)
    approved_by = Column(String(255), nullable=False)
    reason = Column(Text, nullable=False)
    approved_at = Column(DateTime(timezone=True), nullable=False)
    __table_args__ = (
        UniqueConstraint("restaurante_id", "historical_invoice_id", name="uq_saas_cycle_realign_invoice"),
        CheckConstraint("status = 'approved_pending_integration'", name="ck_saas_cycle_realign_pending"),
    )


@event.listens_for(SaaSCycleRealignment, "before_update")
@event.listens_for(SaaSCycleRealignment, "before_delete")
def _preserve_cycle_realignment_approval(mapper, connection, target):
    raise PermissionError("A aprovação de realinhamento é imutável.")


class SaaSCycleRealignmentActivation(Base):
    """Explicit activation evidence; no runtime writer/route exists in this slice."""

    __tablename__ = "saas_cycle_realignment_activations"
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), primary_key=True)
    approval_id = Column(String(36), ForeignKey("saas_cycle_realignments.id"), nullable=False, unique=True)
    effective_due_at = Column(DateTime(timezone=True), nullable=False)
    notice_at = Column(DateTime(timezone=True), nullable=False)
    notice_reference = Column(String(128), nullable=False)
    transition_grace_until = Column(DateTime(timezone=True), nullable=False)
    activated_at = Column(DateTime(timezone=True), nullable=False)
    activated_by = Column(String(255), nullable=False)


@event.listens_for(SaaSCycleRealignmentActivation, "before_update")
@event.listens_for(SaaSCycleRealignmentActivation, "before_delete")
def _preserve_cycle_realignment_activation(mapper, connection, target):
    raise PermissionError("A ativação de realinhamento é imutável.")


class SaaSCycleRealignmentNotice(Base):
    """Explicit in-app read acknowledgement, immutable; no delivery side effect."""

    __tablename__ = "saas_cycle_realignment_notices"
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), nullable=False)
    approval_id = Column(String(36), ForeignKey("saas_cycle_realignments.id"), nullable=False, unique=True)
    revision = Column(String(64), nullable=False)
    message = Column(Text, nullable=False)
    acknowledged_by = Column(String(36), nullable=False)
    evidence_type = Column(String(16), nullable=False, default="ack", server_default="ack")
    seen_at = Column(DateTime(timezone=True), nullable=False)


@event.listens_for(SaaSCycleRealignmentNotice, "before_update")
@event.listens_for(SaaSCycleRealignmentNotice, "before_delete")
def _preserve_cycle_realignment_notice(mapper, connection, target):
    raise PermissionError("A evidência de aviso é imutável.")


class SaaSCycleRealignmentRelease(Base):
    """Immutable first-emission authorization, manual by default."""

    __tablename__ = "saas_cycle_realignment_releases"
    restaurante_id = Column(Integer, ForeignKey("saas_cycle_realignment_activations.restaurante_id"), primary_key=True)
    approval_id = Column(String(36), ForeignKey("saas_cycle_realignments.id"), nullable=False, unique=True)
    due_at = Column(DateTime(timezone=True), nullable=False)
    competence = Column(String(7), nullable=False)
    amount = Column(Numeric(12,2), nullable=False)
    revision = Column(String(64), nullable=False)
    released_by = Column(String(255), nullable=False)
    reason = Column(Text, nullable=False)
    released_at = Column(DateTime(timezone=True), nullable=False)
    automatic_allowed = Column(Boolean, nullable=False, default=False, server_default=false())


@event.listens_for(SaaSCycleRealignmentRelease, "before_update")
@event.listens_for(SaaSCycleRealignmentRelease, "before_delete")
def _preserve_cycle_realignment_release(mapper, connection, target):
    raise PermissionError("A liberação de emissão é imutável.")


class SaaSCycleRealignmentPublication(Base):
    """Immutable in-app publication. Publication is NOT evidence of display/read."""
    __tablename__ = "saas_cycle_realignment_publications"
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), nullable=False)
    approval_id = Column(String(36), ForeignKey("saas_cycle_realignments.id"), nullable=False, unique=True)
    revision = Column(String(64), nullable=False)
    message = Column(Text, nullable=False)
    published_at = Column(DateTime(timezone=True), nullable=False)
    published_by = Column(String(255), nullable=False)


@event.listens_for(SaaSCycleRealignmentPublication, "before_update")
@event.listens_for(SaaSCycleRealignmentPublication, "before_delete")
def _preserve_cycle_realignment_publication(mapper, connection, target):
    raise PermissionError("A publicação do aviso é imutável.")
