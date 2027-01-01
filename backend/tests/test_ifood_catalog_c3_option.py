from decimal import Decimal
from uuid import uuid4
from copy import deepcopy
from dataclasses import replace

import pytest
from app.adapters.orders.ifood_catalog_publish import Scope
from app.adapters.orders.ifood_catalog_option_patch import find_option, option_preview, option_readback


@pytest.fixture
def graph():
    scope = Scope(9010, uuid4(), "r1", "test", True, ("DEFAULT",))
    iid, gid, oid, pid = map(str, (uuid4(), uuid4(), uuid4(), uuid4()))
    cats = [{"id": str(uuid4()), "template":"DEFAULT", "items":[{"id":iid,"type":"DEFAULT","optionGroups":[
        {"id":gid,"options":[{"id":oid,"name":"Complemento Teste","productId":pid,"price":{"value":0},"status":"AVAILABLE"}]}
    ]}]}]
    return scope,cats,iid,gid,oid,pid


def test_option_existing_zero_and_status_roundtrip(graph):
    from uuid import UUID
    scope,cats,iid,gid,oid,pid=graph
    before=find_option(scope,cats,UUID(oid))
    assert before.values.price==Decimal("0.00")
    assert str(before.item_id)==iid and str(before.group_id)==gid
    plan=option_preview(before,"price","3.25")
    assert plan.target.price==Decimal("3.25")
    changed=deepcopy(cats)
    changed[0]["items"][0]["optionGroups"][0]["options"][0]["contextModifiers"]=[{"catalogContext":"DEFAULT","price":{"value":3.25}}]
    assert option_readback(plan,find_option(scope,changed,UUID(oid)))=="matched"
    assert option_readback(plan,before)=="diverged"
    assert option_readback(plan,None)=="unconfirmed"
    status=option_preview(before,"status","UNAVAILABLE")
    assert status.target.status=="UNAVAILABLE"


def test_unknown_or_shared_option_refused(graph):
    from uuid import UUID
    scope,cats,iid,gid,oid,pid=graph
    assert find_option(scope,cats,uuid4()) is None
    second=deepcopy(cats[0]["items"][0]);second["id"]=str(uuid4())
    cats[0]["items"].append(second)
    with pytest.raises(ValueError,match="compartilhado|ambíguo"):
        find_option(scope,cats,UUID(oid))


def test_nondefault_and_invalid_option_refused(graph):
    from uuid import UUID
    scope,cats,iid,gid,oid,pid=graph
    with pytest.raises(PermissionError):
        find_option(replace(scope,contexts=("DEFAULT","WHITELABEL")),cats,UUID(oid))
    for bad in ["NaN","1.234","-1",None]:
        with pytest.raises(ValueError):
            option_preview(find_option(scope,cats,UUID(oid)),"price",bad)
    cats[0]["items"][0]["optionGroups"][0]["options"][0]["price"]={"value":1,"originalValue":2}
    with pytest.raises(ValueError):
        find_option(scope,cats,UUID(oid))

from fastapi.testclient import TestClient
from types import SimpleNamespace
from app.main import app
from app.services import ifood_catalog_publish as service
from test_ifood_catalog_bidirectional import bidir_env


@pytest.mark.parametrize("field,goal", [("price","3.25"), ("status","UNAVAILABLE")])
def test_option_http_confirmed_scoped_readback(graph,bidir_env,monkeypatch,field,goal):
    scope,cats,iid,gid,oid,pid=graph
    mid=bidir_env["merchant_a"]
    cid=str(uuid4())
    writes=[]
    state={"diverge":False}
    def read(path,*_args,**_kwargs):
        return [{"catalogId":cid,"context":["DEFAULT"],"status":"AVAILABLE"}] if path.endswith("/catalogs") else cats
    def write(spec,operation):
        writes.append(spec)
        assert spec["path"].endswith("/options/"+field)
        assert spec["json"]["optionId"]==oid
        if not state["diverge"]:
            opt=cats[0]["items"][0]["optionGroups"][0]["options"][0]
            entry=spec["json"][field+"ByCatalog"][0]
            modifier={"catalogContext":"DEFAULT"}
            if field=="price": modifier["price"]={"value":entry["value"]}
            else: modifier["status"]=entry["status"]
            opt["contextModifiers"]=[modifier]
        return None
    api=SimpleNamespace(_get_response=read,_json=lambda obj,*_:obj,execute_catalog_write=write,
        _last_merchant_details={"id":mid,"test":"TEST"})
    from uuid import UUID
    def scoped(db,rid,module,fn,expected):
        assert module=="catalog" and expected==mid
        return fn(api,UUID(mid))
    monkeypatch.setattr(service,"read_scoped",scoped)
    monkeypatch.setattr(service,"write_scoped",scoped)
    client=TestClient(app);headers=bidir_env["headers_a"]
    route="/api/integracoes/canais/ifood/catalogo/publicacao/"
    req={"merchant_id":mid,"action":"update_option_"+field,
        "payload":{"external_option_id":oid,"external_item_id":iid,"context":"DEFAULT",field:goal}}
    wrong=deepcopy(req);wrong["payload"]["external_option_id"]=str(uuid4())
    assert client.post(route+"previa",headers=headers,json=wrong).status_code==404
    wrong_parent=deepcopy(req);wrong_parent["payload"]["external_item_id"]=str(uuid4())
    assert client.post(route+"previa",headers=headers,json=wrong_parent).status_code==409
    api._last_merchant_details["test"]=False
    assert client.post(route+"previa",headers=headers,json=req).status_code==403
    api._last_merchant_details["test"]="TEST"
    prev=client.post(route+"previa",headers=headers,json=req)
    assert prev.status_code==200,prev.text
    assert prev.json()["summary"]["before"]=={"price":0,"status":"AVAILABLE"}
    apply={**req,"preview_id":prev.json()["preview_id"],"confirm_explicit":True}
    assert client.post(route+"aplicar",headers=headers,json={**apply,"confirm_explicit":False}).status_code==403
    opt=cats[0]["items"][0]["optionGroups"][0]["options"][0]
    opt["price"]={"value":1}
    assert client.post(route+"aplicar",headers=headers,json=apply).status_code==409
    opt["price"]={"value":0}
    assert not writes
    state["diverge"]=True
    out=client.post(route+"aplicar",headers=headers,json=apply)
    assert out.status_code==502
    assert len(writes)==1
    state["diverge"]=False
    # Synthetic fixture deliberately reset after divergent result. No live replay.
    out=client.post(route+"aplicar",headers=headers,json=apply)
    assert out.status_code==200 and out.json()["readback_status"]=="matched",out.text
    assert len(writes)==2
    noop=client.post(route+"previa",headers=headers,json=req)
    assert noop.json()["noop"] is True
    result=client.post(route+"aplicar",headers=headers,json={**req,"preview_id":noop.json()["preview_id"],"confirm_explicit":True})
    assert result.status_code==200 and result.json()["noop"] is True
    assert len(writes)==2
