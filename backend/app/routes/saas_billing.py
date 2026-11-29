from __future__ import annotations

import datetime
import logging
import re

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db, tenant_session_scope
from ..models import Restaurante
from ..saas_billing_models import SaaSSubscription
from ..services.billing_service import (
    contract_fixed_billing_required,
    get_billing_setup,
    get_billing_setup_by_provider_sub,
    upsert_billing_setup,
)
from ..services.restaurant_provisioning import (
    provision_restaurant_for_contract,
    resolve_activation_acceptance,
)
from ..services.saas_billing_policy import (
    RECURRING_TRIAL_PAYMENT_METHODS,
    is_recurring_trial_payment_method,
)
from ..services.saas_mercadopago import (
    SAAS_MERCADO_PAGO_WEBHOOK_PREFIX,
    SAAS_MERCADO_PAGO_WEBHOOK_SUBPATH,
    SaasMercadoPagoError,
    default_saas_mp_service,
)
from ..services.signup_notifications import enqueue_release_required

from ..security import IPRateLimiter
from ..services.http_limits import read_limited_json

logger = logging.getLogger("koma.routes.saas_billing")

router = APIRouter(prefix="/api/contracts", tags=["SaaS Billing"])
webhook_router = APIRouter(prefix=SAAS_MERCADO_PAGO_WEBHOOK_PREFIX, tags=["SaaS Billing Webhook"])

_billing_mutation_limiter = IPRateLimiter(requests_per_minute=20)
_billing_status_limiter = IPRateLimiter(requests_per_minute=60)

_PROTOCOL_RE = re.compile(r"^KOMA-CTR-\d{8}-[A-F0-9]{12}$")


class SaasBillingSetupRequest(BaseModel):
    payment_method_type: str = Field(min_length=3, max_length=30)
    card_token_id: str | None = None
    payer_email: str | None = None

    model_config = ConfigDict(extra="forbid")

    @field_validator("payment_method_type")
    @classmethod
    def validate_payment_method(cls, v: str) -> str:
        norm = v.strip().lower()
        if norm == "pix":
            raise ValueError(
                "Pix universal usa a seleção dedicada por QR Code e Pix Copia e Cola; "
                "nenhuma cobrança é criada antes do vencimento."
            )
        if norm not in RECURRING_TRIAL_PAYMENT_METHODS:
            raise ValueError(
                "Método de pagamento inválido. Use 'credit_card' ou 'account_money'; "
                "Pix universal possui seleção dedicada."
            )
        return norm


def _normalize_protocol(protocol: str) -> str:
    norm = protocol.strip().upper()
    if not _PROTOCOL_RE.fullmatch(norm):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Protocolo contratual inválido.",
        )
    return norm


@router.get("/payment-methods")
def available_payment_methods():
    from .saas_pix import _checkout_methods_payload

    return _checkout_methods_payload()


@router.post("/{protocol}/billing/activate-free")
def activate_contract_without_fixed_billing(
    protocol: str,
    request: Request,
    db: Session = Depends(get_db),
):
    """Ativa contrato com billingAmount zero sem criar assinatura no provedor."""
    _billing_mutation_limiter.check(request, key_suffix=protocol.strip().upper()[:64])
    normalized_protocol = _normalize_protocol(protocol)
    acceptance = resolve_activation_acceptance(db, normalized_protocol)
    if acceptance is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Aceite contratual não encontrado para este protocolo.",
        )
    if acceptance.get("plan_change_restaurante_id") is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Este protocolo pertence a uma mudança de plano de tenant existente "
                "e não pode usar o checkout de contratação inicial."
            ),
        )

    existing_tenant_id = acceptance.get("linked_restaurante_id")
    if existing_tenant_id is not None:
        return {
            "success": True,
            "status": "already_activated",
            "restaurantId": str(existing_tenant_id),
            "message": "Este contrato já foi ativado previamente.",
        }

    if contract_fixed_billing_required(db, normalized_protocol):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este contrato possui componente fixo e exige configuração de cobrança.",
        )

    existing = get_billing_setup(db, normalized_protocol)
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Existe configuração financeira associada a este contrato gratuito. "
                "Ela deve ser encerrada explicitamente antes da ativação sem mensalidade."
            ),
        )

    plan = str(acceptance.get("plan") or "pocket").lower()
    raw_cycle = str(acceptance.get("billing_cycle") or "mensal").lower()
    canonical_cycle = "annual" if raw_cycle in {"annual", "anual"} else "monthly"

    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED:
        enqueue_release_required(
            db,
            protocol=normalized_protocol,
            restaurant_name=str(acceptance.get("restaurant_name") or "Restaurante"),
            plan=plan,
            billing_cycle=canonical_cycle,
            payment_method_type="no_fixed",
        )
        db.commit()
        return {
            "success": True,
            "status": "awaiting_release",
            "amountDueToday": 0,
            "trialDays": 0,
            "fixedBillingRequired": False,
            "message": (
                "Contratação registrada sem mensalidade fixa. "
                "Nenhuma assinatura recorrente foi criada no provedor."
            ),
        }

    provisioned = provision_restaurant_for_contract(
        db,
        acceptance=acceptance,
        billing_setup=None,
        actor="saas_checkout",
        reason="Ativação de contrato sem componente fixo; recorrência do provedor não aplicável",
    )
    return {
        "success": True,
        "status": "ready",
        "restaurantId": str(provisioned["restaurant_id"]),
        "slug": provisioned.get("slug"),
        "trialDays": 0,
        "trialStartsAfterSetup": False,
        "trialEndsAt": None,
        "activationToken": provisioned.get("invitation_token"),
        "amountDueToday": 0,
        "fixedBillingRequired": False,
        "message": (
            "Pocket ativado sem mensalidade fixa. "
            "Nenhuma assinatura recorrente foi criada no Mercado Pago."
        ),
    }


@router.post("/{protocol}/billing/setup")
def setup_contract_billing(
    protocol: str,
    payload: SaasBillingSetupRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """Descontinuado: Mercado Pago não é mais aceito para novas assinaturas SaaS."""
    _billing_mutation_limiter.check(request, key_suffix=protocol.strip().upper()[:64])
    raise HTTPException(
        status_code=status.HTTP_410_GONE,
        detail=(
            "Mercado Pago foi descontinuado para novas assinaturas SaaS do KÔMA. "
            "Use Pix ou os meios habilitados via Asaas."
        ),
    )


@router.get("/{protocol}/billing/status")
def get_contract_billing_status(protocol: str, request: Request, db: Session = Depends(get_db)):
    _billing_status_limiter.check(request)
    normalized_protocol = _normalize_protocol(protocol)
    acceptance = resolve_activation_acceptance(db, normalized_protocol)
    if acceptance is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Aceite contratual não encontrado para este protocolo.")

    billing = get_billing_setup(db, normalized_protocol)
    fixed_billing_required = contract_fixed_billing_required(db, normalized_protocol)
    linked_tenant_id = acceptance.get("linked_restaurante_id")
    restaurant_slug = None
    if linked_tenant_id is not None:
        with tenant_session_scope(db, linked_tenant_id):
            restaurant = db.query(Restaurante).filter(Restaurante.id == linked_tenant_id).one_or_none()
            restaurant_slug = str(restaurant.slug) if restaurant and restaurant.slug else None

    return {
        "protocol": normalized_protocol,
        "billingStatus": billing.status if billing else ("pending" if fixed_billing_required else "not_required"),
        "provider": billing.provider if billing else None,
        "paymentMethodType": billing.payment_method_type if billing else None,
        "isActivated": linked_tenant_id is not None,
        "restaurantId": str(linked_tenant_id) if linked_tenant_id else None,
        "slug": restaurant_slug,
    }


@webhook_router.post(SAAS_MERCADO_PAGO_WEBHOOK_SUBPATH)
async def mercado_pago_saas_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_signature: str | None = Header(default=None),
    x_request_id: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """Reconcilia autorizações/faturas recorrentes. Pix avulso legado nunca ativa novas assinaturas."""
    try:
        payload = await read_limited_json(request, allow_empty=True)
    except HTTPException as exc:
        if exc.status_code == 413:
            raise
        payload = {}

    query_data_id = (request.query_params.get("data.id") or request.query_params.get("id") or "").strip()
    raw_data = payload.get("data") if isinstance(payload, dict) else None
    data = raw_data if isinstance(raw_data, dict) else {}
    body_data_id = str(data.get("id") or (payload.get("id") if isinstance(payload, dict) else "") or "").strip()
    data_id = query_data_id or body_data_id

    event_type = str(
        request.query_params.get("type")
        or request.query_params.get("topic")
        or (payload.get("type") if isinstance(payload, dict) else "")
        or (payload.get("action") if isinstance(payload, dict) else "")
        or ""
    ).strip().lower()

    if not data_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Notificação inválida.")

    sig_header = (x_signature or request.headers.get("x-signature") or "").strip()
    req_id = (x_request_id or request.headers.get("x-request-id") or "").strip()

    if not default_saas_mp_service.verify_webhook_signature(
        signature_header=sig_header,
        request_id=req_id,
        data_id=data_id,
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura de webhook do Mercado Pago inválida.")

    logger.info("SaaS Mercado Pago webhook received event=%s data_id=%s", event_type, data_id)

    if event_type == "subscription_authorized_payment":
        from ..services.saas_invoice_reconciliation import reconcile_invoice
        return reconcile_invoice(db, data_id)

    if "preapproval" in event_type or payload.get("entity") == "preapproval":
        sub_id = data_id
        if sub_id:
            billing = get_billing_setup_by_provider_sub(db, "mercado_pago", sub_id)
            if billing is None:
                try:
                    mandate = default_saas_mp_service.get_preapproval(sub_id)
                except SaasMercadoPagoError as exc:
                    if exc.status_code in {400, 404}:
                        logger.info("Preapproval %s not found on Mercado Pago (simulation or unknown ID).", sub_id)
                        return {"status": "received", "ignored": True, "reason": "preapproval_not_found"}
                    raise HTTPException(502, "Não foi possível recuperar a autorização.") from exc
                reference = str(mandate.get("external_reference") or "").strip().upper()
                if _PROTOCOL_RE.fullmatch(reference):
                    pending = get_billing_setup(db, reference)
                    if pending and pending.provider == "mercado_pago" and pending.status == "pending" and is_recurring_trial_payment_method(pending.payment_method_type) and not pending.provider_subscription_id:
                        upsert_billing_setup(
                            db,
                            protocol=reference,
                            status="pending",
                            provider_subscription_id=sub_id,
                            billing_cycle=pending.billing_cycle,
                        )
                        db.commit()
                        billing = get_billing_setup(db, reference)
                    elif pending is None:
                        raise HTTPException(503, "Autorização ainda não associada. Reenvie a notificação.")

            if billing and not billing.restaurante_id:
                logger.warning(
                    "Ignored legacy Mercado Pago preapproval activation protocol=%s sub_id=%s",
                    billing.protocol,
                    sub_id,
                )
                return {
                    "status": "received",
                    "ignored": True,
                    "reason": "legacy_mp_new_setup_disabled",
                }

            if billing and billing.restaurante_id:
                with tenant_session_scope(db, billing.restaurante_id):
                    saas_sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == billing.restaurante_id).one_or_none()
                    if saas_sub and saas_sub.provider == "mercado_pago" and str(saas_sub.provider_subscription_id or "") == sub_id:
                        try:
                            mp_data = default_saas_mp_service.get_preapproval(sub_id)
                        except SaasMercadoPagoError as exc:
                            raise HTTPException(502, "Não foi possível consultar a assinatura.") from exc
                        mp_status = str(mp_data.get("status") or "").lower()
                        if mp_status == "paused":
                            saas_sub.status = "onboarding" if saas_sub.trial_started_at is None else "suspended"
                        elif mp_status in {"cancelled", "canceled"}:
                            saas_sub.status = "canceled"
                        saas_sub.updated_at = datetime.datetime.now(datetime.timezone.utc)
                        db.commit()

    elif "payment" in event_type:
        payment_id = data_id
        if payment_id:
            billing = get_billing_setup_by_provider_sub(db, "mercado_pago", payment_id)
            if billing and billing.payment_method_type == "pix":
                logger.warning("Legacy upfront Pix payment ignored for subscription activation protocol=%s", billing.protocol)
                return {"status": "received", "activated": False, "reason": "legacy_upfront_pix_disabled"}
            # Cobranças recorrentes normais são conciliadas pelo evento subscription_authorized_payment.
            return {"status": "received", "activated": False, "reason": "recurring_invoice_event_required"}

    return {"status": "received"}
