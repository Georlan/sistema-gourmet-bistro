"""Audit explicit in-app acknowledgement and permit validated activation inserts."""
from alembic import op
import sqlalchemy as sa

revision="20270101cyclenotice1"
down_revision="20270101cycleactivate1"
branch_labels=None
depends_on=None


def upgrade():
    op.create_table("saas_cycle_realignment_notices",
        sa.Column("id",sa.String(36),primary_key=True),
        sa.Column("restaurante_id",sa.Integer(),sa.ForeignKey("restaurantes.id"),nullable=False),
        sa.Column("approval_id",sa.String(36),sa.ForeignKey("saas_cycle_realignments.id"),nullable=False,unique=True),
        sa.Column("revision",sa.String(64),nullable=False),
        sa.Column("message",sa.Text(),nullable=False),
        sa.Column("acknowledged_by",sa.String(36),nullable=False),
        sa.Column("seen_at",sa.DateTime(timezone=True),nullable=False))
    if op.get_bind().dialect.name!="postgresql":
        return
    table="public.saas_cycle_realignment_notices"
    tenant="restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon","authenticated","service_role"):
        op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
            REVOKE ALL ON TABLE {table} FROM {role}; END IF; END $$""")
    op.execute(f"GRANT SELECT, INSERT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY cycle_notice_select ON {table} FOR SELECT TO koma_app USING ({tenant})")
    op.execute(f"""CREATE POLICY cycle_notice_insert ON {table} FOR INSERT TO koma_app WITH CHECK (
        {tenant} AND EXISTS (SELECT 1 FROM public.saas_cycle_realignments a
        WHERE a.id = approval_id AND a.restaurante_id = saas_cycle_realignment_notices.restaurante_id))""")
    active="public.saas_cycle_realignment_activations"
    op.execute(f"GRANT INSERT ON TABLE {active} TO koma_app")
    op.execute(f"""CREATE POLICY cycle_activation_insert ON {active} FOR INSERT TO koma_app WITH CHECK (
        {tenant} AND EXISTS (SELECT 1 FROM {table} n
        WHERE n.id = notice_reference AND n.approval_id = saas_cycle_realignment_activations.approval_id
        AND n.restaurante_id = saas_cycle_realignment_activations.restaurante_id AND n.seen_at = notice_at))""")


def downgrade():
    # FORCE RLS must never hide existing history from an unscoped
    # migration owner. PostgreSQL raises rather than silently filtering
    # when row_security=off and the role is subject to RLS.
    if op.get_bind().dialect.name=="postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text("SELECT count(*) FROM saas_cycle_realignment_notices")).scalar():
        raise RuntimeError("Preserve evidência de aviso antes de downgrade.")
    if op.get_bind().dialect.name=="postgresql":
        op.execute("DROP POLICY cycle_activation_insert ON public.saas_cycle_realignment_activations")
        op.execute("REVOKE INSERT ON TABLE public.saas_cycle_realignment_activations FROM koma_app")
    op.drop_table("saas_cycle_realignment_notices")
