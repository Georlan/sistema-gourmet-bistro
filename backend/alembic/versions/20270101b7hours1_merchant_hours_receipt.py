"""Durable receipt for sandbox Merchant opening-hour reconciliation."""
from alembic import op
import sqlalchemy as sa

revision = "20270101b7hours1"
down_revision = "20261228b7ack1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("marketplace_merchant_bindings", sa.Column("merchant_hours_receipt", sa.JSON(), nullable=True))


def downgrade() -> None:
    # Refuse loss of unresolved receipts; only a reviewed migration rollback is allowed.
    connection = op.get_bind()
    if connection.dialect.name == "postgresql":
        connection.execute(sa.text("SET LOCAL row_security=off"))
    if connection.execute(sa.text("SELECT COUNT(*) FROM marketplace_merchant_bindings WHERE merchant_hours_receipt IS NOT NULL")).scalar():
        raise RuntimeError("Há recibos Merchant; preserve-os antes de reverter a migration.")
    op.drop_column("marketplace_merchant_bindings", "merchant_hours_receipt")
