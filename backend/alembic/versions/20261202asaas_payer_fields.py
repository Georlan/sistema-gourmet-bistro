"""add payer fields to saas_subscriptions

Revision ID: 20261202asaas1
Revises: 20261202central2
Create Date: 2026-12-02 23:10:00.000000
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261202asaas1"
down_revision = "20261202central2"
branch_labels = None
depends_on = None


def _column_exists(inspector: sa.Inspector, table_name: str, column_name: str) -> bool:
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("saas_subscriptions"):
        return

    if not _column_exists(inspector, "saas_subscriptions", "payer_name"):
        op.add_column(
            "saas_subscriptions",
            sa.Column("payer_name", sa.String(length=160), nullable=True),
        )
    if not _column_exists(inspector, "saas_subscriptions", "payer_email"):
        op.add_column(
            "saas_subscriptions",
            sa.Column("payer_email", sa.String(length=254), nullable=True),
        )
    if not _column_exists(inspector, "saas_subscriptions", "payer_tax_id_encrypted"):
        op.add_column(
            "saas_subscriptions",
            sa.Column("payer_tax_id_encrypted", sa.Text(), nullable=True),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("saas_subscriptions"):
        return

    if _column_exists(inspector, "saas_subscriptions", "payer_tax_id_encrypted"):
        op.drop_column("saas_subscriptions", "payer_tax_id_encrypted")
    if _column_exists(inspector, "saas_subscriptions", "payer_email"):
        op.drop_column("saas_subscriptions", "payer_email")
    if _column_exists(inspector, "saas_subscriptions", "payer_name"):
        op.drop_column("saas_subscriptions", "payer_name")
