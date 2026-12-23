"""Opt-in exact destination routing, leaving installed queues unchanged."""

from alembic import op
import sqlalchemy as sa

revision = "20261129printdest"
down_revision = "20261129billing5"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("restaurantes", sa.Column("print_destination_routing", sa.JSON(), nullable=True))
    op.add_column("print_jobs", sa.Column("printer_route_agent_id", sa.String(length=200), nullable=True))
    op.add_column("print_jobs", sa.Column("printer_endpoint_id", sa.String(length=120), nullable=True))


def downgrade():
    # An older binary cannot enforce persisted bindings. Drain and disable
    # the pilot before rolling back; never drop the source of the fence.
    bind = op.get_bind()
    if bind.dialect.name == "postgresql" and bind.execute(sa.text("""
        SELECT EXISTS (
            SELECT 1 FROM restaurantes
            WHERE json_typeof(print_destination_routing -> 'routes') = 'object'
              AND (print_destination_routing -> 'routes')::jsonb <> '{}'::jsonb
        ) OR EXISTS (
            SELECT 1 FROM print_jobs
            WHERE printer_endpoint_id IS NOT NULL
              AND status IN ('pending', 'claimed', 'printing', 'failed')
        )
    """)).scalar():
        raise RuntimeError("Drain explicit print routes before downgrading the queue contract.")
    op.drop_column("print_jobs", "printer_endpoint_id")
    op.drop_column("print_jobs", "printer_route_agent_id")
    op.drop_column("restaurantes", "print_destination_routing")
