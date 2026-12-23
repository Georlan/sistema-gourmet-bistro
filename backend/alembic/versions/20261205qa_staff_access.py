"""Expiração do acesso provisório de implantação QA."""

import sqlalchemy as sa
from alembic import op

revision = "20261205qa_staff_access"
down_revision = "20261205group_limits"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("usuarios", sa.Column("qa_access_expires_at", sa.DateTime(timezone=True), nullable=True))


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("LOCK TABLE usuarios IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        UPDATE usuarios
        SET senha_hash = NULL, status = 'inativo'
        WHERE qa_access_expires_at IS NOT NULL
    """)
    op.drop_column("usuarios", "qa_access_expires_at")
