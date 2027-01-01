"""Rotas administrativas de vínculos de catálogo e importação autorizada iFood."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from ..adapters.orders.ifood_api import IfoodAPIError
from ..services.ifood_pilot import IfoodPilotBlocked
from ..services.ifood_catalog_publish import (
    CatalogItemNotFound,
    CatalogPublishConflict,
    apply_catalog_publish,
    get_catalog_batch_status,
    preview_catalog_publish,
)
from ..services.ifood_catalog_remote import import_food, StalePreview

from ..database import get_db, require_tenant_id
from ..models import Usuario
from ..security import require_permission
from ..services import ifood_catalog_linking as service

router = APIRouter(prefix="/api/integracoes/canais/ifood/catalogo", tags=["Integrações Canais"])


class CatalogLinkEntryPayload(BaseModel):
    external_path_key: str = Field(min_length=1, max_length=256)
    local_id: str = Field(min_length=1, max_length=64)
    external_name: Optional[str] = Field(default=None, max_length=200)
    external_code: Optional[str] = Field(default=None, max_length=128)


class BatchCatalogLinksPayload(BaseModel):
    merchant_id: str = Field(min_length=2, max_length=128)
    entries: list[CatalogLinkEntryPayload] = Field(default_factory=list)
    allow_overwrite: bool = False


class CatalogImportPayload(BaseModel):
    merchant_id: str = Field(min_length=2, max_length=128)
    items: list[dict[str, Any]] = Field(default_factory=list)


@router.get("/pendencias")
def get_catalog_linking_queue(
    merchant_id: str = Query(min_length=1, max_length=128),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        return service.list_catalog_linking_state(db, restaurant_id=rid, merchant_id=merchant_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Confira a autorização da unidade iFood.") from exc


@router.post("/vinculos/previa")
def preview_catalog_links(
    payload: BatchCatalogLinksPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        return service.preview_batch_catalog_links(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            entries=[e.model_dump() for e in payload.entries],
            allow_overwrite=payload.allow_overwrite,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post("/vinculos/aplicar")
def apply_catalog_links(
    payload: BatchCatalogLinksPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        res = service.apply_batch_catalog_links(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            entries=[e.model_dump() for e in payload.entries],
            operator_id=getattr(current_user, "id", None),
            allow_overwrite=payload.allow_overwrite,
        )
        db.commit()
        return res
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post("/importar/previa")
def preview_catalog_import(
    payload: CatalogImportPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        return service.preview_authorized_catalog_import(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            items=payload.items,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post("/importar/aplicar")
def apply_catalog_import(
    payload: CatalogImportPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        res = service.apply_authorized_catalog_import(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            items=payload.items,
            operator_id=getattr(current_user, "id", None),
        )
        db.commit()
        return res
    except PermissionError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


class RemoteCatalog(BaseModel):
    model_config = ConfigDict(extra="forbid")
    merchant_id: str = Field(min_length=36, max_length=36)


class RemoteSelection(RemoteCatalog):
    catalog_id: str = Field(min_length=36, max_length=36)
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    external_path_keys: list[str] = Field(min_length=1, max_length=1000)


def _remote_import(db, payload, operator_id=None):
    try:
        applying = isinstance(payload, RemoteSelection)
        result = import_food(db, require_tenant_id(), payload.merchant_id,
                             selection=payload if applying else None, operator_id=operator_id)
        if applying:
            db.commit()
        return result
    except (IfoodPilotBlocked, PermissionError):
        raise HTTPException(403, "Confira o vínculo da unidade de teste e a permissão Catalog.") from None
    except IfoodAPIError as error:
        if error.status in (401, 403):
            raise HTTPException(403, "Revalide a permissão Catalog no portal.") from None
        if error.status == 429:
            raise HTTPException(429, "Aguarde antes de consultar novamente.",
                                headers={"Retry-After": error.retry_after or "30"}) from None
        raise HTTPException(502, "O iFood não confirmou o catálogo. Tente novamente.") from None
    except StalePreview as error:
        raise HTTPException(409, str(error)) from None
    except (IntegrityError, ValueError):
        db.rollback()
        raise HTTPException(409, "Confira os vínculos e atualize a prévia.") from None


@router.post("/importacao/ifood")
def read_remote_catalog(
    payload: RemoteCatalog,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    return _remote_import(db, payload)


@router.post("/importacao/ifood/aplicar")
def apply_remote_catalog(
    payload: RemoteSelection,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    return _remote_import(db, payload, current_user.id)


class CatalogPublishPreviewPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    merchant_id: str = Field(min_length=36, max_length=36)
    action: str = Field(min_length=3, max_length=40)
    payload: dict[str, Any] = Field(default_factory=dict)


class CatalogPublishApplyPayload(CatalogPublishPreviewPayload):
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirm_explicit: bool = Field(default=False, strict=True)


def _handle_publish_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, (IfoodPilotBlocked, PermissionError)):
        return HTTPException(403, str(exc) or "Publicação permitida apenas em ambiente de teste autorizado.")
    if isinstance(exc, CatalogItemNotFound):
        return HTTPException(404, str(exc))
    if isinstance(exc, (StalePreview, CatalogPublishConflict)):
        return HTTPException(409, str(exc))
    if isinstance(exc, IfoodAPIError):
        if exc.reason == "unconfirmed":
            return HTTPException(
                502,
                "Publicação sem confirmação. Não repita o envio. Confira o catálogo no iFood.",
                headers={"Retry-After": exc.retry_after} if exc.retry_after else None,
            )
        if exc.status in (401, 403):
            return HTTPException(403, "Revalide a permissão Catalog no portal.")
        if exc.status == 404:
            return HTTPException(404, "Recurso não encontrado no catálogo iFood.")
        if exc.status == 409:
            return HTTPException(409, "Conflito no catálogo iFood. Atualize a prévia e tente novamente.")
        if exc.status == 429:
            return HTTPException(
                429,
                "Aguarde antes de consultar ou publicar novamente.",
                headers={"Retry-After": exc.retry_after or "30"},
            )
        return HTTPException(502, "O iFood não confirmou a operação de catálogo.")
    if isinstance(exc, ValueError):
        return HTTPException(400, str(exc))
    return HTTPException(500, "Erro interno ao processar publicação de catálogo.")


@router.post("/publicacao/previa")
def preview_remote_catalog_publish(
    body: CatalogPublishPreviewPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        return preview_catalog_publish(
            db,
            restaurant_id=rid,
            merchant_id=body.merchant_id,
            action=body.action,
            payload=body.payload,
        )
    except Exception as exc:
        if isinstance(exc, HTTPException):
            raise
        raise _handle_publish_errors(exc) from None


@router.post("/publicacao/aplicar")
def apply_remote_catalog_publish(
    body: CatalogPublishApplyPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        result = apply_catalog_publish(
            db,
            restaurant_id=rid,
            merchant_id=body.merchant_id,
            action=body.action,
            payload=body.payload,
            preview_id=body.preview_id,
            confirm_explicit=body.confirm_explicit,
            operator_id=getattr(current_user, "id", None),
        )
        db.commit()
        if result.get("readback_status") in ("diverged", "unconfirmed"):
            raise HTTPException(
                502,
                "O iFood recebeu a publicação, mas a consulta não confirmou a alteração. Não repita o envio.",
            )
        return result
    except HTTPException:
        raise
    except Exception as exc:
        db.rollback()
        raise _handle_publish_errors(exc) from None


@router.get("/publicacao/lote/{batch_id}")
def get_remote_catalog_batch(
    batch_id: str,
    merchant_id: str = Query(min_length=36, max_length=36),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        return get_catalog_batch_status(
            db,
            restaurant_id=rid,
            merchant_id=merchant_id,
            batch_id=batch_id,
        )
    except Exception as exc:
        if isinstance(exc, HTTPException):
            raise
        raise _handle_publish_errors(exc) from None
