"""Add Pix fee coverage policy table and order/intent snapshot columns.

Revision ID: 20261204b5pixfee
Revises: 20261202asaas1
Create Date: 2026-12-04 14:00:00.000000
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261204b5pixfee"
down_revision = "20261202asaas1"
branch_labels = None
depends_on = None

_TENANT_ISOLATION_EXPR = (
    "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
)


def _column_exists(inspector: sa.Inspector, table_name: str, column_name: str) -> bool:
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def _harden_tenant_table(table_name: str) -> None:
    op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE public.{table_name} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE public.{table_name} FROM PUBLIC")
    op.execute(
        f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM authenticated;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koma_app') THEN
                REVOKE ALL ON TABLE public.{table_name} FROM koma_app;
                GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table_name} TO koma_app;
            END IF;
        END
        $$;
        """
    )
    policy_name = f"{table_name}_tenant_isolation"
    op.execute(f"DROP POLICY IF EXISTS {policy_name} ON public.{table_name}")
    op.execute(
        f"""
        CREATE POLICY {policy_name} ON public.{table_name}
        AS PERMISSIVE FOR ALL TO PUBLIC
        USING ({_TENANT_ISOLATION_EXPR})
        WITH CHECK ({_TENANT_ISOLATION_EXPR})
        """
    )


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    is_pg = bind.dialect.name == "postgresql"

    if not inspector.has_table("restaurant_payment_fee_policies"):
        op.create_table(
            "restaurant_payment_fee_policies",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("restaurante_id", sa.Integer(), nullable=False),
            sa.Column("payment_method", sa.String(length=32), nullable=False, server_default="pix"),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("policy_mode", sa.String(length=16), nullable=False, server_default="absorb"),
            sa.Column("percent_fee", sa.Numeric(precision=6, scale=4), nullable=False, server_default="0"),
            sa.Column("fixed_fee", sa.Numeric(precision=14, scale=2), nullable=False, server_default="0"),
            sa.Column("updated_by", sa.String(), nullable=True),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["restaurante_id"], ["restaurantes.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("restaurante_id", "payment_method", name="uq_payment_fee_policies_tenant_method"),
            sa.CheckConstraint(
                "payment_method IN ('pix', 'cartao_credito', 'cartao_debito')",
                name="ck_payment_fee_policies_method",
            ),
            sa.CheckConstraint("policy_mode IN ('absorb', 'cover')", name="ck_payment_fee_policies_mode"),
            sa.CheckConstraint("percent_fee >= 0 AND percent_fee <= 10", name="ck_payment_fee_policies_percent"),
            sa.CheckConstraint("fixed_fee >= 0 AND fixed_fee <= 20", name="ck_payment_fee_policies_fixed"),
        )
        op.create_index(
            "ix_restaurant_payment_fee_policies_restaurante_id",
            "restaurant_payment_fee_policies",
            ["restaurante_id"],
        )
        if is_pg:
            _harden_tenant_table("restaurant_payment_fee_policies")

    if inspector.has_table("comandas") and not _column_exists(inspector, "comandas", "payment_fee_surcharge"):
        op.add_column(
            "comandas",
            sa.Column(
                "payment_fee_surcharge",
                sa.Numeric(precision=14, scale=2),
                nullable=False,
                server_default="0",
            ),
        )

    if inspector.has_table("online_payment_intents"):
        for col_name, col_type in (
            ("fee_coverage_policy", sa.String(length=16)),
            ("fee_coverage_percent", sa.Numeric(precision=6, scale=4)),
            ("fee_coverage_fixed", sa.Numeric(precision=14, scale=2)),
            ("net_order_amount", sa.Numeric(precision=14, scale=2)),
            ("fee_surcharge_amount", sa.Numeric(precision=14, scale=2)),
        ):
            if not _column_exists(inspector, "online_payment_intents", col_name):
                op.add_column("online_payment_intents", sa.Column(col_name, col_type, nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if inspector.has_table("online_payment_intents"):
        for col_name in (
            "fee_surcharge_amount",
            "net_order_amount",
            "fee_coverage_fixed",
            "fee_coverage_percent",
            "fee_coverage_policy",
        ):
            if _column_exists(inspector, "online_payment_intents", col_name):
                op.drop_column("online_payment_intents", col_name)

    if inspector.has_table("comandas") and _column_exists(inspector, "comandas", "payment_fee_surcharge"):
        op.drop_column("comandas", "payment_fee_surcharge")

    if inspector.has_table("restaurant_payment_fee_policies"):
        op.drop_index(
            "ix_restaurant_payment_fee_policies_restaurante_id",
            table_name="restaurant_payment_fee_policies",
        )
        op.drop_table("restaurant_payment_fee_policies")
