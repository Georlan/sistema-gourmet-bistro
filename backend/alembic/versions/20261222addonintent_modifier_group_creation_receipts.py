"""Store a tenant-scoped receipt for successful modifier group creations."""
import sqlalchemy as sa
from alembic import op


revision = "20261222addonintent"
down_revision = "20261215b11o3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "modifier_group_creation_receipts",
        sa.Column("restaurante_id", sa.Integer(), sa.ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("intention_id", sa.String(36), primary_key=True),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("response", sa.JSON(), nullable=False),
    )
    if op.get_bind().dialect.name != "postgresql":
        return
    table = "public.modifier_group_creation_receipts"
    tenant = "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON TABLE {table} FROM PUBLIC, koma_app")
    for role in ("anon", "authenticated", "service_role"):
        op.execute(f"""DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                REVOKE ALL ON TABLE {table} FROM {role};
            END IF;
        END $$""")
    op.execute(f"GRANT SELECT, INSERT ON TABLE {table} TO koma_app")
    op.execute(f"CREATE POLICY modifier_group_receipts_select ON {table} FOR SELECT TO koma_app USING ({tenant})")
    op.execute(f"CREATE POLICY modifier_group_receipts_insert ON {table} FOR INSERT TO koma_app WITH CHECK ({tenant})")


def downgrade() -> None:
    op.drop_table("modifier_group_creation_receipts")
