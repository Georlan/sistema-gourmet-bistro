"""Add Super Admin subscription scheduling columns to saas_subscriptions."""

from alembic import op
import sqlalchemy as sa


revision = "20261201submgr"
down_revision = "20261201billrefund"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("saas_subscriptions", sa.Column("onboarding_completed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("saas_subscriptions", sa.Column("first_charge_eligible_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("saas_subscriptions", sa.Column("billing_due_day", sa.Integer(), nullable=True))
    op.add_column(
        "saas_subscriptions",
        sa.Column("payment_term_days", sa.Integer(), nullable=False, server_default=sa.text("0")),
    )
    op.add_column("saas_subscriptions", sa.Column("next_emission_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "saas_subscriptions",
        sa.Column("grace_days", sa.Integer(), nullable=False, server_default=sa.text("5")),
    )
    op.create_check_constraint(
        "ck_saas_subscriptions_billing_due_day",
        "saas_subscriptions",
        "billing_due_day IS NULL OR (billing_due_day >= 1 AND billing_due_day <= 31)",
    )
    op.create_check_constraint(
        "ck_saas_subscriptions_payment_term_days",
        "saas_subscriptions",
        "payment_term_days >= 0 AND payment_term_days <= 60",
    )
    op.create_check_constraint(
        "ck_saas_subscriptions_grace_days",
        "saas_subscriptions",
        "grace_days >= 0 AND grace_days <= 60",
    )


def downgrade():
    bind = op.get_bind()
    if bind.execute(sa.text("""
        SELECT EXISTS (
            SELECT 1 FROM saas_subscriptions
            WHERE onboarding_completed_at IS NOT NULL
               OR first_charge_eligible_at IS NOT NULL
               OR billing_due_day IS NOT NULL
               OR next_emission_at IS NOT NULL
               OR payment_term_days <> 0
               OR grace_days <> 5
        )
    """)).scalar():
        raise RuntimeError("Preserve configured subscription scheduling data before downgrading.")
    op.drop_constraint("ck_saas_subscriptions_grace_days", "saas_subscriptions", type_="check")
    op.drop_constraint("ck_saas_subscriptions_payment_term_days", "saas_subscriptions", type_="check")
    op.drop_constraint("ck_saas_subscriptions_billing_due_day", "saas_subscriptions", type_="check")
    op.drop_column("saas_subscriptions", "grace_days")
    op.drop_column("saas_subscriptions", "next_emission_at")
    op.drop_column("saas_subscriptions", "payment_term_days")
    op.drop_column("saas_subscriptions", "billing_due_day")
    op.drop_column("saas_subscriptions", "first_charge_eligible_at")
    op.drop_column("saas_subscriptions", "onboarding_completed_at")
