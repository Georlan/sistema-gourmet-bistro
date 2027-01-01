"""Add catalog write generation and receipt to the tenant-protected merchant binding.

Catalog receipt follows the integrated Merchant hours receipt migration.
"""
from alembic import op
import sqlalchemy as sa

revision = "20270101b7catreceipt1"
down_revision = "20270101b7pause1"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("marketplace_merchant_bindings", sa.Column("catalog_write_generation", sa.BigInteger(), nullable=False, server_default="0"))
    op.add_column("marketplace_merchant_bindings", sa.Column("catalog_write_receipt", sa.JSON(), nullable=True))
    if op.get_bind().dialect.name == "postgresql":
        op.create_check_constraint("ck_marketplace_catalog_generation", "marketplace_merchant_bindings", "catalog_write_generation >= 0")


def downgrade():
    # Never silently discard a durable claim or evidence. Downgrade only an unused installation.
    if op.get_bind().dialect.name == "postgresql":
        op.get_bind().execute(sa.text("SET LOCAL row_security=off"))
    if op.get_bind().execute(sa.text("SELECT 1 FROM marketplace_merchant_bindings WHERE catalog_write_generation > 0 OR catalog_write_receipt IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("Recibos de catálogo existentes; preserve e reconcilie antes de rollback.")
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("ck_marketplace_catalog_generation", "marketplace_merchant_bindings", type_="check")
    op.drop_column("marketplace_merchant_bindings", "catalog_write_receipt")
    op.drop_column("marketplace_merchant_bindings", "catalog_write_generation")
