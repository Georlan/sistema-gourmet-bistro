"""Rotas administrativas de vínculos de catálogo e importação autorizada iFood."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from ..adapters.orders.ifood_api import IfoodAPIError
from ..services.ifood_pilot import IfoodPilotBlocked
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
