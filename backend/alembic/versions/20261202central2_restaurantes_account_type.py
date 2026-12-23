"""Add account_type classification to restaurantes and backfill confirmed historical test IDs (7, 8, 9)."""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261202central2"
down_revision: Union[str, Sequence[str], None] = "20261202central1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "restaurantes",
        sa.Column(
            "account_type",
            sa.String(length=24),
            nullable=False,
            server_default="real",
        ),
    )
    op.create_check_constraint(
        "ck_restaurantes_account_type",
        "restaurantes",
        "account_type IN ('real', 'test', 'internal_demo', 'pending_review')",
    )
    # Classificação explícita apenas para os IDs históricos de teste confirmados pelo fundador (7, 8, 9).
    # IDs 1 e 6 permanecem 'real'. Novos cadastros não herdam regra de teste automática.
    op.execute("UPDATE restaurantes SET account_type = 'test' WHERE id IN (7, 8, 9)")


def downgrade() -> None:
    op.drop_constraint("ck_restaurantes_account_type", "restaurantes", type_="check")
    op.drop_column("restaurantes", "account_type")
