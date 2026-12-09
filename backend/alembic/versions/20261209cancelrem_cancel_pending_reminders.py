"""Add SECURITY DEFINER helper for canceling pending subscription reminders.

Revision ID: 20261209cancelrem
Revises: 20261208b7catalog2
Create Date: 2026-12-09
"""

from __future__ import annotations

from alembic import op

revision = "20261209cancelrem"
down_revision = "20261208b7catalog2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(
        """
        CREATE OR REPLACE FUNCTION koma_internal.cancel_pending_subscription_reminders(
            p_tenant_id integer,
            p_reason text DEFAULT 'subscription_canceled'
        ) RETURNS integer
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$
        DECLARE
            v_updated integer;
        BEGIN
            UPDATE public.signup_notifications
            SET status = 'canceled',
                last_error = LEFT(COALESCE(NULLIF(p_reason, ''), 'subscription_canceled'), 120),
                payload_encrypted = '',
                claim_token = NULL
            WHERE status = 'pending'
              AND (
                  id LIKE ('contract-offer-' || CAST(p_tenant_id AS text) || chr(58) || 'contract-reminder-' || chr(37))
                  OR id LIKE ('tenant-' || CAST(p_tenant_id AS text) || chr(58) || 'invoice-' || chr(37) || chr(58) || 'billing-due_soon' || chr(58) || chr(37))
                  OR id LIKE ('tenant-' || CAST(p_tenant_id AS text) || chr(58) || 'invoice-' || chr(37) || chr(58) || 'billing-overdue' || chr(58) || chr(37))
              );
            GET DIAGNOSTICS v_updated = ROW_COUNT;
            RETURN COALESCE(v_updated, 0);
        END;
        $$;
        """
    )
    op.execute(
        "REVOKE ALL ON FUNCTION koma_internal.cancel_pending_subscription_reminders(integer, text) FROM PUBLIC"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION koma_internal.cancel_pending_subscription_reminders(integer, text) TO koma_app"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("DROP FUNCTION IF EXISTS koma_internal.cancel_pending_subscription_reminders(integer, text)")
