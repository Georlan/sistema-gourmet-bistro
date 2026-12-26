from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace

from app.models import Comanda, Item, ItemModificador, Lancamento, Pagamento


def _migration():
    path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / (
        "20261226b11ididx1_remove_redundant_order_id_indexes.py"
    )
    spec = spec_from_file_location("b11_order_id_indexes", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_order_model_primary_keys_do_not_recreate_duplicate_id_indexes():
    for model in (Comanda, Item, ItemModificador, Lancamento, Pagamento):
        table = model.__table__
        assert [c.name for c in table.primary_key] == ["id"]
        assert f"ix_{table.name}_id" not in {index.name for index in table.indexes}


def test_migration_guards_every_drop_and_restores_indexes(monkeypatch):
    migration = _migration()
    sql = []
    monkeypatch.setattr(
        migration, "op",
        SimpleNamespace(
            get_bind=lambda: SimpleNamespace(dialect=SimpleNamespace(name="postgresql")),
            execute=sql.append,
        ),
    )
    migration.upgrade()
    assert sql[0] == "SET LOCAL lock_timeout = '5s'"
    assert len(sql) == 11
    for index, table in enumerate(migration._TABLES):
        guard, drop = sql[index * 2 + 1:index * 2 + 3]
        assert f"public.ix_{table}_id" in guard
        for invariant in (
            "pk.indisprimary", "NOT legacy.indisunique",
            "legacy.indkey = pk.indkey", "legacy.indclass = pk.indclass",
            "legacy.indcollation = pk.indcollation", "legacy.indoption = pk.indoption",
            "pk.indisvalid", "NOT legacy.indisreplident", "pg_constraint",
            "RAISE EXCEPTION",
        ):
            assert invariant in guard
        assert drop == f"DROP INDEX IF EXISTS public.ix_{table}_id"
    sql.clear()
    migration.downgrade()
    assert sql[0] == "SET LOCAL lock_timeout = '5s'"
    assert sql[1:] == [
        f"CREATE INDEX IF NOT EXISTS ix_{table}_id ON public.{table} USING btree (id)"
        for table in migration._TABLES
    ]
