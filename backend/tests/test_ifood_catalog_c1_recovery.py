"""Recovery after accepted C1 PUT without original spec/worker token."""
from copy import deepcopy
from uuid import uuid4, UUID
import pytest
from app.adapters.orders.ifood_catalog_c1 import build_simple_item
from app.adapters.orders.ifood_catalog_publish import Scope, CategoryDraft, build_create_category_request
from app.database import SessionLocal
from app.models import Categoria, Produto, MarketplaceCatalogLink
from app.services import ifood_catalog_receipt as receipts
from test_ifood_catalog_receipt_guards import scoped


def accepted_c1(scope, *, put_outcome="accepted", create_category=False):
    rid=scope.restaurant_id
    pid,cat_id=str(uuid4()),str(uuid4())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Categoria(id=cat_id,restaurante_id=rid,nome="QA categoria"))
        db.flush()
        db.add(Produto(id=pid,restaurante_id=rid,categoria_id=cat_id,nome="Produto QA",
            descricao="Descrição QA",preco=9.9,ativo=True))
        db.commit()
    remote_catalog,category,item,product=map(str,(uuid4(),uuid4(),uuid4(),uuid4()))
    wire_scope=Scope(rid,UUID(scope.merchant_id),scope.binding_revision,"test",True,("DEFAULT",))
    spec=build_simple_item(wire_scope,UUID(category),UUID(item),UUID(product),"Produto QA","Descrição QA",
        "12.90",pid,f"{scope.merchant_id}/main.png")
    flat=deepcopy(spec["json"]);flat["item"]["productId"]=product
    category_observed={"id":category,"name":"Categoria nova QA","status":"AVAILABLE","template":"DEFAULT","items":[dict(flat["item"])]}
    fingerprint=receipts.digest({"preview":"synthetic"})
    steps=("create_category","upload_main","put_item") if create_category else ("upload_main","put_item")
    handle=receipts.claim_receipt(scope,0,fingerprint,"create_simple_item",steps,
        (receipts.LinkIntent(item,pid,"product"),),catalog_id=remote_catalog)
    if create_category:
        spec_cat=build_create_category_request(wire_scope,UUID(remote_catalog),CategoryDraft(name=category_observed["name"]))
        receipts.reserve_step(handle,"create_category",receipts.digest(spec_cat))
        receipts.record_response(handle,"create_category",201,receipts.digest({"id":category}))
    receipts.reserve_step(handle,"upload_main",receipts.digest({"upload":"synthetic"}))
    receipts.record_response(handle,"upload_main",201,receipts.digest({"accepted":"upload"}))
    receipts.reserve_step(handle,"put_item",receipts.digest(spec))
    if put_outcome=="accepted":
        receipts.record_response(handle,"put_item",200,receipts.digest({"accepted":"PUT"}))
    elif put_outcome=="ambiguous":
        receipts.record_response(handle,"put_item",None)
    elif put_outcome=="rejected":
        receipts.record_response(handle,"put_item",400)
    # Original request and owner token deliberately not returned.
    return remote_catalog,category_observed,flat,fingerprint,pid


def test_reconcile_c1_after_restart(scoped):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped)
    result=receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
        observed_category=category,observed_flat=flat,operator_id="qa")
    assert result["state"]=="matched"
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        link=db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).one()
        assert link.local_id==pid and link.external_path_key==flat["item"]["id"]
    with pytest.raises(receipts.CatalogReceiptConflict):
        receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)


@pytest.mark.parametrize("drift",["photo","price","contexts","description","extra_group","catalog","category","local_description","inherited_category"])
def test_recovery_fails_closed(scoped,drift):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped)
    if drift=="photo":flat["products"][0]["imagePath"]=f"{scoped.merchant_id}/other.png"
    elif drift=="price":
        flat["item"]["price"]={"value":14};category["items"][0]["price"]={"value":14}
    elif drift=="contexts":flat["item"]["contextModifiers"]=[{"context":"INDOOR"}]
    elif drift=="description":flat["products"][0]["description"]="changed"
    elif drift=="extra_group":flat["optionGroups"]=[{"id":str(uuid4())}]
    elif drift=="catalog":catalog=str(uuid4())
    elif drift=="category":category["items"]=[]
    elif drift=="local_description":
        with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
            db.query(Produto).filter_by(restaurante_id=scoped.restaurant_id,id=pid).one().descricao="changed"
            db.commit()
    elif drift=="inherited_category":
        from app.catalog_addons import CategoriaGrupoModificador
        from app.models import GrupoModificador
        with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
            product=db.query(Produto).filter_by(restaurante_id=scoped.restaurant_id,id=pid).one()
            group=GrupoModificador(id=str(uuid4()),restaurante_id=scoped.restaurant_id,nome="QA herança",tipo="opcional")
            db.add(group);db.flush()
            db.add(CategoriaGrupoModificador(restaurante_id=scoped.restaurant_id,categoria_id=product.categoria_id,grupo_id=group.id))
            db.commit()
    with pytest.raises(receipts.CatalogReceiptConflict):
        receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)
    assert receipts.read_receipt(scoped)["state"]=="awaiting_reconciliation"
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()


@pytest.mark.parametrize("outcome",["sending","ambiguous","rejected"])
def test_no_reconcile_unknown_or_rejected_c1(scoped,outcome):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped,put_outcome=outcome)
    with pytest.raises(receipts.CatalogReceiptConflict):
        receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)
    assert receipts.read_receipt(scoped)["state"]==outcome
    with SessionLocal(restaurante_id=scoped.restaurant_id) as db:
        assert not db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scoped.restaurant_id).count()


@pytest.mark.parametrize("location",["flat_item","category_item","product"])
@pytest.mark.parametrize("marker",[True,"unknown",None])
def test_contradictory_option_group_marker_blocks_recovery(scoped,location,marker):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped)
    target={"flat_item":flat["item"],"category_item":category["items"][0],"product":flat["products"][0]}[location]
    target["hasOptionGroups"]=marker
    with pytest.raises(receipts.CatalogReceiptConflict):
        receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)
    assert receipts.read_receipt(scoped)["state"]=="awaiting_reconciliation"


@pytest.mark.parametrize("rename",[False,True])
def test_created_category_name_matches_reserved_post(scoped,rename):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped,create_category=True)
    if rename:
        category["name"]="Outra categoria"
        with pytest.raises(receipts.CatalogReceiptConflict):
            receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
                observed_category=category,observed_flat=flat)
    else:
        assert receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)["state"]=="matched"


def _observed_category_item(flat):
    # Shape recorded in consulta-flat-estrutura-readonly.json: category items
    # include identity/status/price/productId/name/description/imagePath, not
    # necessarily type/categoryId/externalCode. Flat graph remains complete.
    item=flat["item"]
    primary=flat["products"][0]
    return {"id":item["id"],"productId":primary["id"],"status":item["status"],
            "price":deepcopy(item["price"]),"name":primary["name"],
            "description":primary["description"],"imagePath":primary["imagePath"],
            "optionGroups":[],"contextModifiers":[],"hasOptionGroups":False}


def test_recovery_accepts_observed_real_category_projection(scoped):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped)
    category["items"]=[_observed_category_item(flat)]
    assert receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
        observed_category=category,observed_flat=flat)["state"]=="matched"


@pytest.mark.parametrize(("key","value"), [
    ("productId","wrong"),("status","UNAVAILABLE"),("price",{"value":99}),
    ("categoryId","different"),("type","COMBO_V2"),("externalCode","different"),
    ("name","wrong"),("imagePath","different"),
])
def test_recovery_rejects_contradictory_category_projection(scoped,key,value):
    catalog,category,flat,fingerprint,pid=accepted_c1(scoped)
    category["items"]=[_observed_category_item(flat)]
    category["items"][0][key]=value
    with pytest.raises(receipts.CatalogReceiptConflict):
        receipts.finalize_simple_receipt(scoped,1,fingerprint,observed_catalog_id=catalog,
            observed_category=category,observed_flat=flat)
    assert receipts.read_receipt(scoped)["state"]=="awaiting_reconciliation"
