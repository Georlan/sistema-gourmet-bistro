"""Allow catalog groups to enforce their selection rules on checkout."""

import sqlalchemy as sa
from alembic import op

revision = "20261205group_limits"
down_revision = "20261202asaas1"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "grupo_modificadores",
        sa.Column(
            "validar_limites_no_pedido",
            sa.Boolean(),
            server_default=sa.false(),
            nullable=False,
        ),
    )


def downgrade():
    op.drop_column("grupo_modificadores", "validar_limites_no_pedido")
