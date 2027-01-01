"""Disposable PG17 migrated DB, restricted role. No iFood/network credentials."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import pytest
from sqlalchemy import text

from app.database import SessionLocal, engine
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services.ifood_catalog_receipt import (
    CatalogReceiptConflict, ReceiptScope, claim_receipt, reserve_step, record_response, read_receipt, digest,
)

pytestmark = pytest.mark.skipif(engine.dialect.name != "postgresql" or engine.url.database != "koma_catalog_receipt_test",
                               reason="Requires disposable migrated PG17 catalog receipt test DB")


@pytest.fixture
def scoped():
    with engine.connect() as conn:
        assert conn.scalar(text("SHOW server_version_num")).startswith("17")
        assert conn.scalar(text("SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user,'koma_app','member') FROM pg_roles WHERE rolname=current_user"))
        assert conn.scalar(text("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_bindings'::regclass"))
    rid=980_000+int(uuid4().hex[:6],16)
    mid=str(uuid4());bid=str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA recibo catálogo",slug="qa-"+uuid4().hex,plano="premium"));db.flush()
        b=MarketplaceMerchantBinding(id=bid,restaurante_id=rid,provider="ifood",merchant_id=mid,environment="test",
            active=True,auto_accept=False,authorization_status="authorized",
            authorized_modules={"events":True,"order":True,"merchant":True,"catalog":True})
        db.add(b);db.commit();db.refresh(b)
        return ReceiptScope(rid,mid,bid,f"{b.id}:{b.updated_at.isoformat()}")


def test_parallel_claim_and_step_reservation(scoped):
    barrier=Barrier(2)
    fingerprint=digest({"action":"update_option_status","id":"synthetic"})
    def run():
        barrier.wait()
        try:return claim_receipt(scoped,0,fingerprint,"update_option_status",("patch_option_status",),())
        except CatalogReceiptConflict:return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda _:run(),range(2)))
    winner=[x for x in results if x is not None]
    assert len(winner)==1
    handle=winner[0]
    # Commit visible to independent restricted session before provider dispatch.
    receipt=read_receipt(scoped)
    assert receipt["generation"]==1 and receipt["state"]=="claimed"
    barrier=Barrier(2)
    def reserve():
        barrier.wait()
        try:reserve_step(handle,"patch_option_status",digest({"method":"PATCH","payload":"synthetic"}));return True
        except CatalogReceiptConflict:return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _:reserve(),range(2)))==[False,True]
    assert read_receipt(scoped)["state"]=="sending"
    # Crash/replay after reservation cannot launch another request.
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(scoped,0,fingerprint,"update_option_status",("patch_option_status",),())
    with pytest.raises(CatalogReceiptConflict):
        reserve_step(handle,"patch_option_status",digest({"method":"PATCH"}))
    record_response(handle,"patch_option_status",None)
    assert read_receipt(scoped)["state"]=="ambiguous"
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(scoped,1,digest({"other":"intent"}),"update_option_status",("patch_option_status",),())


def test_partial_acceptance_and_known_rejection(scoped):
    from app.services.ifood_catalog_receipt import LinkIntent
    iid=str(uuid4());fingerprint=digest({"plan":"c1"})
    handle=claim_receipt(scoped,0,fingerprint,"create_simple_item",("create_category","upload_main","put_item"),
        (LinkIntent(iid,"local-synthetic","product"),))
    with pytest.raises(CatalogReceiptConflict):reserve_step(handle,"upload_main",digest({"upload":1}))
    reserve_step(handle,"create_category",digest({"category":1}))
    record_response(handle,"create_category",201,digest({"category_id":"synthetic"}))
    reserve_step(handle,"upload_main",digest({"image_hash":"synthetic"}))
    record_response(handle,"upload_main",400)
    receipt=read_receipt(scoped)
    assert [s["state"] for s in receipt["steps"]]==["accepted","rejected","pending"]
    assert receipt["state"]=="rejected"
    with pytest.raises(CatalogReceiptConflict):reserve_step(handle,"put_item",digest({"item":1}))
    with pytest.raises(CatalogReceiptConflict):claim_receipt(scoped,1,fingerprint,"create_simple_item",("create_category","upload_main","put_item"),(LinkIntent(iid,"local-synthetic","product"),))


def test_rls_and_revocation_after_send(scoped):
    from dataclasses import replace
    handle=claim_receipt(scoped,0,digest({"plan":"patch"}),"update_option_price",("patch_option_price",),())
    reserve_step(handle,"patch_option_price",digest({"request":"patch"}))
    with SessionLocal(restaurante_id=scoped.restaurant_id+1) as db:
        assert db.execute(text("SELECT id FROM marketplace_merchant_bindings WHERE id=:id"),{"id":scoped.binding_id}).first() is None
    with pytest.raises(CatalogReceiptConflict):read_receipt(replace(scoped,restaurant_id=scoped.restaurant_id+1))
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        b=db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one()
        b.active=False;db.commit()
    # Preserve outcome even though no further send can be authorized.
    record_response(handle,"patch_option_price",201,digest({"response":"accepted"}))
    assert read_receipt(scoped)["state"]=="awaiting_reconciliation"


def test_claimed_receipt_never_follows_new_binding_revision(scoped):
    from dataclasses import replace
    from datetime import datetime,timezone,timedelta
    h=claim_receipt(scoped,0,digest({"plan":"patch"}),"update_option_status",("patch_option_status",),())
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        b=db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one()
        b.updated_at=datetime.now(timezone.utc)+timedelta(seconds=1);db.commit();db.refresh(b)
        newer=replace(scoped,binding_revision=f"{b.id}:{b.updated_at.isoformat()}")
    with pytest.raises(CatalogReceiptConflict):reserve_step(h,"patch_option_status",digest({"patch":"one"}))
    with pytest.raises(CatalogReceiptConflict):reserve_step(replace(h,scope=newer),"patch_option_status",digest({"patch":"one"}))
    assert read_receipt(scoped)["state"]=="claimed"


def _grouped_fixture(scope):
    from app.models import Categoria, Produto, GrupoModificador, ProdutoGrupoModificador, OpcaoModificador
    from app.adapters.orders.ifood_catalog_publish import Scope
    from app.adapters.orders.ifood_catalog_c2 import ChoiceDraft,GroupDraft,build_grouped_item
    from app.services.ifood_catalog_receipt import LinkIntent
    from decimal import Decimal
    rid=scope.restaurant_id;pid=str(uuid4());gid=str(uuid4());cat=str(uuid4());other=str(uuid4())
    choices=[]
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Categoria(id=cat,restaurante_id=rid,nome="QA categoria"));db.flush()
        db.add_all([Produto(id=pid,restaurante_id=rid,categoria_id=cat,nome="Produto QA",preco=9.9,ativo=True),
                    Produto(id=other,restaurante_id=rid,categoria_id=cat,nome="Outro QA",preco=1,ativo=True),
                    GrupoModificador(id=gid,restaurante_id=rid,nome="Complementos QA",tipo="opcional",min_selecoes=0,max_selecoes=2)])
        db.flush()
        db.add(ProdutoGrupoModificador(restaurante_id=rid,produto_id=pid,grupo_id=gid,modo_selecao="tipos"))
        for i in range(2):
            lid=str(uuid4());name=f"Opção QA {i}"
            db.add(OpcaoModificador(id=lid,restaurante_id=rid,grupo_id=gid,nome=name,preco_adicional=i,ativo=bool(i),arquivada=False))
            choices.append(ChoiceDraft(lid,uuid4(),uuid4(),name,Decimal(i),"AVAILABLE" if i else "UNAVAILABLE"))
        db.commit()
    ss=Scope(rid,UUID(scope.merchant_id),scope.binding_revision,"test",True,("DEFAULT",))
    iid,product,remote_cat=uuid4(),uuid4(),uuid4()
    group=GroupDraft(uuid4(),"Complementos QA",0,2,tuple(choices))
    spec=build_grouped_item(ss,remote_cat,iid,product,"Produto QA","","9.90",pid,
        f"{scope.merchant_id}/main.png",group,{o.local_id:f"{scope.merchant_id}/{o.option_id}.png" for o in choices})
    flat=deepcopy(spec["json"]);flat["item"]["productId"]=str(product)
    category={"id":str(remote_cat),"status":"AVAILABLE","template":"DEFAULT","items":[flat["item"]]}
    links=(LinkIntent(str(iid),pid,"product"),)+tuple(LinkIntent(f"{iid}/{o.option_id}",o.local_id,"option") for o in choices)
    return spec,flat,category,links,other


from copy import deepcopy
from uuid import UUID
from app.models import MarketplaceCatalogLink
from app.services.ifood_catalog_receipt import finalize_grouped_receipt
from app.services.ifood_catalog_linking import apply_batch_catalog_links


def test_grouped_reconciliation_graph_mapping_race_and_commit(scoped):
    spec,flat,category,links,other=_grouped_fixture(scoped);cat_id=str(uuid4())
    fingerprint=digest({"intent":"grouped"})
    steps=("upload_main","upload_option_1","upload_option_2","put_item")
    handle=claim_receipt(scoped,0,fingerprint,"create_grouped_item",steps,links,catalog_id=cat_id)
    for step in steps:
        reserve_step(handle,step,digest(spec if step=="put_item" else {"synthetic_upload":step}))
        record_response(handle,step,201,digest({"accepted":step}))
    assert read_receipt(scoped)["state"]=="awaiting_reconciliation"
    # Incorrect graph and wrong reserved request cannot persist any link.
    wrong=deepcopy(flat);wrong["products"][2]["imagePath"]=None
    with pytest.raises(CatalogReceiptConflict):
        finalize_grouped_receipt(scoped,1,fingerprint,spec=spec,observed_catalog_id=cat_id,observed_category=category,observed_flat=wrong)
    drift=deepcopy(spec);drift["json"]["item"]["status"]="UNAVAILABLE"
    with pytest.raises(CatalogReceiptConflict):
        finalize_grouped_receipt(scoped,1,fingerprint,spec=drift,observed_catalog_id=cat_id,observed_category=category,observed_flat=flat)
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()==0
        with pytest.raises(CatalogReceiptConflict):apply_batch_catalog_links(db,restaurant_id=scoped.restaurant_id,
            merchant_id=scoped.merchant_id,entries=[{"external_path_key":links[0].external_path,"local_id":other}])
        db.rollback()
    barrier=Barrier(2)
    def reconcile():
        barrier.wait()
        return finalize_grouped_receipt(scoped,1,fingerprint,spec=spec,observed_catalog_id=cat_id,observed_category=category,observed_flat=flat)
    def competing_mapper():
        barrier.wait()
        with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
            with pytest.raises(CatalogReceiptConflict):
                apply_batch_catalog_links(db,restaurant_id=scoped.restaurant_id,merchant_id=scoped.merchant_id,
                    entries=[{"external_path_key":links[0].external_path,"local_id":other}],allow_overwrite=True)
            db.rollback()
        return "blocked"
    with ThreadPoolExecutor(max_workers=2) as pool:
        a=pool.submit(reconcile);b=pool.submit(competing_mapper)
        assert a.result()["state"]=="matched" and b.result()=="blocked"
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()==3
        assert db.query(MarketplaceCatalogLink).filter_by(external_path_key=links[0].external_path).one().local_id==links[0].local_id
    assert read_receipt(scoped)["state"]=="matched"
    with pytest.raises(CatalogReceiptConflict):claim_receipt(scoped,0,fingerprint,"create_grouped_item",steps,links,catalog_id=cat_id)
    with pytest.raises(CatalogReceiptConflict):claim_receipt(scoped,1,fingerprint,"create_grouped_item",steps,links,catalog_id=cat_id)
    new=claim_receipt(scoped,1,digest({"next":"new intent"}),"update_option_status",("patch_option_status",),())
    assert new.generation==2
    receipt=read_receipt(scoped)
    assert receipt["history"][0]["state"]=="matched" and receipt["history"][0]["fingerprint"]==fingerprint
    assert len(receipt["history"][0]["steps"])==4 and "owner_digest" not in receipt["history"][0]
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(scoped,2,fingerprint,"create_grouped_item",steps,links,catalog_id=cat_id)



def test_old_draft_revision_changes_after_claim(scoped):
    from app.services.ifood_catalog_publish import _prepare_action_plan
    oid, iid, gid, cid = map(str,(uuid4(),uuid4(),uuid4(),uuid4()))
    item={"id":iid,"type":"DEFAULT","optionGroups":[{"id":gid,"options":[
        {"id":oid,"name":"QA","price":{"value":0},"status":"AVAILABLE"}
    ]}]}
    cats=[{"id":str(uuid4()),"template":"DEFAULT","items":[item]}]
    def draft():
        with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
            binding=db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one()
            return _prepare_action_plan(db,rid=scoped.restaurant_id,binding=binding,cid=UUID(cid),
                contexts=("DEFAULT",),categories=cats,items_by_id={UUID(iid):item},
                action="update_option_status",payload={"external_option_id":oid,"status":"UNAVAILABLE"})["preview_id"]
    old=draft()
    claim_receipt(scoped,0,old,"update_option_status",("patch_option_status",),())
    assert draft()!=old
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(scoped,0,old,"update_option_status",("patch_option_status",),())
    assert read_receipt(scoped)["state"]=="claimed"


def test_malformed_receipt_blocks_claim_without_overwrite(scoped):
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        b=db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one()
        b.catalog_write_generation=1;b.catalog_write_receipt={"bad":True};db.commit()
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(scoped,1,digest({"fresh":"attempt"}),"update_option_status",("patch_option_status",),())
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one().catalog_write_receipt=={"bad":True}


def test_catalog_receipt_downgrade_fail_closed_with_force_rls(scoped):
    """An owner subject to RLS cannot mistake hidden receipts for empty history."""
    import importlib.util
    import os
    from pathlib import Path
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import DBAPIError
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    claim_receipt(scoped, 0, digest({"synthetic": "downgrade"}),
                  "update_option_status", ("patch_option_status",), ())
    expected = read_receipt(scoped)
    url = make_url(os.environ["CATALOG_RECEIPT_PG_BOOTSTRAP_TEST_URL"])
    assert url.host == "127.0.0.1" and url.database == "koma_catalog_receipt_test"
    assert (url.host, url.port, url.database) == (engine.url.host, engine.url.port, engine.url.database)
    admin = create_engine(url)
    try:
        with admin.connect() as conn:
            tx = conn.begin()
            try:
                assert conn.scalar(text("SELECT count(*) FROM marketplace_merchant_bindings WHERE id=:id AND catalog_write_generation=1"), {"id": scoped.binding_id}) == 1
                conn.execute(text("ALTER TABLE public.marketplace_merchant_bindings OWNER TO worker_test"))
                conn.execute(text("SET LOCAL ROLE worker_test"))
                assert conn.scalar(text("SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname=current_user"))
                assert conn.scalar(text("SELECT count(*) FROM public.marketplace_merchant_bindings WHERE catalog_write_generation > 0 OR catalog_write_receipt IS NOT NULL")) == 0
                file = Path(__file__).resolve().parents[1] / "alembic/versions/20270101b7catreceipt1_catalog_write_receipt.py"
                spec = importlib.util.spec_from_file_location("catalog_receipt_migration", file)
                migration = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(migration)
                with Operations.context(MigrationContext.configure(conn)):
                    with pytest.raises(DBAPIError) as exc:
                        migration.downgrade()
                    assert exc.value.orig.pgcode == "42501"
            finally:
                tx.rollback()
            assert conn.scalar(text("SELECT count(*) FROM marketplace_merchant_bindings WHERE id=:id AND catalog_write_generation=1 AND catalog_write_receipt IS NOT NULL"), {"id": scoped.binding_id}) == 1
    finally:
        admin.dispose()
    assert read_receipt(scoped) == expected


def test_reconnect_rejected_history_serializes_claim_and_mapper(scoped):
    from app.services.ifood_catalog_receipt import LinkIntent, guard_mapping_mutation
    from test_ifood_catalog_receipt_guards import reconnect
    link=LinkIntent(str(uuid4()),str(uuid4()),"product")
    h=claim_receipt(scoped,0,digest({"old":"claim"}),"create_simple_item",("upload_main","put_item"),(link,))
    reserve_step(h,"upload_main",digest({"request":"upload"}))
    record_response(h,"upload_main",400)
    newer=reconnect(scoped)
    barrier=Barrier(2)
    def claim_again():
        barrier.wait()
        with pytest.raises(CatalogReceiptConflict):
            claim_receipt(newer,0,digest({"new":"claim"}),"create_simple_item",("upload_main","put_item"),
                (LinkIntent(str(uuid4()),str(uuid4()),"product"),))
        return "blocked"
    def mapper():
        barrier.wait()
        with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
            with pytest.raises(CatalogReceiptConflict):
                guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                    [{"external_path_key":str(uuid4()),"local_id":link.local_id}])
            db.rollback()
        return "blocked"
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures=[pool.submit(claim_again),pool.submit(mapper)]
        assert [f.result(timeout=10) for f in futures]==["blocked","blocked"]
    assert read_receipt(scoped)["state"]=="rejected" and read_receipt(newer) is None
    # Different tenant: same now-disconnected merchant must not expose/block on old history.
    from app.services.ifood_channel_settings import disconnect_ifood_channel
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert disconnect_ifood_channel(db,restaurant_id=scoped.restaurant_id);db.commit()
    rid=980000+int(uuid4().hex[:6],16)
    bid=str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA isolado",slug="qa-"+uuid4().hex,plano="premium"));db.flush()
        b=MarketplaceMerchantBinding(id=bid,restaurante_id=rid,provider="ifood",merchant_id=scoped.merchant_id,
            environment="test",active=True,auto_accept=False,authorization_status="authorized",
            authorized_modules={x:True for x in ("events","order","merchant","catalog")})
        db.add(b);db.commit();db.refresh(b)
        second=ReceiptScope(rid,scoped.merchant_id,bid,f"{bid}:{b.updated_at.isoformat()}")
    assert claim_receipt(second,0,digest({"independent":"tenant"}),"create_simple_item",("upload_main","put_item"),(link,)).generation==1
