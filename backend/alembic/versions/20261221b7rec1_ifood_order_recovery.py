"""Single-read reservation and temporary encrypted projection for B7."""

from alembic import op
import sqlalchemy as sa

revision = "20261221b7rec1"
down_revision = "20261222b7onb1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ifood_order_recovery",
        sa.Column("restaurante_id", sa.Integer(), sa.ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("merchant_id", sa.String(128), primary_key=True),
        sa.Column("order_id", sa.String(128), primary_key=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ciphertext", sa.Text(), nullable=True),
    )
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("ALTER TABLE public.ifood_order_recovery ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE public.ifood_order_recovery FORCE ROW LEVEL SECURITY")
    op.execute("REVOKE ALL ON public.ifood_order_recovery FROM PUBLIC, koma_app")
    for role in ("anon", "authenticated"):
        op.execute(f"""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role}') THEN
                    REVOKE ALL ON public.ifood_order_recovery FROM {role};
                END IF;
            END $$;
        """)
    op.execute("GRANT SELECT, INSERT, DELETE, UPDATE (ciphertext) ON public.ifood_order_recovery TO koma_app")
    scope = "restaurante_id = NULLIF((SELECT current_setting('app.current_restaurante_id', true)), '')::integer"
    op.execute(f"""
        CREATE POLICY ifood_order_recovery_tenant ON public.ifood_order_recovery
        FOR ALL TO koma_app USING ({scope}) WITH CHECK ({scope})
    """)


def downgrade() -> None:
    op.drop_table("ifood_order_recovery")
