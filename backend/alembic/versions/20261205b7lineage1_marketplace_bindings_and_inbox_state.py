"""Reconcile B7 Alembic heads, persist merchant bindings, scope external refs by merchant, and add inbox processing state."""

from alembic import op
import sqlalchemy as sa


revision = "20261205b7lineage1"
down_revision = ("20261204b7ifood1", "20261205qa_staff_access")
branch_labels = None
depends_on = None

_INBOX_WORKER_FIELDS = "processing_status, attempts, next_attempt_at, locked_by, locked_at, last_error, completed_at"


def upgrade() -> None:
    op.create_table(
        "marketplace_merchant_bindings",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("merchant_id", sa.String(length=128), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("auto_accept", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "ix_marketplace_bindings_tenant_provider",
        "marketplace_merchant_bindings",
        ["restaurante_id", "provider", "active"],
    )
    op.create_index(
        "uq_marketplace_bindings_active_merchant",
        "marketplace_merchant_bindings",
        ["provider", "merchant_id"],
        unique=True,
        sqlite_where=sa.text("active = 1"),
        postgresql_where=sa.text("active IS TRUE"),
    )

    with op.batch_alter_table("external_order_references") as batch_op:
        batch_op.add_column(sa.Column("merchant_id", sa.String(length=128), nullable=True))
        batch_op.drop_constraint("uq_external_order_ref_provider_order", type_="unique")

    op.create_index(
        "uq_external_order_ref_scoped",
        "external_order_references",
        ["restaurante_id", "provider", "merchant_id", "external_order_id"],
        unique=True,
        sqlite_where=sa.text("merchant_id IS NOT NULL"),
        postgresql_where=sa.text("merchant_id IS NOT NULL"),
    )
    op.create_index(
        "uq_external_order_ref_legacy",
        "external_order_references",
        ["restaurante_id", "provider", "external_order_id"],
        unique=True,
        sqlite_where=sa.text("merchant_id IS NULL"),
        postgresql_where=sa.text("merchant_id IS NULL"),
    )

    with op.batch_alter_table("ifood_inbox_events") as batch_op:
        batch_op.add_column(
            sa.Column("processing_status", sa.String(length=24), nullable=False, server_default="pending")
        )
        batch_op.add_column(sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"))
        batch_op.add_column(sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("locked_by", sa.String(length=128), nullable=True))
        batch_op.add_column(sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("last_error", sa.Text(), nullable=True))
        batch_op.add_column(sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True))

    op.create_index(
        "ix_ifood_inbox_events_due",
        "ifood_inbox_events",
        ["restaurante_id", "processing_status", "next_attempt_at", "occurred_at"],
    )

    if op.get_bind().dialect.name != "postgresql":
        return

    tenant_expression = (
        "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    )
    op.execute("ALTER TABLE public.marketplace_merchant_bindings ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE public.marketplace_merchant_bindings FORCE ROW LEVEL SECURITY")
    op.execute("REVOKE ALL ON TABLE public.marketplace_merchant_bindings FROM PUBLIC")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                REVOKE ALL ON TABLE public.marketplace_merchant_bindings FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                REVOKE ALL ON TABLE public.marketplace_merchant_bindings FROM authenticated;
            END IF;
        END
        $$;
        """
    )
    op.execute("REVOKE ALL ON TABLE public.marketplace_merchant_bindings FROM koma_app")
    op.execute("GRANT SELECT, INSERT, UPDATE ON TABLE public.marketplace_merchant_bindings TO koma_app")
    op.execute(
        f"""
        CREATE POLICY marketplace_bindings_tenant_read ON public.marketplace_merchant_bindings
            FOR SELECT TO koma_app USING ({tenant_expression})
        """
    )
    op.execute(
        f"""
        CREATE POLICY marketplace_bindings_tenant_insert ON public.marketplace_merchant_bindings
            FOR INSERT TO koma_app WITH CHECK ({tenant_expression})
        """
    )
    op.execute(
        f"""
        CREATE POLICY marketplace_bindings_tenant_update ON public.marketplace_merchant_bindings
            FOR UPDATE TO koma_app USING ({tenant_expression}) WITH CHECK ({tenant_expression})
        """
    )

    op.execute(f"GRANT UPDATE ({_INBOX_WORKER_FIELDS}) ON TABLE public.ifood_inbox_events TO koma_app")
    op.execute(
        f"""
        CREATE POLICY ifood_inbox_events_tenant_update ON public.ifood_inbox_events
            FOR UPDATE TO koma_app USING ({tenant_expression}) WITH CHECK ({tenant_expression})
        """
    )
    op.execute("""
        CREATE FUNCTION koma_internal.marketplace_inbox_due_restaurants(
            due_at timestamptz, stale_before timestamptz, tenant_limit integer
        ) RETURNS TABLE (id integer)
        LANGUAGE sql SECURITY DEFINER STABLE
        SET search_path = pg_catalog
        SET row_security = off
        AS $$
            SELECT restaurante_id
            FROM public.ifood_inbox_events
            WHERE pg_has_role(session_user, 'koma_app', 'member')
              AND (
                  (processing_status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= due_at))
                  OR (processing_status = 'processing' AND locked_at <= stale_before)
              )
            GROUP BY restaurante_id
            ORDER BY min(occurred_at), restaurante_id
            LIMIT greatest(tenant_limit, 0)
        $$
    """)
    signature = "koma_internal.marketplace_inbox_due_restaurants(timestamptz, timestamptz, integer)"
    op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO koma_app")


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION koma_internal.marketplace_inbox_due_restaurants(timestamptz, timestamptz, integer)")
        op.execute("DROP POLICY IF EXISTS ifood_inbox_events_tenant_update ON public.ifood_inbox_events")
        op.execute(f"REVOKE UPDATE ({_INBOX_WORKER_FIELDS}) ON TABLE public.ifood_inbox_events FROM koma_app")

    op.drop_index("ix_ifood_inbox_events_due", table_name="ifood_inbox_events")
    with op.batch_alter_table("ifood_inbox_events") as batch_op:
        batch_op.drop_column("completed_at")
        batch_op.drop_column("last_error")
        batch_op.drop_column("locked_at")
        batch_op.drop_column("locked_by")
        batch_op.drop_column("next_attempt_at")
        batch_op.drop_column("attempts")
        batch_op.drop_column("processing_status")

    op.drop_index("uq_external_order_ref_legacy", table_name="external_order_references")
    op.drop_index("uq_external_order_ref_scoped", table_name="external_order_references")
    with op.batch_alter_table("external_order_references") as batch_op:
        batch_op.create_unique_constraint(
            "uq_external_order_ref_provider_order",
            ["restaurante_id", "provider", "external_order_id"],
        )
        batch_op.drop_column("merchant_id")

    op.drop_index("uq_marketplace_bindings_active_merchant", table_name="marketplace_merchant_bindings")
    op.drop_index("ix_marketplace_bindings_tenant_provider", table_name="marketplace_merchant_bindings")
    op.drop_table("marketplace_merchant_bindings")
