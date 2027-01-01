from uuid import uuid4
from copy import deepcopy
from decimal import Decimal

import pytest
from app.adapters.orders.ifood_catalog_publish import Scope
from app.adapters.orders.ifood_catalog_c2 import GroupDraft, ChoiceDraft, build_grouped_item, verify_grouped_flat


def make():
    scope=Scope(9010,uuid4(),"r1","test",True,("DEFAULT",))
    options=tuple(ChoiceDraft(str(i),uuid4(),uuid4(),f"Opção {i}",Decimal(str(i)),status)
                  for i,status in [(0,"AVAILABLE"),(2,"UNAVAILABLE")])
    group=GroupDraft(uuid4(),"Grupo Teste",0,2,options)
    photos={str(i):f"{scope.merchant_id}/{i}.png" for i in (0,2)}
    req=build_grouped_item(scope,uuid4(),uuid4(),uuid4(),"Produto Teste","","9.90","product-1",
        f"{scope.merchant_id}/main.png",group,photos)
    return scope,group,req


def test_group_graph_and_photos():
    scope,group,req=make(); body=req["json"]
    assert len(body["products"])==3
    assert len(body["options"])==2
    assert body["products"][0]["optionGroups"][0]["id"]==str(group.group_id)
    assert body["optionGroups"][0]["optionIds"]==[str(o.option_id) for o in group.options]
    assert [x["productId"] for x in body["options"]]==[str(o.product_id) for o in group.options]
    assert body["products"][1]["imagePath"].endswith("/0.png")
    assert body["products"][2]["imagePath"].endswith("/2.png")
    assert body["options"][0]["price"]=={"value":0.0}
    assert body["options"][1]["status"]=="UNAVAILABLE"
    flat=deepcopy(body);flat["item"]["productId"]=flat["products"][0]["id"]
    assert verify_grouped_flat(req,flat)
    flat["products"][2]["imagePath"]=None
    assert not verify_grouped_flat(req,flat)


def test_graph_rejects_missing_photo_and_shared_ids():
    scope,group,req=make();from dataclasses import replace
    duplicated=replace(group, options=(group.options[0],group.options[0]))
    for bad,photos in ((group,{}),(duplicated,{"0":f"{scope.merchant_id}/0.png"})):
        with pytest.raises(ValueError):
            build_grouped_item(scope,uuid4(),uuid4(),uuid4(),"Produto","","9.90","p",f"{scope.merchant_id}/main.png",bad,photos)

from fastapi.testclient import TestClient
from types import SimpleNamespace
from app.main import app
from app.database import SessionLocal
from app.models import Produto, ProdutoGrupoModificador, GrupoModificador, OpcaoModificador, MarketplaceCatalogLink
from app.services import ifood_catalog_publish as service
from test_ifood_catalog_bidirectional import bidir_env
from test_ifood_catalog_c1 import photo, run_fake_candidate
from app.adapters.orders.ifood_api import IfoodAPIError
from app.services.ifood_catalog_remote import StalePreview


@pytest.mark.parametrize("missing_photo", [False,True])
def test_c2_grouped_http_preview_and_complete_graph(bidir_env,monkeypatch,missing_photo):
    rid,mid,pid=bidir_env["rid_a"],bidir_env["merchant_a"],bidir_env["prod_a"]
    with SessionLocal(restaurante_id=rid) as db:
        link=db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid,produto_id=pid).one()
        grp=db.query(GrupoModificador).filter_by(restaurante_id=rid,id=link.grupo_id).one()
        grp.max_selecoes=2;link.max_selecoes=2;link.modo_selecao="tipos"
        first=db.query(OpcaoModificador).filter_by(restaurante_id=rid,grupo_id=grp.id).one()
        second_id=str(uuid4());db.add(OpcaoModificador(id=second_id,restaurante_id=rid,grupo_id=grp.id,
            nome="Complemento dois",preco_adicional=0,ativo=False,arquivada=False))
        option_ids=[first.id,second_id];db.commit()
    cid,category=str(uuid4()),str(uuid4());cats=[{"id":category,"name":"Teste Homologação","template":"DEFAULT","status":"AVAILABLE","items":[]}]
    writes=[]; state={}
    def read(path,*_args,**_kwargs):
        if path.endswith("/catalogs"):return [{"catalogId":cid,"context":["DEFAULT"],"status":"AVAILABLE"}]
        if path.endswith("/categories"):return cats
        assert path.endswith("/flat");return state["flat"]
    def write(spec,op):
        writes.append(spec)
        if spec["path"].endswith("/image/upload"):
            return {"imagePath":f"{mid}/{len(writes)}.png"}
        assert spec["path"].endswith("/items")
        flat=deepcopy(spec["json"]);flat["item"]["productId"]=flat["products"][0]["id"]
        if missing_photo:flat["products"][2]["imagePath"]=None
        cats[0]["items"].append({**flat["item"],"name":flat["products"][0]["name"]})
        state["flat"]=flat
        return {}
    api=SimpleNamespace(_get_response=read,_json=lambda a,*_:a,execute_catalog_write=write,
        _last_merchant_details={"id":mid,"test":"TEST"})
    from uuid import UUID
    def scoped(db,rid,module,fn,expected):return fn(api,UUID(expected))
    monkeypatch.setattr(service,"read_scoped",scoped);monkeypatch.setattr(service,"write_scoped",scoped)
    req={"merchant_id":mid,"action":"create_grouped_item","payload":{"local_product_id":pid,
        "category_name":"Teste Homologação","price":"9.90","image_data":photo(),
        "option_photos":{oid:photo() for oid in option_ids}}}
    client=TestClient(app);headers=bidir_env["headers_a"];route="/api/integracoes/canais/ifood/catalogo/publicacao/"
    # Local UI metadata includes exactly the product's choices, even the paused one.
    meta=client.get("/api/integracoes/canais/ifood/catalogo/pendencias",headers=headers,params={"merchant_id":mid})
    assert meta.status_code==200,meta.text
    item_meta=next(p for p in meta.json()["local_products"] if p["id"]==pid)
    assert len(item_meta["grouped_options"])==1
    assert {o["ativo"] for o in item_meta["grouped_options"][0]["options"]}=={True,False}
    # Sharing the group prevents any preview and remote writes; remove only this local fixture link.
    with SessionLocal(restaurante_id=rid) as db:
        original=db.query(Produto).filter_by(restaurante_id=rid,id=pid).one()
        shared_id=str(uuid4())
        db.add(Produto(id=shared_id,restaurante_id=rid,categoria_id=original.categoria_id,nome="Outro QA",preco=1,ativo=True))
        db.flush()
        group_id=db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid,produto_id=pid).one().grupo_id
        db.add(ProdutoGrupoModificador(restaurante_id=rid,produto_id=shared_id,grupo_id=group_id));db.commit()
    assert client.post(route+"previa",headers=headers,json=req).status_code==409
    assert not writes
    with SessionLocal(restaurante_id=rid) as db:
        db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid,produto_id=shared_id).delete();db.commit()
    no_photo=deepcopy(req);no_photo["payload"]["option_photos"].pop(option_ids[0])
    assert client.post(route+"previa",headers=headers,json=no_photo).status_code==400
    prev=client.post(route+"previa",headers=headers,json=req)
    assert prev.status_code==200,prev.text
    assert len(prev.json()["summary"]["group"]["options"])==2 and not writes
    apply={**req,"preview_id":prev.json()["preview_id"],"confirm_explicit":True}
    assert client.post(route+"aplicar",headers=headers,json={**apply,"confirm_explicit":False}).status_code==403
    changed=deepcopy(apply);changed["payload"]["price"]="10.90"
    with pytest.raises(StalePreview):
        run_fake_candidate(rid,changed,scoped)
    assert not writes
    if missing_photo:
        with pytest.raises(IfoodAPIError,match="unconfirmed"):
            run_fake_candidate(rid,apply,scoped)
    else:
        result=run_fake_candidate(rid,apply,scoped)
        assert result["readback_status"]=="matched"
    assert len(writes)==4
    assert all(w["path"].endswith("/image/upload") for w in writes[:3])
    assert writes[-1]["path"].endswith("/items")
    with SessionLocal(restaurante_id=rid) as db:
        rows=db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid,merchant_id=mid).all()
        assert len(rows)==(0 if missing_photo else 3)
    for _ in range(2):
        assert client.post(route+"aplicar",headers=headers,json=apply).status_code==403
    assert len(writes)==4
