"""Durable, tenant-isolated, append-only realignment approval (not active)."""
import sqlalchemy as sa
from alembic import op

revision = "20270101cycleapproval1"
down_revision = "20270101b7hours1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "saas_cycle_realignments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("restaurante_id", sa.Integer(), sa.ForeignKey("restaurantes.id"), nullable=False),
        sa.Column("historical_invoice_id", sa.String(36), sa.ForeignKey("direct_pix_fee_invoices.id"), nullable=False),
        sa.Column("revision", sa.String(64), nullable=False),
        sa.Column("status", sa.String(40), nullable=False),
        sa.Column("plan", sa.JSON(), nullable=False),
        sa.Column("approved_by", sa.String(255), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("restaurante_id", "historical_invoice_id", name="uq_saas_cycle_realign_invoice"),
        sa.CheckConstraint("status = 'approved_pending_integration'", name="ck_saas_cycle_realign_pending"),
    )
    if op.get_bind().dialect.name != "postgresql":
        return
    table = "public.saas_cycle_realignments"
    tenant = "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon", "authenticated", "service_role"):
        op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
            REVOKE ALL ON TABLE {table} FROM {role}; END IF; END $$""")
    op.execute(f"GRANT SELECT, INSERT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY cycle_realign_select ON {table} FOR SELECT TO koma_app USING ({tenant})")
    op.execute(f"""CREATE POLICY cycle_realign_insert ON {table} FOR INSERT TO koma_app WITH CHECK (
        {tenant} AND EXISTS (
            SELECT 1 FROM public.direct_pix_fee_invoices i
            WHERE i.id = historical_invoice_id AND i.restaurante_id = saas_cycle_realignments.restaurante_id
        )
    )""")


def downgrade():
    # FORCE RLS must never hide existing history from an unscoped
    # migration owner. PostgreSQL raises rather than silently filtering
    # when row_security=off and the role is subject to RLS.
    if op.get_bind().dialect.name=="postgresql":
        op.execute("SET LOCAL row_security=off")
    if op.get_bind().execute(sa.text("SELECT count(*) FROM saas_cycle_realignments")).scalar():
        raise RuntimeError("Preserve o histórico de realinhamento antes de qualquer downgrade.")
    op.drop_table("saas_cycle_realignments")
