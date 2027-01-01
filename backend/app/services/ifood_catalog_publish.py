"""Serviço de saída bidirecional segura para iFood Catalog v2 (somente sandbox autorizado)."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
from typing import Any, Literal
import uuid
from uuid import UUID

from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.ifood_catalog_c1 import build_image_upload, build_simple_item, validate_upload_path
from ..adapters.orders.ifood_catalog_c2 import ChoiceDraft, GroupDraft, build_grouped_item, verify_grouped_flat
from ..adapters.orders.ifood_catalog_option_patch import find_option, option_preview, option_readback
from .ifood_catalog_receipt import preview_receipt_info
from ..adapters.orders.ifood_catalog_publish import (
    BatchChange,
    CategoryDraft,
    ItemUpsertDraft,
    OptionDraft,
    OptionGroupDraft,
    Scope,
    Values,
    build_create_category_request,
    build_upsert_item_request,
    confirmed_batch_requests,
    confirmed_patch,
    preview,
    preview_batch_publish,
    readback,
    snapshot,
)
from ..models import (
    Categoria,
    GrupoModificador,
    MarketplaceCatalogLink,
    OpcaoModificador,
    Produto,
    ProdutoGrupoModificador,
)
from .ifood_catalog_groups import validate_image_url
from .ifood_catalog_linking import _require_authorized_catalog_binding
from .ifood_catalog_remote import StalePreview
from .ifood_sandbox import read_scoped, write_scoped
from .ifood_pilot import IfoodPilotBlocked


class CatalogItemNotFound(LookupError):
    pass


class CatalogPublishConflict(ValueError):
    pass


_DRAFT_ACTIONS = frozenset({"create_simple_item", "create_grouped_item", "update_option_price", "update_option_status"})
_DRAFT_BLOCK_REASON = ("Ação em rascunho de homologação. Escrita bloqueada até comprovar o contrato oficial "
                       "e a reconciliação durável. Nenhuma alteração enviada ao iFood.")


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _fetch_remote_catalog_state(api, mid: UUID, *, strict=False) -> tuple[UUID, tuple[str, ...], list[dict], dict[UUID, dict]]:
    root = f"/catalog/v2.0/merchants/{mid}/catalogs"
    catalogs = api._json(api._get_response(root, "catalog"), "catalog")
    if not isinstance(catalogs, list) or not catalogs:
        raise StalePreview("Nenhum catálogo disponível encontrado na unidade.")
    available = [c for c in catalogs if isinstance(c, dict) and c.get("status") == "AVAILABLE"]
    if strict and any(not isinstance(c.get("context"), list) or not c["context"]
                      or any(not isinstance(ctx, str) or ctx not in {"DEFAULT", "WHITELABEL", "INDOOR"}
                             for ctx in c["context"]) for c in available):
        raise PermissionError("O catálogo retornou um contexto desconhecido; não é possível validar a prévia de teste.")
    default_matches = [c for c in available if "DEFAULT" in (c.get("context") or [])]
    if len(default_matches) != 1:
        raise StalePreview("Confira o catálogo padrão disponível na unidade.")
    default_cat = default_matches[0]
    cid = UUID(str(default_cat["catalogId"]))

    contexts: set[str] = set()
    for cat in available:
        for ctx in cat.get("context") or []:
            if ctx in {"DEFAULT", "WHITELABEL", "INDOOR"}:
                contexts.add(ctx)
    if not contexts:
        contexts.add("DEFAULT")

    response = api._get_response(f"{root}/{cid}/categories", "categories", params={"includeItems": "true"})
    categories = api._json(response, "categories")
    if not isinstance(categories, list):
        raise IfoodAPIError("categories", "invalid_response")

    items_by_id: dict[UUID, dict] = {}
    for category in categories:
        for item in category.get("items") or []:
            try:
                iid = UUID(str(item["id"]))
            except (KeyError, ValueError, TypeError):
                continue
            if iid in items_by_id:
                raise IfoodAPIError("categories", "ambiguous_item")
            items_by_id[iid] = item
    return cid, tuple(sorted(contexts)), categories, items_by_id


def _require_remote_test_marker(api, mid: UUID) -> None:
    # The sandbox reader fetched and verified merchant details immediately before this callback.
    # This extra check is fail-closed, and never grants scope by itself.
    raw = getattr(api, "_last_merchant_details", None)
    if not isinstance(raw, dict) or raw.get("id") != str(mid) or not (
        raw.get("test") is True or raw.get("test") == "TEST"
    ):
        raise PermissionError("O iFood não confirmou que esta unidade é de teste.")


def _build_scope(rid: int, binding, contexts: tuple[str, ...]) -> Scope:
    scope = Scope(
        restaurant_id=rid,
        merchant_id=UUID(str(binding.merchant_id)),
        binding_revision=f"{binding.id}:{binding.updated_at.isoformat()}",
        environment=str(binding.environment or ""),
        catalog_authorized=bool(isinstance(binding.authorized_modules, dict) and binding.authorized_modules.get("catalog") is True),
        contexts=contexts,
    )
    scope.validate()
    return scope


def _load_local_option_groups(db: Session, rid: int, product_id: str) -> tuple[OptionGroupDraft, ...]:
    links = (
        db.query(ProdutoGrupoModificador)
        .filter_by(restaurante_id=rid, produto_id=product_id)
        .all()
    )
    groups: list[OptionGroupDraft] = []
    for link in links:
        grp = db.query(GrupoModificador).filter_by(restaurante_id=rid, id=link.grupo_id).first()
        if not grp:
            continue
        opts = (
            db.query(OpcaoModificador)
            .filter_by(restaurante_id=rid, grupo_id=grp.id, ativo=True)
            .order_by(OpcaoModificador.nome.asc())
            .all()
        )
        if not opts:
            continue
        min_sel = int(link.min_selecoes if link.min_selecoes is not None else (grp.min_selecoes or 0))
        max_sel = max(1, int(link.max_selecoes if link.max_selecoes is not None else (grp.max_selecoes or 1)))
        if min_sel > max_sel:
            min_sel = max_sel
        groups.append(
            OptionGroupDraft(
                name=str(grp.nome),
                min_selections=min_sel,
                max_selections=max_sel,
                options=tuple(
                    OptionDraft(
                        name=str(o.nome),
                        price=Decimal(str(o.preco_adicional or 0)).quantize(Decimal("0.01")),
                        external_code=str(o.id),
                    )
                    for o in opts
                ),
            )
        )
    return tuple(groups)


def _hash_plan(material: Any) -> str:
    encoded = json.dumps(material, sort_keys=True, ensure_ascii=False, default=str).encode()
    return sha256(encoded).hexdigest()


def _prepare_action_plan(
    db: Session,
    *,
    rid: int,
    binding,
    cid: UUID,
    contexts: tuple[str, ...],
    categories: list[dict],
    items_by_id: dict[UUID, dict],
    action: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    scope = _build_scope(rid, binding, contexts)
    context = str(payload.get("context") or "DEFAULT").strip().upper()

    if action in {"update_price", "update_status"}:
        field: Literal["price", "status"] = "price" if action == "update_price" else "status"
        try:
            item_uuid = UUID(str(payload["external_item_id"]))
        except (KeyError, ValueError, TypeError):
            raise ValueError("Informe um external_item_id válido (UUID).") from None
        raw_item = items_by_id.get(item_uuid)
        if raw_item is None:
            raise CatalogItemNotFound("Item não encontrado no catálogo iFood.")
        snap = snapshot(scope, item_uuid, raw_item)
        target_val = payload.get("price") if field == "price" else payload.get("status")
        plan = preview(snap, context, field, target_val)
        before_vals = dict(snap.values)[context]
        noop = before_vals == plan.target
        return {
            "action": action,
            "catalog_id": str(cid),
            "environment": scope.environment,
            "preview_id": plan.revision,
            "noop": noop,
            "plan": plan,
            "summary": {
                "item_id": str(item_uuid),
                "item_name": raw_item.get("name"),
                "context": context,
                "field": field,
                "before": {"price": float(before_vals.price), "status": before_vals.status},
                "after": {"price": float(plan.target.price), "status": plan.target.status},
                "local_menu_unchanged": True,
            },
            "conflicts": [],
        }

    if action in {"update_option_price", "update_option_status"}:
        if context != "DEFAULT":
            raise PermissionError("Altere complementos somente no catálogo padrão de teste.")
        field = "price" if action == "update_option_price" else "status"
        try:
            opt_uuid = UUID(str(payload["external_option_id"]))
        except (KeyError, ValueError, TypeError):
            raise ValueError("Informe um external_option_id válido (UUID).") from None
        before = find_option(scope, categories, opt_uuid)
        if before is None:
            raise CatalogItemNotFound("Complemento não encontrado no catálogo autorizado.")
        if payload.get("external_item_id") is not None and str(before.item_id) != str(payload["external_item_id"]):
            raise CatalogPublishConflict("O complemento não pertence ao item vinculado.")
        plan = option_preview(before, field, payload.get("price") if field == "price" else payload.get("status"))
        rev = _hash_plan([str(cid), action, plan.revision, preview_receipt_info(binding)["generation"]])
        return {
            "action": action, "catalog_id": str(cid), "environment": scope.environment,
            "preview_id": rev, "noop": before.values == plan.target, "option_plan": plan,
            "summary": {
                "option_id": str(opt_uuid), "item_id": str(before.item_id),
                "item_name": before.name, "context": context, "field": field,
                "before": {"price": float(before.values.price), "status": before.values.status},
                "after": {"price": float(plan.target.price), "status": plan.target.status},
                "local_menu_unchanged": True,
            },
            "conflicts": [],
        }

    if action == "create_category":
        draft = CategoryDraft(
            name=str(payload.get("name") or ""),
            template=str(payload.get("template") or "DEFAULT").upper(),
            status=str(payload.get("status") or "AVAILABLE").upper(),
            external_code=payload.get("external_code"),
        )
        req_spec = build_create_category_request(scope, cid, draft)
        existing_names = {str(c.get("name") or "").strip().casefold() for c in categories}
        conflicts = (
            [{"reason": "category_name_already_exists", "name": draft.name}]
            if draft.name.strip().casefold() in existing_names
            else []
        )
        rev = _hash_plan([scope.binding_revision, str(cid), action, req_spec, len(categories)])
        return {
            "action": action,
            "catalog_id": str(cid),
            "environment": scope.environment,
            "preview_id": rev,
            "noop": False,
            "request_spec": req_spec,
            "summary": {"name": draft.name.strip(), "template": draft.template, "status": draft.status},
            "conflicts": conflicts,
        }

    if action in {"create_simple_item", "create_grouped_item"}:
        grouped = action == "create_grouped_item"
        # Create-only: no overwrite, no dropping add-ons or other contexts.
        if scope.contexts != ("DEFAULT",):
            raise PermissionError("Criação simples disponível apenas no catálogo padrão de teste.")
        allowed = {"local_product_id", "category_name", "price", "image_data"} | ({"option_photos"} if grouped else set())
        if set(payload) - allowed:
            raise ValueError("Campos inesperados para criar produto.")
        pid = str(payload.get("local_product_id") or "")
        prod = db.query(Produto).filter_by(restaurante_id=rid, id=pid, ativo=True).first()
        if not prod:
            raise CatalogItemNotFound("Selecione um produto local ativo neste restaurante.")
        from ..catalog_addons import effective_modifier_rules_and_groups_for_validation
        effective_groups, _, _ = effective_modifier_rules_and_groups_for_validation(db,rid,[prod])
        if not grouped and (effective_groups.get(pid) or db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=pid).first()):
            raise CatalogPublishConflict("O produto tem complementos. Não é possível omiti-los neste fluxo.")
        if db.query(MarketplaceCatalogLink).filter_by(
            restaurante_id=rid, provider="ifood", merchant_id=str(scope.merchant_id),
            item_kind="product", local_id=pid,
        ).first():
            raise CatalogPublishConflict("Este produto já está vinculado no iFood.")
        name = str(payload.get("category_name") or "").strip()
        cat_spec = build_create_category_request(scope, cid, CategoryDraft(name=name))
        # Use the catalog-specific path already defined by KÔMA. The merchant-only
        # POST shown in the current guide returned 404 in the official sandbox.
        matches = [cat for cat in categories if str(cat.get("name") or "").strip().casefold() == name.casefold()]
        if len(matches) > 1 or (matches and (matches[0].get("template") != "DEFAULT" or matches[0].get("status") != "AVAILABLE")):
            raise CatalogPublishConflict("Categoria existente ambígua, pausada ou de outro tipo.")
        try:
            category_id = UUID(str(matches[0]["id"])) if matches else None
        except (KeyError, ValueError, TypeError):
            raise CatalogPublishConflict("Categoria existente não tem identificador válido.") from None
        if matches:
            name = str(matches[0]["name"])
        # Server-owned stable IDs; caller cannot specify an arbitrary remote ID.
        def stable_id(kind):
            return UUID(bytes=sha256(f"koma:new-c1:{scope.merchant_id}:{rid}:{pid}:{kind}".encode()).digest()[:16], version=4)
        iid, product_uid = stable_id("item"), stable_id("product")
        if (iid in items_by_id or any(str(item.get("productId")) == str(product_uid)
                or item.get("externalCode") == pid for item in items_by_id.values())):
            raise CatalogPublishConflict("Item já encontrado no iFood. Confira o vínculo antes de repetir.")
        upload = build_image_upload(scope, payload.get("image_data"))
        raw_price = payload.get("price") if payload.get("price") not in (None, "") else prod.preco
        group_draft = None
        option_uploads = {}
        if grouped:
            local_groups = db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, produto_id=pid).all()
            if len(local_groups) != 1:
                raise CatalogPublishConflict("Escolha um produto novo com exatamente um grupo de complementos.")
            link = local_groups[0]
            grp = db.query(GrupoModificador).filter_by(restaurante_id=rid, id=link.grupo_id).first()
            if (not grp or grp.grupo_origem_id or grp.tipo not in {"opcional", "obrigatorio"}
                    or link.modo_selecao not in (None, "tipos")
                    or db.query(GrupoModificador).filter_by(restaurante_id=rid, grupo_origem_id=grp.id).first()
                    or db.query(ProdutoGrupoModificador).filter_by(restaurante_id=rid, grupo_id=grp.id).count()!=1):
                raise CatalogPublishConflict("Grupo compartilhado ou estrutura especial exige revisão.")
            opts = db.query(OpcaoModificador).filter_by(restaurante_id=rid, grupo_id=grp.id, arquivada=False).order_by(OpcaoModificador.id).all()
            if len(opts)!=2 or any(o.opcao_origem_id for o in opts):
                raise CatalogPublishConflict("O grupo precisa ter exatamente dois complementos não compartilhados.")
            ids = {str(o.id) for o in opts}
            if db.query(OpcaoModificador).filter(OpcaoModificador.restaurante_id==rid, OpcaoModificador.opcao_origem_id.in_(ids)).first():
                raise CatalogPublishConflict("Um complemento é compartilhado por origem.")
            if db.query(MarketplaceCatalogLink).filter_by(restaurante_id=rid, provider="ifood", merchant_id=str(scope.merchant_id)).filter(
                MarketplaceCatalogLink.local_id.in_(ids), MarketplaceCatalogLink.item_kind.in_(["option","customization"])
            ).first():
                raise CatalogPublishConflict("Um complemento já está vinculado no iFood.")
            photos = payload.get("option_photos")
            if not isinstance(photos, dict) or set(photos)!=ids:
                raise ValueError("Selecione as fotos dos dois complementos exatos do grupo.")
            if sum(len(str(v)) for v in [payload.get("image_data"), *photos.values()]) > 10_000_000:
                raise ValueError("As três fotos excedem o limite conjunto; reduza o tamanho.")
            option_uploads = {oid: build_image_upload(scope, photos[oid]) for oid in sorted(ids)}
            group_draft = GroupDraft(stable_id("group:"+str(grp.id)), str(grp.nome),
                link.min_selecoes if link.min_selecoes is not None else grp.min_selecoes,
                link.max_selecoes if link.max_selecoes is not None else grp.max_selecoes,
                tuple(ChoiceDraft(str(o.id), stable_id("option:"+str(o.id)), stable_id("option-product:"+str(o.id)),
                    str(o.nome), Decimal(str(o.preco_adicional or 0)), "AVAILABLE" if o.ativo else "UNAVAILABLE") for o in opts))
            graph_ids = [group_draft.group_id, *[gid for o in group_draft.options for gid in (o.option_id,o.product_id)]]
            remote_material = json.dumps(categories, ensure_ascii=False, default=str)
            if any(str(gid) in remote_material for gid in graph_ids):
                raise CatalogPublishConflict("O grafo já está presente no iFood. Não sobrescreva.")
            validated = build_grouped_item(scope, category_id or iid, iid, product_uid, str(prod.nome),
                str(prod.descricao or ""), raw_price, pid, f"{scope.merchant_id}/validation.png", group_draft,
                {oid:f"{scope.merchant_id}/validation.png" for oid in ids})
        else:
            validated = build_simple_item(scope, category_id or iid, iid, product_uid, str(prod.nome),
                str(prod.descricao or ""), raw_price, pid, f"{scope.merchant_id}/validation.png")
        price = validated["json"]["item"]["price"]["value"]
        photo_hash = sha256(upload["json"]["image"].encode()).hexdigest()
        option_hashes = {oid: sha256(v["json"]["image"].encode()).hexdigest() for oid,v in option_uploads.items()}
        rev = _hash_plan([scope.binding_revision, str(cid), action, cat_spec, category_id, validated, photo_hash, preview_receipt_info(binding)["generation"]] + ([option_hashes] if grouped else []))
        return {
            "action": action, "catalog_id": str(cid), "environment": scope.environment,
            "preview_id": rev, "noop": False, "scope": scope, "category_spec": cat_spec,
            "category_id": category_id, "upload": upload, "item_id": iid, "product_id": product_uid,
            "group_draft": group_draft, "option_uploads": option_uploads,
            "local_product_id": pid, "description": str(prod.descricao or ""),
            "summary": {"name": str(prod.nome), "category_name": name,
                "create_category": category_id is None, "ifood_price": price,
                "local_price": float(prod.preco or 0), "status": "AVAILABLE",
                "photo_sha256": photo_hash, "local_menu_unchanged": True,
                **({"group": {"name":group_draft.name, "min":group_draft.minimum, "max":group_draft.maximum,
                    "options":[{"name":o.name,"price":float(o.price),"status":o.status,"photo_sha256":option_hashes[o.local_id]} for o in group_draft.options]}} if group_draft else {})},
            "conflicts": [],
        }

    if action == "upsert_item":
        local_product_id = str(payload.get("local_product_id") or "").strip()
        if not local_product_id:
            raise ValueError("Informe o local_product_id do produto KÔMA.")
        prod = db.query(Produto).filter_by(restaurante_id=rid, id=local_product_id).first()
        if prod is None:
            raise CatalogItemNotFound("Produto local KÔMA não encontrado neste restaurante.")
        try:
            category_uuid = UUID(str(payload["external_category_id"]))
        except (KeyError, ValueError, TypeError):
            raise ValueError("Informe uma categoria iFood válida (UUID).") from None
        valid_cat_ids = {str(c.get("id")) for c in categories if c.get("id")}
        if str(category_uuid) not in valid_cat_ids:
            raise CatalogItemNotFound("Categoria iFood não encontrada no catálogo autorizado.")

        raw_price = payload.get("price") if payload.get("price") is not None else prod.preco
        try:
            channel_price = Decimal(str(raw_price)).quantize(Decimal("0.01"))
        except (InvalidOperation, ValueError):
            raise ValueError("Preço inválido para publicação no iFood.") from None

        image_raw = payload.get("image_url") if "image_url" in payload else (prod.imagem or None)
        image_url, image_err = validate_image_url(image_raw)
        if image_raw and image_err:
            raise ValueError(image_err)

        raw_overrides = payload.get("context_overrides") or []
        parsed_overrides: list[tuple[str, Values]] = []
        for ov in raw_overrides:
            ov_ctx = str(ov.get("context") or "").strip().upper()
            ov_status = str(ov.get("status") or payload.get("status") or "AVAILABLE").upper()
            ov_price = Decimal(str(ov.get("price", channel_price))).quantize(Decimal("0.01"))
            parsed_overrides.append((ov_ctx, Values(ov_price, ov_status)))

        existing_link = (
            db.query(MarketplaceCatalogLink)
            .filter_by(
                restaurante_id=rid,
                provider="ifood",
                merchant_id=str(binding.merchant_id),
                item_kind="product",
                local_id=prod.id,
            )
            .first()
        )
        external_item_uuid = None
        if payload.get("external_item_id"):
            external_item_uuid = UUID(str(payload["external_item_id"]))
        elif existing_link:
            try:
                external_item_uuid = UUID(existing_link.external_path_key)
            except ValueError:
                raise CatalogPublishConflict("Revise o vínculo do produto antes de publicar.") from None

        if existing_link and str(external_item_uuid) != existing_link.external_path_key:
            raise CatalogPublishConflict("Este produto já tem outro vínculo no iFood.")
        if external_item_uuid is not None:
            if external_item_uuid not in items_by_id:
                raise CatalogItemNotFound("Item vinculado ausente no catálogo autorizado.")
            owner = db.query(MarketplaceCatalogLink).filter_by(
                restaurante_id=rid, provider="ifood", merchant_id=str(binding.merchant_id),
                external_path_key=str(external_item_uuid),
            ).first()
            if owner and (owner.item_kind != "product" or owner.local_id != prod.id):
                raise CatalogPublishConflict("Outro cadastro já utiliza este item do iFood.")
        if any(item.get("externalCode") == str(prod.id) and iid != external_item_uuid
               for iid, item in items_by_id.items()):
            raise CatalogPublishConflict("Produto já encontrado no iFood. Confira o vínculo antes de publicar.")

        include_groups = payload.get("include_option_groups", True)
        option_groups = _load_local_option_groups(db, rid, prod.id) if include_groups else ()

        draft = ItemUpsertDraft(
            category_id=category_uuid,
            name=str(payload.get("name") or prod.nome),
            price=channel_price,
            status=str(payload.get("status") or ("AVAILABLE" if prod.ativo else "UNAVAILABLE")).upper(),
            description=str(payload.get("description") if "description" in payload else (prod.descricao or "")),
            external_code=str(prod.id),
            image_url=image_url,
            item_id=external_item_uuid,
            context=context,
            context_overrides=tuple(parsed_overrides),
            option_groups=option_groups,
            shifts=tuple(payload.get("shifts") or ()),
        )
        req_spec = build_upsert_item_request(scope, draft)
        rev = _hash_plan([scope.binding_revision, str(cid), action, prod.id, req_spec, items_by_id.get(external_item_uuid)])
        return {
            "action": action,
            "catalog_id": str(cid),
            "environment": scope.environment,
            "preview_id": rev,
            "noop": False,
            "request_spec": req_spec,
            "local_product_id": prod.id,
            "summary": {
                "local_product_id": prod.id,
                "name": draft.name,
                "local_price": float(prod.preco or 0),
                "ifood_price": float(channel_price),
                "status": draft.status,
                "image_url": image_url,
                "option_groups_count": len(option_groups),
                "external_item_id": str(external_item_uuid) if external_item_uuid else None,
                "local_menu_unchanged": True,
            },
            "conflicts": [],
        }

    if action == "batch_update":
        raw_changes = payload.get("changes") or []
        if not isinstance(raw_changes, list) or not raw_changes:
            raise ValueError("Informe ao menos uma alteração no lote.")
        snapshots_by_item: dict[UUID, Any] = {}
        batch_changes: list[BatchChange] = []
        missing: list[str] = []
        for entry in raw_changes:
            try:
                iid = UUID(str(entry["external_item_id"]))
            except (KeyError, ValueError, TypeError):
                raise ValueError("external_item_id inválido no lote.") from None
            raw_item = items_by_id.get(iid)
            if raw_item is None:
                missing.append(str(iid))
                continue
            if iid not in snapshots_by_item:
                snapshots_by_item[iid] = snapshot(scope, iid, raw_item)
            ch_field: Literal["price", "status"] = "price" if entry.get("field") == "price" else "status"
            ch_ctx = str(entry.get("context") or "DEFAULT").strip().upper()
            ch_val = entry.get("value")
            batch_changes.append(BatchChange(item_id=iid, context=ch_ctx, field=ch_field, value=ch_val))
        if missing:
            raise CatalogItemNotFound(f"Itens não encontrados no catálogo iFood: {', '.join(missing[:5])}")
        plan = preview_batch_publish(scope, snapshots_by_item, batch_changes)
        return {
            "action": action,
            "catalog_id": str(cid),
            "environment": scope.environment,
            "preview_id": plan.revision,
            "noop": len(plan.items) == 0,
            "batch_plan": plan,
            "snapshots_by_item": snapshots_by_item,
            "summary": {
                "total_requested": len(batch_changes),
                "to_update": len(plan.items),
                "skipped_noop": len(plan.noop_item_ids),
                "local_menu_unchanged": True,
            },
            "conflicts": [],
        }

    raise ValueError(f"Ação de publicação não suportada: {action}")


def preview_catalog_publish(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    action: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Gera prévia read-only de publicação bidirecional no iFood (somente sandbox)."""
    if restaurant_id in {1, 6}:
        raise PermissionError("Operação comercial protegida: publicação automática bloqueada.")
    binding = _require_authorized_catalog_binding(db, restaurant_id=restaurant_id, merchant_id=merchant_id)
    if binding.environment != "test":
        raise PermissionError("Publicação de catálogo permitida apenas em ambiente de teste autorizado.")
    def fetch_state(api, mid):
        if action in {"create_simple_item", "create_grouped_item", "update_option_price", "update_option_status"}:
            _require_remote_test_marker(api, mid)
        return _fetch_remote_catalog_state(api, mid, strict=action in _DRAFT_ACTIONS)
    cid, contexts, categories, items_by_id = read_scoped(
        db, restaurant_id, "catalog", fetch_state, expected=merchant_id,
    )
    binding = _require_authorized_catalog_binding(db, restaurant_id=restaurant_id, merchant_id=merchant_id)
    prepared = _prepare_action_plan(
        db,
        rid=restaurant_id,
        binding=binding,
        cid=cid,
        contexts=contexts,
        categories=categories,
        items_by_id=items_by_id,
        action=action,
        payload=payload,
    )
    return {
        "action": prepared["action"],
        "catalog_id": prepared["catalog_id"],
        "environment": prepared["environment"],
        "preview_id": prepared["preview_id"],
        "noop": prepared["noop"],
        "summary": prepared["summary"],
        "conflicts": prepared["conflicts"],
        "requires_explicit_confirmation": True,
        **({"execution_blocked": True, "execution_block_reason": _DRAFT_BLOCK_REASON,
            "catalog_receipt": preview_receipt_info(binding)}
           if action in _DRAFT_ACTIONS else {}),
    }


def apply_catalog_publish(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    action: str,
    payload: dict[str, Any],
    preview_id: str,
    confirm_explicit: bool,
    operator_id: str | int | None = None,
) -> dict[str, Any]:
    """Publicação legada autorizada; os novos contratos continuam apenas prévia."""
    if action in _DRAFT_ACTIONS:
        # No configuration, feature flag or request parameter can activate this
        # candidate. A durable write claim and official protocol proof are pending.
        raise PermissionError(_DRAFT_BLOCK_REASON)
    return _apply_catalog_publish_motor(
        db, restaurant_id=restaurant_id, merchant_id=merchant_id, action=action,
        payload=payload, preview_id=preview_id, confirm_explicit=confirm_explicit,
        operator_id=operator_id, write_scope=write_scoped,
    )


def _apply_catalog_publish_motor(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    action: str,
    payload: dict[str, Any],
    preview_id: str,
    confirm_explicit: bool,
    write_scope,
    operator_id: str | int | None = None,
) -> dict[str, Any]:
    """Motor interno: candidatos só exercitados por transporte fake injetado em testes."""
    if confirm_explicit is not True:
        raise PermissionError("Confirmação explícita obrigatória antes de publicar no iFood.")
    if restaurant_id in {1, 6}:
        raise PermissionError("Operação comercial protegida: publicação automática bloqueada.")
    binding = _require_authorized_catalog_binding(db, restaurant_id=restaurant_id, merchant_id=merchant_id)
    if binding.environment != "test":
        raise PermissionError("Publicação de catálogo permitida apenas em ambiente de teste autorizado.")

    accepted = False

    def _send(api, request, operation):
        nonlocal accepted
        response = api.execute_catalog_write(request, operation)
        accepted = True
        return response

    def _execute(api, mid: UUID) -> dict[str, Any]:
        if action in {"create_simple_item", "create_grouped_item", "update_option_price", "update_option_status"}:
            _require_remote_test_marker(api, mid)
        cid, contexts, categories, items_by_id = _fetch_remote_catalog_state(api, mid, strict=action in _DRAFT_ACTIONS)
        prepared = _prepare_action_plan(
            db,
            rid=restaurant_id,
            binding=binding,
            cid=cid,
            contexts=contexts,
            categories=categories,
            items_by_id=items_by_id,
            action=action,
            payload=payload,
        )
        if prepared["conflicts"]:
            raise CatalogPublishConflict("Existem conflitos na prévia. Resolva antes de publicar.")
        if prepared["preview_id"] != preview_id:
            raise StalePreview("O catálogo remoto mudou desde a prévia. Gere uma nova prévia antes de publicar.")
        if prepared["noop"]:
            return {
                "action": action,
                "applied": False,
                "noop": True,
                "readback_status": "noop",
                "summary": prepared["summary"],
            }

        if action in {"update_price", "update_status"}:
            plan = prepared["plan"]
            req = confirmed_patch(plan, plan.before, confirmed_revision=preview_id)
            if req is None:
                return {"action": action, "applied": False, "noop": True, "readback_status": "noop", "summary": prepared["summary"]}
            _send(api, req, f"catalog_{action}")
            # Readback obrigatório após mutação
            rb_cid, rb_contexts, _, rb_items = _fetch_remote_catalog_state(api, mid)
            if rb_cid != cid:
                raise IfoodAPIError("catalog", "catalog_changed")
            rb_raw = rb_items.get(plan.before.item_id)
            observed = snapshot(_build_scope(restaurant_id, binding, rb_contexts), plan.before.item_id, rb_raw) if rb_raw else None
            rb_status = readback(plan, observed)
            return {
                "action": action,
                "applied": True,
                "noop": False,
                "readback_status": rb_status,
                "summary": prepared["summary"],
            }

        if action in {"update_option_price", "update_option_status"}:
            plan = prepared["option_plan"]
            _send(api, plan.request(), f"catalog_{action}")
            rb_cid, rb_contexts, rb_categories, _ = _fetch_remote_catalog_state(api, mid, strict=True)
            if rb_cid != cid:
                raise IfoodAPIError("catalog", "catalog_changed")
            rb_scope = _build_scope(restaurant_id, binding, rb_contexts)
            observed = find_option(rb_scope, rb_categories, plan.before.option_id)
            return {"action": action, "applied": True, "noop": False,
                "readback_status": option_readback(plan, observed),
                "summary": prepared["summary"]}

        if action == "create_category":
            _send(api, prepared["request_spec"], f"catalog_{action}")
            return {
                "action": action,
                "applied": True,
                "noop": False,
                "readback_status": "submitted",
                "summary": prepared["summary"],
            }

        if action in {"create_simple_item", "create_grouped_item"}:
            scope = prepared["scope"]
            summary = prepared["summary"]
            category_id = prepared["category_id"]
            if category_id is None:
                cat_response = _send(api, prepared["category_spec"], "catalog_create_category")
                try:
                    category_id = UUID(str(cat_response["id"]))
                except (KeyError, TypeError, ValueError):
                    raise IfoodAPIError("catalog_create_category", "missing_id") from None
                fresh_cid, fresh_contexts, fresh_categories, _ = _fetch_remote_catalog_state(api, mid, strict=True)
                if fresh_cid != cid or fresh_contexts != contexts or not any(
                    cat.get("id") == str(category_id) and cat.get("name") == summary["category_name"]
                    and cat.get("status") == "AVAILABLE" and cat.get("template") == "DEFAULT"
                    for cat in fresh_categories
                ):
                    raise IfoodAPIError("catalog_create_category", "readback_mismatch")
            uploaded = _send(api, prepared["upload"], "catalog_image_upload")
            image_path = validate_upload_path(scope, uploaded)
            iid, product_uid = prepared["item_id"], prepared["product_id"]
            group_draft = prepared["group_draft"]
            if group_draft:
                paths = {}
                for oid, upload in prepared["option_uploads"].items():
                    paths[oid] = validate_upload_path(scope, _send(api, upload, "catalog_option_image_upload"))
                spec = build_grouped_item(scope, category_id, iid, product_uid, summary["name"],
                    prepared["description"], summary["ifood_price"], prepared["local_product_id"], image_path,
                    group_draft, paths)
            else:
                spec = build_simple_item(scope, category_id, iid, product_uid, summary["name"],
                    prepared["description"], summary["ifood_price"], prepared["local_product_id"], image_path)
            _send(api, spec, f"catalog_{action}")
            after_cid, after_contexts, after_categories, after_items = _fetch_remote_catalog_state(api, mid, strict=True)
            observed = after_items.get(iid)
            category_ok = any(cat.get("id") == str(category_id) and cat.get("name") == summary["category_name"]
                and cat.get("status") == "AVAILABLE" and cat.get("template") == "DEFAULT"
                and observed in (cat.get("items") or []) for cat in after_categories)
            if group_draft:
                flat_path=f"/catalog/v2.0/merchants/{mid}/items/{iid}/flat"
                flat = api._json(api._get_response(flat_path, "catalog_grouped_flat"), "catalog_grouped_flat")
                if not (after_cid==cid and after_contexts==contexts and observed and category_ok
                        and observed.get("productId")==str(product_uid) and verify_grouped_flat(spec,flat)):
                    raise IfoodAPIError("catalog_create_grouped_item", "readback_mismatch")
                return {"action": action, "applied":True, "noop":False, "readback_status":"matched",
                    "external_item_id":str(iid), "local_product_id":prepared["local_product_id"],
                    "option_links":[{"local_id":o.local_id,"option_id":str(o.option_id),"name":o.name} for o in group_draft.options],
                    "summary":{**summary,"category_id":str(category_id),"image_uploaded":True}}
            if not (after_cid == cid and after_contexts == contexts and observed and category_ok
                    and observed.get("productId") == str(product_uid)
                    and observed.get("type", "DEFAULT") == "DEFAULT"
                    and not observed.get("optionGroups")
                    and observed.get("externalCode") == prepared["local_product_id"]
                    and observed.get("name") == summary["name"].strip()
                    and observed.get("status") == "AVAILABLE"
                    and observed.get("price") == {"value": summary["ifood_price"]}
                    and observed.get("imagePath") == image_path):
                raise IfoodAPIError("catalog_create_simple_item", "readback_mismatch")
            return {"action": action, "applied": True, "noop": False, "readback_status": "matched",
                "external_item_id": str(iid), "local_product_id": prepared["local_product_id"],
                "summary": {**summary, "category_id": str(category_id), "image_uploaded": True}}

        if action == "upsert_item":
            resp = _send(api, prepared["request_spec"], "catalog_upsert_item")
            body = prepared["request_spec"]["json"]
            sent = body["item"]
            response = resp if isinstance(resp, dict) else {}
            item = response.get("item") if isinstance(response.get("item"), dict) else response
            returned = item.get("id") or item.get("itemId")
            try:
                iid = UUID(str(returned or sent.get("id")))
            except ValueError:
                raise IfoodAPIError("catalog_upsert_item", "missing_id") from None
            if (not iid.int or (sent.get("id") and sent["id"] != str(iid))
                    or (not sent.get("id") and iid in items_by_id)
                    or any(item.get(key) not in (None, str(iid)) for key in ("id", "itemId"))):
                raise IfoodAPIError("catalog_upsert_item", "unexpected_id")
            # A 2xx and an ID alone cannot authorize a new product link.
            after_cid, _, after_categories, after_items = _fetch_remote_catalog_state(api, mid)
            observed = after_items.get(iid)
            category_ok = any(
                cat.get("id") == sent["categoryId"] and observed in (cat.get("items") or [])
                for cat in after_categories
            )
            if not (
                after_cid == cid and observed and category_ok
                and observed.get("externalCode") == sent["externalCode"]
                and observed.get("status") == sent["status"]
                and observed.get("name") == body["products"][0]["name"]
                and isinstance(observed.get("price"), dict)
                and observed["price"].get("value") == sent["price"]["value"]
            ):
                raise IfoodAPIError("catalog_upsert_item", "readback_mismatch")
            return {
                "action": action,
                "applied": True,
                "noop": False,
                "readback_status": "matched",
                "external_item_id": str(iid),
                "local_product_id": prepared["local_product_id"],
                "summary": prepared["summary"],
            }

        if action == "batch_update":
            plan = prepared["batch_plan"]
            reqs = confirmed_batch_requests(plan, prepared["snapshots_by_item"], confirmed_revision=preview_id)
            batch_ids: list[str] = []
            for idx, req in enumerate(reqs):
                resp = _send(api, req, f"catalog_batch_{idx}")
                if isinstance(resp, dict) and resp.get("batchId"):
                    batch_ids.append(str(resp["batchId"]))
            return {
                "action": action,
                "applied": True,
                "noop": False,
                "chunks_sent": len(reqs),
                "batch_ids": batch_ids,
                "readback_status": "submitted",
                "summary": prepared["summary"],
            }

        raise ValueError(f"Ação não suportada: {action}")

    try:
        result = write_scope(db, restaurant_id, "catalog", _execute, expected=merchant_id)
    except (IfoodAPIError, IfoodPilotBlocked, PermissionError, ValueError) as exc:
        # Let the reader register a 429 cooldown first. Once any write succeeded,
        # a failure on readback or on the next batch is not a rejected request.
        if not accepted:
            raise
        raise IfoodAPIError("catalog", "unconfirmed", retry_after=getattr(exc, "retry_after", None)) from None

    # Persistir/atualizar de-para MarketplaceCatalogLink quando item foi criado/atualizado com ID externo
    if action in {"upsert_item", "create_simple_item", "create_grouped_item"} and result.get("applied") and result.get("external_item_id"):
        ext_key = str(UUID(result["external_item_id"]))
        local_pid = str(result["local_product_id"])
        clean_mid = str(merchant_id).strip()
        existing = (
            db.query(MarketplaceCatalogLink)
            .filter_by(
                restaurante_id=restaurant_id,
                provider="ifood",
                merchant_id=clean_mid,
                external_path_key=ext_key,
            )
            .first()
        )
        now = _utc_now()
        if existing is None:
            db.add(
                MarketplaceCatalogLink(
                    id=str(uuid.uuid4()),
                    restaurante_id=restaurant_id,
                    provider="ifood",
                    merchant_id=clean_mid,
                    external_path_key=ext_key,
                    item_kind="product",
                    local_id=local_pid,
                    external_name=str(result["summary"].get("name") or "")[:200],
                    external_code=local_pid[:128],
                    confirmed_by_operator_id=str(operator_id) if operator_id is not None else None,
                    created_at=now,
                    updated_at=now,
                )
            )
        else:
            if existing.item_kind != "product" or existing.local_id != local_pid:
                raise IfoodAPIError("catalog_upsert_item", "link_changed")
            existing.external_name = str(result["summary"].get("name") or existing.external_name or "")[:200]
            existing.confirmed_by_operator_id = str(operator_id) if operator_id is not None else existing.confirmed_by_operator_id
            existing.updated_at = now
        if action == "create_grouped_item":
            for option in result["option_links"]:
                opt_path = f"{ext_key}/{UUID(option['option_id'])}"
                if db.query(MarketplaceCatalogLink).filter_by(restaurante_id=restaurant_id, provider="ifood",
                    merchant_id=clean_mid, external_path_key=opt_path).first():
                    raise IfoodAPIError("catalog_create_grouped_item", "link_changed")
                db.add(MarketplaceCatalogLink(id=str(uuid.uuid4()), restaurante_id=restaurant_id,
                    provider="ifood", merchant_id=clean_mid, external_path_key=opt_path, item_kind="option",
                    local_id=option["local_id"], external_name=option["name"][:200],
                    confirmed_by_operator_id=str(operator_id) if operator_id is not None else None,
                    created_at=now, updated_at=now))
        db.flush()

    return result


def get_catalog_batch_status(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    batch_id: str,
) -> dict[str, Any]:
    """Consulta o status de um lote de catálogo no iFood (GET /batch/{batchId})."""
    _require_authorized_catalog_binding(db, restaurant_id=restaurant_id, merchant_id=merchant_id)
    clean_batch = str(batch_id or "").strip()
    if not clean_batch or len(clean_batch) > 128 or any(c in clean_batch for c in "/?&# "):
        raise ValueError("Identificador de lote inválido.")

    def _read_batch(api, mid: UUID) -> dict[str, Any]:
        resp = api._get_response(f"/catalog/v2.0/merchants/{mid}/batch/{clean_batch}", "catalog_batch_status")
        data = api._json(resp, "catalog_batch_status")
        if not isinstance(data, dict):
            raise IfoodAPIError("catalog_batch_status", "invalid_response")
        return data

    return read_scoped(db, restaurant_id, "catalog", _read_batch, expected=merchant_id)
