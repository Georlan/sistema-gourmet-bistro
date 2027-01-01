"""In-app publication separate from display/read evidence."""
from alembic import op
import sqlalchemy as sa

revision="20270101cyclepublish1"
down_revision="20270101cyclerelease1"
branch_labels=None
depends_on=None


def upgrade():
    op.add_column("saas_cycle_realignment_notices",sa.Column(
        "evidence_type",sa.String(16),nullable=False,server_default="ack"))
    op.create_table("saas_cycle_realignment_publications",
        sa.Column("id",sa.String(36),primary_key=True),
        sa.Column("restaurante_id",sa.Integer(),sa.ForeignKey("restaurantes.id"),nullable=False),
        sa.Column("approval_id",sa.String(36),sa.ForeignKey("saas_cycle_realignments.id"),nullable=False,unique=True),
        sa.Column("revision",sa.String(64),nullable=False),
        sa.Column("message",sa.Text(),nullable=False),
        sa.Column("published_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("published_by",sa.String(255),nullable=False))
    if op.get_bind().dialect.name!="postgresql":return
    table="public.saas_cycle_realignment_publications"
    tenant="restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon","authenticated","service_role"):
        op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
            REVOKE ALL ON TABLE {table} FROM {role}; END IF; END $$""")
    op.execute(f"GRANT SELECT, INSERT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY cycle_publication_select ON {table} FOR SELECT TO koma_app USING ({tenant})")
    op.execute(f"""CREATE POLICY cycle_publication_insert ON {table} FOR INSERT TO koma_app WITH CHECK (
        {tenant} AND EXISTS (SELECT 1 FROM public.saas_cycle_realignments a
        WHERE a.id = approval_id AND a.restaurante_id = saas_cycle_realignment_publications.restaurante_id))""")


def downgrade():
    # FORCE RLS must never hide existing history from an unscoped
    # migration owner. PostgreSQL raises rather than silently filtering
    # when row_security=off and the role is subject to RLS.
    if op.get_bind().dialect.name=="postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text("SELECT count(*) FROM saas_cycle_realignment_publications")).scalar():
        raise RuntimeError("Preserve publicação de avisos antes de downgrade.")
    op.drop_table("saas_cycle_realignment_publications")
    op.drop_column("saas_cycle_realignment_notices","evidence_type")
