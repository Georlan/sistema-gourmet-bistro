"""The queue must leave workers free for routes that already own a connection."""
import asyncio
from types import SimpleNamespace

import anyio
from fastapi import Request
from sqlalchemy.pool import QueuePool

from app import database


def test_sync_pg_requests_wait_before_worker_and_release_on_cancel(monkeypatch):
    pool = QueuePool(lambda: None, pool_size=1, max_overflow=0, timeout=2)
    monkeypatch.setattr(database, "engine", SimpleNamespace(
        dialect=SimpleNamespace(name="postgresql"), pool=pool,
    ))
    monkeypatch.setattr(database, "SessionLocal", lambda **kw: SimpleNamespace(close=lambda: None))

    async def exercise():
        workers = anyio.to_thread.current_default_thread_limiter()
        workers.total_tokens = 4
        request = Request({"type": "http", "endpoint": lambda: None, "headers": []})
        entered = asyncio.Queue()
        finish = asyncio.Event()

        async def occupy():
            async for db in database.get_db(request):
                entered.put_nowait(db)
                await finish.wait()

        tasks = [asyncio.create_task(occupy()) for _ in range(4)]
        try:
            await asyncio.wait_for(entered.get(), 1)
            await asyncio.wait_for(entered.get(), 1)
            await asyncio.sleep(0)
            assert entered.empty()
            tasks[-1].cancel()
            await asyncio.gather(tasks[-1], return_exceptions=True)
            tasks[0].cancel()
            await asyncio.gather(tasks[0], return_exceptions=True)
            await asyncio.wait_for(entered.get(), 1)
        finally:
            finish.set()
            await asyncio.gather(*tasks, return_exceptions=True)
        assert entered.empty()

    asyncio.run(exercise())


def test_pdv_race_replay_and_rls_on_fresh_pg17():
    """Opt in on an empty local Alembic clone, with a separate unprivileged runtime."""
    import os
    from urllib.parse import urlparse

    import httpx
    import pytest
    from sqlalchemy import create_engine, text

    from app.main import app
    from scripts.benchmark_b11_scale_1_10_100 import _assert_local_postgres, _seed_benchmark_tenants

    seed = os.environ.get("KOMA_B11_SEED_URL")
    if not seed:
        pytest.skip("Requires a fresh disposable B11 database")
    _assert_local_postgres(seed, "seed")
    _assert_local_postgres(str(database.engine.url), "runtime")
    assert database.engine.url.database == urlparse(seed).path[1:]
    assert database.engine.url.database.startswith("b11_test_")
    with database.engine.connect() as conn:
        assert conn.scalar(text("SHOW server_version_num")).startswith("17")
        assert conn.scalar(text("SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user"))
    stores = _seed_benchmark_tenants(seed, 2)
    admin = create_engine(seed)
    with admin.begin() as conn:
        conn.execute(text("INSERT INTO insumos (id, restaurante_id, nome, estoque_atual) VALUES ('qa',2001,'QA',10)"))
        conn.execute(text("INSERT INTO produto_insumos (restaurante_id, produto_id, insumo_id, quantidade) VALUES (2001,'prod-2001-1','qa',2)"))

    async def exercise():
        def auth(store):
            return {"Authorization": "Bearer " + stores[store]["jwt"]}

        url = "/cardapio/modificadores/venda-direta"
        body = dict(tipo="Retirada", identificador="QA", delivery_telefone="11988887777",
                    garcom_id=stores[2001]["uid"], idempotency_key="b11-retry",
                    itens=[{"produto_id": "prod-2001-1"}])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
            async def submit(**changes):
                return await client.post(url, headers=auth(2001), json={**body, **changes})

            first, second = await asyncio.gather(submit(), submit())
            replay = await submit()
            for response in (first, second, replay):
                assert response.is_success, response.text[:200]
                assert response.json()["id"] == first.json()["id"]
                assert response.json()["numero_pedido"] == first.json()["numero_pedido"]
            key = first.json()["id"]
            assert (await client.get("/comandas/" + key, headers=auth(2002))).status_code == 404
            invalid = await submit(idempotency_key="b11-invalid", itens=body["itens"] + [{"produto_id": "prod-2002-1"}])
            assert invalid.status_code == 422
            assert (await submit(itens=[{"produto_id": "prod-2001-2"}])).status_code == 409
            return key

    check = asyncio.run(exercise())
    with database.engine.begin() as conn:
        conn.execute(text("SELECT set_config('app.current_restaurante_id','2002',true)"))
        assert conn.scalar(text("SELECT count(*) FROM comandas WHERE id=:id"), {"id": check}) == 0
        assert conn.scalar(text("SELECT count(*) FROM comandas WHERE restaurante_id=2002")) > 0
    with admin.connect() as conn:
        rows = conn.execute(text("""
            SELECT c.id, c.delivery_status, c.valor_pago, l.id, i.preco_unit
            FROM comandas c JOIN lancamentos l ON l.comanda_id=c.id JOIN itens i ON i.lancamento_id=l.id
            WHERE c.restaurante_id=2001 AND c.idempotency_key='b11-retry'
        """)).all()
        assert len(rows) == 1
        cid, status, paid, launch, price = rows[0]
        assert (cid, status, paid, price) == (check, "producao", 0, 35)
        assert conn.scalar(text("SELECT estoque_atual FROM insumos WHERE id='qa'")) == 8
        assert conn.scalar(text("SELECT count(*) FROM integration_outbox WHERE aggregate_id=:id"), {"id": launch}) == 1
        assert conn.scalar(text("SELECT count(*) FROM print_jobs WHERE source_id=:key"),
                           {"key": launch}) == 1
        for table in ("comandas", "lancamentos"):
            assert conn.scalar(text(f"SELECT count(*) FROM {table} WHERE idempotency_key='b11-invalid'")) == 0
    admin.dispose()


def test_busy_queue_rejects_before_session_creation_but_does_not_capture_streams(monkeypatch):
    import pytest
    from fastapi import HTTPException

    pool = QueuePool(lambda: None, pool_size=1, max_overflow=0, timeout=0.05)
    monkeypatch.setattr(database, "engine", SimpleNamespace(
        dialect=SimpleNamespace(name="postgresql"), pool=pool,
    ))
    monkeypatch.setattr(database, "SessionLocal", lambda **kw: pytest.fail("unexpected checkout"))

    async def exercise():
        request = Request({"type": "http", "endpoint": lambda: None, "headers": []})
        slots = await database._admit_sync_request(request)
        await slots.acquire()
        try:
            with pytest.raises(HTTPException) as failure:
                await anext(database.get_db(request))
            assert failure.value.status_code == 503
            request.scope["endpoint"] = exercise
            assert await database._admit_sync_request(request) is None
        finally:
            slots.release()
            slots.release()

    asyncio.run(exercise())
