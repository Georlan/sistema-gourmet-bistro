"""Explicit one-cycle manual-only emission release."""
from alembic import op
import sqlalchemy as sa

revision="20270101cyclerelease1"
down_revision="20270101cyclenotice1"
branch_labels=None
depends_on=None


def upgrade():
    op.create_table("saas_cycle_realignment_releases",
        sa.Column("restaurante_id",sa.Integer(),sa.ForeignKey("saas_cycle_realignment_activations.restaurante_id"),primary_key=True),
        sa.Column("approval_id",sa.String(36),sa.ForeignKey("saas_cycle_realignments.id"),nullable=False,unique=True),
        sa.Column("due_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("competence",sa.String(7),nullable=False),
        sa.Column("amount",sa.Numeric(12,2),nullable=False),
        sa.Column("revision",sa.String(64),nullable=False),
        sa.Column("released_by",sa.String(255),nullable=False),
        sa.Column("reason",sa.Text(),nullable=False),
        sa.Column("released_at",sa.DateTime(timezone=True),nullable=False))
    if op.get_bind().dialect.name!="postgresql":
        return
    table="public.saas_cycle_realignment_releases"
    tenant="restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon","authenticated","service_role"):
        op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
            REVOKE ALL ON TABLE {table} FROM {role}; END IF; END $$""")
    op.execute(f"GRANT SELECT, INSERT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY cycle_release_select ON {table} FOR SELECT TO koma_app USING ({tenant})")
    op.execute(f"""CREATE POLICY cycle_release_insert ON {table} FOR INSERT TO koma_app WITH CHECK (
        {tenant} AND EXISTS (SELECT 1 FROM public.saas_cycle_realignment_activations a
        WHERE a.approval_id = saas_cycle_realignment_releases.approval_id
        AND a.restaurante_id = saas_cycle_realignment_releases.restaurante_id))""")


def downgrade():
    # FORCE RLS must never hide existing history from an unscoped
    # migration owner. PostgreSQL raises rather than silently filtering
    # when row_security=off and the role is subject to RLS.
    if op.get_bind().dialect.name=="postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text("SELECT count(*) FROM saas_cycle_realignment_releases")).scalar():
        raise RuntimeError("Preserve histórico de liberação antes de downgrade.")
    op.drop_table("saas_cycle_realignment_releases")
