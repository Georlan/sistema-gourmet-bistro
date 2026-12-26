"""Remove five redundant nonunique indexes on the order write path (B11).

Each legacy btree has an identical primary-key btree in PostgreSQL. Retain all
constraints, tenant indexes and operational query indexes. Abort on drift rather
than drop an index whose replacement is not proved.
"""
from alembic import op

revision = "20261226b11ididx1"
down_revision = "20261225webmodes1"
branch_labels = None
depends_on = None

_TABLES = ("item_modificadores", "itens", "comandas", "pagamentos", "lancamentos")


def _assert_redundant_index(table: str) -> str:
    return f"""
    DO $$
    BEGIN
        IF to_regclass('public.ix_{table}_id') IS NULL THEN
            RETURN;
        END IF;
        IF NOT EXISTS (
            SELECT 1
            FROM pg_index legacy
            JOIN pg_index pk ON pk.indrelid = legacy.indrelid
            JOIN pg_class li ON li.oid = legacy.indexrelid
            JOIN pg_class pi ON pi.oid = pk.indexrelid
            JOIN pg_am am ON am.oid = li.relam AND am.oid = pi.relam
            WHERE legacy.indexrelid = to_regclass('public.ix_{table}_id')
              AND legacy.indrelid = to_regclass('public.{table}')
              AND pk.indisprimary AND pk.indisunique AND pk.indimmediate
              AND NOT legacy.indisunique
              AND legacy.indisvalid AND legacy.indisready AND legacy.indislive
              AND pk.indisvalid AND pk.indisready AND pk.indislive
              AND NOT legacy.indisclustered AND NOT legacy.indisreplident
              AND am.amname = 'btree'
              AND legacy.indkey = pk.indkey
              AND legacy.indclass = pk.indclass
              AND legacy.indcollation = pk.indcollation
              AND legacy.indoption = pk.indoption
              AND legacy.indnkeyatts = pk.indnkeyatts
              AND legacy.indnatts = pk.indnatts
              AND legacy.indexprs IS NULL AND pk.indexprs IS NULL
              AND legacy.indpred IS NULL AND pk.indpred IS NULL
              AND NOT EXISTS (
                  SELECT 1 FROM pg_constraint c
                  WHERE c.conindid = legacy.indexrelid
              )
        ) THEN
            RAISE EXCEPTION 'Refusing to drop public.ix_{table}_id: equivalent valid PK not proven';
        END IF;
    END $$;
    """


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("SET LOCAL lock_timeout = '5s'")
    for table in _TABLES:
        op.execute(_assert_redundant_index(table))
        # No CASCADE; dependencies must never be removed implicitly.
        op.execute(f"DROP INDEX IF EXISTS public.ix_{table}_id")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("SET LOCAL lock_timeout = '5s'")
    for table in _TABLES:
        op.execute(f"CREATE INDEX IF NOT EXISTS ix_{table}_id ON public.{table} USING btree (id)")
