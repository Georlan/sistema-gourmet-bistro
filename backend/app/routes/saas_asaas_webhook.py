"""Rotas Asaas para cobrança SaaS KÔMA e recepção autenticada de webhooks."""
from __future__ import annotations

import logging
import threading
import time

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..security import get_current_user
from ..services.http_limits import read_limited_json
from ..services.sanitized_ops_notifier import notify_ops_channels
from ..services.saas_asaas import (
    SAAS_ASAAS_WEBHOOK_PREFIX,
    SAAS_ASAAS_WEBHOOK_SUBPATH,
    default_saas_asaas_service,
)
from ..services.saas_asaas_billing import (
    ensure_asaas_invoice_charge,
    grant_temporary_operational_release,
    reconcile_asaas_invoice_status,
    reconcile_asaas_payment_event,
    reconcile_asaas_subscription_event,
)

webhook_router = APIRouter(prefix=SAAS_ASAAS_WEBHOOK_PREFIX, tags=["SaaS Asaas Webhook"])
subscription_asaas_router = APIRouter(prefix="/api/subscription/asaas", tags=["Assinatura Asaas"])
logger = logging.getLogger("koma.routes.saas_asaas_webhook")


def _administrator(user=Depends(get_current_user)):
    if str(getattr(user, "cargo", "") or "").lower() not in {"admin", "superadmin"}:
        raise HTTPException(403, "Somente o administrador pode gerenciar a assinatura.")
    return user


class AsaasChargeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    billing_type: str = Field(default="PIX", pattern="^(PIX|BOLETO|UNDEFINED)$")
    allow_early: bool = False
    payer_cpf_cnpj: str | None = Field(default=None, max_length=20)
    payer_name: str | None = Field(default=None, max_length=120)


@subscription_asaas_router.post("/charge")
def create_or_get_asaas_subscription_charge(
    payload: AsaasChargeRequest | None = None,
    user=Depends(_administrator),
    db: Session = Depends(get_db),
):
    body = payload or AsaasChargeRequest()
    payer_email = str(getattr(user, "email", "") or "").strip().lower()
    if not payer_email or "@" not in payer_email:
        raise HTTPException(422, "E-mail do administrador inválido para cobrança.")
    result = ensure_asaas_invoice_charge(
        db,
        restaurant_id=int(user.restaurante_id),
        payer_email=payer_email,
        payer_name=body.payer_name,
        payer_cpf_cnpj=body.payer_cpf_cnpj,
        billing_type=body.billing_type,
        allow_early=body.allow_early,
    )
    if result.get("invoiceId") and str(result.get("status") or "").lower() in {"open", "overdue", "pending"}:
        release = grant_temporary_operational_release(
            db,
            restaurant_id=int(user.restaurante_id),
            invoice_id=str(result["invoiceId"]),
            billing_type=body.billing_type,
        )
        result["temporaryReleaseGranted"] = release["granted"]
        result["temporaryReleaseUntil"] = release["releaseUntil"]
    return result


@subscription_asaas_router.get("/status")
def read_asaas_subscription_charge_status(
    invoice_id: str | None = None,
    user=Depends(_administrator),
    db: Session = Depends(get_db),
):
    return reconcile_asaas_invoice_status(
        db,
        restaurant_id=int(user.restaurante_id),
        invoice_id=invoice_id,
    )


_WEBHOOK_ALERT_LOCK = threading.Lock()
_WEBHOOK_ALERT_LAST_SENT: dict[str, float] = {}
_WEBHOOK_ALERT_COOLDOWN_SECONDS = 60.0


def _schedule_webhook_rejection_alert(
    background_tasks: BackgroundTasks,
    *,
    event_type: str,
    summary: str,
    details: dict,
) -> None:
    """Rate-limit and dispatch rejection alerts outside the async event loop."""
    now = time.monotonic()
    with _WEBHOOK_ALERT_LOCK:
        last_sent = _WEBHOOK_ALERT_LAST_SENT.get(event_type)
        if last_sent is not None and (now - last_sent) < _WEBHOOK_ALERT_COOLDOWN_SECONDS:
            return
        _WEBHOOK_ALERT_LAST_SENT[event_type] = now
    background_tasks.add_task(
        notify_ops_channels,
        event_type=event_type,
        severity="warning",
        summary=summary,
        details=details,
    )


@webhook_router.post(SAAS_ASAAS_WEBHOOK_SUBPATH)
async def asaas_saas_billing_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    asaas_access_token: str | None = Header(default=None, alias="asaas-access-token"),
    db: Session = Depends(get_db),
):
    payload = await read_limited_json(request, allow_empty=False)
    token = (asaas_access_token or request.headers.get("asaas-access-token") or "").strip()
    if not default_saas_asaas_service.verify_webhook_token(token):
        logger.warning("Saas Asaas webhook rejected: invalid access token")
        _schedule_webhook_rejection_alert(
            background_tasks,
            event_type="SAAS_WEBHOOK_INVALID_CREDENTIALS",
            summary="Webhook Asaas SaaS rejeitado por token de autenticação inválido.",
            details={"path": SAAS_ASAAS_WEBHOOK_SUBPATH, "status_code": 401},
        )
        return JSONResponse(
            status_code=401,
            content={"detail": "Token de autenticação do webhook Asaas inválido."},
            background=background_tasks,
        )

    if not isinstance(payload, dict):
        logger.warning("Saas Asaas webhook rejected: invalid JSON object")
        _schedule_webhook_rejection_alert(
            background_tasks,
            event_type="SAAS_WEBHOOK_REJECTED",
            summary="Webhook Asaas SaaS rejeitado por payload inválido.",
            details={"path": SAAS_ASAAS_WEBHOOK_SUBPATH, "status_code": 400},
        )
        return JSONResponse(
            status_code=400,
            content={"detail": "Payload de webhook Asaas inválido."},
            background=background_tasks,
        )

    event_id = str(payload.get("id") or "").strip()
    event_type = str(payload.get("event") or "").strip().upper()
    if not event_id or not event_type:
        logger.warning("Saas Asaas webhook rejected: incomplete event")
        _schedule_webhook_rejection_alert(
            background_tasks,
            event_type="SAAS_WEBHOOK_REJECTED",
            summary="Webhook Asaas SaaS rejeitado por evento incompleto.",
            details={"status_code": 400, "has_event_id": bool(event_id), "has_event_type": bool(event_type)},
        )
        return JSONResponse(
            status_code=400,
            content={"detail": "Evento Asaas incompleto."},
            background=background_tasks,
        )
    if event_type.startswith("SUBSCRIPTION_"):
        sub_obj = payload.get("subscription")
        if not isinstance(sub_obj, dict):
            sub_obj = {}
        return reconcile_asaas_subscription_event(
            db,
            event_id=event_id,
            event_type=event_type,
            subscription_payload=sub_obj,
            raw_event_summary={
                "id": event_id,
                "event": event_type,
                "dateCreated": payload.get("dateCreated"),
                "subscriptionId": sub_obj.get("id"),
                "status": sub_obj.get("status"),
                "billingType": sub_obj.get("billingType"),
                "externalReference": sub_obj.get("externalReference"),
                "value": sub_obj.get("value"),
            },
        )

    payment = payload.get("payment")
    if not isinstance(payment, dict):
        payment = {}

    return reconcile_asaas_payment_event(
        db,
        event_id=event_id,
        event_type=event_type,
        payment_payload=payment,
        raw_event_summary={
            "id": event_id,
            "event": event_type,
            "dateCreated": payload.get("dateCreated"),
            "paymentId": payment.get("id"),
            "status": payment.get("status"),
            "billingType": payment.get("billingType"),
            "externalReference": payment.get("externalReference"),
            "value": payment.get("value"),
            "netValue": payment.get("netValue"),
        },
    )
