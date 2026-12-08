"""Rotas administrativas de configuração do canal iFood (Integrações → Canais → iFood)."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..models import Usuario
from ..security import require_permission
from ..services import ifood_channel_settings as service

router = APIRouter(prefix="/api/integracoes/canais/ifood", tags=["Integrações Canais"])


class IfoodConnectionPayload(BaseModel):
    merchant_id: str = Field(min_length=2, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)
    environment: str = Field(default="test")
    authorization_status: str = Field(default="pending")
    authorized_modules: Optional[dict[str, bool]] = None
    auto_accept: bool = False
    last_sync_error: Optional[str] = Field(default=None, max_length=500)


class IfoodPaymentMappingPayload(BaseModel):
    bucket: str
    external_method: str = Field(min_length=1, max_length=64)
    external_brand: str = Field(default="", max_length=64)
    internal_method: Optional[str] = Field(default=None, max_length=64)
    internal_active: bool = True


@router.get("")
def get_ifood_settings(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    return service.get_ifood_channel_settings(db, restaurant_id=rid)


@router.put("/conexao")
def save_ifood_connection(
    payload: IfoodConnectionPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        service.upsert_ifood_channel_connection(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            merchant_name=payload.merchant_name,
            environment=payload.environment,
            authorization_status=payload.authorization_status,
            authorized_modules=payload.authorized_modules,
            auto_accept=payload.auto_accept,
            last_sync_error=payload.last_sync_error,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Este merchant_id já está vinculado a outro restaurante.",
        ) from exc
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return service.get_ifood_channel_settings(db, restaurant_id=rid)


@router.post("/desconectar")
def disconnect_ifood(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    service.disconnect_ifood_channel(db, restaurant_id=rid)
    db.commit()
    return service.get_ifood_channel_settings(db, restaurant_id=rid)


@router.put("/recebimentos")
def save_ifood_payment_mapping(
    payload: IfoodPaymentMappingPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        updated = service.upsert_ifood_payment_mapping(
            db,
            restaurant_id=rid,
            bucket=payload.bucket,
            external_method=payload.external_method,
            external_brand=payload.external_brand,
            internal_method=payload.internal_method,
            internal_active=payload.internal_active,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Este merchant_id já está vinculado a outro restaurante.",
        ) from exc
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return {
        "mapping": updated,
        "settings": service.get_ifood_channel_settings(db, restaurant_id=rid),
    }
