"""CI-only migration rollback guard on an isolated migrated PostgreSQL database.

Invoke just the target migration in Alembic's operation context, not unrelated
later revisions. DDL occurs inside an explicit transaction and is rolled back.
"""
import importlib.util
import os
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

url = make_url(os.environ["KOMA_PAUSE_MIGRATION_ADMIN_URL"])
if url.host not in {"127.0.0.1", "localhost"} or url.database != "koma_ifood_test":
    raise RuntimeError("Banco de integração local isolado obrigatório.")
module_path = Path(__file__).resolve().parents[1] / "backend/alembic/versions/20270101b7pause1_merchant_pause_receipt.py"
spec = importlib.util.spec_from_file_location("pause_migration", module_path)
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)
engine = create_engine(url)
def count(conn):
    return conn.scalar(text("SELECT count(*) FROM marketplace_merchant_bindings WHERE merchant_pause_receipt IS NOT NULL"))
def column(conn):
    return conn.scalar(text("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='marketplace_merchant_bindings' AND column_name='merchant_pause_receipt'"))
try:
    with engine.connect() as conn:
        with conn.begin():
            assert conn.scalar(text("SELECT current_setting('server_version_num')::int / 10000")) == 17
            assert conn.scalar(text("SELECT rolsuper FROM pg_roles WHERE rolname=current_user"))
            previous = count(conn)
            assert previous > 0 and column(conn) == 1, "Gate requer recibos sintéticos persistidos."
            try:
                with Operations.context(MigrationContext.configure(conn)):
                    migration.downgrade()
            except RuntimeError as exc:
                assert "Há recibos de pausa Merchant" in str(exc)
            else:
                raise AssertionError("Downgrade populated unexpectedly succeeded")
            assert column(conn) == 1 and count(conn) == previous
        # Only the isolated CI DB; clear in a rollback-only transaction to
        # verify empty DDL upgrade/downgrade. Never preserve the synthetic edit.
        tx = conn.begin()
        try:
            conn.execute(text("SET LOCAL row_security=off"))
            conn.execute(text("UPDATE marketplace_merchant_bindings SET merchant_pause_receipt=NULL WHERE merchant_pause_receipt IS NOT NULL"))
            assert count(conn) == 0
            with Operations.context(MigrationContext.configure(conn)):
                migration.downgrade()
                assert column(conn) == 0
                migration.upgrade()
                assert column(conn) == 1 and count(conn) == 0
        finally:
            tx.rollback()
        assert column(conn) == 1 and count(conn) == previous
    print(f"Guarda de downgrade: {previous} recibos preservados; downgrade vazio e re-upgrade reais aprovados.")
finally:
    engine.dispose()
