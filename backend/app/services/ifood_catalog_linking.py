"""Fila de pendências de vínculo de catálogo e prévia de importação autorizada."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from typing import Any, Optional
import uuid
from uuid import UUID

from sqlalchemy.orm import Session

from ..adapters.orders.ifood_catalog_mapping import (
    IfoodCatalogLink,
    IfoodCatalogMapping,
    IfoodCatalogMappingError,
    resolve_ifood_catalog,
)
from ..adapters.orders.ifood_order_payload import IfoodOrder
from ..catalog_addons import effective_modifier_rules_and_groups_for_validation, normalize_catalog_name
from .catalog_draft_import import save_draft
from ..models import (
    Categoria,
    GrupoModificador,
    ProdutoGrupoModificador,
    IfoodInboxEvent,
    MarketplaceCatalogLink,
    MarketplaceCatalogPendingItem,
    MarketplaceMerchantBinding,
    OpcaoModificador,
    Produto,
)


class IfoodCatalogLinkPending(ValueError):
    """Durable operator follow-up in an explicitly enabled iFood pilot."""

    def __init__(self, path_key: str):
        super().__init__(path_key)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _normalize_path_key(raw_path: str | tuple[UUID, ...]) -> str:
    if isinstance(raw_path, tuple):
        parts = [str(p) for p in raw_path]
    else:
        parts = [p.strip() for p in str(raw_path or "").split("/") if p.strip()]
    if not 1 <= len(parts) <= 3:
        raise ValueError("Caminho externo deve conter de 1 a 3 UUIDs.")
    uuids = [str(UUID(part)) for part in parts]
    return "/".join(uuids)


def _infer_kind(path_key: str) -> str:
    depth = len(path_key.split("/"))
    if depth == 1:
        return "product"
    if depth == 2:
        return "option"
    return "customization"


def _suggest_local_match(
    *,
    external_name: str,
    external_code: Optional[str],
    item_kind: str,
    products: list[Produto],
    modifiers: list[OpcaoModificador],
) -> tuple[Optional[str], Optional[str], float]:
    """Sugere candidato por SKU/nome/similaridade, nunca confirmando sozinho."""
    candidates: list[tuple[str, str]] = (
        [(str(p.id), str(p.nome or "")) for p in products]
        if item_kind == "product"
        else [(str(m.id), str(m.nome or "")) for m in modifiers]
    )
    clean_code = str(external_code or "").strip().casefold()
    if clean_code:
        for cid, cname in candidates:
            if cid.strip().casefold() == clean_code:
                return cid, "sku_id_match", 1.0

    clean_name = " ".join(str(external_name or "").strip().casefold().split())
    if not clean_name:
        return None, None, 0.0

    best_id: Optional[str] = None
    best_score = 0.0
    for cid, cname in candidates:
        norm_cname = " ".join(cname.strip().casefold().split())
        if norm_cname == clean_name:
            return cid, "exact_name_suggestion", 1.0
        score = SequenceMatcher(None, clean_name, norm_cname).ratio()
        if score > best_score:
            best_score = score
            best_id = cid

    if best_score >= 0.65 and best_id is not None:
        return best_id, "similarity_suggestion", round(best_score, 2)
    return None, None, 0.0


def load_catalog_mapping_for_merchant(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    provider: str = "ifood",
) -> IfoodCatalogMapping:
    rows = (
        db.query(MarketplaceCatalogLink)
        .filter(
            MarketplaceCatalogLink.restaurante_id == restaurant_id,
            MarketplaceCatalogLink.provider == provider,
            MarketplaceCatalogLink.merchant_id == str(merchant_id).strip(),
        )
        .all()
    )
    links = tuple(
        IfoodCatalogLink(
            path=tuple(UUID(part) for part in row.external_path_key.split("/")),
            local_id=row.local_id,
        )
        for row in rows
    )
    return IfoodCatalogMapping(
        restaurant_id=restaurant_id,
        merchant_id=UUID(str(merchant_id).strip()),
        links=links,
    )


def resolve_order_or_queue_pending(
    db: Session,
    *,
    order: IfoodOrder,
    restaurant_id: int,
    provider: str = "ifood",
    mapping: IfoodCatalogMapping | None = None,
):
    """Tenta resolver o pedido via resolve_ifood_catalog; se faltar vínculo, registra na fila."""
    merchant_str = str(order.merchant_id)
    mapping = mapping if mapping is not None else load_catalog_mapping_for_merchant(
        db, restaurant_id=restaurant_id, merchant_id=merchant_str, provider=provider,
    )
    try:
        return resolve_ifood_catalog(order, mapping, restaurant_id=restaurant_id)
    except IfoodCatalogMappingError as exc:
        if exc.code in {"missing_link", "ambiguous_link"} and exc.path:
            path_key = _normalize_path_key(exc.path)
            ext_name = _find_name_in_order(order, exc.path)
            ext_code = _find_code_in_order(order, exc.path)
            record_pending_catalog_item(
                db,
                restaurant_id=restaurant_id,
                merchant_id=merchant_str,
                external_path_key=path_key,
                external_name=ext_name,
                external_code=ext_code,
                external_order_id=str(order.id),
                error_code=exc.code,
                provider=provider,
            )
        raise


def _find_name_in_order(order: IfoodOrder, path: tuple[UUID, ...]) -> str:
    for item in order.items:
        if len(path) == 1 and item.id == path[0]:
            return item.name
        if item.id == path[0]:
            for opt in item.options:
                if len(path) == 2 and opt.id == path[1]:
                    return opt.name
                if opt.id == path[1]:
                    for cust in opt.customizations:
                        if len(path) == 3 and cust.id == path[2]:
                            return cust.name
    return "Item externo sem descrição"


def _find_code_in_order(order: IfoodOrder, path: tuple[UUID, ...]) -> Optional[str]:
    for item in order.items:
        if len(path) == 1 and item.id == path[0]:
            return item.external_code
        if item.id == path[0]:
            for opt in item.options:
                if len(path) == 2 and opt.id == path[1]:
                    return opt.external_code
                if opt.id == path[1]:
                    for cust in opt.customizations:
                        if len(path) == 3 and cust.id == path[2]:
                            return cust.external_code
    return None


def record_pending_catalog_item(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    external_path_key: str,
    external_name: str,
    external_code: Optional[str] = None,
    external_order_id: Optional[str] = None,
    error_code: str = "missing_link",
    provider: str = "ifood",
) -> MarketplaceCatalogPendingItem:
    clean_path = _normalize_path_key(external_path_key)
    clean_merchant = str(merchant_id).strip()
    now = _utc_now()
    row = (
        db.query(MarketplaceCatalogPendingItem)
        .filter(
            MarketplaceCatalogPendingItem.restaurante_id == restaurant_id,
            MarketplaceCatalogPendingItem.provider == provider,
            MarketplaceCatalogPendingItem.merchant_id == clean_merchant,
            MarketplaceCatalogPendingItem.external_path_key == clean_path,
        )
        .first()
    )
    if row is None:
        row = MarketplaceCatalogPendingItem(
            id=str(uuid.uuid4()),
            restaurante_id=restaurant_id,
            provider=provider,
            merchant_id=clean_merchant,
            external_path_key=clean_path,
            item_kind=_infer_kind(clean_path),
            external_order_id=external_order_id,
            external_name=external_name[:200],
            external_code=external_code,
            error_code=error_code,
            status="pending",
            occurrences=1,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
    else:
        row.occurrences = int(row.occurrences or 0) + 1
        row.external_order_id = external_order_id or row.external_order_id
        row.external_name = external_name[:200] or row.external_name
        row.error_code = error_code
        row.status = "pending"
        row.updated_at = now
    db.flush()
    return row


def _require_link_scope(db: Session, restaurant_id: int, provider: str, clean_merchant: str, *, write: bool = False) -> None:
    # Recheck even when the operator already previewed the batch. A local
    # link can resume a pending order, but it does not import a catalog.
    if provider == "ifood":
        bindings = db.query(MarketplaceMerchantBinding).filter_by(
            restaurante_id=restaurant_id, provider=provider, active=True,
        ).populate_existing().with_for_update(read=not write).limit(2).all()
        if not clean_merchant or len(bindings) != 1 or bindings[0].merchant_id != clean_merchant:
            raise ValueError("Confirme a loja iFood vinculada a este restaurante antes de mapear os itens.")
        binding = bindings[0]
        modules = binding.authorized_modules
        if (
            binding.environment not in ("test", "production")
            or binding.auto_accept is not False
            or binding.authorization_status != "authorized"
            or not isinstance(modules, dict)
            or modules.get("events") is not True
            or modules.get("order") is not True
        ):
            raise ValueError("Para vincular itens, confirme o aceite manual e as autorizações Order e Events.")


def list_catalog_linking_state(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: Optional[str] = None,
    provider: str = "ifood",
) -> dict[str, Any]:
    _require_link_scope(db, restaurant_id, provider, str(merchant_id or "").strip())
    products = (
        db.query(Produto)
        .filter(Produto.restaurante_id == restaurant_id, Produto.ativo.is_(True))
        .order_by(Produto.nome.asc())
        .all()
    )
    modifiers = (
        db.query(OpcaoModificador)
        .filter(OpcaoModificador.restaurante_id == restaurant_id, OpcaoModificador.ativo.is_(True),
                OpcaoModificador.arquivada.is_(False))
        .order_by(OpcaoModificador.nome.asc())
        .all()
    )

    # UI C2 photo intake: expose group-specific choices (including paused non-archived),
    # while the existing local_modifiers association list stays active-only.
    test_binding = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=restaurant_id,
        provider="ifood", merchant_id=str(merchant_id or ""), active=True, environment="test",
        authorization_status="authorized").first() if provider=="ifood" and restaurant_id not in {1,6} else None
    show_group_metadata = bool(test_binding and isinstance(test_binding.authorized_modules,dict)
        and test_binding.authorized_modules.get("catalog") is True)
    product_ids = [p.id for p in products] if show_group_metadata else []
    product_groups = db.query(ProdutoGrupoModificador).filter(
        ProdutoGrupoModificador.restaurante_id == restaurant_id,
        ProdutoGrupoModificador.produto_id.in_(product_ids),
    ).all() if product_ids else []
    group_ids = {row.grupo_id for row in product_groups}
    groups = {row.id: row for row in db.query(GrupoModificador).filter(
        GrupoModificador.restaurante_id == restaurant_id, GrupoModificador.id.in_(group_ids),
    ).all()} if group_ids else {}
    choices = db.query(OpcaoModificador).filter(OpcaoModificador.restaurante_id == restaurant_id,
        OpcaoModificador.grupo_id.in_(group_ids), OpcaoModificador.arquivada.is_(False)).order_by(OpcaoModificador.nome.asc()).all() if group_ids else []
    options_by_group = {}
    for choice in choices:
        options_by_group.setdefault(choice.grupo_id,[]).append({"id":str(choice.id),"nome":choice.nome,
            "preco":float(choice.preco_adicional or 0),"ativo":bool(choice.ativo)})
    grouped_by_product = {}
    for row in product_groups:
        grp = groups.get(row.grupo_id)
        if grp:
            grouped_by_product.setdefault(str(row.produto_id),[]).append({"nome":grp.nome,"options":options_by_group.get(grp.id,[])})

    pending_q = db.query(MarketplaceCatalogPendingItem).filter(
        MarketplaceCatalogPendingItem.restaurante_id == restaurant_id,
        MarketplaceCatalogPendingItem.provider == provider,
        MarketplaceCatalogPendingItem.status != "resolved",
    )
    links_q = db.query(MarketplaceCatalogLink).filter(
        MarketplaceCatalogLink.restaurante_id == restaurant_id,
        MarketplaceCatalogLink.provider == provider,
    )
    if merchant_id:
        clean_mid = str(merchant_id).strip()
        pending_q = pending_q.filter(MarketplaceCatalogPendingItem.merchant_id == clean_mid)
        links_q = links_q.filter(MarketplaceCatalogLink.merchant_id == clean_mid)

    pending_rows = pending_q.order_by(MarketplaceCatalogPendingItem.updated_at.desc()).all()
    link_rows = links_q.order_by(MarketplaceCatalogLink.updated_at.desc()).all()

    # Reuse the exact product/group inheritance used by order validation.
    roots = {link.external_path_key: str(link.local_id) for link in link_rows if link.item_kind == "product"}
    root_products = {roots.get(row.external_path_key.split("/")[0]) for row in pending_rows if row.item_kind != "product"}
    allowed_groups, _, _ = effective_modifier_rules_and_groups_for_validation(
        db, restaurant_id, [product for product in products if str(product.id) in root_products],
    )
    pending_payload = []
    for row in pending_rows:
        allowed_modifiers = [
            mod for mod in modifiers
            if str(mod.grupo_id) in allowed_groups.get(roots.get(row.external_path_key.split("/")[0]), ())
        ] if row.item_kind != "product" else modifiers
        sug_id, sug_reason, sug_score = _suggest_local_match(
            external_name=row.external_name,
            external_code=row.external_code,
            item_kind=row.item_kind,
            products=products,
            modifiers=allowed_modifiers,
        )
        pending_payload.append({
            "id": row.id,
            "merchant_id": row.merchant_id,
            "external_path_key": row.external_path_key,
            "item_kind": row.item_kind,
            "external_order_id": row.external_order_id,
            "external_name": row.external_name,
            "external_code": row.external_code,
            "error_code": row.error_code,
            "status": row.status,
            "occurrences": row.occurrences,
            "suggested_local_id": sug_id,
            "suggested_reason": sug_reason,
            "suggested_score": sug_score,
            "auto_confirmed": False,  # Sugestão nunca confirma sozinha
        })

    return {
        "pending_items": pending_payload,
        "links": [
            {
                "id": link.id,
                "merchant_id": link.merchant_id,
                "external_path_key": link.external_path_key,
                "item_kind": link.item_kind,
                "local_id": link.local_id,
                "external_name": link.external_name,
                "external_code": link.external_code,
            }
            for link in link_rows
        ],
        "local_products": [{"id": str(p.id), "nome": p.nome, "preco": float(p.preco or 0),
            **({"grouped_options": grouped_by_product.get(str(p.id),[])} if show_group_metadata else {})} for p in products],
        "local_modifiers": [{"id": str(m.id), "nome": m.nome, "preco": float(m.preco_adicional or 0)} for m in modifiers],
    }


def preview_batch_catalog_links(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    entries: list[dict[str, Any]],
    provider: str = "ifood",
    allow_overwrite: bool = False,
    _lock_for_apply: bool = False,
) -> dict[str, Any]:
    clean_merchant = str(merchant_id or "").strip()
    if not clean_merchant:
        raise ValueError("merchant_id é obrigatório para prévia de vínculos.")

    _require_link_scope(db, restaurant_id, provider, clean_merchant, write=_lock_for_apply)
    return _preview_catalog_links_for_checked_scope(
        db, restaurant_id=restaurant_id, clean_merchant=clean_merchant, entries=entries,
        provider=provider, allow_overwrite=allow_overwrite,
    )


def _preview_catalog_links_for_checked_scope(
    db: Session, *, restaurant_id: int, clean_merchant: str,
    entries: list[dict[str, Any]], provider: str, allow_overwrite: bool,
) -> dict[str, Any]:
    """Read-only projection. The service caller must independently authorize and lock the exact scope."""
    existing_links = {
        row.external_path_key: row
        for row in db.query(MarketplaceCatalogLink).filter(
            MarketplaceCatalogLink.restaurante_id == restaurant_id,
            MarketplaceCatalogLink.provider == provider,
            MarketplaceCatalogLink.merchant_id == clean_merchant,
        ).populate_existing().all()
    }
    valid_products = {
        str(row.id): row for row in db.query(Produto).filter(
            Produto.restaurante_id == restaurant_id, Produto.ativo.is_(True),
        ).populate_existing().all()
    }
    valid_modifiers = {
        str(row.id): row for row in db.query(OpcaoModificador).filter(
            OpcaoModificador.restaurante_id == restaurant_id, OpcaoModificador.ativo.is_(True),
            OpcaoModificador.arquivada.is_(False),
        ).populate_existing().all()
    }

    to_create: list[dict[str, Any]] = []
    unchanged: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []
    seen_paths: set[str] = set()

    for entry in entries:
        try:
            path_key = _normalize_path_key(entry.get("external_path_key", ""))
        except ValueError as exc:
            conflicts.append({"external_path_key": entry.get("external_path_key"), "reason": str(exc)})
            continue

        local_id = str(entry.get("local_id") or "").strip()
        kind = _infer_kind(path_key)
        if not local_id:
            conflicts.append({"external_path_key": path_key, "reason": "local_id_required"})
            continue
        if kind == "product" and local_id not in valid_products:
            conflicts.append({"external_path_key": path_key, "local_id": local_id, "reason": "local_product_not_found"})
            continue
        if kind != "product" and local_id not in valid_modifiers:
            conflicts.append({"external_path_key": path_key, "local_id": local_id, "reason": "local_modifier_not_found"})
            continue
        if path_key in seen_paths:
            conflicts.append({"external_path_key": path_key, "local_id": local_id, "reason": "duplicate_in_batch"})
            continue
        seen_paths.add(path_key)

        prev = existing_links.get(path_key)
        if prev is not None:
            if prev.local_id == local_id:
                unchanged.append({"external_path_key": path_key, "local_id": local_id, "item_kind": kind})
            else:
                conflicts.append({
                    "external_path_key": path_key,
                    "local_id": local_id,
                    "existing_local_id": prev.local_id,
                    "reason": "already_linked_to_different_local_item",
                })
            continue

        to_create.append({
            "external_path_key": path_key,
            "local_id": local_id,
            "item_kind": kind,
            "external_name": entry.get("external_name"),
            "external_code": entry.get("external_code"),
        })

    if provider == "ifood":
        # Project only valid proposed writes, so the order of paths in a
        # batch does not matter. Existing roots stay authoritative unless an
        # explicitly allowed overwrite is being previewed.
        overwrites = [
            row for row in conflicts
            if allow_overwrite and row.get("reason") == "already_linked_to_different_local_item"
        ]
        proposed = [*to_create, *unchanged, *overwrites]
        roots = {
            path: str(link.local_id) for path, link in existing_links.items()
            if link.item_kind == "product"
        }
        root_changes = {
            row["external_path_key"]: row["local_id"] for row in [*to_create, *overwrites]
            if _infer_kind(row["external_path_key"]) == "product"
        }
        roots.update(root_changes)
        requested_children = {
            row["external_path_key"]: row["local_id"] for row in proposed
            if _infer_kind(row["external_path_key"]) != "product"
        }
        # A product overwrite must also preserve every already-linked child.
        # A same-batch explicit remapping can repair a child's group.
        existing_children = {
            path: str(link.local_id) for path, link in existing_links.items()
            if link.item_kind != "product" and path.split("/")[0] in root_changes
        }
        checked_children = {**existing_children, **requested_children}
        related_roots = {roots.get(path.split("/")[0]) for path in checked_children}
        groups, _, _ = effective_modifier_rules_and_groups_for_validation(
            db, restaurant_id, [valid_products[pid] for pid in related_roots if pid in valid_products],
        )
        invalid_children = {}
        for path, local_id in checked_children.items():
            pid = roots.get(path.split("/")[0])
            if pid not in valid_products:
                invalid_children[path] = "parent_product_link_required"
            elif (
                local_id not in valid_modifiers
                or str(valid_modifiers[local_id].grupo_id) not in groups.get(pid, ())
            ):
                invalid_children[path] = "modifier_not_in_product_group"
        if invalid_children:
            to_create = [row for row in to_create if row["external_path_key"] not in invalid_children]
            unchanged = [row for row in unchanged if row["external_path_key"] not in invalid_children]
            conflicts = [row for row in conflicts if row["external_path_key"] not in invalid_children]
            conflicts.extend(
                {"external_path_key": path, "local_id": checked_children[path], "reason": reason}
                for path, reason in invalid_children.items()
            )

    return {"new": to_create, "existing": unchanged, "conflicts": conflicts}


def apply_batch_catalog_links(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    entries: list[dict[str, Any]],
    operator_id: Optional[str | int] = None,
    allow_overwrite: bool = False,
    provider: str = "ifood",
) -> dict[str, Any]:
    from .ifood_catalog_receipt import guard_mapping_mutation
    guard_mapping_mutation(db, restaurant_id, str(merchant_id or "").strip(), entries, provider=provider)
    preview = preview_batch_catalog_links(
        db,
        restaurant_id=restaurant_id,
        merchant_id=merchant_id,
        entries=entries,
        provider=provider,
        allow_overwrite=allow_overwrite,
        _lock_for_apply=True,
    )
    blocking = [
        c for c in preview["conflicts"]
        if not (allow_overwrite and c.get("reason") == "already_linked_to_different_local_item")
    ]
    if blocking:
        if any(c.get("reason") in ("parent_product_link_required", "modifier_not_in_product_group") for c in blocking):
            raise ValueError("Confira o vínculo do produto e escolha um complemento ativo de um grupo deste produto.")
        raise ValueError(f"Conflitos encontrados na prévia ({len(blocking)}). Resolva antes de aplicar.")

    clean_merchant = str(merchant_id).strip()
    now = _utc_now()
    applied = 0

    for item in preview["new"]:
        db.add(
            MarketplaceCatalogLink(
                id=str(uuid.uuid4()),
                restaurante_id=restaurant_id,
                provider=provider,
                merchant_id=clean_merchant,
                external_path_key=item["external_path_key"],
                item_kind=item["item_kind"],
                local_id=item["local_id"],
                external_name=item.get("external_name"),
                external_code=item.get("external_code"),
                confirmed_by_operator_id=str(operator_id) if operator_id is not None else None,
                created_at=now,
                updated_at=now,
            )
        )
        applied += 1

    if allow_overwrite:
        for conflict in preview["conflicts"]:
            if conflict.get("reason") == "already_linked_to_different_local_item":
                row = (
                    db.query(MarketplaceCatalogLink)
                    .filter(
                        MarketplaceCatalogLink.restaurante_id == restaurant_id,
                        MarketplaceCatalogLink.provider == provider,
                        MarketplaceCatalogLink.merchant_id == clean_merchant,
                        MarketplaceCatalogLink.external_path_key == conflict["external_path_key"],
                    )
                    .first()
                )
                if row is not None:
                    row.local_id = conflict["local_id"]
                    row.confirmed_by_operator_id = str(operator_id) if operator_id is not None else None
                    row.updated_at = now
                    applied += 1

    resolved_paths = [i["external_path_key"] for i in preview["new"] + preview["existing"]]
    if allow_overwrite:
        resolved_paths.extend(c["external_path_key"] for c in preview["conflicts"])
    if resolved_paths:
        if provider == "ifood":
            db.query(IfoodInboxEvent).filter(
                IfoodInboxEvent.restaurante_id == restaurant_id,
                IfoodInboxEvent.merchant_id == clean_merchant,
                IfoodInboxEvent.processing_status == "needs_review",
                IfoodInboxEvent.last_error.in_([f"IfoodCatalogLinkPending: {path}" for path in resolved_paths]),
            ).update({"processing_status": "pending", "next_attempt_at": now, "last_error": None},
                     synchronize_session=False)
        db.query(MarketplaceCatalogPendingItem).filter(
            MarketplaceCatalogPendingItem.restaurante_id == restaurant_id,
            MarketplaceCatalogPendingItem.provider == provider,
            MarketplaceCatalogPendingItem.merchant_id == clean_merchant,
            MarketplaceCatalogPendingItem.external_path_key.in_(resolved_paths),
        ).update({"status": "resolved", "updated_at": now}, synchronize_session=False)

    db.flush()
    return {"applied": applied, "existing": len(preview["existing"]), "conflicts": 0}


def _require_authorized_catalog_binding(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    provider: str = "ifood",
) -> MarketplaceMerchantBinding:
    clean_merchant = str(merchant_id or "").strip()
    binding = (
        db.query(MarketplaceMerchantBinding)
        .filter(
            MarketplaceMerchantBinding.restaurante_id == restaurant_id,
            MarketplaceMerchantBinding.provider == provider,
            MarketplaceMerchantBinding.merchant_id == clean_merchant,
            MarketplaceMerchantBinding.active.is_(True),
        )
        .populate_existing().with_for_update()
        .first()
    )
    if binding is None or binding.authorization_status != "authorized":
        raise PermissionError("Loja sem vínculo autorizado para importação de catálogo.")
    modules = binding.authorized_modules if isinstance(binding.authorized_modules, dict) else {}
    if modules.get("catalog") is not True:
        raise PermissionError("Módulo Catalog não autorizado para esta loja no iFood.")
    return binding


def preview_authorized_catalog_import(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    items: list[dict[str, Any]],
    provider: str = "ifood",
) -> dict[str, Any]:
    """Gera prévia de novos, existentes e conflitos apenas com Catalog autorizado."""
    _require_authorized_catalog_binding(
        db, restaurant_id=restaurant_id, merchant_id=merchant_id, provider=provider,
    )
    clean_merchant = str(merchant_id).strip()
    existing_links = {
        row.external_path_key: row
        for row in db.query(MarketplaceCatalogLink).filter(
            MarketplaceCatalogLink.restaurante_id == restaurant_id,
            MarketplaceCatalogLink.provider == provider,
            MarketplaceCatalogLink.merchant_id == clean_merchant,
        ).all()
    }
    products = {
        str(p.id): p for p in db.query(Produto).filter_by(restaurante_id=restaurant_id).all()
    }
    product_names = {normalize_catalog_name(p.nome) for p in products.values()}
    categories: dict[str, list[Categoria]] = {}
    for cat in db.query(Categoria).filter_by(restaurante_id=restaurant_id).all():
        categories.setdefault(normalize_catalog_name(cat.nome), []).append(cat)

    result: dict[str, list[dict[str, Any]]] = {
        "new": [], "existing": [], "updates": [], "conflicts": [], "unavailable": [], "unlinked": [],
    }
    seen_paths: set[str] = set()
    duplicated_paths: set[str] = set()
    for raw in items:
        path_key = _normalize_path_key(raw.get("external_path_key", ""))
        name = " ".join(raw["name"].split()) if isinstance(raw.get("name"), str) else ""

        def flag(reason: str, bucket: str = "conflicts") -> None:
            result[bucket].append({"external_path_key": path_key, "reason": reason, "name": name[:200]})

        if path_key in seen_paths:
            duplicated_paths.add(path_key)
            flag("duplicate_in_batch")
            continue
        seen_paths.add(path_key)
        if _infer_kind(path_key) != "product":
            flag("modifier_path_requires_manual_link")
            continue
        # The order adapter resolves items[].id, never productId or externalCode.
        if ("item_id" in raw and _normalize_path_key(raw.get("item_id")) != path_key) or (
            ("product_id" in raw or "productId" in raw) and "item_id" not in raw
        ):
            flag("item_id_mismatch")
            continue
        if raw.get("available", True) is not True or raw.get("status", "AVAILABLE") != "AVAILABLE":
            flag("unavailable", "unavailable")
            continue
        if any(raw.get(k) for k in (
            "options", "option_groups", "optionGroups", "combos", "contexts", "contextModifiers",
        )) or raw.get("type", "DEFAULT") != "DEFAULT":
            flag("structure_requires_review", "unlinked")
            continue
        norm_name = normalize_catalog_name(name)
        if not norm_name or len(name) > 200:
            flag("invalid_name")
            continue
        try:
            amount = Decimal(str(raw.get("price")))
            if not amount.is_finite() or not 0 < amount < 10**12 or amount.quantize(Decimal("0.01")) != amount:
                raise InvalidOperation
        except InvalidOperation:
            flag("invalid_price")
            continue
        price = float(amount)
        code = raw.get("external_code")
        description = raw.get("description", "")
        if isinstance(description, str):
            description = description.strip()
        if (code is not None and (not isinstance(code, str) or len(code) > 128)) or not isinstance(description, str):
            flag("invalid_metadata")
            continue
        item = {"external_path_key": path_key, "name": name, "price": price}
        if path_key in existing_links:
            local = products.get(existing_links[path_key].local_id)
            if local is None:
                flag("missing_local_product", "unlinked")
                continue
            changes = {}
            for field, current, incoming in (
                ("name", local.nome, name), ("price", local.preco, price),
                ("description", local.descricao or "", description),
            ):
                if field in raw and current != incoming:
                    changes[field] = {"local": current, "external": incoming}
            result["updates" if changes else "existing"].append({
                **item, "local_id": local.id, "changes": changes,
            })
            continue
        if norm_name in product_names:
            flag("local_product_same_name_exists")
            continue
        category = raw.get("category_name", "")
        category = " ".join(category.split()) if isinstance(category, str) else ""
        category_key = normalize_catalog_name(category)
        matching = categories.get(category_key, [])
        if not category_key or len(category) > 120 or len(matching) > 1 or (matching and matching[0].marmitaria_tamanho):
            flag("category_requires_review", "unlinked")
            continue
        product_names.add(norm_name)
        image_url = raw.get("image_url")
        if image_url is not None and not isinstance(image_url, str):
            image_url = None
        result["new"].append({
            **item, "external_code": code, "description": description.strip(),
            "image_url": image_url or "",
            "category_name": matching[0].nome if matching else category,
            "category_id": matching[0].id if matching else None,
        })
    if duplicated_paths:
        result["new"] = [r for r in result["new"] if r["external_path_key"] not in duplicated_paths]
    return result


def apply_authorized_catalog_import(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    items: list[dict[str, Any]],
    operator_id: Optional[str | int] = None,
    provider: str = "ifood",
) -> dict[str, Any]:
    from .ifood_catalog_receipt import guard_mapping_mutation
    guard_mapping_mutation(db, restaurant_id, str(merchant_id or "").strip(), items, provider=provider)
    preview = preview_authorized_catalog_import(
        db,
        restaurant_id=restaurant_id,
        merchant_id=merchant_id,
        items=items,
        provider=provider,
    )
    if any(preview[key] for key in ("conflicts", "unavailable", "unlinked", "updates")):
        raise ValueError("Importação bloqueada: existem conflitos na prévia que exigem decisão manual.")

    if not preview["new"]:
        return {"created": 0, "skipped_existing": len(preview["existing"]), "conflicts": 0}

    clean_merchant = str(merchant_id).strip()
    now = _utc_now()
    # Reuse the additive writer. A marketplace draft has no local menu
    # assigned until the operator reviews it. Never infer a print destination.
    categories = {}
    drafts = []
    for item in preview["new"]:
        key = normalize_catalog_name(item["category_name"])
        category_id = item["category_id"]
        if not category_id:
            category = categories.setdefault(key, {
                "id": f"cat-{uuid.uuid4().hex}", "nome": item["category_name"], "destino_impressao": "NENHUM",
            })
            category_id = category["id"]
        drafts.append({
            "acao": "criar_pausado", "id": f"prod-{uuid.uuid4().hex}", "nome": item["name"],
            "descricao": item["description"], "imagem": item.get("image_url") or "",
            "categoria_id": category_id, "preco": str(item["price"]),
        })
    ids = save_draft(db, restaurant_id, {
        "cardapio": {"id": None}, "novas_categorias": list(categories.values()), "itens": drafts,
    })
    for item, prod_id in zip(preview["new"], ids, strict=True):
        db.add(
            MarketplaceCatalogLink(
                id=str(uuid.uuid4()),
                restaurante_id=restaurant_id,
                provider=provider,
                merchant_id=clean_merchant,
                external_path_key=item["external_path_key"],
                item_kind="product",
                local_id=prod_id,
                external_name=item["name"],
                external_code=item.get("external_code"),
                confirmed_by_operator_id=str(operator_id) if operator_id is not None else None,
                created_at=now,
                updated_at=now,
            )
        )

    db.flush()
    return {
        "created": len(ids),
        "skipped_existing": len(preview["existing"]),
        "conflicts": 0,
    }
