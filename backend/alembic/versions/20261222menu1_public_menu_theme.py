"""Optional, bounded presentation settings for the public menu."""
from alembic import op
import sqlalchemy as sa

revision = "20261222menu1"
down_revision = "20261221b7rec1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("restaurantes", sa.Column("tema_cardapio", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("restaurantes", "tema_cardapio")
