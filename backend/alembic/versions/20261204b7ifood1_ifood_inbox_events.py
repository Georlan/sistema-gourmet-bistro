"""Create the tenant-scoped iFood event inbox with minimum runtime grants."""

from alembic import op
import sqlalchemy as sa


revision = "20261204b7ifood1"
down_revision = "20261202asaas1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ifood_inbox_events",
        sa.Column("restaurante_id", sa.Integer(), sa.ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("merchant_id", sa.String(128), primary_key=True),
        sa.Column("event_id", sa.String(128), primary_key=True),
        sa.Column("order_id", sa.String(128), nullable=False),
        sa.Column("code", sa.String(128), nullable=False),
        sa.Column("full_code", sa.String(128), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "ix_ifood_inbox_events_order",
        "ifood_inbox_events",
        ["restaurante_id", "merchant_id", "order_id", "occurred_at"],
    )
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("ALTER TABLE public.ifood_inbox_events ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE public.ifood_inbox_events FORCE ROW LEVEL SECURITY")
    op.execute("REVOKE ALL ON TABLE public.ifood_inbox_events FROM PUBLIC")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                REVOKE ALL ON TABLE public.ifood_inbox_events FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                REVOKE ALL ON TABLE public.ifood_inbox_events FROM authenticated;
            END IF;
        END
        $$;
        """
    )
    op.execute("REVOKE ALL ON TABLE public.ifood_inbox_events FROM koma_app")
    op.execute("GRANT SELECT, INSERT ON TABLE public.ifood_inbox_events TO koma_app")
    tenant_expression = (
        "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    )
    op.execute(
        f"""
        CREATE POLICY ifood_inbox_events_tenant_read ON public.ifood_inbox_events
            FOR SELECT TO koma_app USING ({tenant_expression})
        """
    )
    op.execute(
        f"""
        CREATE POLICY ifood_inbox_events_tenant_insert ON public.ifood_inbox_events
            FOR INSERT TO koma_app WITH CHECK ({tenant_expression})
        """
    )


def downgrade() -> None:
    op.drop_table("ifood_inbox_events")
