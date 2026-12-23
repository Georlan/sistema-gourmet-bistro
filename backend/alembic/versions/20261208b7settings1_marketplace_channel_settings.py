"""Add channel connection metadata and payment mapping table with FORCE RLS."""

from alembic import op
import sqlalchemy as sa


revision = "20261208b7settings1"
down_revision = "20261205imgdecode1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("marketplace_merchant_bindings") as batch_op:
        batch_op.add_column(
            sa.Column("environment", sa.String(length=16), nullable=False, server_default="test")
        )
        batch_op.add_column(sa.Column("merchant_name", sa.String(length=160), nullable=True))
        batch_op.add_column(
            sa.Column("authorization_status", sa.String(length=32), nullable=False, server_default="pending")
        )
        batch_op.add_column(sa.Column("authorized_modules", sa.JSON(), nullable=True))
        batch_op.add_column(sa.Column("last_event_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("last_sync_error", sa.Text(), nullable=True))

    op.create_table(
        "marketplace_payment_mappings",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=32), nullable=False, server_default="ifood"),
        sa.Column("bucket", sa.String(length=24), nullable=False),
        sa.Column("external_method", sa.String(length=64), nullable=False),
        sa.Column("external_brand", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("internal_method", sa.String(length=64), nullable=True),
        sa.Column("internal_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "ix_marketplace_payment_mappings_tenant_provider",
        "marketplace_payment_mappings",
        ["restaurante_id", "provider", "bucket"],
    )
    op.create_index(
        "uq_marketplace_payment_mapping_key",
        "marketplace_payment_mappings",
        ["restaurante_id", "provider", "bucket", "external_method", "external_brand"],
        unique=True,
    )

    if op.get_bind().dialect.name != "postgresql":
        return

    tenant_expression = (
        "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    )
    op.execute("ALTER TABLE public.marketplace_payment_mappings ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE public.marketplace_payment_mappings FORCE ROW LEVEL SECURITY")
    op.execute(
        f"""
        CREATE POLICY tenant_isolation_marketplace_payment_mappings
        ON public.marketplace_payment_mappings
        FOR ALL
        USING ({tenant_expression})
        WITH CHECK ({tenant_expression})
        """
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_payment_mappings TO koma_app"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "DROP POLICY IF EXISTS tenant_isolation_marketplace_payment_mappings ON public.marketplace_payment_mappings"
        )
    op.drop_index("uq_marketplace_payment_mapping_key", table_name="marketplace_payment_mappings")
    op.drop_index("ix_marketplace_payment_mappings_tenant_provider", table_name="marketplace_payment_mappings")
    op.drop_table("marketplace_payment_mappings")
    with op.batch_alter_table("marketplace_merchant_bindings") as batch_op:
        batch_op.drop_column("last_sync_error")
        batch_op.drop_column("last_event_at")
        batch_op.drop_column("authorized_modules")
        batch_op.drop_column("authorization_status")
        batch_op.drop_column("merchant_name")
        batch_op.drop_column("environment")
