"""Record the explicit first-cycle emission mode; historical releases remain manual."""
from alembic import op
import sqlalchemy as sa

revision = "20270102cycleauto1"
down_revision = "20270101b7catreceipt1"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("saas_cycle_realignment_releases",
        sa.Column("automatic_allowed", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    # Keep the consent evidence. The previously deployed runtime is safe with
    # this additive column and continues to treat all releases as manual-only.
    if op.get_bind().dialect.name == "postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text(
        "SELECT count(*) FROM saas_cycle_realignment_releases WHERE automatic_allowed = true"
    )).scalar():
        raise RuntimeError("Preserve autorização explícita de emissão automática antes de downgrade.")
    op.drop_column("saas_cycle_realignment_releases", "automatic_allowed")
