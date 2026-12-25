"""Independent online order modalities; no backfill or change to existing policy."""
from alembic import op
import sqlalchemy as sa

revision = "20261225webmodes1"
down_revision = "20261222menu1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("configuracoes_restaurante", sa.Column("tipos_pedido_online_ativos", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("configuracoes_restaurante", "tipos_pedido_online_ativos")
