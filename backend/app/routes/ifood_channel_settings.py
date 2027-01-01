"""Rotas administrativas de configuração do canal iFood (Integrações → Canais → iFood)."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPIError
from ..services.ifood_merchant import (
    DayChange,
    Resume,
    SchedulePause,
    WeekChange,
    list_authorized_merchants,
    snapshot,
)
from ..services.ifood_pilot import IfoodPilotBlocked
from ..database import get_db, require_tenant_id
from ..models import Usuario
from ..security import require_permission
from ..services import ifood_channel_settings as service

router = APIRouter(prefix="/api/integracoes/canais/ifood", tags=["Integrações Canais"])


class IfoodConnectionPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    merchant_id: str = Field(min_length=2, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)
    environment: str = Field(default="test")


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


@router.get("/operacao")
def get_ifood_operation(
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Evidência operacional local; não consulta o provedor nem executa a fila."""
    from ..services.ifood_operational_snapshot import operational_snapshot

    response.headers["Cache-Control"] = "private, no-store"
    return operational_snapshot(db, restaurant_id=require_tenant_id())


@router.get("/merchants")
def list_ifood_merchants(
    response: Response,
    page: int = Query(default=1, ge=1),
    size: int = Query(default=100, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Manual, read-only paginated Merchant list for the authorized sandbox."""
    response.headers["Cache-Control"] = "private, no-store"
    try:
        return list_authorized_merchants(db, require_tenant_id(), page=page, size=size)
    except ValueError:
        raise HTTPException(400, "Parâmetros de paginação inválidos.") from None
    except IfoodPilotBlocked:
        raise HTTPException(403, "Confira o vínculo e a permissão de dados da loja.") from None
    except IfoodAPIError as exc:
        _raise_merchant_api_error(exc)


@router.get("/merchant")
def get_ifood_merchant(
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Manual, read-only Merchant check. No merchant or tenant supplied by the browser."""
    return _merchant_request(response, db)


@router.post("/merchant")
def change_ifood_merchant(
    change: DayChange | WeekChange | SchedulePause | Resume,
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    return _merchant_request(response, db, change)


_UNCERTAIN_CHANGES = {
    "readback_mismatch": "O iFood recebeu a alteração, mas a agenda ainda diverge.",
    "readback_failed": "O iFood recebeu a alteração, mas não foi possível conferir a agenda.",
    "readback_timeout": "O iFood recebeu a alteração, mas a consulta excedeu o tempo limite.",
    "readback_rate_limited": "O iFood recebeu a alteração e limitou as consultas.",
    "write_timeout": "O prazo de envio terminou sem confirmação do iFood.",
    "write_uncertain": "O iFood não confirmou o envio.",
}


def _raise_merchant_api_error(exc: IfoodAPIError) -> None:
    if exc.status == 429:
        raise HTTPException(
            429,
            "Aguarde antes de consultar novamente.",
            headers={"Retry-After": exc.retry_after or "30"},
        ) from None
    if exc.status in (401, 403):
        raise HTTPException(403, "Revalide o acesso aos dados da loja no iFood.") from None
    if exc.status == 400:
        raise HTTPException(
            400,
            "O iFood rejeitou os horários ou parâmetros informados. Confira sobreposições e formatos.",
        ) from None
    if exc.status == 409:
        raise HTTPException(
            409,
            "Conflito no iFood: já existe pausa ou alteração conflitante neste intervalo.",
        ) from None
    if exc.status == 404:
        raise HTTPException(
            409,
            "Registro não encontrado ou já encerrado no iFood. Atualize a agenda.",
        ) from None
    if exc.status == 422:
        raise HTTPException(422, "O iFood rejeitou os dados informados. Revise a agenda.") from None
    if exc.reason == "timeout" or exc.status in (408, 504):
        raise HTTPException(504, "A consulta ao iFood excedeu o tempo limite.") from None
    raise HTTPException(502, "O iFood não confirmou a situação da unidade.") from None


def _merchant_request(response, db, change=None):
    response.headers["Cache-Control"] = "private, no-store"
    try:
        result = snapshot(db, require_tenant_id(), change)
        receipt = result.get("hours_reconciliation")
        pause_receipt = result.get("pause_reconciliation")
        if change is not None and any(r and r["status"] == "pending" for r in (receipt, pause_receipt)):
            response.status_code = 202
        return result
    except ValueError:
        raise HTTPException(409, "Atualize a agenda e confira o intervalo antes de confirmar.") from None
    except IfoodPilotBlocked as exc:
        if str(exc) == "merchant_historical_receipt_unresolved":
            raise HTTPException(409, "Há alteração de agenda sem confirmação em vínculo anterior. Solicite revisão; não reenvie.") from None
        raise HTTPException(403, "Confira o vínculo e a permissão de dados da loja.") from None
    except IfoodAPIError as exc:
        if change is not None and exc.reason in _UNCERTAIN_CHANGES:
            message = _UNCERTAIN_CHANGES[exc.reason] + " Não repita o envio. Confira no Portal do Parceiro."
            body = {"detail": message, "code": exc.reason}
            if exc.reason == "readback_rate_limited":
                body["retry_after_seconds"] = int(exc.retry_after or "30")
            return JSONResponse(
                content=body,
                status_code=504 if exc.reason.endswith("_timeout") else 502,
                headers={"Cache-Control": "private, no-store"},
            )
        if change is not None and (exc.status is None or exc.status >= 500):
            return JSONResponse(
                content={"code": "preflight_failed", "detail": "Não foi possível conferir a loja. Nada foi enviado."},
                status_code=504 if exc.reason == "timeout" or exc.status == 504 else 502,
                headers={"Cache-Control": "private, no-store"},
            )
        _raise_merchant_api_error(exc)


@router.put("/conexao")
def save_ifood_connection(
    payload: IfoodConnectionPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    rid = require_tenant_id()
    try:
        service.save_ifood_connection_request(
            db,
            restaurant_id=rid,
            merchant_id=payload.merchant_id,
            merchant_name=payload.merchant_name,
            environment=payload.environment,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Não foi possível salvar este vínculo. Confira a loja e o ambiente.",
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
    try:
        service.disconnect_ifood_channel(db, restaurant_id=rid)
        db.commit()
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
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
