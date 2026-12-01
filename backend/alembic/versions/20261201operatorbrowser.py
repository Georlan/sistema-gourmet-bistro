"""Additive, internal registry for the opt-in staff browser pilot."""
from alembic import op
import sqlalchemy as sa

revision = "20261201operatorbrowser"
down_revision = "20261129printdest"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("""
        CREATE TABLE koma_internal.operator_browser_grants (
           browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
           handle varchar(32) NOT NULL,
           user_id varchar(100) NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
           tenant_id integer NOT NULL REFERENCES public.restaurantes(id) ON DELETE CASCADE,
           generation integer NOT NULL CHECK (generation > 0),
           expires_at double precision NOT NULL,
           PRIMARY KEY(browser_hash, handle),
           UNIQUE(browser_hash, tenant_id, user_id)
        )
    """)
    op.execute("CREATE INDEX ix_operator_browser_grants_expiry ON koma_internal.operator_browser_grants (expires_at)")
    op.execute("CREATE INDEX ix_operator_browser_grants_user ON koma_internal.operator_browser_grants (user_id)")
    op.execute("CREATE INDEX ix_operator_browser_grants_tenant ON koma_internal.operator_browser_grants (tenant_id)")
    op.execute("REVOKE ALL ON koma_internal.operator_browser_grants FROM PUBLIC")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
                REVOKE ALL ON koma_internal.operator_browser_grants FROM anon;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
                REVOKE ALL ON koma_internal.operator_browser_grants FROM authenticated;
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='koma_app') THEN
                GRANT SELECT, INSERT, DELETE ON koma_internal.operator_browser_grants TO koma_app;
            END IF;
        END $$;
    """)


def downgrade():
    if op.get_bind().dialect.name != "postgresql":
        return
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM koma_internal.operator_browser_grants)")).scalar():
        raise RuntimeError("Disable operator browser rollout and explicitly revoke retained grants before downgrade.")
    op.execute("DROP TABLE koma_internal.operator_browser_grants")
