"""Inactive-by-default competence mapping, no activation endpoint."""
import sqlalchemy as sa
from alembic import op

revision = "20270101cycleactivate1"
down_revision = "20270101cycleapproval1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "saas_cycle_realignment_activations",
        sa.Column("restaurante_id",sa.Integer(),sa.ForeignKey("restaurantes.id"),primary_key=True),
        sa.Column("approval_id",sa.String(36),sa.ForeignKey("saas_cycle_realignments.id"),nullable=False,unique=True),
        sa.Column("effective_due_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("notice_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("notice_reference",sa.String(128),nullable=False),
        sa.Column("transition_grace_until",sa.DateTime(timezone=True),nullable=False),
        sa.Column("activated_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("activated_by",sa.String(255),nullable=False),
    )
    if op.get_bind().dialect.name!="postgresql":
        return
    table="public.saas_cycle_realignment_activations"
    tenant="restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon","authenticated","service_role"):
        op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
            REVOKE ALL ON TABLE {table} FROM {role}; END IF; END $$""")
    # No production activation writer until all gates are implemented.
    op.execute(f"GRANT SELECT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY cycle_activation_select ON {table} FOR SELECT TO koma_app USING ({tenant})")


def downgrade():
    # FORCE RLS must never hide existing history from an unscoped
    # migration owner. PostgreSQL raises rather than silently filtering
    # when row_security=off and the role is subject to RLS.
    if op.get_bind().dialect.name=="postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text("SELECT count(*) FROM saas_cycle_realignment_activations")).scalar():
        raise RuntimeError("Preserve o histórico de realinhamento antes de qualquer downgrade.")
    op.drop_table("saas_cycle_realignment_activations")
