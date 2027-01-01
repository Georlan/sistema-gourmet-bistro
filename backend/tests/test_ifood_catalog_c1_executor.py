"""Synthetic-only executor, no provider access; works on disposable PG too."""
from copy import deepcopy
from dataclasses import replace
from uuid import uuid4
import pytest
from app.database import SessionLocal
from app.models import Categoria, Produto, MarketplaceCatalogLink
from app.services.ifood_catalog_c1_executor import (
    C1Plan, TransportResponse, c1_revision, execute_existing_category_c1,
)
from app.services.ifood_catalog_receipt import CatalogReceiptConflict, read_receipt, finalize_simple_receipt
from test_ifood_catalog_receipt_guards import scoped
from test_ifood_catalog_c1 import photo


@pytest.fixture
def plan(scoped):
    rid=scoped.restaurant_id
    cid,pid=str(uuid4()),str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Categoria(id=cid,restaurante_id=rid,nome="QA"));db.flush()
        db.add(Produto(id=pid,restaurante_id=rid,categoria_id=cid,
            nome="QA doce",descricao="descrição",preco=9.9,ativo=True));db.commit()
    return C1Plan(uuid4(),uuid4(),uuid4(),uuid4(),pid,"QA doce","descrição","12.90",photo(),"QA","9.90")


class Crash(BaseException):
    pass


def fake(scoped,plan,crash_at=None):
    calls=[]; state={}
    def transport(spec):
        calls.append(spec["method"])
        receipt=read_receipt(scoped)
        assert receipt["state"]=="sending"
        assert next(s for s in receipt["steps"] if s["state"]=="sending")["name"]==(
            "upload_main" if spec["method"]=="POST" else "put_item")
        if spec["method"]=="PUT":
            flat=deepcopy(spec["json"]);flat["item"]["productId"]=flat["products"][0]["id"]
            state["observation"]=(str(plan.catalog_id),
                {"id":str(plan.category_id),"name":plan.category_name,"template":"DEFAULT",
                "status":"AVAILABLE","items":[flat["item"]]},flat)
        if crash_at==spec["method"]:raise Crash()
        return TransportResponse(201,{"imagePath":f"{scoped.merchant_id}/qa.png"} if spec["method"]=="POST" else {})
    return calls,state,transport


def run(scoped,plan,transport,readback,load=None):
    return execute_existing_category_c1(scoped,0,c1_revision(scoped,0,plan),
        load_plan=load or (lambda:plan),dispatch=transport,readback=readback,confirm_explicit=True)


def test_receipt_reservation_before_each_send_then_reconcile(scoped,plan):
    calls,state,transport=fake(scoped,plan)
    result=run(scoped,plan,transport,lambda:state["observation"])
    assert result["state"]=="matched" and calls==["POST","PUT"]
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()==1


@pytest.mark.parametrize("crash_at",["POST","PUT"])
def test_crash_leaves_sending_without_replay(scoped,plan,crash_at):
    calls,state,transport=fake(scoped,plan,crash_at)
    with pytest.raises(Crash):run(scoped,plan,transport,lambda:state["observation"])
    assert read_receipt(scoped)["state"]=="sending"
    before=calls[:]
    with pytest.raises(CatalogReceiptConflict):run(scoped,plan,transport,lambda:state["observation"])
    assert calls==before


def test_accepted_put_readback_error_can_reconcile_without_replay(scoped,plan):
    calls,state,transport=fake(scoped,plan)
    def failed_read():raise TimeoutError()
    with pytest.raises(TimeoutError):run(scoped,plan,transport,failed_read)
    assert read_receipt(scoped)["state"]=="awaiting_reconciliation"
    with pytest.raises(CatalogReceiptConflict):run(scoped,plan,transport,lambda:state["observation"])
    cat,category,flat=state["observation"]
    result=finalize_simple_receipt(scoped,1,c1_revision(scoped,0,plan),
        observed_catalog_id=cat,observed_category=category,observed_flat=flat)
    assert result["state"]=="matched" and calls==["POST","PUT"]


def test_drift_before_second_dispatch_blocks_put(scoped,plan):
    calls,state,transport=fake(scoped,plan)
    snapshots=iter([plan,plan,replace(plan,description="alterada")])
    with pytest.raises(CatalogReceiptConflict):
        run(scoped,plan,transport,lambda:state["observation"],load=lambda:next(snapshots))
    assert calls==["POST"] and read_receipt(scoped)["state"]=="between_steps"


def test_transport_timeout_records_ambiguous_and_never_replays(scoped,plan):
    calls=[]
    def transport(spec):
        calls.append(spec["method"])
        raise TimeoutError()
    for _ in range(2):
        with pytest.raises(CatalogReceiptConflict):run(scoped,plan,transport,lambda:None)
    assert calls==["POST"] and read_receipt(scoped)["state"]=="ambiguous"


def test_concurrent_executor_single_dispatch(scoped,plan):
    from app.database import engine
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires PostgreSQL row locks")
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    barrier=Barrier(2)
    calls,state,transport=fake(scoped,plan)
    def execute():
        barrier.wait()
        try:return run(scoped,plan,transport,lambda:state["observation"])["state"]
        except CatalogReceiptConflict:return "blocked"
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _:execute(),range(2)))==["blocked","matched"]
    assert calls==["POST","PUT"]
