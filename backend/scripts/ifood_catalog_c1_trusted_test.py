"""C1 trusted TEST-only command seam. Synthetic transport only until official review.

Synthetic command seam and common guarded plan implementation. Official entry
point lives in a separate explicit TEST CLI; public HTTP draft gate intact.
"""
import json
import os
from uuid import UUID
from app.services.ifood_catalog_receipt import digest

import httpx

from app.config import is_homologation_environment
from app.database import SessionLocal, engine
from app.models import Restaurante, Usuario
from app.services.ifood_catalog_c1_executor import (
    C1Plan, TransportResponse, c1_revision, execute_existing_category_c1,
)
from app.services.ifood_catalog_linking import _require_authorized_catalog_binding
from app.services.ifood_catalog_publish import (
    _fetch_remote_catalog_state, _prepare_action_plan, _require_remote_test_marker,
)
from app.services.ifood_catalog_receipt import ReceiptScope, preview_receipt_info, require_clear_catalog_history
from app.services.ifood_readiness import _COMMERCIAL_APP, _TEST_APP
from app.services.ifood_pilot import _require_only_binding, IfoodPilotConfig
from app.catalog_addons import effective_modifier_rules_and_groups_for_validation
from app.models import Produto
from scripts.ifood_c1_consent import consume_consent


MERCHANT = UUID("27ce3e14-4ad9-410c-a258-23a939a17f37")
SYNTHETIC_SECRET = "c1-local-mock-only"
CONFIRM_PHRASE = "CONFIRMO C1 TEST 4374668"


OFFICIAL_TENANT = 808002
OFFICIAL_DATABASE = "koma_ifood_c1_official_test"
OFFICIAL_PORT = 55497

def require_local_scope(rid, merchant, *, official=False):
    if (type(rid) is not int or rid <= 0 or rid in {1, 6, 8, 808001} or merchant != MERCHANT
            or not is_homologation_environment() or engine.dialect.name != "postgresql"
            or engine.url.host not in {"127.0.0.1","localhost"} or "test" not in (engine.url.database or "").lower()
            or os.getenv("KOMA_IFOOD_PILOT_ENABLED") != "0" or os.getenv("KOMA_IFOOD_PILOT_PRESENCE") != "0"
            or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(rid)
            or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != str(merchant)
            or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "test"
            or os.getenv("KOMA_IFOOD_CLIENT_ID") != str(_TEST_APP)
            or os.getenv("KOMA_IFOOD_APPROVED_CLIENT_ID") != str(_COMMERCIAL_APP)
            or (official and (rid != OFFICIAL_TENANT or engine.url.database != OFFICIAL_DATABASE
                or engine.url.host!="127.0.0.1" or engine.url.port != OFFICIAL_PORT or bool(engine.url.query)
                or any(os.getenv(k) for k in ("PGHOSTADDR","PGSERVICE","PGSERVICEFILE","PGOPTIONS"))
                or os.getenv("STRICT_RLS_ROLE_CHECK","true").lower() != "true"))):
        raise PermissionError("Bancada TEST isolada exigida.")
    if official and os.getenv("KOMA_IFOOD_C1_OFFICIAL_TEST") != "1":
        raise PermissionError("Modo TEST oficial não autorizado.")

def _require_local_test(api, rid, merchant, *, official=False):
    require_local_scope(rid,merchant,official=official)
    if api._credentials.client_id != str(_TEST_APP) or api._client._mounts or api._client.follow_redirects:
        raise PermissionError("Transporte TEST isolado exigido.")
    if not official:
        if api._credentials.client_secret != SYNTHETIC_SECRET or type(api._client._transport) is not httpx.MockTransport:
            raise PermissionError("Somente transporte sintético; escrita oficial não habilitada.")
    elif (os.getenv("KOMA_IFOOD_C1_OFFICIAL_TEST") != "1"
          or not os.getenv("KOMA_IFOOD_CLIENT_SECRET")
          or api._credentials.client_secret != os.getenv("KOMA_IFOOD_CLIENT_SECRET")
          or type(api._client._transport) not in {httpx.HTTPTransport,httpx.MockTransport}):
        raise PermissionError("Modo TEST oficial não autorizado.")


def run_command(api, **kwargs):
    """Dry-run by default; release this invocation's request guard on exit."""
    installed=[]
    try:
        return _run_command(api,installed=installed,**kwargs)
    finally:
        for hook in installed:
            api._client.event_hooks["request"].remove(hook)


def _run_command(api, *, restaurant_id, merchant_id, payload, generation=None, confirmation=None,
                official=False, allow_write=False, phrase=None, operator_id=None, run_id=None, installed):
    rid, mid = restaurant_id, merchant_id
    _require_local_test(api,rid,mid,official=official)

    if official:
        if not operator_id or (confirmation is not None and (
            not run_id or allow_write is not True or phrase!=CONFIRM_PHRASE or os.getenv("KOMA_IFOOD_C1_OFFICIAL_WRITE")!="1")):
            raise PermissionError("Confirmação oficial explícita, operador e consentimento exigidos.")
        if confirmation is None and allow_write:
            raise PermissionError("Faça a prévia antes de autorizar escrita.")

    def get_binding(db):
        restaurant=db.get(Restaurante,rid)
        if not restaurant or restaurant.account_type != "test":
            raise PermissionError("Tenant sintético TEST exigido.")
        if official:
            operator=db.query(Usuario).filter_by(restaurante_id=rid,id=operator_id,status="ativo",role="admin").one_or_none()
            if not operator:
                raise PermissionError("Operador administrador ativo do tenant TEST exigido.")
        only=_require_only_binding(db,IfoodPilotConfig(rid,mid,environment="test"))
        binding=_require_authorized_catalog_binding(db,restaurant_id=rid,merchant_id=str(mid))
        if only.id != binding.id:
            raise PermissionError("Vínculo TEST não único.")
        if (binding.environment!="test" or binding.auto_accept is not False
                or not all(binding.authorized_modules.get(k) is True for k in ("events","order","merchant","catalog"))):
            raise PermissionError("Vínculo TEST exato e autorização integral exigidos.")
        return binding

    def scope_and_generation():
        with SessionLocal(restaurante_id=rid) as db:
            binding=get_binding(db)
            current = ReceiptScope(rid,str(mid),binding.id,f"{binding.id}:{binding.updated_at.isoformat()}")
            require_clear_catalog_history(db, current)
            return current,preview_receipt_info(binding)

    scope, receipt_info=scope_and_generation()
    root=f"/catalog/v2.0/merchants/{mid}"
    pending_wire=None
    exact_item_id=None
    if official:
        # Restrict every outbound request including OAuth; no redirect or proxy.
        def exact_wire(request):
            if scope_and_generation()[0]!=scope:
                raise PermissionError("Vínculo TEST mudou antes da requisição.")
            if request.url.scheme!="https" or request.url.host!="merchant-api.ifood.com.br":
                raise PermissionError("Host fora do TEST autorizado.")
            m,p=request.method,request.url.path
            if m=="POST" and p=="/authentication/v1.0/oauth/token":
                return
            if m=="GET":
                if p in {f"/merchant/v1.0/merchants/{mid}",root+"/catalogs"}:
                    return
                if p.startswith(root+"/catalogs/") and p.endswith("/categories"):
                    UUID(p[len(root+"/catalogs/"):-len("/categories")])
                    return
                if exact_item_id and p==f"{root}/items/{exact_item_id}/flat":
                    return
            if pending_wire is not None and (m,p)==(pending_wire["method"],pending_wire["path"]):
                if digest(json.loads(request.content))==digest(pending_wire["json"]):
                    return
            raise PermissionError("Requisição fora do plano TEST.")
        api._client.event_hooks["request"].append(exact_wire)
        installed.append(exact_wire)

    def read_state():
        _require_local_test(api,rid,mid,official=official)
        if scope_and_generation()[0]!=scope:
            raise PermissionError("Vínculo de teste mudou.")
        api.get_merchant(mid)
        _require_remote_test_marker(api,mid)
        return _fetch_remote_catalog_state(api,mid,strict=True)

    def load_plan():
        cid,contexts,categories,items=read_state()
        with SessionLocal(restaurante_id=rid) as db:
            binding=get_binding(db)
            if f"{binding.id}:{binding.updated_at.isoformat()}"!=scope.binding_revision:
                raise PermissionError("Vínculo de teste mudou.")
            prepared=_prepare_action_plan(db,rid=rid,binding=binding,cid=cid,contexts=contexts,
                categories=categories,items_by_id=items,action="create_simple_item",payload=payload)
        if prepared["conflicts"]:
            raise ValueError("Prévia C1 com conflitos.")
        summary=prepared["summary"]
        return C1Plan(cid,prepared["category_id"],prepared["item_id"],prepared["product_id"],prepared["local_product_id"],
            summary["name"],prepared["description"],str(summary["ifood_price"]),payload["image_data"],
            summary["category_name"],str(summary["local_price"]))

    plan=load_plan()
    exact_item_id=plan.item_id
    if official and plan.category_id is None:
        raise ValueError("Categoria TEST existente e confirmada exigida; não criar categoria neste diagnóstico.")
    plan_revision=c1_revision(scope,receipt_info["generation"],plan)
    revision=(digest({"plan":plan_revision,"operator_id":operator_id,"mode":"official-c1-test"})
              if official else plan_revision)
    if confirmation is None:
        return {"estado":"dry_run","generation":receipt_info["generation"],"revision":revision,
            "receipt_state":receipt_info["state"],"create_category":plan.category_id is None,
            "catalog_id":str(plan.catalog_id),"name":plan.name,"price":plan.price,
            "official_write_enabled":False}
    if type(generation) is not int or generation!=receipt_info["generation"] or confirmation!=revision:
        raise ValueError("Confirmação de revisão/generation inválida.")

    if official:
        consume_consent(run_id,revision=revision,operator_id=operator_id,scope=scope,generation=generation,database=engine.url.database)

    allowed={("POST",f"{root}/catalogs/{plan.catalog_id}/categories"),
             ("POST",f"{root}/image/upload"),("PUT",f"{root}/items")}

    def dispatch(spec):
        nonlocal pending_wire
        # Exact reserved wire, no retry on denied/ambiguous writes.
        _require_local_test(api,rid,mid,official=official)
        if scope_and_generation()[0]!=scope or (spec["method"],spec["path"]) not in allowed:
            raise PermissionError("Envio fora do plano TEST autorizado.")
        if official and (spec["method"],spec["path"]) not in {("POST",root+"/image/upload"),("PUT",root+"/items")}:
            raise PermissionError("Esta autorização limita-se a upload e PUT C1.")
        with SessionLocal(restaurante_id=rid) as db:
            prod=db.query(Produto).filter_by(restaurante_id=rid,id=plan.local_product_id,ativo=True).one_or_none()
            if not prod or effective_modifier_rules_and_groups_for_validation(db,rid,[prod])[0].get(str(prod.id)):
                raise PermissionError("Produto local deixou de ser simples.")
        pending_wire=spec
        try:
            response=api.execute_catalog_write_response(spec,"catalog_c1_receipt")
        finally:
            pending_wire=None
        try:
            body=response.json() if response.content else {}
        except ValueError:
            body={}
        if not isinstance(body,dict):
            body={}
        return TransportResponse(response.status_code,body)

    def readback():
        cid,contexts,categories,_=read_state()
        if cid!=plan.catalog_id or contexts!=("DEFAULT",):
            raise ValueError("Catálogo padrão mudou.")
        category=[c for c in categories if c.get("name")==plan.category_name]
        if len(category)!=1:
            raise ValueError("Categoria não única na releitura.")
        flat=api._json(api._get_response(f"{root}/items/{plan.item_id}/flat","catalog_c1_flat"),"catalog_c1_flat")
        if scope_and_generation()[0]!=scope:
            raise PermissionError("Vínculo de teste mudou.")
        return str(cid),category[0],flat

    return execute_existing_category_c1(scope,generation,plan_revision,load_plan=load_plan,
        dispatch=dispatch,readback=readback,confirm_explicit=True,operator_id=operator_id)


if __name__=="__main__":
    print(json.dumps({"estado":"bloqueado","motivo":"Somente bancada sintética injetada; escrita oficial não habilitada."}))
    raise SystemExit(1)
