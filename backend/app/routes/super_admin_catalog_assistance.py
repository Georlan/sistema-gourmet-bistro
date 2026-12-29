from __future__ import annotations
from ..services.super_admin_rbac import (
    require_super_admin_permission, issue_impact_confirmation_token, verify_impact_confirmation_token,
)

import datetime
import hashlib
import json
from typing import Any, Literal, Union
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from ..catalog_assistance import catalog_assistance_requests, utc_now
from ..database import SessionLocal, tenant_session_scope
from ..models import (
    Cardapio, Categoria, ConfiguracaoRestaurante, Produto, ProdutoFamilia, Restaurante, SuperAdminAuditLog,
)
from ..catalog_addons import effective_modifier_payloads_by_product, lock_catalog
from ..services.catalog_draft_import import DraftRequest, prepare_draft, save_draft
from .products import CardapioImportPayload, ProdutoImportItem, importar_cardapio, notify_catalog_update
from .super_admin import _discover_restaurant_ids, get_current_admin


router = APIRouter(prefix="/catalog-assistance", tags=["SuperAdminCatalogAssistance"])


class CatalogAssistanceStatusRequest(BaseModel):
    status: Literal["processing", "completed", "cancelled"]
    reason: str = Field(min_length=3, max_length=1000)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PublishAssistedCatalogRequest(BaseModel):
    catalog: Union[list[ProdutoImportItem], CardapioImportPayload]
    reason: str = Field(min_length=3, max_length=1000)
    confirm: bool = False
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def _parse_tenant_id(raw: str) -> int:
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="ID do restaurante inválido.") from exc
    if value <= 0:
        raise HTTPException(status_code=422, detail="ID do restaurante inválido.")
    return value


def _request_metadata(row: Any, restaurant_name: str) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "restaurant_id": str(row["restaurante_id"]),
        "restaurant_name": restaurant_name,
        "filename": str(row["original_filename"]),
        "content_type": str(row["content_type"]),
        "file_size": int(row["file_size"]),
        "status": str(row["status"]),
        "created_at": row["created_at"].isoformat() if row["created_at"] else None,
        "updated_at": row["updated_at"].isoformat() if row["updated_at"] else None,
        "completed_at": row["completed_at"].isoformat() if row["completed_at"] else None,
        "operator_note": row["operator_note"],
    }


@router.get("")
def list_catalog_assistance_requests(admin: dict[str, Any] = Depends(require_super_admin_permission("support:read"))):
    del admin
    items: list[dict[str, Any]] = []
    with SessionLocal() as db:
        for tenant_id in _discover_restaurant_ids(db):
            with tenant_session_scope(db, tenant_id):
                restaurant = (
                    db.query(Restaurante)
                    .filter(Restaurante.id == tenant_id)
                    .one_or_none()
                )
                if restaurant is None:
                    continue
                rows = db.execute(
                    select(
                        catalog_assistance_requests.c.id,
                        catalog_assistance_requests.c.restaurante_id,
                        catalog_assistance_requests.c.original_filename,
                        catalog_assistance_requests.c.content_type,
                        catalog_assistance_requests.c.file_size,
                        catalog_assistance_requests.c.status,
                        catalog_assistance_requests.c.operator_note,
                        catalog_assistance_requests.c.created_at,
                        catalog_assistance_requests.c.updated_at,
                        catalog_assistance_requests.c.completed_at,
                    )
                    .where(
                        catalog_assistance_requests.c.restaurante_id == tenant_id,
                        catalog_assistance_requests.c.status.in_(("pending", "processing")),
                    )
                    .order_by(catalog_assistance_requests.c.created_at.desc())
                    .limit(10)
                ).mappings().all()
                items.extend(
                    _request_metadata(row, str(restaurant.nome or f"Restaurante #{tenant_id}"))
                    for row in rows
                )

    items.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    return {"items": items[:100], "pending": len(items)}


@router.get("/{tenant_id}/{request_id}/file")
def download_catalog_source(
    tenant_id: str,
    request_id: str,
    admin: dict[str, Any] = Depends(require_super_admin_permission("support:read")),
):
    del admin
    restaurante_id = _parse_tenant_id(tenant_id)
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurante_id):
            row = db.execute(
                select(
                    catalog_assistance_requests.c.original_filename,
                    catalog_assistance_requests.c.content_type,
                    catalog_assistance_requests.c.file_content,
                ).where(
                    catalog_assistance_requests.c.restaurante_id == restaurante_id,
                    catalog_assistance_requests.c.id == request_id,
                )
            ).mappings().one_or_none()
            if row is None:
                raise HTTPException(status_code=404, detail="Solicitação de cardápio não encontrada.")
            filename = str(row["original_filename"])
            encoded = quote(filename, safe="")
            return Response(
                content=bytes(row["file_content"]),
                media_type=str(row["content_type"]),
                headers={
                    "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
                    "Cache-Control": "private, no-store",
                    "X-Content-Type-Options": "nosniff",
                },
            )


@router.post("/{tenant_id}/{request_id}/status")
def update_catalog_assistance_status(
    tenant_id: str,
    request_id: str,
    payload: CatalogAssistanceStatusRequest,
    admin: dict[str, Any] = Depends(require_super_admin_permission("catalog:maintenance")),
):
    restaurante_id = _parse_tenant_id(tenant_id)
    actor = str(admin.get("user") or "superadmin")
    now = utc_now()

    with SessionLocal() as db:
        with tenant_session_scope(db, restaurante_id):
            row = db.execute(
                select(catalog_assistance_requests)
                .where(
                    catalog_assistance_requests.c.restaurante_id == restaurante_id,
                    catalog_assistance_requests.c.id == request_id,
                )
                .with_for_update()
            ).mappings().one_or_none()
            if row is None:
                raise HTTPException(status_code=404, detail="Solicitação de cardápio não encontrada.")
            if row["status"] in {"completed", "cancelled", "superseded"}:
                raise HTTPException(status_code=409, detail="Esta solicitação já foi encerrada.")

            completed_at = now if payload.status == "completed" else None
            db.execute(
                update(catalog_assistance_requests)
                .where(
                    catalog_assistance_requests.c.restaurante_id == restaurante_id,
                    catalog_assistance_requests.c.id == request_id,
                )
                .values(
                    status=payload.status,
                    operator_note=payload.reason,
                    updated_at=now,
                    completed_at=completed_at,
                )
            )
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurante_id,
                    actor=f"superadmin:{actor}",
                    action="SUPERADMIN_CATALOG_ASSISTANCE_STATUS",
                    reason=payload.reason,
                    before_data={"request_id": request_id, "status": row["status"]},
                    after_data={"request_id": request_id, "status": payload.status},
                )
            )
            db.commit()

    return {"success": True, "id": request_id, "status": payload.status}


class AssistedDraftRequest(DraftRequest):
    # Agent extracts the file; the API binds its digest to the confirmation.
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    request_id: str | None = Field(default=None, min_length=1, max_length=100)
    reason: str = Field(min_length=3, max_length=1000)
    impact_confirmation_token: str | None = Field(default=None, max_length=2048)


_DRAFT_ACTION = "SUPERADMIN_ASSISTED_CATALOG_DRAFT"


def _draft_context(db, tenant: int) -> dict:
    restaurant = db.query(Restaurante).filter_by(id=tenant).one_or_none()
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=tenant).first()
    active = [config.cardapio_ativo_id, *(config.cardapios_adicionais_ids or [])] if config else []
    menus = db.query(Cardapio).filter_by(restaurante_id=tenant).order_by(Cardapio.id).all()
    products = db.query(Produto).filter_by(restaurante_id=tenant).order_by(Produto.id).all()
    groups = effective_modifier_payloads_by_product(db, tenant, products) if products else {}
    return {
        "restaurant": {"id": tenant, "name": restaurant.nome, "slug": restaurant.slug},
        "menus": [{"id": m.id, "nome": m.nome, "publicado": m.id in active} for m in menus],
        "categories": [{"id": c.id, "nome": c.nome} for c in db.query(Categoria).filter_by(restaurante_id=tenant).order_by(Categoria.id)],
        "families": [{"id": f.id, "nome": f.nome, "eixo": f.eixo, "cardapio_id": f.cardapio_id}
                     for f in db.query(ProdutoFamilia).filter_by(restaurante_id=tenant).order_by(ProdutoFamilia.id)],
        "products": [{"id": p.id, "nome": p.nome, "descricao": p.descricao, "preco": str(p.preco), "ativo": p.ativo,
                      "categoria_id": p.categoria_id, "cardapio_id": p.cardapio_id,
                      "cardapios_extras_ids": p.cardapios_extras_ids, "familia_id": p.familia_id,
                      "variacao_rotulo": p.variacao_rotulo, "modifier_groups": groups.get(p.id, [])}
                     for p in products],
    }


@router.get("/{tenant_id}/draft-context")
def assisted_draft_context(
    tenant_id: str,
    admin: dict[str, Any] = Depends(require_super_admin_permission("catalog:maintenance")),
):
    tenant = _parse_tenant_id(tenant_id)
    with SessionLocal() as db, tenant_session_scope(db, tenant):
        return _draft_context(db, tenant)


@router.post("/{tenant_id}/draft")
def assisted_catalog_draft(
    tenant_id: str,
    payload: AssistedDraftRequest,
    background_tasks: BackgroundTasks,
    admin: dict[str, Any] = Depends(require_super_admin_permission("catalog:maintenance")),
):
    tenant = _parse_tenant_id(tenant_id)
    actor = str(admin.get("user") or "superadmin")
    role = str(admin.get("sa_role") or "founder")
    apply = payload.impact_confirmation_token is not None
    # The SA endpoint uses the existing signed confirmation, not the bare hash
    # accepted by the staff route. Same service and catalog lock for both.
    if payload.confirmacao is not None:
        raise HTTPException(422, "Use a confirmação assinada da prévia de assistência.")
    intent = payload.model_dump(mode="json", exclude={"impact_confirmation_token", "confirmacao"})
    digest = hashlib.sha256(json.dumps(intent, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    with SessionLocal() as db, tenant_session_scope(db, tenant):
        restaurant = db.query(Restaurante).filter_by(id=tenant).one_or_none()
        if restaurant is None:
            raise HTTPException(404, "Restaurante não encontrado.")
        if apply:
            lock_catalog(db, tenant)
            db.refresh(restaurant)
            # Audit is immutable and committed atomically with products; the
            # exact signed intention can recover a lost HTTP response.
            token_hash = hashlib.sha256(payload.impact_confirmation_token.encode()).hexdigest()
            receipt = db.query(SuperAdminAuditLog).filter(
                SuperAdminAuditLog.restaurante_id == tenant,
                SuperAdminAuditLog.action == _DRAFT_ACTION,
                SuperAdminAuditLog.after_data["token_hash"].as_string() == token_hash,
            ).one_or_none()
            if receipt:
                data = receipt.after_data
                if (receipt.actor != f"superadmin:{actor}" or data["role"] != role or data["intent_digest"] != digest
                        or not db.query(Cardapio.id).filter_by(restaurante_id=tenant, id=payload.cardapio_id).first()):
                    raise HTTPException(409, "Confirmação pertence a outra intenção ou contexto.")
                return {**data["result"], "status": "replayed"}

        source = None
        if payload.request_id:
            query = select(catalog_assistance_requests).where(
                catalog_assistance_requests.c.restaurante_id == tenant,
                catalog_assistance_requests.c.id == payload.request_id,
            )
            source = db.execute(query.with_for_update() if apply else query).mappings().one_or_none()
            if source is None:
                raise HTTPException(404, "Solicitação de cardápio não encontrada neste restaurante.")
            if source["file_sha256"] != payload.source_sha256 or source["status"] not in {"pending", "processing"}:
                raise HTTPException(409, "A fonte de cardápio mudou ou foi encerrada.")

        request = DraftRequest.model_validate(payload.model_dump(exclude={
            "source_sha256", "request_id", "reason", "impact_confirmation_token",
        }))
        plan = prepare_draft(db, tenant, request)
        identity = {"id": tenant, "name": restaurant.nome, "slug": restaurant.slug}
        params = {"intent_digest": digest, "draft_fingerprint": plan["confirmacao"], "restaurant": identity}
        plan["confirmacao"] = hashlib.sha256(json.dumps(params, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        bindings = dict(actor_username=actor, actor_role=role, tenant_id=tenant,
                        target_id=payload.cardapio_id, action_key=_DRAFT_ACTION, params_payload=params)
        if not apply:
            confirmation, expires = issue_impact_confirmation_token(**bindings)
            return {**plan, "restaurant": identity, "source_sha256": payload.source_sha256,
                    "status": "previa", "impact_confirmation_token": confirmation, "expires_at": expires}

        valid, _, detail = verify_impact_confirmation_token(token=payload.impact_confirmation_token, **bindings)
        if not valid:
            raise HTTPException(409, detail)
        try:
            created = save_draft(db, tenant, plan)
            result = {**plan, "restaurant": identity, "source_sha256": payload.source_sha256,
                      "status": "salvo", "produtos_criados_ids": created}
            if source:
                pending = any(row["acao"] != "criar_pausado" or row["preco_pendente"] for row in plan["itens"]) or any(
                    entry["acao"] != "criar" for entry in plan["modifier_groups"]
                )
                now = utc_now()
                db.execute(update(catalog_assistance_requests).where(
                    catalog_assistance_requests.c.restaurante_id == tenant,
                    catalog_assistance_requests.c.id == payload.request_id,
                ).values(status="processing" if pending else "completed", operator_note=payload.reason,
                         updated_at=now, completed_at=None if pending else now))
            db.add(SuperAdminAuditLog(restaurante_id=tenant, actor=f"superadmin:{actor}", action=_DRAFT_ACTION,
                reason=payload.reason, before_data={"request_id": payload.request_id, "source_sha256": payload.source_sha256},
                after_data={"token_hash": token_hash, "intent_digest": digest, "role": role, "result": result}))
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "O catálogo mudou durante o salvamento. Gere uma nova prévia.") from exc
        if created:
            notify_catalog_update(background_tasks, "Produtos pausados adicionados ao catálogo", tenant)
        return result


@router.post("/{tenant_id}/{request_id}/publish")
def publish_assisted_catalog(
    tenant_id: str,
    request_id: str,
    payload: PublishAssistedCatalogRequest,
    background_tasks: BackgroundTasks,
    admin: dict[str, Any] = Depends(require_super_admin_permission("catalog:maintenance")),
):
    if payload.confirm is not True:
        raise HTTPException(status_code=422, detail="Confirmação explícita obrigatória antes de publicar o cardápio.")

    restaurante_id = _parse_tenant_id(tenant_id)
    actor = str(admin.get("user") or "superadmin")

    with SessionLocal() as db:
        with tenant_session_scope(db, restaurante_id):
            lock_catalog(db, restaurante_id)
            request_row = db.execute(
                select(catalog_assistance_requests)
                .where(
                    catalog_assistance_requests.c.restaurante_id == restaurante_id,
                    catalog_assistance_requests.c.id == request_id,
                )
                .with_for_update()
            ).mappings().one_or_none()
            if request_row is None:
                raise HTTPException(status_code=404, detail="Solicitação de cardápio não encontrada.")
            if request_row["status"] not in {"pending", "processing"}:
                raise HTTPException(status_code=409, detail="Esta solicitação não está disponível para publicação.")

            # Legacy manual publication explicitly merges; an uploaded partial
            # source must never deactivate every omitted product.
            catalog = (payload.catalog.model_copy(update={"mode": "merge"})
                       if isinstance(payload.catalog, CardapioImportPayload)
                       else CardapioImportPayload(mode="merge", products=payload.catalog))
            imported = importar_cardapio(
                catalog,
                background_tasks,
                db,
                None,  # autorização já foi feita pelo SuperAdmin; o escopo tenant continua obrigatório.
            )

            now = utc_now()
            db.execute(
                update(catalog_assistance_requests)
                .where(
                    catalog_assistance_requests.c.restaurante_id == restaurante_id,
                    catalog_assistance_requests.c.id == request_id,
                )
                .values(
                    status="completed",
                    operator_note=payload.reason,
                    updated_at=now,
                    completed_at=now,
                )
            )
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurante_id,
                    actor=f"superadmin:{actor}",
                    action="SUPERADMIN_ASSISTED_CATALOG_PUBLISH",
                    reason=payload.reason,
                    before_data={
                        "request_id": request_id,
                        "source_filename": request_row["original_filename"],
                        "source_sha256": request_row["file_sha256"],
                    },
                    after_data={
                        "request_id": request_id,
                        "products_imported": len(imported),
                        "completed_at": now.isoformat(),
                    },
                )
            )
            db.commit()

    return {
        "success": True,
        "request_id": request_id,
        "restaurant_id": str(restaurante_id),
        "products_imported": len(imported),
        "status": "completed",
    }
