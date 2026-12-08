"""Add marketplace catalog links and pending item queue with FORCE RLS."""

from alembic import op
import sqlalchemy as sa


revision = "20261208b7catalog2"
down_revision = "20261208b7settings1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "marketplace_catalog_links",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=32), nullable=False, server_default="ifood"),
        sa.Column("merchant_id", sa.String(length=128), nullable=False),
        sa.Column("external_path_key", sa.String(length=256), nullable=False),
        sa.Column("item_kind", sa.String(length=24), nullable=False, server_default="product"),
        sa.Column("local_id", sa.String(length=64), nullable=False),
        sa.Column("external_name", sa.String(length=200), nullable=True),
        sa.Column("external_code", sa.String(length=128), nullable=True),
        sa.Column("confirmed_by_operator_id", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "uq_marketplace_catalog_link_path",
        "marketplace_catalog_links",
        ["restaurante_id", "provider", "merchant_id", "external_path_key"],
        unique=True,
    )

    op.create_table(
        "marketplace_catalog_pending_items",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "restaurante_id",
            sa.Integer(),
            sa.ForeignKey("restaurantes.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=32), nullable=False, server_default="ifood"),
        sa.Column("merchant_id", sa.String(length=128), nullable=False),
        sa.Column("external_path_key", sa.String(length=256), nullable=False),
        sa.Column("item_kind", sa.String(length=24), nullable=False, server_default="product"),
        sa.Column("external_order_id", sa.String(length=128), nullable=True),
        sa.Column("external_name", sa.String(length=200), nullable=False),
        sa.Column("external_code", sa.String(length=128), nullable=True),
        sa.Column("error_code", sa.String(length=32), nullable=False, server_default="missing_link"),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="pending"),
        sa.Column("occurrences", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "uq_marketplace_catalog_pending_path",
        "marketplace_catalog_pending_items",
        ["restaurante_id", "provider", "merchant_id", "external_path_key"],
        unique=True,
    )

    if op.get_bind().dialect.name != "postgresql":
        return

    tenant_expression = (
        "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    )
    for table in ("marketplace_catalog_links", "marketplace_catalog_pending_items"):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE public.{table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"""
            CREATE POLICY tenant_isolation_{table}
            ON public.{table}
            FOR ALL
            USING ({tenant_expression})
            WITH CHECK ({tenant_expression})
            """
        )
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table} TO koma_app")


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        for table in ("marketplace_catalog_pending_items", "marketplace_catalog_links"):
            op.execute(f"DROP POLICY IF EXISTS tenant_isolation_{table} ON public.{table}")
    op.drop_index("uq_marketplace_catalog_pending_path", table_name="marketplace_catalog_pending_items")
    op.drop_table("marketplace_catalog_pending_items")
    op.drop_index("uq_marketplace_catalog_link_path", table_name="marketplace_catalog_links")
    op.drop_table("marketplace_catalog_links")
