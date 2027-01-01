"""PG17 local, real IfoodAPI serialization via httpx.MockTransport, no provider."""
import json
from copy import deepcopy
from uuid import uuid4
import httpx
import pytest

from app.database import SessionLocal, engine, validate_postgres_runtime_role
from app.models import Categoria, Produto, Restaurante, MarketplaceMerchantBinding, MarketplaceCatalogLink, Usuario
from app.adapters.orders.ifood_api import IfoodAPI, IfoodApplicationCredentials
from app.services.ifood_readiness import _TEST_APP,_COMMERCIAL_APP
from app.services.ifood_catalog_receipt import ReceiptScope,read_receipt,CatalogReceiptConflict
from scripts.ifood_catalog_c1_trusted_test import run_command,MERCHANT,SYNTHETIC_SECRET
from test_ifood_catalog_c1 import photo


@pytest.fixture
def bench(monkeypatch):
    if engine.dialect.name!="postgresql":
        pytest.skip("Requires isolated PG17 runtime.")
    validate_postgres_runtime_role()
    rid=1000000+int(uuid4().hex[:6],16)
    cid,pid,bid=[str(uuid4()) for _ in range(3)]
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid,nome="QA C1",slug="qa-c1-"+uuid4().hex,plano="premium",account_type="test"))
        db.flush()
        db.add(Categoria(id=cid,restaurante_id=rid,nome="QA"));db.flush()
        user=Usuario(id=str(uuid4()),restaurante_id=rid,nome="QA",email=f"qa-{rid}@koma.local",status="ativo",role="admin",cargo="admin")
        db.add(user)
        db.add(Produto(id=pid,restaurante_id=rid,categoria_id=cid,nome="Produto QA",descricao="Teste",preco=4,ativo=True))
        b=MarketplaceMerchantBinding(id=bid,restaurante_id=rid,provider="ifood",merchant_id=str(MERCHANT),
            environment="test",active=True,auto_accept=False,authorization_status="authorized",
            authorized_modules={x:True for x in ("events","order","merchant","catalog")})
        db.add(b);db.commit();db.refresh(b)
        scope=ReceiptScope(rid,str(MERCHANT),bid,f"{bid}:{b.updated_at.isoformat()}")
    for k,v in {"KOMA_IFOOD_PILOT_ENABLED":"0","KOMA_IFOOD_PILOT_PRESENCE":"0",
                "KOMA_IFOOD_PILOT_RESTAURANT_ID":str(rid),"KOMA_IFOOD_PILOT_MERCHANT_ID":str(MERCHANT),
                "KOMA_IFOOD_PILOT_ENVIRONMENT":"test","KOMA_IFOOD_CLIENT_ID":str(_TEST_APP),
                "KOMA_IFOOD_APPROVED_CLIENT_ID":str(_COMMERCIAL_APP)}.items():
        monkeypatch.setenv(k,v)
    # Isolate mock-only fixture scope without changing official production constants.
    monkeypatch.setattr("scripts.ifood_catalog_c1_trusted_test.OFFICIAL_TENANT",rid)
    monkeypatch.setattr("scripts.ifood_catalog_c1_trusted_test.OFFICIAL_DATABASE",engine.url.database)
    monkeypatch.setattr("scripts.ifood_catalog_c1_trusted_test.OFFICIAL_PORT",engine.url.port)
    yield scope,{"local_product_id":pid,"category_name":"QA C1","price":"9.90","image_data":photo()}
    # Global unique active merchant is intentional. Release only this synthetic
    # fixture between cases; each receipt remains intact for forensic inspection.
    with SessionLocal(restaurante_id=rid) as db:
        b=db.get(MarketplaceMerchantBinding,bid)
        b.active=False;db.commit()


def fake_api(scope, category_exists, put_status=201, bad_category=False):
    cid,cat=str(uuid4()),str(uuid4())
    category={"id":cat,"name":"QA C1","template":"DEFAULT","status":"AVAILABLE","items":[]}
    categories=[category] if category_exists else []
    flat={}
    calls=[]
    root=f"/catalog/v2.0/merchants/{MERCHANT}"
    def handler(request):
        m,p=request.method,request.url.path
        if p=="/authentication/v1.0/oauth/token":
            return httpx.Response(200,json={"accessToken":"synthetic","type":"bearer","expiresIn":3600})
        if p==f"/merchant/v1.0/merchants/{MERCHANT}":
            return httpx.Response(200,json={"id":str(MERCHANT),"test":True})
        if p==root+"/catalogs":
            return httpx.Response(200,json=[{"catalogId":cid,"context":["DEFAULT"],"status":"AVAILABLE"}])
        if p==f"{root}/catalogs/{cid}/categories" and m=="GET":
            return httpx.Response(200,json=categories)
        if m in ("PUT","POST"):
            state=read_receipt(scope)
            step=next(s["name"] for s in state["steps"] if s["state"]=="sending")
            calls.append(step)
            assert state["state"]=="sending"
            body=json.loads(request.content)
            if step=="create_category":
                assert p==f"{root}/catalogs/{cid}/categories"
                categories.append(deepcopy(category))
                return httpx.Response(201,json={"id":str(uuid4()) if bad_category else cat})
            if step=="upload_main":
                assert p==root+"/image/upload"
                return httpx.Response(201,json={"imagePath":f"{MERCHANT}/qa.png"})
            if step=="put_item":
                assert p==root+"/items"
                if put_status==201:
                    flat.update(body);flat["item"]["productId"]=flat["products"][0]["id"]
                    categories[0]["items"].append(deepcopy(flat["item"]))
                return httpx.Response(put_status,json={})
        if p.endswith("/flat"):
            return httpx.Response(200,json=flat)
        raise AssertionError("unexpected request")
    api=IfoodAPI(httpx.Client(transport=httpx.MockTransport(handler),trust_env=False),
        IfoodApplicationCredentials(str(_TEST_APP),SYNTHETIC_SECRET))
    return api,calls


def invoke(api,scope,payload,**kw):
    return run_command(api,restaurant_id=scope.restaurant_id,merchant_id=MERCHANT,payload=payload,**kw)


@pytest.mark.parametrize("category_exists",[True,False])
def test_preview_confirm_receipt_readback(bench,category_exists):
    scope,payload=bench
    api,calls=fake_api(scope,category_exists)
    preview=invoke(api,scope,payload)
    assert preview["estado"]=="dry_run" and preview["create_category"] is not category_exists and not calls
    with pytest.raises(ValueError):
        invoke(api,scope,payload,generation=preview["generation"],confirmation="x"*64)
    assert not calls
    result=invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert result["state"]=="matched"
    assert calls==(["upload_main","put_item"] if category_exists else ["create_category","upload_main","put_item"])
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        assert db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scope.restaurant_id).count()==1
    with pytest.raises(Exception):
        invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert len(calls)==(2 if category_exists else 3)


def test_rejected_put_no_replay(bench):
    scope,payload=bench
    api,calls=fake_api(scope,True,put_status=400)
    preview=invoke(api,scope,payload)
    with pytest.raises(CatalogReceiptConflict):
        invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert calls==["upload_main","put_item"]
    receipt=read_receipt(scope)
    assert receipt["state"]=="rejected"
    with pytest.raises(Exception):
        invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert calls==["upload_main","put_item"]


def test_category_id_mismatch_stops_before_upload(bench):
    scope,payload=bench
    api,calls=fake_api(scope,False,bad_category=True)
    preview=invoke(api,scope,payload)
    with pytest.raises(CatalogReceiptConflict):
        invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert calls==["create_category"]
    assert read_receipt(scope)["state"]=="between_steps"


def test_other_merchant_and_real_transport_denied_before_http(bench):
    scope,payload=bench
    api,calls=fake_api(scope,True)
    with pytest.raises(PermissionError):
        run_command(api,restaurant_id=scope.restaurant_id,merchant_id=uuid4(),payload=payload)
    assert not calls
    real=IfoodAPI(httpx.Client(trust_env=False),IfoodApplicationCredentials(str(_TEST_APP),SYNTHETIC_SECRET))
    with pytest.raises(PermissionError):
        invoke(real,scope,payload)


def official_operator(bench):
    scope,_=bench
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        return db.query(Usuario).filter_by(restaurante_id=scope.restaurant_id,role="admin").one().id


def test_official_mode_has_explicit_preflight_before_any_http(bench,monkeypatch):
    scope,payload=bench
    api,calls=fake_api(scope,True)
    operator=official_operator(bench)
    def fail_request(*args,**kwargs):
        pytest.fail("Unauthorized transport invoked")
    api._client.event_hooks["request"].append(fail_request)
    with pytest.raises(PermissionError):
        invoke(api,scope,payload,official=True,operator_id=operator)
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET",SYNTHETIC_SECRET)
    with pytest.raises(PermissionError):
        invoke(api,scope,payload,official=True,operator_id="wrong")
    with pytest.raises(PermissionError):
        invoke(api,scope,payload,official=True,operator_id=operator,confirmation="a"*64,generation=0)
    assert not calls


def test_official_dryrun_confirmed_existing_category_mock(bench,monkeypatch,tmp_path):
    from scripts.ifood_catalog_c1_trusted_test import CONFIRM_PHRASE
    scope,payload=bench
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET",SYNTHETIC_SECRET)
    operator=official_operator(bench)
    api,calls=fake_api(scope,True)
    preview=invoke(api,scope,payload,official=True,operator_id=operator)
    assert preview["estado"]=="dry_run" and not calls
    with pytest.raises(PermissionError):
        invoke(api,scope,payload,official=True,operator_id=operator,allow_write=True,
            confirmation=preview["revision"],generation=0,phrase=CONFIRM_PHRASE)
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_WRITE","1")
    with pytest.raises(PermissionError):
        invoke(api,scope,payload,official=True,operator_id=operator,allow_write=True,
            confirmation=preview["revision"],generation=0,phrase="wrong")
    assert not calls
    from datetime import datetime,timezone,timedelta
    monkeypatch.setattr("scripts.ifood_c1_consent.CONSENT_DIR",tmp_path)
    tmp_path.chmod(0o700)
    run_id=str(uuid4())
    token=tmp_path/(run_id+".json")
    token.write_text(json.dumps({"run_id":run_id,"revision":preview["revision"],"operator_id":operator,
        "restaurant_id":scope.restaurant_id,"merchant_id":scope.merchant_id,"binding_id":scope.binding_id,
        "binding_revision":scope.binding_revision,"generation":0,"database":engine.url.database,
        "expires_at":(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat()}))
    token.chmod(0o600)
    result=invoke(api,scope,payload,official=True,operator_id=operator,allow_write=True,
        confirmation=preview["revision"],generation=0,phrase=CONFIRM_PHRASE,run_id=run_id)
    assert (tmp_path/(run_id+".consumed")).is_file()
    assert result["state"]=="matched" and calls==["upload_main","put_item"]


def test_official_category_missing_never_creates(bench,monkeypatch):
    scope,payload=bench
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET",SYNTHETIC_SECRET)
    operator=official_operator(bench)
    api,calls=fake_api(scope,False)
    with pytest.raises(ValueError,match="Categoria TEST existente"):
        invoke(api,scope,payload,official=True,operator_id=operator)
    assert not calls


def test_official_revision_bound_to_operator(bench,monkeypatch):
    from scripts.ifood_catalog_c1_trusted_test import CONFIRM_PHRASE
    scope,payload=bench
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_WRITE","1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET",SYNTHETIC_SECRET)
    operator=official_operator(bench)
    another=str(uuid4())
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        db.add(Usuario(id=another,restaurante_id=scope.restaurant_id,nome="QA2",email=f"qa2-{scope.restaurant_id}@koma.local",
                      status="ativo",role="admin",cargo="admin"));db.commit()
    api,calls=fake_api(scope,True)
    preview=invoke(api,scope,payload,official=True,operator_id=operator)
    with pytest.raises(ValueError,match="revisão"):
        invoke(api,scope,payload,official=True,operator_id=another,allow_write=True,
               phrase=CONFIRM_PHRASE,generation=0,confirmation=preview["revision"],run_id=str(uuid4()))
    assert not calls


def test_official_guard_rejects_wrong_get_before_mock_transport(bench,monkeypatch):
    scope,payload=bench
    monkeypatch.setenv("KOMA_IFOOD_C1_OFFICIAL_TEST","1")
    monkeypatch.setenv("KOMA_IFOOD_CLIENT_SECRET",SYNTHETIC_SECRET)
    operator=official_operator(bench)
    api,calls=fake_api(scope,True)
    monkeypatch.setattr(api,"get_merchant",lambda mid:api._get_response("/events/v1.0/events:polling","denied"))
    with pytest.raises(PermissionError,match="fora do plano"):
        invoke(api,scope,payload,official=True,operator_id=operator)
    assert not calls

@pytest.mark.parametrize("kind",["category","family"])
def test_c1_rejects_effective_inherited_groups(bench,kind):
    from app.catalog_addons import CategoriaGrupoModificador
    from app.models import GrupoModificador,ProdutoFamilia,ProdutoFamiliaGrupoModificador
    from app.services.ifood_catalog_publish import CatalogPublishConflict
    scope,payload=bench
    rid=scope.restaurant_id
    with SessionLocal(restaurante_id=rid) as db:
        product=db.query(Produto).filter_by(restaurante_id=rid,id=payload["local_product_id"]).one()
        group=GrupoModificador(id=str(uuid4()),restaurante_id=rid,nome="Herança",tipo="opcional")
        db.add(group);db.flush()
        if kind=="category":
            db.add(CategoriaGrupoModificador(restaurante_id=rid,categoria_id=product.categoria_id,grupo_id=group.id))
        else:
            family=ProdutoFamilia(id=str(uuid4()),restaurante_id=rid,nome="Família",eixo="tamanho",categoria_id=product.categoria_id)
            db.add(family);db.flush()
            product.familia_id=family.id; product.variacao_rotulo="QA"
            db.add(ProdutoFamiliaGrupoModificador(restaurante_id=rid,familia_id=family.id,grupo_id=group.id))
        db.commit()
    api,calls=fake_api(scope,True)
    with pytest.raises(CatalogPublishConflict,match="complementos"):
        invoke(api,scope,payload)
    assert not calls


def test_c1_ambiguous_binding_before_request(bench):
    from app.services.ifood_pilot import IfoodPilotBlocked
    scope,payload=bench
    rid=scope.restaurant_id
    with SessionLocal(restaurante_id=rid) as db:
        db.add(MarketplaceMerchantBinding(id=str(uuid4()),restaurante_id=rid,provider="ifood",merchant_id=str(uuid4()),
            environment="test",active=True,auto_accept=False,authorization_status="authorized",
            authorized_modules={x:True for x in ("events","order","merchant","catalog")}))
        db.commit()
    api,calls=fake_api(scope,True)
    api._client.event_hooks["request"].append(lambda _:pytest.fail("OAuth not allowed"))
    with pytest.raises(IfoodPilotBlocked,match="exact_active_binding_required"):
        invoke(api,scope,payload)
    assert not calls


def test_reconnect_rejected_history_blocks_before_any_http(bench):
    from test_ifood_catalog_receipt_guards import reconnect
    scope,payload=bench
    api,calls=fake_api(scope,True,put_status=400)
    preview=invoke(api,scope,payload)
    with pytest.raises(CatalogReceiptConflict):
        invoke(api,scope,payload,generation=preview["generation"],confirmation=preview["revision"])
    assert calls==["upload_main","put_item"] and read_receipt(scope)["state"]=="rejected"
    newer=reconnect(scope)
    def forbidden_http(_):
        raise AssertionError("Any HTTP, even OAuth, is prohibited on rejected historical C1")
    no_network=IfoodAPI(httpx.Client(transport=httpx.MockTransport(forbidden_http),trust_env=False),
        IfoodApplicationCredentials(str(_TEST_APP),SYNTHETIC_SECRET))
    try:
        with pytest.raises(CatalogReceiptConflict,match="anterior"):
            invoke(no_network,newer,payload)
        assert read_receipt(newer) is None
    finally:
        with SessionLocal(restaurante_id=scope.restaurant_id) as db:
            db.get(MarketplaceMerchantBinding,newer.binding_id).active=False
            db.commit()
