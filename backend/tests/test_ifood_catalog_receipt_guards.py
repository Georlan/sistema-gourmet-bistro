"""Receipt guards: local-only regression tests, no external provider."""
from uuid import uuid4, UUID
import pytest
from app.database import SessionLocal
from app.models import MarketplaceMerchantBinding, MarketplaceCatalogLink, Restaurante
from app.services.ifood_catalog_receipt import (
    CatalogReceiptConflict, ReceiptScope, LinkIntent, claim_receipt, guard_mapping_mutation, digest,
)


@pytest.fixture
def scoped():
    rid=980000+int(uuid4().hex[:6],16)
    mid=str(uuid4()); bid=str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA guard",slug="qa-"+uuid4().hex,plano="premium"))
        db.flush()
        b=MarketplaceMerchantBinding(id=bid,restaurante_id=rid,provider="ifood",merchant_id=mid,
            environment="test",active=True,auto_accept=False,authorization_status="authorized",
            authorized_modules={x:True for x in ("events","order","merchant","catalog")})
        db.add(b); db.commit(); db.refresh(b)
        return ReceiptScope(rid,mid,bid,f"{b.id}:{b.updated_at.isoformat()}")


def grouped():
    root=str(uuid4())
    return (LinkIntent(root,str(uuid4()),"product"),
            LinkIntent(f"{root}/{uuid4()}",str(uuid4()),"option"),
            LinkIntent(f"{root}/{uuid4()}",str(uuid4()),"option"))


def claim(scope,links):
    return claim_receipt(scope,0,digest({"intent":"synthetic"}),"create_grouped_item",
        ("upload_main","upload_option_1","upload_option_2","put_item"),links,catalog_id=str(uuid4()))


def test_existing_customization_alias_blocks_claim(scoped):
    links=grouped()
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        db.add(MarketplaceCatalogLink(restaurante_id=scoped.restaurant_id,provider="ifood",
            merchant_id=scoped.merchant_id,external_path_key="/".join(str(uuid4()) for _ in range(3)),
            local_id=links[1].local_id,item_kind="customization"))
        db.commit()
    with pytest.raises(CatalogReceiptConflict):
        claim(scoped,links)


def test_guard_canonical_tuple_path_and_nested_path(scoped):
    links=grouped()
    claim(scoped,links)
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        for raw in ((UUID(links[0].external_path),),f"{links[0].external_path}/{uuid4()}"):
            with pytest.raises(CatalogReceiptConflict):
                guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                    [{"external_path_key":raw,"local_id":str(uuid4())}])
        guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
            [{"external_path_key":str(uuid4()),"local_id":str(uuid4())}])


def test_grouped_finalization_rejects_local_description_drift(scoped):
    from app.models import Produto
    from app.services.ifood_catalog_receipt import reserve_step, record_response, finalize_grouped_receipt
    from test_ifood_catalog_receipt_postgres import _grouped_fixture
    spec,flat,category,links,_ = _grouped_fixture(scoped)
    catalog_id=str(uuid4())
    fingerprint=digest({"drift":"description"})
    steps=("upload_main","upload_option_1","upload_option_2","put_item")
    handle=claim_receipt(scoped,0,fingerprint,"create_grouped_item",steps,links,catalog_id=catalog_id)
    for step in steps:
        reserve_step(handle,step,digest(spec if step=="put_item" else {"step":step}))
        record_response(handle,step,200,digest({"ok":step}))
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        db.query(Produto).filter_by(restaurante_id=scoped.restaurant_id,id=links[0].local_id).one().descricao="Mudou após confirmação"
        db.commit()
    with pytest.raises(CatalogReceiptConflict):
        finalize_grouped_receipt(scoped,1,fingerprint,spec=spec,observed_catalog_id=catalog_id,
            observed_category=category,observed_flat=flat)
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()==0


def test_existing_descendant_blocks_claim(scoped):
    links=grouped()
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        db.add(MarketplaceCatalogLink(restaurante_id=scoped.restaurant_id,provider="ifood",
            merchant_id=scoped.merchant_id,external_path_key=f"{links[0].external_path}/{uuid4()}",
            local_id=str(uuid4()),item_kind="option"))
        db.commit()
    with pytest.raises(CatalogReceiptConflict):
        claim(scoped,links)


def test_matched_receipt_allows_exact_paths_but_not_new_descendants(scoped):
    from app.services.ifood_catalog_receipt import reserve_step, record_response, finalize_grouped_receipt
    from test_ifood_catalog_receipt_postgres import _grouped_fixture
    spec,flat,category,links,_ = _grouped_fixture(scoped)
    catalog_id=str(uuid4())
    fingerprint=digest({"intent":"matched"})
    steps=("upload_main","upload_option_1","upload_option_2","put_item")
    handle=claim_receipt(scoped,0,fingerprint,"create_grouped_item",steps,links,catalog_id=catalog_id)
    for step in steps:
        reserve_step(handle,step,digest(spec if step=="put_item" else {"step":step}))
        record_response(handle,step,200,digest({"ok":step}))
    finalize_grouped_receipt(scoped,1,fingerprint,spec=spec,observed_catalog_id=catalog_id,
            observed_category=category,observed_flat=flat)
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        for row in links:
            path=tuple(UUID(part) for part in row.external_path.split("/"))
            guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                [{"external_path_key":path,"local_id":row.local_id}])
        with pytest.raises(CatalogReceiptConflict):
            guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                [{"external_path_key":f"{links[0].external_path}/{uuid4()}","local_id":str(uuid4())}])


def reconnect(scope):
    from app.services.ifood_channel_settings import disconnect_ifood_channel
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        assert disconnect_ifood_channel(db,restaurant_id=scope.restaurant_id)
        db.commit()
        b=MarketplaceMerchantBinding(id=str(uuid4()),restaurante_id=scope.restaurant_id,
            provider="ifood",merchant_id=scope.merchant_id,environment="test",active=True,
            auto_accept=False,authorization_status="authorized",
            authorized_modules={x:True for x in ("events","order","merchant","catalog")})
        db.add(b);db.commit();db.refresh(b)
        return ReceiptScope(scope.restaurant_id,scope.merchant_id,b.id,f"{b.id}:{b.updated_at.isoformat()}")


@pytest.mark.parametrize("state",["claimed","sending","rejected","ambiguous","awaiting_reconciliation"])
def test_reconnect_cannot_erase_unresolved_receipt_or_protected_mapping(scoped,state):
    from app.services.ifood_catalog_receipt import reserve_step, record_response, read_receipt
    link=LinkIntent(str(uuid4()),str(uuid4()),"product")
    steps=("upload_main","put_item")
    h=claim_receipt(scoped,0,digest({"plan":"original"}),"create_simple_item",steps,(link,))
    if state!="claimed":
        reserve_step(h,"upload_main",digest({"upload":1}))
        if state!="sending":
            if state in {"rejected","ambiguous"}:
                record_response(h,"upload_main",400 if state=="rejected" else None)
            else:
                record_response(h,"upload_main",201,digest({"upload":"accepted"}))
                reserve_step(h,"put_item",digest({"put":1}))
                record_response(h,"put_item",200,digest({"put":"accepted"}))
    assert read_receipt(scoped)["state"]==state
    newer=reconnect(scoped)
    assert read_receipt(newer) is None
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(newer,0,digest({"plan":"new binding"}),"create_simple_item",steps,
            (LinkIntent(str(uuid4()),str(uuid4()),"product"),))
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        for entry in (
            {"external_path_key":link.external_path,"local_id":str(uuid4())},
            {"external_path_key":str(uuid4()),"local_id":link.local_id},
            {"external_path_key":f"{link.external_path}/{uuid4()}","local_id":str(uuid4())},
        ):
            with pytest.raises(CatalogReceiptConflict):
                guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,[entry])
        # Unrelated recovery mappings remain possible.
        guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
            [{"external_path_key":str(uuid4()),"local_id":str(uuid4())}])
        db.rollback()
    assert read_receipt(scoped)["state"]==state
    assert read_receipt(newer) is None


def test_reconnect_matched_history_protects_mapping_and_disallows_replay(scoped):
    from app.services.ifood_catalog_receipt import reserve_step, record_response, finalize_grouped_receipt
    from test_ifood_catalog_receipt_postgres import _grouped_fixture
    spec,flat,category,links,_ = _grouped_fixture(scoped)
    catalog_id=str(uuid4()); fingerprint=digest({"intent":"matched history"})
    steps=("upload_main","upload_option_1","upload_option_2","put_item")
    h=claim_receipt(scoped,0,fingerprint,"create_grouped_item",steps,links,catalog_id=catalog_id)
    for step in steps:
        reserve_step(h,step,digest(spec if step=="put_item" else {"step":step}))
        record_response(h,step,200,digest({"ok":step}))
    finalize_grouped_receipt(scoped,1,fingerprint,spec=spec,observed_catalog_id=catalog_id,
            observed_category=category,observed_flat=flat)
    newer=reconnect(scoped)
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        for row in links:
            guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                [{"external_path_key":row.external_path,"local_id":row.local_id}])
        with pytest.raises(CatalogReceiptConflict):
            guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                [{"external_path_key":links[0].external_path,"local_id":str(uuid4())}])
        db.rollback()
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(newer,0,fingerprint,"create_grouped_item",steps,grouped(),catalog_id=str(uuid4()))
    # Even missing persisted mappings cannot erase a matched intent's identity.
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).delete(synchronize_session=False)
        db.commit()
    with pytest.raises(CatalogReceiptConflict):
        claim_receipt(newer,0,digest({"intent":"recreated old local"}),"create_simple_item",
            ("upload_main","put_item"),(LinkIntent(str(uuid4()),links[0].local_id,"product"),))
    # New distinct intent is allowed after fully matched history; no old link reused.
    assert claim_receipt(newer,0,digest({"intent":"new"}),"create_grouped_item",steps,grouped(),catalog_id=str(uuid4()))


def test_historical_corruption_blocks_same_scope_only(scoped):
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        row=db.query(MarketplaceMerchantBinding).filter_by(id=scoped.binding_id).one()
        row.catalog_write_generation=1
        row.catalog_write_receipt=None
        db.commit()
    newer=reconnect(scoped)
    with pytest.raises(CatalogReceiptConflict):
        claim(newer,grouped())
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        with pytest.raises(CatalogReceiptConflict):
            guard_mapping_mutation(db,scoped.restaurant_id,scoped.merchant_id,
                [{"external_path_key":str(uuid4()),"local_id":str(uuid4())}])
        guard_mapping_mutation(db,scoped.restaurant_id,str(uuid4()),
            [{"external_path_key":str(uuid4()),"local_id":str(uuid4())}])
