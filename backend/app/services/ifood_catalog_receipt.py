"""Durable, tenant-bound Catalog write claim foundation.

No provider calls, no write gate activation, no raw payload, token or image persisted.
Each method owns/commits its transaction. A caller MUST NOT dispatch until
reserve_step has returned; a worker crash leaves 'sending', never reclaimable.
"""
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, timezone
from hashlib import sha256
from hmac import compare_digest
import json
import re
from secrets import token_urlsafe
from uuid import UUID

from ..database import SessionLocal
from ..models import (MarketplaceMerchantBinding, MarketplaceCatalogLink, Restaurante, Produto,
                      ProdutoGrupoModificador, GrupoModificador, OpcaoModificador)
from ..adapters.orders import ifood_catalog_c2


class CatalogReceiptConflict(ValueError):
    pass


@dataclass(frozen=True)
class ReceiptScope:
    restaurant_id: int
    merchant_id: str
    binding_id: str
    binding_revision: str


@dataclass(frozen=True)
class LinkIntent:
    external_path: str
    local_id: str
    kind: str


@dataclass(frozen=True)
class ClaimHandle:
    scope: ReceiptScope
    generation: int
    fingerprint: str
    owner_nonce: str = field(repr=False)


def digest(value) -> str:
    """Digest canonical JSON-only material; do not persist the material itself."""
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",",":"),
                             allow_nan=False).encode("utf-8")).hexdigest()


_HEX = re.compile(r"^[0-9a-f]{64}$")
_MAX_GENERATION = 2**63-2
_MAX_HISTORY = 100
_ACTION_STEPS = {
    "create_simple_item": (("upload_main","put_item"),("create_category","upload_main","put_item")),
    "create_grouped_item": (("upload_main","upload_option_1","upload_option_2","put_item"),
                            ("create_category","upload_main","upload_option_1","upload_option_2","put_item")),
    "update_option_price": (("patch_option_price",),),
    "update_option_status": (("patch_option_status",),),
    "update_price": (("patch_item_price",),),
    "update_status": (("patch_item_status",),),
}
_STATES={"claimed","sending","between_steps","awaiting_reconciliation","ambiguous","rejected","matched"}
_STEP_STATES={"pending","sending","accepted","rejected","ambiguous"}


def _now():
    return datetime.now(timezone.utc).isoformat()


def _check_digest(value):
    if not isinstance(value,str) or not _HEX.fullmatch(value):
        raise CatalogReceiptConflict("Identificador de revisão inválido.")


def _validate_scope(scope):
    if (type(scope.restaurant_id) is not int or scope.restaurant_id<=0 or scope.restaurant_id in {1,6}
            or not isinstance(scope.binding_id,str) or not scope.binding_id or len(scope.binding_id)>64):
        raise CatalogReceiptConflict("Escopo de teste inválido.")
    try:
        if str(UUID(scope.merchant_id))!=scope.merchant_id:raise ValueError
    except (ValueError,TypeError,AttributeError):
        raise CatalogReceiptConflict("Merchant de teste inválido.") from None


def _lock_catalog_tenant(db, restaurant_id):
    # Match the channel re-pair/disconnect order: tenant before current binding.
    # PostgreSQL NO KEY UPDATE serializes competing catalog/link/rebind writers
    # without blocking unrelated FK key-share reads. SQLite is isolated QA.
    tenant = db.query(Restaurante.id).filter_by(id=restaurant_id).with_for_update(key_share=True).one_or_none()
    if tenant is None:
        raise CatalogReceiptConflict("Restaurante do vínculo não encontrado.")


def _binding(db, scope, *, active=False, lock=True):
    _validate_scope(scope)
    if lock:
        _lock_catalog_tenant(db, scope.restaurant_id)
    query=db.query(MarketplaceMerchantBinding).filter_by(id=scope.binding_id,
        restaurante_id=scope.restaurant_id,provider="ifood",merchant_id=scope.merchant_id).populate_existing()
    b=(query.with_for_update() if lock else query).one_or_none()
    if not b:
        raise CatalogReceiptConflict("Vínculo de teste não encontrado.")
    if active:
        if (b.environment!="test" or not b.active or b.auto_accept is not False
            or b.authorization_status!="authorized" or not isinstance(b.authorized_modules,dict)
            or not all(b.authorized_modules.get(x) is True for x in ("events","order","merchant","catalog"))
            or f"{b.id}:{b.updated_at.isoformat()}"!=scope.binding_revision):
            raise CatalogReceiptConflict("Vínculo ou autorização de teste mudou; não envie.")
    return b


def _links(action, links):
    expected=3 if action=="create_grouped_item" else 1 if action=="create_simple_item" else 0
    if not isinstance(links,tuple) or len(links)!=expected or any(not isinstance(x,LinkIntent) for x in links):
        raise CatalogReceiptConflict("Intenção de vínculo inválida.")
    rows=[]
    for x in links:
        try:
            parts=x.external_path.split("/")
            if not all(str(UUID(p))==p for p in parts):raise ValueError
        except (ValueError,TypeError,AttributeError):
            raise CatalogReceiptConflict("Identidade externa de vínculo inválida.") from None
        if (x.kind not in {"product","option"} or len(parts)!=(1 if x.kind=="product" else 2)
            or not isinstance(x.local_id,str) or not 0<len(x.local_id)<=64):
            raise CatalogReceiptConflict("Identidade local de vínculo inválida.")
        rows.append({"external_path":x.external_path,"local_id":x.local_id,"kind":x.kind})
    if len({r["external_path"] for r in rows})!=len(rows) or len({(r["kind"],r["local_id"]) for r in rows})!=len(rows):
        raise CatalogReceiptConflict("Vínculos repetidos.")
    if rows:
        parents=[r["external_path"] for r in rows if r["kind"]=="product"]
        if len(parents)!=1 or any(r["kind"]=="option" and r["external_path"].split("/")[0]!=parents[0] for r in rows):
            raise CatalogReceiptConflict("Complemento fora do produto pretendido.")
    return rows


def _validate_receipt(b):
    """Fail closed on corruption or a half-migrated generation/receipt pair."""
    r=b.catalog_write_receipt
    generation=b.catalog_write_generation
    if type(generation) is not int or not 0<=generation<=_MAX_GENERATION:
        raise CatalogReceiptConflict("Geração do recibo inválida.")
    if r is None:
        if generation!=0:raise CatalogReceiptConflict("Recibo de catálogo ausente.")
        return None
    try:
        if not isinstance(r,dict) or r.get("version")!=1 or type(r["generation"]) is not int or r["generation"]!=generation or generation==0:
            raise ValueError
        _check_digest(r["fingerprint"]);_check_digest(r["owner_digest"])
        history=r["history"]
        if not isinstance(history,list) or len(history)>_MAX_HISTORY or len(history)!=generation-1:
            raise ValueError
        fingerprints={r["fingerprint"]}
        for index,prior in enumerate(history,1):
            if not isinstance(prior,dict) or prior.get("generation")!=index or prior.get("state")!="matched":
                raise ValueError
            _check_digest(prior["fingerprint"]);_check_digest(prior["readback_digest"])
            if prior["fingerprint"] in fingerprints or "owner_digest" in prior or "history" in prior:
                raise ValueError
            fingerprints.add(prior["fingerprint"])
            _links(prior["action"],tuple(LinkIntent(x["external_path"],x["local_id"],x["kind"]) for x in prior["links"]))
        if r["state"] not in _STATES or r["action"] not in _ACTION_STEPS:
            raise ValueError
        if r["action"]=="create_grouped_item" and str(UUID(r["catalog_id"]))!=r["catalog_id"]:
            raise ValueError
        if tuple(s["name"] for s in r["steps"]) not in _ACTION_STEPS[r["action"]]:
            raise ValueError
        states=[s["state"] for s in r["steps"]]
        if not all(s in _STEP_STATES for s in states):raise ValueError
        first=next((i for i,x in enumerate(states) if x!="accepted"),len(states))
        if first<len(states) and any(x!="pending" for x in states[first+1:]):raise ValueError
        expected=("awaiting_reconciliation","matched") if first==len(states) else (
            ("claimed",) if states[first]=="pending" and first==0 else
            ("between_steps",) if states[first]=="pending" else (states[first],))
        if r["state"] not in expected:raise ValueError
        for step in r["steps"]:
            if step["state"]!="pending":_check_digest(step["request_digest"])
            if step.get("response_digest") is not None:_check_digest(step["response_digest"])
        _links(r["action"],tuple(LinkIntent(x["external_path"],x["local_id"],x["kind"]) for x in r["links"]))
        if not isinstance(r["binding_revision"],str):raise ValueError
        if r["state"]=="matched":
            _check_digest(r["readback_digest"])
            if not isinstance(r["matched_at"],str):raise ValueError
    except (KeyError,TypeError,ValueError,AttributeError):
        raise CatalogReceiptConflict("Recibo de catálogo inválido; revisão necessária.") from None
    return r


def _historical_receipts(db, restaurant_id, merchant_id, current_id=None, *, lock):
    """Other TEST generations for this exact tenant/provider/merchant.

    Operational callers lock the active binding first, then history in a
    stable order. Never use a different unit, provider or tenant's receipts.
    """
    query = db.query(MarketplaceMerchantBinding).filter_by(
        restaurante_id=restaurant_id, provider="ifood", merchant_id=merchant_id,
        environment="test",
    )
    if current_id is not None:
        query = query.filter(MarketplaceMerchantBinding.id != current_id)
    query = query.populate_existing().order_by(MarketplaceMerchantBinding.id)
    if lock:
        query = query.with_for_update()
    return [receipt for row in query.all() if (receipt := _validate_receipt(row)) is not None]


def _all_records(receipts):
    for receipt in receipts:
        yield receipt
        yield from receipt["history"]


def _overlaps(path, local_id, kind, row):
    protected_path = row["external_path"]
    same_local_kind = (kind == "product") == (row["kind"] == "product")
    return (path == protected_path or path.startswith(protected_path + "/")
            or protected_path.startswith(path + "/")
            or (same_local_kind and row["local_id"] == local_id))


def _guard_historical_claim(db, scope, fingerprint, rows, *, lock):
    receipts = _historical_receipts(db, scope.restaurant_id, scope.merchant_id, scope.binding_id, lock=lock)
    if any(receipt["state"] != "matched" for receipt in receipts):
        raise CatalogReceiptConflict("Recibo de vínculo anterior não conciliado; não envie.")
    for record in _all_records(receipts):
        if record["fingerprint"] == fingerprint or any(
            _overlaps(link["external_path"], link["local_id"], link["kind"], old)
            for link in rows for old in record["links"]
        ):
            raise CatalogReceiptConflict("Intenção protegida por recibo de vínculo anterior; não envie.")


def require_clear_catalog_history(db, scope):
    """Preflight read-only; never consumes consent or authorizes a request.

    The locked claim repeats the guard for races and exact identities.
    """
    _validate_scope(scope)
    _guard_historical_claim(db, scope, None, [], lock=False)


def _public(r):
    if r is None:return None
    result=deepcopy(r);result.pop("owner_digest",None)
    return result


def _check_link_absent(db, scope, rows):
    for link in rows:
        kinds = ("option", "customization") if link["kind"] == "option" else ("product",)
        # A parent with an existing descendant is already partially linked.
        # Options/customizations share the same local modifier identity.
        path = link["external_path"]
        existing=db.query(MarketplaceCatalogLink).filter_by(restaurante_id=scope.restaurant_id,
            provider="ifood",merchant_id=scope.merchant_id).filter(
                (MarketplaceCatalogLink.external_path_key==path) |
                MarketplaceCatalogLink.external_path_key.startswith(path + "/") |
                (MarketplaceCatalogLink.item_kind.in_(kinds) & (MarketplaceCatalogLink.local_id==link["local_id"])),
            ).first()
        if existing:
            raise CatalogReceiptConflict("Vínculo de catálogo já existe; não sobrescreva.")


def claim_receipt(scope, expected_generation, fingerprint, action, steps, links, *, catalog_id=None):
    """Single durable claim; loser receives no owner token. No auto-reclaim."""
    _check_digest(fingerprint)
    if action not in _ACTION_STEPS or not isinstance(steps,tuple) or steps not in _ACTION_STEPS[action]:
        raise CatalogReceiptConflict("Plano de etapas não reconhecido.")
    if type(expected_generation) is not int or not 0<=expected_generation<_MAX_GENERATION:
        raise CatalogReceiptConflict("Geração inválida.")
    rows=_links(action,links)
    if catalog_id is not None:
        try:
            if str(UUID(catalog_id))!=catalog_id:raise ValueError
        except (ValueError,TypeError,AttributeError):
            raise CatalogReceiptConflict("Identidade de catálogo inválida.") from None
    if action=="create_grouped_item" and catalog_id is None:
        raise CatalogReceiptConflict("Catálogo da criação agrupada precisa ser identificado.")
    nonce=token_urlsafe(32)
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        b=_binding(db,scope,active=True)
        existing=_validate_receipt(b)
        _guard_historical_claim(db, scope, fingerprint, rows, lock=True)
        if b.catalog_write_generation!=expected_generation or (existing and
            (existing["state"]!="matched" or existing["fingerprint"]==fingerprint
                or any(r["fingerprint"]==fingerprint for r in existing["history"]))):
            raise CatalogReceiptConflict("Confirmação antiga ou recibo anterior pendente; não envie.")
        _check_link_absent(db,scope,rows)
        history=deepcopy(existing["history"]) if existing else []
        if existing:
            if len(history)>=_MAX_HISTORY:
                raise CatalogReceiptConflict("Histórico cheio; preserve e arquive antes de nova publicação.")
            archived={k:deepcopy(v) for k,v in existing.items() if k not in {"history","owner_digest"}}
            history.append(archived)
        generation=expected_generation+1
        b.catalog_write_generation=generation
        b.catalog_write_receipt={"version":1,"generation":generation,"fingerprint":fingerprint,
            "action":action,"binding_revision":scope.binding_revision,"owner_digest":digest(nonce),
            "catalog_id":catalog_id,
            "state":"claimed","steps":[{"name":step,"state":"pending"} for step in steps],
            "links":rows,"history":history,"created_at":_now(),"updated_at":_now()}
        db.commit()
    return ClaimHandle(scope,generation,fingerprint,nonce)


def _owned(b,handle):
    r=_validate_receipt(b)
    if (not r or r["generation"]!=handle.generation or r["fingerprint"]!=handle.fingerprint
            or r["binding_revision"]!=handle.scope.binding_revision
            or not compare_digest(r["owner_digest"],digest(handle.owner_nonce))):
        raise CatalogReceiptConflict("Recibo não pertence a esta execução.")
    return deepcopy(r)


def reserve_step(handle, step, request_digest):
    """Persist the dispatch reservation before the caller may perform the HTTP request."""
    _check_digest(request_digest)
    with SessionLocal(restaurante_id=handle.scope.restaurant_id) as db:
        b=_binding(db,handle.scope,active=True)
        r=_owned(b,handle)
        _guard_historical_claim(db, handle.scope, handle.fingerprint, r["links"], lock=True)
        if r["state"] not in ("claimed","between_steps"):
            raise CatalogReceiptConflict("Envio já reservado ou resultado pendente; não repita.")
        nxt=next((s for s in r["steps"] if s["state"]!="accepted"),None)
        if not nxt or nxt["state"]!="pending" or nxt["name"]!=step:
            raise CatalogReceiptConflict("Etapa fora da sequência autorizada.")
        _check_link_absent(db,handle.scope,r["links"])
        nxt.update(state="sending",request_digest=request_digest,reserved_at=_now())
        r.update(state="sending",updated_at=_now())
        b.catalog_write_receipt=r
        db.commit()


def record_response(handle,step,status,response_digest=None):
    """Record the outcome even after revocation. No permission to dispatch/retry is granted."""
    if status is not None and (type(status) is not int or not 100<=status<=599):
        raise CatalogReceiptConflict("Resultado HTTP inválido.")
    if response_digest is not None:_check_digest(response_digest)
    outcome="accepted" if status is not None and 200<=status<300 else (
        "rejected" if status is not None and 400<=status<500 and status!=408 else "ambiguous")
    if outcome=="accepted" and response_digest is None:
        raise CatalogReceiptConflict("Resposta aceita exige digest do recibo HTTP.")
    with SessionLocal(restaurante_id=handle.scope.restaurant_id) as db:
        b=_binding(db,handle.scope)
        r=_owned(b,handle)
        current=next((s for s in r["steps"] if s["name"]==step),None)
        if not current or r["state"]!="sending" or current["state"]!="sending":
            raise CatalogReceiptConflict("Não há envio reservado para este resultado.")
        current.update(state=outcome,status=status,response_digest=response_digest,completed_at=_now())
        state=("awaiting_reconciliation" if all(s["state"]=="accepted" for s in r["steps"]) else "between_steps") if outcome=="accepted" else outcome
        r.update(state=state,updated_at=_now())
        b.catalog_write_receipt=r
        db.commit()


def read_receipt(scope):
    """Local read only. Don't expose owner nonce/hash, payloads or credentials."""
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        return _public(_validate_receipt(_binding(db,scope,lock=False)))


def guard_mapping_mutation(db, restaurant_id, merchant_id, entries, *, provider="ifood"):
    """Serialize canonical mapping writers with receipt claims/finalizers.

    This lock is held by the caller's transaction until its existing commit.
    Reads and unrelated mapping paths remain possible. This does not authorize
    a mapping or a remote write.
    """
    if provider!="ifood":
        return
    _lock_catalog_tenant(db, restaurant_id)
    # Lock the active binding first (also used by Merchant receipt guards).
    active = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=restaurant_id,
        provider=provider,merchant_id=merchant_id,active=True).populate_existing().with_for_update().all()
    if len(active) > 1:
        raise CatalogReceiptConflict("Vínculo de catálogo ambíguo.")
    current = active[0] if active else None
    receipts = _historical_receipts(db, restaurant_id, merchant_id, current.id if current else None, lock=True)
    if current is not None:
        receipt = _validate_receipt(current)
        if receipt is not None:
            receipts.append(receipt)
    records = list(_all_records(receipts))
    # Use exactly the canonical mapping normalizer, including tuple paths.
    from .ifood_catalog_linking import _normalize_path_key, _infer_kind
    for entry in entries:
        try:
            path = _normalize_path_key(entry.get("external_path_key", ""))
            kind = _infer_kind(path)
        except (ValueError, TypeError):
            continue  # Canonical writer rejects malformed entries.
        lid=str(entry.get("local_id") or "").strip()
        for record in records:
            if not any(_overlaps(path, lid, kind, row) for row in record["links"]):
                continue
            if record["state"] == "matched" and any(
                row["external_path"] == path and row["local_id"] == lid for row in record["links"]
            ):
                continue  # Exact matched mapping in this receipt is idempotent.
            raise CatalogReceiptConflict("Vínculo protegido pelo recibo de publicação de catálogo.")


def _same_price(a,b):
    from decimal import Decimal, InvalidOperation
    try:return Decimal(str(a))==Decimal(str(b))
    except (ValueError,InvalidOperation,TypeError):return False


def finalize_simple_receipt(scope, generation, fingerprint, *, observed_catalog_id,
                            observed_category, observed_flat, operator_id=None):
    """Reconcile C1 after restart from a fresh scoped category + flat readback.

    Reconstruct the canonical PUT from the observation and current local product;
    compare its digest to the durable reservation. No original request, owner
    nonce, credentials or image bytes are needed. This is deliberately NOT a
    route or provider caller: observations must come from an authorized fresh
    default-only TEST catalog read. Unknown/ambiguous receipt outcomes remain
    blocked. Additive local mapping and matched receipt commit atomically.
    """
    from ..adapters.orders.ifood_catalog_c1 import build_simple_item
    from ..adapters.orders.ifood_catalog_publish import Scope, CategoryDraft, build_create_category_request

    _check_digest(fingerprint)
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        b = _binding(db, scope, active=True)
        r = deepcopy(_validate_receipt(b))
        if (not r or r["generation"] != generation or r["fingerprint"] != fingerprint
                or r["action"] != "create_simple_item" or r["state"] != "awaiting_reconciliation"
                or r["binding_revision"] != scope.binding_revision or not r["catalog_id"]
                or r["catalog_id"] != observed_catalog_id):
            raise CatalogReceiptConflict("Recibo não está disponível para reconciliação simples.")

        parent = r["links"][0]
        _guard_historical_claim(db, scope, fingerprint, r["links"], lock=True)
        _check_link_absent(db, scope, r["links"])
        prod = db.query(Produto).filter_by(restaurante_id=scope.restaurant_id,
            id=parent["local_id"], ativo=True).with_for_update().one_or_none()
        from ..catalog_addons import effective_modifier_rules_and_groups_for_validation
        if not prod or effective_modifier_rules_and_groups_for_validation(db,scope.restaurant_id,[prod])[0].get(str(prod.id)) or db.query(ProdutoGrupoModificador).filter_by(
                restaurante_id=scope.restaurant_id, produto_id=parent["local_id"]).first():
            raise CatalogReceiptConflict("Produto local mudou ou deixou de ser simples.")
        try:
            # No additional products/options, other contexts or implicit graph.
            item = observed_flat["item"]
            products = observed_flat["products"]
            if (not isinstance(products, list) or len(products) != 1
                    or observed_flat["optionGroups"] != [] or observed_flat["options"] != []
                    or item.get("contextModifiers") or item.get("optionGroups")
                    or item.get("hasOptionGroups", False) is not False):
                raise ValueError
            primary = products[0]
            if (primary.get("optionGroups") or primary.get("contextModifiers")
                    or primary.get("hasOptionGroups", False) is not False):
                raise ValueError
            if item["id"] != parent["external_path"] or item["externalCode"] != parent["local_id"]:
                raise ValueError
            if (observed_category["id"] != item["categoryId"] or observed_category["status"] != "AVAILABLE"
                    or observed_category["template"] != "DEFAULT"):
                raise ValueError
            wire_scope = Scope(scope.restaurant_id, UUID(scope.merchant_id), scope.binding_revision,
                               "test", True, ("DEFAULT",))
            # A newly created category is also part of the operation. Its
            # intended name/status/template must match the reserved POST.
            # For an existing category the reserved PUT binds its UUID, not
            # its display name; the original preview name is not recoverable.
            category_step = next((v for v in r["steps"] if v["name"] == "create_category"), None)
            if category_step:
                name = observed_category["name"]
                if not isinstance(name, str) or name != name.strip():
                    raise ValueError
                category_spec = build_create_category_request(wire_scope, UUID(observed_catalog_id),
                    CategoryDraft(name=name, status=observed_category["status"], template=observed_category["template"]))
                if digest(category_spec) != category_step["request_digest"]:
                    raise ValueError
            spec = build_simple_item(wire_scope, UUID(item["categoryId"]), UUID(item["id"]),
                UUID(primary["id"]), str(prod.nome), str(prod.descricao or ""), item["price"]["value"],
                parent["local_id"], primary["imagePath"])
            expected = spec["json"]
            if (r["steps"][-1]["name"] != "put_item"
                    or digest(spec) != r["steps"][-1]["request_digest"]):
                raise ValueError
            if (any(item.get(k) != v for k, v in expected["item"].items())
                    or item.get("productId") != primary["id"]
                    or any(primary.get(k) != v for k, v in expected["products"][0].items())):
                raise ValueError
            matches = [v for v in observed_category["items"] if v.get("id") == item["id"]]
            # The category listing is a projection: observed Food TEST GET
            # omitted type/categoryId/externalCode, while /flat retained graph
            # identity. Membership and all essential listing values remain
            # mandatory; optional duplicated fields must not contradict the
            # complete flat graph, already checked against the receipt digest.
            if len(matches) != 1:
                raise ValueError
            listed=matches[0]
            if (any(listed.get(k) != expected["item"][k] for k in ("id","status","price"))
                    or listed.get("productId") != primary["id"]
                    or any(k in listed and listed[k] != expected["item"][k]
                           for k in ("type","categoryId","externalCode"))
                    or any(k in listed and listed[k] != expected["products"][0][k]
                           for k in ("name","description","imagePath"))
                    or listed.get("contextModifiers") or listed.get("optionGroups")
                    or listed.get("hasOptionGroups", False) is not False):
                raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError, PermissionError):
            raise CatalogReceiptConflict("Releitura não comprovou o PUT simples reservado.") from None

        db.add(MarketplaceCatalogLink(restaurante_id=scope.restaurant_id, provider="ifood",
            merchant_id=scope.merchant_id, external_path_key=parent["external_path"],
            item_kind="product", local_id=parent["local_id"], external_name=primary["name"][:200],
            external_code=parent["local_id"][:128],
            confirmed_by_operator_id=str(operator_id) if operator_id is not None else None))
        db.flush()
        r.update(state="matched", readback_digest=digest({"catalog":observed_catalog_id,
            "category":observed_category, "flat":observed_flat}), matched_at=_now(), updated_at=_now())
        b.catalog_write_receipt = r
        db.commit()
    return _public(r)


def finalize_grouped_receipt(scope, generation, fingerprint, *, spec, observed_catalog_id,
                             observed_category, observed_flat, operator_id=None):
    """Local reconciliation of the C2 candidate, never calls iFood.

    The caller must supply a fresh scoped remote observation. This method is not
    wired to any HTTP route or dispatch motor. It revalidates the exact reserved
    PUT, graph and local mappings in one locked transaction.
    """
    _check_digest(fingerprint)
    with SessionLocal(restaurante_id=scope.restaurant_id) as db:
        b=_binding(db,scope,active=True)
        r=deepcopy(_validate_receipt(b))
        if (not r or r["generation"]!=generation or r["fingerprint"]!=fingerprint
                or r["action"]!="create_grouped_item" or r["state"]!="awaiting_reconciliation"
                or r["binding_revision"]!=scope.binding_revision or r["catalog_id"]!=observed_catalog_id):
            raise CatalogReceiptConflict("Recibo não está disponível para reconciliação agrupada.")
        last=r["steps"][-1]
        if last["name"]!="put_item" or last["request_digest"]!=digest(spec):
            raise CatalogReceiptConflict("Grafo pretendido difere do PUT reservado.")
        try:
            expected=spec["json"]; item=expected["item"]
            if len(expected["products"])!=3 or len(expected["optionGroups"])!=1 or len(expected["options"])!=2:
                raise ValueError
            iid=str(UUID(item["id"])); category_id=str(UUID(item["categoryId"]))
            primary=expected["products"][0]
            if (spec["method"]!="PUT" or spec["path"]!=f"/catalog/v2.0/merchants/{scope.merchant_id}/items"
                    or observed_category["id"]!=category_id or observed_category["status"]!="AVAILABLE"
                    or observed_category["template"]!="DEFAULT"):
                raise ValueError
            matches=[x for x in observed_category["items"] if x.get("id")==iid]
            if len(matches)!=1 or any(matches[0].get(k)!=item[k] for k in ("externalCode","status","price")) or matches[0].get("productId")!=primary["id"]:
                raise ValueError
            if not ifood_catalog_c2.verify_grouped_flat(spec,observed_flat):
                raise ValueError
        except (KeyError,ValueError,TypeError,AttributeError):
            raise CatalogReceiptConflict("Releitura não comprovou o grafo do item e categoria.") from None

        _guard_historical_claim(db, scope, fingerprint, r["links"], lock=True)
        _check_link_absent(db,scope,r["links"])
        rid=scope.restaurant_id
        parent=next(x for x in r["links"] if x["kind"]=="product")
        option_links=[x for x in r["links"] if x["kind"]=="option"]
        if parent["external_path"]!=iid or parent["local_id"]!=item["externalCode"]:
            raise CatalogReceiptConflict("Vínculo do produto diverge do grafo.")
        prod=db.query(Produto).filter_by(restaurante_id=rid,id=parent["local_id"],ativo=True).with_for_update().one_or_none()
        if (not prod or prod.nome.strip()!=primary["name"]
                or str(prod.descricao or "")[:1000] != primary.get("description")):
            raise CatalogReceiptConflict("Produto local mudou após a confirmação.")
        assoc=db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid,produto_id=prod.id).with_for_update().all()
        if len(assoc)!=1:raise CatalogReceiptConflict("Grupo local mudou após a confirmação.")
        link=assoc[0]
        grp=db.query(GrupoModificador).filter_by(restaurante_id=rid,id=link.grupo_id).with_for_update().one_or_none()
        if (not grp or grp.grupo_origem_id or grp.tipo not in {"obrigatorio","opcional"} or link.modo_selecao not in (None,"tipos")
                or db.query(GrupoModificador).filter_by(restaurante_id=rid,grupo_origem_id=grp.id).first()
                or db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid,grupo_id=grp.id).count()!=1):
            raise CatalogReceiptConflict("Grupo local compartilhado, ausente ou incompatível.")
        options=db.query(OpcaoModificador).filter_by(restaurante_id=rid,grupo_id=grp.id,arquivada=False).with_for_update().all()
        by_local={str(o.id):o for o in options}
        if len(by_local)!=2 or set(by_local)!={x["local_id"] for x in option_links} or any(o.opcao_origem_id for o in options):
            raise CatalogReceiptConflict("Complementos locais mudaram após a confirmação.")
        if db.query(OpcaoModificador).filter(OpcaoModificador.restaurante_id==rid,
                OpcaoModificador.opcao_origem_id.in_(list(by_local))).first():
            raise CatalogReceiptConflict("Complementos passaram a ser compartilhados.")
        group=expected["optionGroups"][0]
        minimum=link.min_selecoes if link.min_selecoes is not None else grp.min_selecoes
        maximum=link.max_selecoes if link.max_selecoes is not None else grp.max_selecoes
        if group["name"]!=grp.nome.strip() or group["min"]!=minimum or group["max"]!=maximum:
            raise CatalogReceiptConflict("Limites ou nome do grupo local mudaram.")
        by_option={o["id"]:o for o in expected["options"]}
        by_product={p["id"]:p for p in expected["products"]}
        if {row["external_path"].split("/")[-1] for row in option_links}!=set(by_option):
            raise CatalogReceiptConflict("Vínculos dos complementos divergem do grafo.")
        rows=[(parent,primary["name"],item["externalCode"])]
        for row in option_links:
            option=by_option[row["external_path"].split("/")[-1]]
            product=by_product[option["productId"]]; local=by_local[row["local_id"]]
            if (product["name"]!=local.nome.strip() or not _same_price(option["price"]["value"],local.preco_adicional or 0)
                    or option["status"]!=("AVAILABLE" if local.ativo else "UNAVAILABLE")):
                raise CatalogReceiptConflict("Nome, preço ou status local do complemento mudou.")
            rows.append((row,product["name"],option["externalCode"]))
        for row,name,external_code in rows:
            db.add(MarketplaceCatalogLink(restaurante_id=rid,provider="ifood",merchant_id=scope.merchant_id,
                external_path_key=row["external_path"],item_kind=row["kind"],local_id=row["local_id"],
                external_name=name[:200],external_code=external_code[:128],
                confirmed_by_operator_id=str(operator_id) if operator_id is not None else None))
        db.flush()
        r.update(state="matched",readback_digest=digest({"catalog":observed_catalog_id,
            "category":observed_category,"flat":observed_flat}),matched_at=_now(),updated_at=_now())
        b.catalog_write_receipt=r
        db.commit()
    return _public(r)


def preview_receipt_info(binding):
    """Read-only draft protocol; include generation in the confirmation fingerprint."""
    receipt=_validate_receipt(binding)
    return {"generation": binding.catalog_write_generation,
            "state": receipt["state"] if receipt else "none"}
