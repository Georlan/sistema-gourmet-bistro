"""Record the first successful polling acknowledgment without backfilling past events."""

from alembic import op
import sqlalchemy as sa

revision = "20261228b7ack1"
down_revision = "20261226b11ididx1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ifood_inbox_events", sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True))
    if op.get_bind().dialect.name == "postgresql":
        op.execute("GRANT UPDATE (acknowledged_at) ON TABLE public.ifood_inbox_events TO koma_app")


def downgrade() -> None:
    op.drop_column("ifood_inbox_events", "acknowledged_at")
