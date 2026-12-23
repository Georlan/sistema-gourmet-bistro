"""add asaas saas billing foundation, multi-provider constraints, and webhook inbox

Revision ID: 20261129billing5
Revises: 20261128scale1
Create Date: 2026-11-29 15:30:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261129billing5"
down_revision: Union[str, Sequence[str], None] = "20261128scale1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

NEW_PROVIDER_SQL = "provider IN ('mercado_pago', 'asaas', 'manual_pix')"
OLD_PROVIDER_SQL = "provider IN ('mercado_pago')"

NEW_SETUPS_METHOD_SQL = (
    "payment_method_type IN ('credit_card', 'pix', 'pix_automatic', 'account_money', 'boleto', 'hosted_invoice')"
)
OLD_SETUPS_METHOD_SQL = (
    "payment_method_type IN ('credit_card', 'pix', 'pix_automatic', 'account_money')"
)

NEW_SUBS_METHOD_SQL = (
    "payment_method_type IS NULL OR payment_method_type IN "
    "('credit_card', 'pix', 'pix_automatic', 'account_money', 'boleto', 'hosted_invoice')"
)
OLD_SUBS_METHOD_SQL = (
    "payment_method_type IS NULL OR payment_method_type IN "
    "('credit_card', 'pix', 'pix_automatic', 'account_money')"
)


def _update_saas_constraints(*, upgrade_mode: bool) -> None:
    bind = op.get_bind()
    provider_sql = NEW_PROVIDER_SQL if upgrade_mode else OLD_PROVIDER_SQL
    setups_method_sql = NEW_SETUPS_METHOD_SQL if upgrade_mode else OLD_SETUPS_METHOD_SQL
    subs_method_sql = NEW_SUBS_METHOD_SQL if upgrade_mode else OLD_SUBS_METHOD_SQL

    if bind.dialect.name == "sqlite":
        with op.batch_alter_table("saas_billing_setups") as batch_op:
            batch_op.drop_constraint("ck_saas_billing_setups_provider", type_="check")
            batch_op.create_check_constraint("ck_saas_billing_setups_provider", provider_sql)
            batch_op.drop_constraint("ck_saas_billing_setups_payment_method", type_="check")
            batch_op.create_check_constraint("ck_saas_billing_setups_payment_method", setups_method_sql)

        with op.batch_alter_table("saas_subscriptions") as batch_op:
            batch_op.drop_constraint("ck_saas_subscriptions_provider", type_="check")
            batch_op.create_check_constraint("ck_saas_subscriptions_provider", provider_sql)
            batch_op.drop_constraint("ck_saas_subscriptions_payment_method", type_="check")
            batch_op.create_check_constraint("ck_saas_subscriptions_payment_method", subs_method_sql)
        return

    op.drop_constraint("ck_saas_billing_setups_provider", "saas_billing_setups", type_="check")
    op.create_check_constraint(
        "ck_saas_billing_setups_provider", "saas_billing_setups", provider_sql
    )
    op.drop_constraint("ck_saas_billing_setups_payment_method", "saas_billing_setups", type_="check")
    op.create_check_constraint(
        "ck_saas_billing_setups_payment_method", "saas_billing_setups", setups_method_sql
    )

    op.drop_constraint("ck_saas_subscriptions_provider", "saas_subscriptions", type_="check")
    op.create_check_constraint(
        "ck_saas_subscriptions_provider", "saas_subscriptions", provider_sql
    )
    op.drop_constraint("ck_saas_subscriptions_payment_method", "saas_subscriptions", type_="check")
    op.create_check_constraint(
        "ck_saas_subscriptions_payment_method", "saas_subscriptions", subs_method_sql
    )


def upgrade() -> None:
    bind = op.get_bind()
    pg = bind.dialect.name == "postgresql"
    finance_schema = "koma_internal" if pg else None
    if pg:
        op.execute("CREATE SCHEMA IF NOT EXISTS koma_internal")

    _update_saas_constraints(upgrade_mode=True)

    # Expand direct_pix_fee_invoices safely with nullable provider & settlement columns
    with op.batch_alter_table("direct_pix_fee_invoices") as batch_op:
        batch_op.add_column(sa.Column("provider", sa.String(length=32), nullable=True))
        batch_op.add_column(sa.Column("provider_customer_id", sa.String(length=100), nullable=True))
        batch_op.add_column(sa.Column("external_reference", sa.String(length=128), nullable=True))
        batch_op.add_column(sa.Column("hosted_invoice_url", sa.String(length=512), nullable=True))
        batch_op.add_column(sa.Column("provider_status", sa.String(length=32), nullable=True))
        batch_op.add_column(sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("gross_amount", sa.Numeric(14, 2), nullable=True))
        batch_op.add_column(sa.Column("provider_fee_amount", sa.Numeric(14, 2), nullable=True))
        batch_op.add_column(sa.Column("net_amount", sa.Numeric(14, 2), nullable=True))
        batch_op.create_check_constraint(
            "ck_direct_pix_fee_invoices_provider",
            "provider IS NULL OR provider IN ('mercado_pago', 'asaas', 'manual_pix')",
        )

    op.create_index(
        "uq_direct_pix_invoices_provider_payment",
        "direct_pix_fee_invoices",
        ["provider", "provider_payment_id"],
        unique=True,
        postgresql_where=sa.text("provider IS NOT NULL AND provider_payment_id IS NOT NULL"),
        sqlite_where=sa.text("provider IS NOT NULL AND provider_payment_id IS NOT NULL"),
    )
    op.create_index(
        "uq_direct_pix_invoices_external_ref",
        "direct_pix_fee_invoices",
        ["external_reference"],
        unique=True,
        postgresql_where=sa.text("external_reference IS NOT NULL"),
        sqlite_where=sa.text("external_reference IS NOT NULL"),
    )

    # Expand super_admin_company_receipts with fee/net columns
    with op.batch_alter_table("super_admin_company_receipts", schema=finance_schema) as batch_op:
        batch_op.add_column(sa.Column("fee_amount", sa.Numeric(12, 2), nullable=True))
        batch_op.add_column(sa.Column("net_amount", sa.Numeric(12, 2), nullable=True))

    # Durable webhook inbox for SaaS billing events
    op.create_table(
        "saas_billing_webhook_events",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("provider_event_id", sa.String(length=128), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("provider_payment_id", sa.String(length=128), nullable=True),
        sa.Column("provider_customer_id", sa.String(length=100), nullable=True),
        sa.Column("external_reference", sa.String(length=128), nullable=True),
        sa.Column("restaurante_id", sa.Integer(), nullable=True),
        sa.Column("invoice_id", sa.String(length=36), nullable=True),
        sa.Column("processing_status", sa.String(length=32), nullable=False, server_default="received"),
        sa.Column("processing_reason", sa.String(length=255), nullable=True),
        sa.Column("payload_summary", sa.JSON(), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("provider", "provider_event_id", name="uq_saas_webhook_events_provider_event_id"),
        schema=finance_schema,
    )
    op.create_index(
        "ix_saas_billing_webhook_events_provider_payment_id",
        "saas_billing_webhook_events",
        ["provider_payment_id"],
        schema=finance_schema,
    )
    op.create_index(
        "ix_saas_billing_webhook_events_external_reference",
        "saas_billing_webhook_events",
        ["external_reference"],
        schema=finance_schema,
    )
    op.create_index(
        "ix_saas_billing_webhook_events_restaurante_received",
        "saas_billing_webhook_events",
        ["restaurante_id", "received_at"],
        schema=finance_schema,
    )

    if pg:
        full = "koma_internal.saas_billing_webhook_events"
        op.execute(f"ALTER TABLE {full} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {full} FORCE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON TABLE {full} FROM PUBLIC")
        op.execute(
            f"""DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE {full} FROM anon; END IF;
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE {full} FROM authenticated; END IF;
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='koma_app') THEN
                    GRANT USAGE ON SCHEMA koma_internal TO koma_app;
                    GRANT SELECT, INSERT, UPDATE ON TABLE {full} TO koma_app;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_policies
                        WHERE schemaname='koma_internal' AND tablename='saas_billing_webhook_events'
                          AND policyname='saas_billing_webhook_events_backend'
                    ) THEN
                        CREATE POLICY saas_billing_webhook_events_backend ON {full} FOR ALL TO koma_app USING (true) WITH CHECK (true);
                    END IF;
                END IF;
            END $$"""
        )


def downgrade() -> None:
    conn = op.get_bind()
    pg = conn.dialect.name == "postgresql"
    finance_schema = "koma_internal" if pg else None

    for table_name in ("saas_billing_setups", "saas_subscriptions"):
        non_mp = conn.execute(
            sa.text(f"SELECT count(*) FROM {table_name} WHERE provider <> 'mercado_pago'")
        ).scalar() or 0
        extra_methods = conn.execute(
            sa.text(
                f"SELECT count(*) FROM {table_name} "
                "WHERE payment_method_type IN ('boleto', 'hosted_invoice')"
            )
        ).scalar() or 0
        if non_mp > 0 or extra_methods > 0:
            raise RuntimeError(
                f"Downgrade abortado: {table_name} possui registros Asaas/manual_pix ou métodos novos."
            )

    if pg:
        op.execute(
            "DROP POLICY IF EXISTS saas_billing_webhook_events_backend ON koma_internal.saas_billing_webhook_events"
        )

    op.drop_index(
        "ix_saas_billing_webhook_events_restaurante_received",
        table_name="saas_billing_webhook_events",
        schema=finance_schema,
    )
    op.drop_index(
        "ix_saas_billing_webhook_events_external_reference",
        table_name="saas_billing_webhook_events",
        schema=finance_schema,
    )
    op.drop_index(
        "ix_saas_billing_webhook_events_provider_payment_id",
        table_name="saas_billing_webhook_events",
        schema=finance_schema,
    )
    op.drop_table("saas_billing_webhook_events", schema=finance_schema)

    with op.batch_alter_table("super_admin_company_receipts", schema=finance_schema) as batch_op:
        batch_op.drop_column("net_amount")
        batch_op.drop_column("fee_amount")

    op.drop_index("uq_direct_pix_invoices_external_ref", table_name="direct_pix_fee_invoices")
    op.drop_index("uq_direct_pix_invoices_provider_payment", table_name="direct_pix_fee_invoices")

    with op.batch_alter_table("direct_pix_fee_invoices") as batch_op:
        batch_op.drop_constraint("ck_direct_pix_fee_invoices_provider", type_="check")
        batch_op.drop_column("net_amount")
        batch_op.drop_column("provider_fee_amount")
        batch_op.drop_column("gross_amount")
        batch_op.drop_column("confirmed_at")
        batch_op.drop_column("provider_status")
        batch_op.drop_column("hosted_invoice_url")
        batch_op.drop_column("external_reference")
        batch_op.drop_column("provider_customer_id")
        batch_op.drop_column("provider")

    _update_saas_constraints(upgrade_mode=False)
