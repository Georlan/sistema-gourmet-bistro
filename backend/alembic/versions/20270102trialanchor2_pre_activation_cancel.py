"""Prospective pre-activation cancellation and protocol policy metadata.

Revision ID: 20270102trialanchor2
Revises: 20270102trialanchor1
"""
from alembic import op
import sqlalchemy as sa

revision = "20270102trialanchor2"
down_revision = "20270102trialanchor1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "contract_pre_activation_cancellations",
        sa.Column("acceptance_id", sa.String(36), sa.ForeignKey("contract_acceptances.id"), primary_key=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=False),
    )
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("REVOKE ALL ON public.contract_pre_activation_cancellations FROM PUBLIC, koma_app")
    op.execute("""
      CREATE FUNCTION koma_internal.contract_policy_for_activation(p_protocol text)
      RETURNS TABLE(legal_version text, accepted_at timestamptz, cancelled boolean)
      LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
        SELECT a.legal_version::text, a.accepted_at, c.acceptance_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM public.restaurant_contract_acceptances l JOIN public.super_admin_audit_logs log
            ON log.restaurante_id=l.restaurante_id
          WHERE l.acceptance_id=a.id AND log.action='SAAS_SIGNUP_LINKED_CANCEL'
        )
        FROM public.contract_acceptances a
        LEFT JOIN public.contract_pre_activation_cancellations c ON c.acceptance_id=a.id
        WHERE a.protocol=upper(btrim(p_protocol))
      $$
    """)
    op.execute("""
      CREATE FUNCTION koma_internal.guard_contract_activation(p_protocol text)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      DECLARE aid text; ver text;
      BEGIN
        SELECT a.id,a.legal_version INTO aid,ver FROM public.contract_acceptances a
          WHERE a.protocol=upper(btrim(p_protocol)) FOR UPDATE;
        IF aid IS NULL THEN RETURN 'missing'; END IF;
        IF ver <> '3.8.1' THEN RETURN 'legacy'; END IF;
        IF EXISTS (SELECT 1 FROM public.contract_pre_activation_cancellations c WHERE c.acceptance_id=aid)
        THEN RETURN 'cancelled'; END IF;
        RETURN 'ready';
      END $$
    """)
    op.execute("""
      CREATE FUNCTION koma_internal.cancel_prospective_signup(p_hash text)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
      DECLARE aid text; ver text;
      BEGIN
        SELECT a.id,a.legal_version INTO aid,ver
          FROM public.restaurant_signups s JOIN public.contract_acceptances a ON a.request_id=s.id
          WHERE s.token_hash=p_hash AND s.expires_at>now() FOR UPDATE OF a;
        IF aid IS NULL THEN RETURN 'missing'; END IF;
        IF ver <> '3.8.1' THEN RETURN 'legacy'; END IF;
        IF EXISTS (SELECT 1 FROM public.contract_pre_activation_cancellations c WHERE c.acceptance_id=aid)
        THEN RETURN 'cancelled'; END IF;
        IF EXISTS (SELECT 1 FROM public.restaurant_contract_acceptances l WHERE l.acceptance_id=aid)
        THEN RETURN 'linked'; END IF;
        IF EXISTS (SELECT 1 FROM public.saas_billing_setups b WHERE b.contract_acceptance_id=aid AND
                    (b.provider_subscription_id IS NOT NULL OR b.provider_payment_method_reference IS NOT NULL))
        THEN RETURN 'provider_review'; END IF;
        INSERT INTO public.contract_pre_activation_cancellations(acceptance_id,cancelled_at)
          VALUES (aid,now()) ON CONFLICT(acceptance_id) DO NOTHING;
        RETURN 'cancelled';
      END $$
    """)
    for name in ("contract_policy_for_activation", "guard_contract_activation", "cancel_prospective_signup"):
        op.execute(f"REVOKE ALL ON FUNCTION koma_internal.{name}(text) FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION koma_internal.{name}(text) TO koma_app")


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        # Losing a cancellation could activate a rejected contract. Refuse.
        if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM public.contract_pre_activation_cancellations)")).scalar():
            raise RuntimeError("Não remova cancelamentos comerciais já registrados.")
        for name in ("cancel_prospective_signup", "guard_contract_activation", "contract_policy_for_activation"):
            op.execute(f"DROP FUNCTION koma_internal.{name}(text)")
    elif op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM contract_pre_activation_cancellations)")).scalar():
        raise RuntimeError("Não remova cancelamentos comerciais já registrados.")
    op.drop_table("contract_pre_activation_cancellations")
