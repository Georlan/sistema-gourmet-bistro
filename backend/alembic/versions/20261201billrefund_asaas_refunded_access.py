"""Record current Asaas paid-period revocation without rewriting coverage dates."""

from alembic import op
import sqlalchemy as sa


revision = "20261201billrefund"
down_revision = "20261130asaas_tariffs"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("saas_subscriptions", sa.Column("asaas_refunded_period_start", sa.DateTime(timezone=True), nullable=True))
    op.add_column("saas_subscriptions", sa.Column("asaas_refunded_period_end", sa.DateTime(timezone=True), nullable=True))


def downgrade():
    bind = op.get_bind()
    if bind.execute(sa.text("""
        SELECT EXISTS (
            SELECT 1 FROM saas_subscriptions
            WHERE asaas_refunded_period_start IS NOT NULL
               OR asaas_refunded_period_end IS NOT NULL
        )
    """)).scalar():
        raise RuntimeError("Preserve recorded Asaas paid-access revocations before downgrading.")
    op.drop_column("saas_subscriptions", "asaas_refunded_period_end")
    op.drop_column("saas_subscriptions", "asaas_refunded_period_start")
