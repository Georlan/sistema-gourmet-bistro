"""Add per-tenant delinquency blocking controls to saas_subscriptions."""

from alembic import op
import sqlalchemy as sa


revision = "20261201blockctl"
down_revision = "20261201submgr"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "saas_subscriptions",
        sa.Column(
            "delinquency_block_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "saas_subscriptions",
        sa.Column("delinquency_block_after_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade():
    bind = op.get_bind()
    if bind.execute(
        sa.text(
            """
            SELECT EXISTS (
                SELECT 1 FROM saas_subscriptions
                WHERE delinquency_block_enabled = FALSE
                   OR delinquency_block_after_at IS NOT NULL
            )
            """
        )
    ).scalar():
        raise RuntimeError("Preserve per-tenant delinquency block settings before downgrading.")
    op.drop_column("saas_subscriptions", "delinquency_block_after_at")
    op.drop_column("saas_subscriptions", "delinquency_block_enabled")
