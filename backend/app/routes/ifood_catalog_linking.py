"""Rotas administrativas de vínculos de catálogo e importação autorizada iFood."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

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
    merchant_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    return service.list_catalog_linking_state(db, restaurant_id=rid, merchant_id=merchant_id)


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
