"""Expose first linked contractual policy metadata in tenant scope only.

Revision ID: 20270102trialanchor1
Revises: 20270102cycleauto1
"""
from alembic import op

revision = "20270102trialanchor1"
down_revision = "20270102cycleauto1"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("""
        CREATE FUNCTION koma_internal.first_contract_policy()
        RETURNS TABLE(protocol text, legal_version text, accepted_at timestamptz)
        LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog
        AS $$
            SELECT a.protocol::text, a.legal_version::text, a.accepted_at
            FROM public.restaurant_contract_acceptances link
            JOIN public.contract_acceptances a ON a.id = link.acceptance_id
            WHERE link.restaurante_id =
              NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer
            ORDER BY a.accepted_at ASC, link.linked_at ASC, link.id ASC
            LIMIT 1
        $$
    """)
    op.execute("REVOKE ALL ON FUNCTION koma_internal.first_contract_policy() FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION koma_internal.first_contract_policy() TO koma_app")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION koma_internal.first_contract_policy()")
