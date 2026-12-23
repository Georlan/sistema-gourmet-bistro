"""Add extra menu memberships without rewriting legacy product assignments."""
from alembic import op
import sqlalchemy as sa

revision = "20261214menuextra"
down_revision = "20261209cancelrem2"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "produto_cardapios_extras",
        sa.Column("restaurante_id", sa.Integer(), nullable=False),
        sa.Column("produto_id", sa.String(), nullable=False),
        sa.Column("cardapio_id", sa.String(36), nullable=False),
        sa.PrimaryKeyConstraint("restaurante_id", "produto_id", "cardapio_id"),
        sa.ForeignKeyConstraint(
            ["restaurante_id", "produto_id"], ["produtos.restaurante_id", "produtos.id"],
            name="fk_produto_cardapios_extras_produto", ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["restaurante_id", "cardapio_id"], ["cardapios.restaurante_id", "cardapios.id"],
            name="fk_produto_cardapios_extras_cardapio", ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_produto_cardapios_extras_menu", "produto_cardapios_extras", ["restaurante_id", "cardapio_id"],
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE public.produto_cardapios_extras ENABLE ROW LEVEL SECURITY")
        op.execute("ALTER TABLE public.produto_cardapios_extras FORCE ROW LEVEL SECURITY")
        op.execute("""
            CREATE POLICY tenant_isolation ON public.produto_cardapios_extras FOR ALL
            USING (restaurante_id = NULLIF(current_setting('app.current_restaurante_id', true), '')::integer)
            WITH CHECK (restaurante_id = NULLIF(current_setting('app.current_restaurante_id', true), '')::integer)
        """)
        op.execute("REVOKE ALL ON public.produto_cardapios_extras FROM PUBLIC")
        op.execute("""
            DO $$ BEGIN
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
                    REVOKE ALL ON public.produto_cardapios_extras FROM anon;
                END IF;
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
                    REVOKE ALL ON public.produto_cardapios_extras FROM authenticated;
                END IF;
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'koma_app') THEN
                    GRANT SELECT, INSERT, UPDATE, DELETE ON public.produto_cardapios_extras TO koma_app;
                END IF;
            END $$;
        """)


def downgrade():
    op.drop_table("produto_cardapios_extras")
