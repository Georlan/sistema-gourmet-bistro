from __future__ import annotations

import calendar
import datetime as dt
import os
import re
import uuid
from decimal import Decimal, InvalidOperation
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db, tenant_session_scope
from ..models import Restaurante
from ..saas_billing_models import SaaSSubscription
from ..security import get_current_user
from ..services.billing_service import (
    FounderPriceConflictError,
    contract_billing_terms,
    contract_fixed_billing_required,
    get_billing_setup,
    resolve_tenant_subscription_price,
    tenant_commercial_terms,
    upsert_billing_setup,
)
from ..services.restaurant_provisioning import provision_restaurant_for_contract, resolve_activation_acceptance
from ..services.saas_asaas import SaasAsaasError, default_saas_asaas_service
from ..services.saas_billing_policy import SAAS_TRIAL_DAYS
from ..services.saas_billing_provider import resolve_active_saas_provider, saas_checkout_cutover_enabled
from ..services.saas_checkout_lock import checkout_lock
from ..services.saas_mercadopago import SaasMercadoPagoError, default_saas_mp_service
from ..services.saas_pricing_catalog import build_checkout_payment_options, method_availability_flags
from ..services.signup_notifications import enqueue_release_required
from ..subscription import legacy_v25_annual_total, legacy_v25_monthly_price


contract_router = APIRouter(prefix="/api/contracts", tags=["SaaS Pix"])
subscription_router = APIRouter(prefix="/api/subscription", tags=["Assinatura Pix"])
webhook_router = APIRouter(prefix="/api/integrations/saas-pix/mercado-pago", tags=["SaaS Pix Webhook"])

_PROTOCOL_RE = re.compile(r"^KOMA-CTR-\d{8}-[A-F0-9]{12}$")
_PIX_REFERENCE_RE = re.compile(r"^KOMA-SAAS-PIX-(\d+)-(\d{8})$")
_MONEY_QUANTUM = Decimal("0.01")
_PIX_EXPIRATION_HOURS = 24


def _env_flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _normalize_protocol(protocol: str) -> str:
    normalized = protocol.strip().upper()
    if not _PROTOCOL_RE.fullmatch(normalized):
        raise HTTPException(status_code=422, detail="Protocolo contratual inválido.")
    return normalized


def _as_utc(value: dt.datetime | None) -> dt.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.timezone.utc)
    return value.astimezone(dt.timezone.utc)


def _parse_provider_datetime(value: object) -> dt.datetime | None:
    if not value:
        return None
    try:
        parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return _as_utc(parsed)


def _normalized_money(value: object) -> Decimal | None:
    try:
        result = Decimal(str(value)).quantize(_MONEY_QUANTUM)
    except (InvalidOperation, TypeError, ValueError):
        return None
    return result if result.is_finite() else None


def _pix_available() -> tuple[bool, dict[str, Any]]:
    capabilities = dict(default_saas_mp_service.checkout_capabilities())
    provider_ready = capabilities.get("providerAuthReady") is not False
    checkout_enabled = default_saas_mp_service.mock_allowed or _env_flag("KOMA_SAAS_CHECKOUT_ENABLED")
    webhook_ready = default_saas_mp_service.mock_allowed or bool(settings.KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET)
    return bool(provider_ready and checkout_enabled and webhook_ready), capabilities


def _legacy_checkout_methods_payload() -> dict[str, Any]:
    pix_ready, capabilities = _pix_available()
    return {
        "credit_card": bool(capabilities.get("credit_card")),
        "pix": True,
        "pixAutomaticConfirmationAvailable": pix_ready,
        "account_money": False,  # descontinuado para novas inscrições; preserva assinaturas existentes
        "publicKey": str(capabilities.get("publicKey") or ""),
        "providerAuthReady": capabilities.get("providerAuthReady"),
        "providerAuthReason": capabilities.get("providerAuthReason"),
        "environment": capabilities.get("environment"),
        "isTestMode": bool(capabilities.get("isTestMode")),
        "trialDays": SAAS_TRIAL_DAYS,
        "upfrontPaymentAllowed": False,
        "pixMode": "universal_qr" if pix_ready else "manual_post_trial",
        "pixInteroperable": True,
        "pixAutomatic": False,
    }


def _checkout_methods_payload() -> dict[str, Any]:
    if not saas_checkout_cutover_enabled():
        return _legacy_checkout_methods_payload()
    provider = resolve_active_saas_provider()
    capabilities = method_availability_flags()
    asaas_configured = provider == "asaas"
    asaas_env = default_saas_asaas_service.asaas_env
    return {
        "provider": "asaas",
        "checkoutVersion": "v5",
        "credit_card": capabilities["credit_card"][0],
        "pix": capabilities["pix"][0],
        "boleto": capabilities["boleto"][0],
        "pixAutomaticConfirmationAvailable": asaas_configured,
        "account_money": False,
        "publicKey": "",
        "providerAuthReady": asaas_configured,
        "providerAuthReason": capabilities["pix"][2],
        "environment": asaas_env,
        "isTestMode": asaas_env == "sandbox",
        "trialDays": SAAS_TRIAL_DAYS,
        "upfrontPaymentAllowed": False,
        "pixMode": {"asaas": "universal_qr", "manual_pix": "manual_post_trial"}.get(provider, "unavailable"),
        "pixInteroperable": capabilities["pix"][0],
        "pixAutomatic": capabilities["pix_automatic"][0],
    }


@contract_router.get("/payment-methods-v2")
def available_checkout_methods():
    """Expõe apenas os métodos Asaas efetivamente disponíveis para novas contratações SaaS."""
    from ..legal_config import LEGAL_VERSION, LEGAL_SOURCE_COMMIT, LEGAL_SOURCE_BLOB_SHA
    result=_checkout_methods_payload()
    result.update({"legalVersion":LEGAL_VERSION,"legalSourceCommit":LEGAL_SOURCE_COMMIT,
                   "legalSourceBlobSha":LEGAL_SOURCE_BLOB_SHA})
    if LEGAL_VERSION=="3.8.1":
        ready=resolve_active_saas_provider()=="asaas"
        result.update({"credit_card":False,"boleto":False,"pixAutomatic":False,"pix":ready,
                       "pixMode":"universal_qr" if ready else "unavailable",
                       "trialPolicy":"acceptance_anchored_v1"})
    return result


@contract_router.get("/payment-options")
def public_contract_payment_options(
    plan: str = Query(default="pro"),
    billing_cycle: str = Query(default="mensal"),
    as_of: dt.date | None = Query(default=None),
):
    """Retorna cotações do checkout V5 somente após a troca explícita."""
    if not saas_checkout_cutover_enabled():
        raise HTTPException(404, "Catálogo V5 ainda não publicado.")
    try:
        catalog = build_checkout_payment_options(plan_id=plan, billing_cycle=billing_cycle, as_of=as_of)
        public_options: list[dict[str, Any]] = []
        unavailable_methods = set()
        labels = {
            "pix": "Pix",
            "credit_card": "Cartão de crédito",
            "boleto": "Boleto",
            "pix_automatic": "Pix Automático",
        }
        from ..legal_config import LEGAL_VERSION
        for option in catalog["options"]:
            method = option["method"]
            if LEGAL_VERSION=="3.8.1" and method!="pix":
                if method not in unavailable_methods:
                    unavailable_methods.add(method)
                    public_options.append({"id":f"{method}-{option['cycle']}-unavailable","method":method,
                        "label":labels.get(method,method),"available":False,"availabilityStatus":"pending_homologation",
                        "availabilityReason":"Esta contratação oferece Pix Asaas sem débito automático."})
                continue
            if option["available"]:
                public_options.append(option)
            elif method not in unavailable_methods:
                unavailable_methods.add(method)
                # The admin simulator can calculate hypothetical terms; the public
                # checkout must not publish totals or installments before approval.
                public_options.append({
                    "id": f"{method}-{option['cycle']}-unavailable",
                    "method": method,
                    "label": labels.get(method, method),
                    "available": False,
                    "availabilityStatus": option["availabilityStatus"],
                    "availabilityReason": option["availabilityReason"],
                })
        if LEGAL_VERSION=="3.8.1":
            catalog["renewalTerms"]="Primeira contratação elegível: 7 dias desde o aceite; Pix por ciclo no vencimento, sem débito automático."
        return {**catalog, "options": public_options}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@contract_router.post("/{protocol}/billing/pix/select")
def select_contract_pix(protocol: str, request: Request, db: Session = Depends(get_db)):
    """Seleciona Pix universal sem criar cobrança durante onboarding/trial."""
    from .saas_billing import _billing_mutation_limiter
    _billing_mutation_limiter.check(request, key_suffix=protocol.strip().upper()[:64])

    normalized_protocol = _normalize_protocol(protocol)
    with checkout_lock(db, normalized_protocol):
        return _select_contract_pix(db, normalized_protocol)


def _select_contract_pix(db: Session, normalized_protocol: str):
    acceptance = resolve_activation_acceptance(db, normalized_protocol)
    if acceptance is None:
        raise HTTPException(404, "Aceite contratual não encontrado para este protocolo.")
    from ..services.acceptance_trial_policy import prospective_pre_activation_clock
    if acceptance.get("cancelled"):
        raise HTTPException(409,"Contratação cancelada antes da ativação.")
    prospective_clock=prospective_pre_activation_clock(acceptance)
    if acceptance.get("plan_change_restaurante_id") is not None:
        raise HTTPException(
            409,
            "Este protocolo pertence a uma mudança de plano e não pode usar o Pix da contratação inicial.",
        )
    if not contract_fixed_billing_required(db, normalized_protocol):
        raise HTTPException(
            409,
            "Este contrato não possui mensalidade fixa. Use a ativação gratuita; nenhum Pix de assinatura é necessário.",
        )

    existing_tenant_id = acceptance.get("linked_restaurante_id")
    if existing_tenant_id is not None:
        from ..services.acceptance_trial_policy import linked_acceptance_trial_clock
        with tenant_session_scope(db,int(existing_tenant_id)):
            linked_clock=linked_acceptance_trial_clock(db,int(existing_tenant_id))
        return {
            "success": True,
            "status": "already_activated",
            "restaurantId": str(existing_tenant_id),
            "message": "Este contrato já foi ativado previamente.",
            **linked_clock,
        }

    provider = resolve_active_saas_provider()
    if provider == "unavailable":
        raise HTTPException(503, "Cobrança da assinatura temporariamente indisponível.")
    if prospective_clock and provider!="asaas":
        raise HTTPException(503,"Pix Asaas temporariamente indisponível para esta contratação.")
    pix_ready = provider == "asaas" or (provider == "mercado_pago" and _pix_available()[0])

    raw_cycle = str(acceptance.get("billing_cycle") or "mensal").strip().lower()
    canonical_cycle = "annual" if raw_cycle in {"annual", "anual"} else "monthly"
    existing = get_billing_setup(db, normalized_protocol)
    if existing is not None:
        has_external_payment = bool(
            existing.provider_payment_method_reference or existing.provider_subscription_id
        )
        changing_provider = existing.provider != provider
        changing_setup = changing_provider or existing.payment_method_type != "pix"
        has_foreign_customer = changing_provider and bool(existing.provider_customer_id)
        if (
            has_external_payment
            or has_foreign_customer
            or (changing_setup and existing.status in {"pending", "ready"})
        ):
            raise HTTPException(
                409,
                "Já existe uma configuração financeira para este contrato. "
                "Concilie a tentativa anterior antes de selecionar outro Pix.",
            )

    upsert_billing_setup(
        db,
        protocol=normalized_protocol,
        contract_acceptance_id=str(acceptance["acceptance_id"]),
        provider=provider,
        payment_method_type="pix",
        status="ready",
        provider_customer_id=None,
        provider_payment_method_reference=None,
        provider_subscription_id=None,
        billing_cycle=canonical_cycle,
    )
    db.commit()
    billing = get_billing_setup(db, normalized_protocol)
    if billing is None:
        raise HTTPException(500, "Não foi possível persistir a escolha do Pix.")

    plan = str(acceptance.get("plan") or "pro").strip().lower()
    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED:
        enqueue_release_required(
            db,
            protocol=normalized_protocol,
            restaurant_name=str(acceptance.get("restaurant_name") or "Restaurante"),
            plan=plan,
            billing_cycle=canonical_cycle,
            payment_method_type="pix",
            prospective=bool(prospective_clock),
        )
        db.commit()
        return {
            "success": True,
            "status": "awaiting_release",
            "paymentMethodType": "pix",
            "amountDueToday": 0,
            "trialDays": SAAS_TRIAL_DAYS,
            **prospective_clock,
            "message": ("Pix selecionado. O prazo gratuito já é contado desde o aceite, sem cobrança hoje; a data não reinicia com a liberação." if prospective_clock else (
                "Pix selecionado sem cobrança hoje. Após a implantação e os 7 dias grátis, "
                "a cobrança será comunicada pelo KÔMA para pagamento e confirmação administrativa."
                if not pix_ready
                else (
                    "Pix anual selecionado. Nenhum valor é cobrado hoje; depois da implantação e dos 7 dias grátis, "
                    "um único QR do valor anual será gerado e quitará os próximos 12 meses."
                    if canonical_cycle == "annual"
                    else "Pix mensal selecionado. Nenhum valor é cobrado hoje; depois da implantação e dos 7 dias grátis, "
                    "o QR da primeira mensalidade será gerado no vencimento."
                )
            )),
        }

    provisioned = provision_restaurant_for_contract(
        db,
        acceptance=acceptance,
        billing_setup=billing,
        actor="saas_checkout",
    )
    return {
        "success": True,
        "status": "ready",
        "paymentMethodType": "pix",
        "restaurantId": str(provisioned["restaurant_id"]),
        "slug": provisioned.get("slug"),
        "trialDays": SAAS_TRIAL_DAYS,
        "trialStartsAfterSetup": True,
        "trialEndsAt": None,
        "activationToken": provisioned.get("invitation_token"),
        "amountDueToday": 0,
        **({**prospective_clock, "trialMaterializationPending": bool(provisioned.get("trial_materialization_pending",True))} if prospective_clock else {}),
        "message": ("Pix selecionado. Nenhuma cobrança no aceite; prazo grátis contado desde o primeiro aceite." if prospective_clock else
            "Pix selecionado. O trial começa após a implantação essencial e nenhum QR de cobrança é criado antes do vencimento."),
    }


def _administrator(user=Depends(get_current_user)):
    if str(user.cargo or "").lower() not in {"admin", "superadmin"}:
        raise HTTPException(403, "Somente o administrador pode gerenciar a assinatura.")
    return user


def _subscription_amount(db: Session, subscription: SaaSSubscription, restaurante_id: int) -> Decimal:
    """Resolve valor do Pix SaaS preservando grant Founders e contrato aceito."""
    try:
        resolved = resolve_tenant_subscription_price(
            db,
            restaurante_id,
            subscription=subscription,
            terms_loader=tenant_commercial_terms,
        )
    except FounderPriceConflictError as exc:
        raise HTTPException(409, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(
            409,
            "Os termos comerciais contratados estão indisponíveis para gerar a cobrança.",
        ) from exc
    except ValueError as exc:
        msg = str(exc)
        if "não encontrado" in msg.lower():
            raise HTTPException(404, "Restaurante não encontrado.") from exc
        raise HTTPException(
            409,
            "Tenant de assinatura sem aceite comercial vinculado; "
            "a cobrança não pode usar preço legado.",
        ) from exc
    return resolved.amount.quantize(_MONEY_QUANTUM)


def _pix_reference(restaurante_id: int, due_at: dt.datetime) -> str:
    return f"KOMA-SAAS-PIX-{restaurante_id}-{due_at.astimezone(dt.timezone.utc):%Y%m%d}"


def _payment_qr_payload(payment: dict[str, Any], *, due_at: dt.datetime | None, amount: Decimal) -> dict[str, Any]:
    transaction = ((payment.get("point_of_interaction") or {}).get("transaction_data") or {})
    return {
        "status": str(payment.get("status") or "pending").lower(),
        "paymentId": str(payment.get("id") or "") or None,
        "amount": str(amount.quantize(_MONEY_QUANTUM)),
        "dueAt": due_at.isoformat() if due_at else None,
        "qrCode": transaction.get("qr_code"),
        "qrCodeBase64": transaction.get("qr_code_base64"),
        "ticketUrl": transaction.get("ticket_url"),
        "expiresAt": payment.get("date_of_expiration"),
        "paymentMethodType": "pix",
        "automaticRenewal": False,
    }


def _create_pix_payment(*, restaurante_id: int, amount: Decimal, payer_email: str, due_at: dt.datetime, previous_payment_id: str | None = None) -> dict[str, Any]:
    service = default_saas_mp_service
    service._ensure_provider_ready()
    reference = _pix_reference(restaurante_id, due_at)
    now = dt.datetime.now(dt.timezone.utc)
    expiration = now + dt.timedelta(hours=_PIX_EXPIRATION_HOURS)

    if service.is_mock:
        return {
            "id": f"mock-pix-{restaurante_id}-{now:%Y%m%d%H%M}",
            "status": "pending",
            "payment_method_id": "pix",
            "external_reference": reference,
            "transaction_amount": float(amount),
            "currency_id": "BRL",
            "date_of_expiration": expiration.isoformat(),
            "point_of_interaction": {
                "transaction_data": {
                    "qr_code": f"000201-KOMA-SAAS-{restaurante_id}-{amount}",
                    "qr_code_base64": "",
                    "ticket_url": None,
                }
            },
        }

    notification_url = ""
    if settings.KOMA_PUBLIC_API_URL:
        notification_url = f"{settings.KOMA_PUBLIC_API_URL}/api/integrations/saas-pix/mercado-pago/webhook"
    payload: dict[str, Any] = {
        "transaction_amount": float(amount),
        "description": "Mensalidade KÔMA",
        "payment_method_id": "pix",
        "external_reference": reference,
        "date_of_expiration": expiration.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "payer": {"email": payer_email},
    }
    if notification_url:
        payload["notification_url"] = notification_url

    # Chave estável em retentativas da MESMA tentativa, mas diferente após
    # expiração/cancelamento do Pix anterior (inclusive no mesmo dia).
    previous_attempt = str(previous_payment_id or "").strip() or "initial"
    key_source = f"https://komafood.com.br/saas-pix/{restaurante_id}/{due_at.date().isoformat()}/{previous_attempt}"
    idempotency_key = str(uuid.uuid5(uuid.NAMESPACE_URL, key_source))
    try:
        with service._client() as client:
            response = client.post(
                "/v1/payments",
                json=payload,
                headers={"X-Idempotency-Key": idempotency_key},
            )
            if response.status_code >= 400:
                data = response.json() if response.headers.get("content-type", "").startswith("application/json") else {}
                detail = data.get("message") or data.get("error") or response.text
                raise SaasMercadoPagoError(f"Falha ao gerar o Pix: {detail}", status_code=response.status_code)
            result = response.json()
            service._validate_merchant_identity(result)
            if not result.get("id"):
                raise SaasMercadoPagoError("O gateway não retornou o identificador do Pix.", status_code=502)
            return result
    except SaasMercadoPagoError:
        raise
    except Exception as exc:
        raise SaasMercadoPagoError("Erro de comunicação ao gerar o Pix.") from exc


def _advance_paid_period(subscription: SaaSSubscription, paid_at: dt.datetime) -> None:
    months = 12 if str(subscription.billing_cycle or "").lower() in {"annual", "anual"} else 1
    month_index = paid_at.year * 12 + paid_at.month - 1 + months
    year, month_zero = divmod(month_index, 12)
    month = month_zero + 1
    end = paid_at.replace(year=year, month=month, day=min(paid_at.day, calendar.monthrange(year, month)[1]))
    anchor = _as_utc(getattr(subscription, 'trial_ends_at', None))
    if anchor is not None:
        from zoneinfo import ZoneInfo
        zone = ZoneInfo('America/Sao_Paulo')
        local_start = paid_at.astimezone(zone)
        local_anchor = anchor.astimezone(zone)
        local_index = local_start.year * 12 + local_start.month - 1 + months
        local_year, local_month_zero = divmod(local_index, 12)
        local_month = local_month_zero + 1
        end = local_anchor.replace(year=local_year, month=local_month,
            day=min(local_anchor.day, calendar.monthrange(local_year, local_month)[1])).astimezone(dt.timezone.utc)
    current_end = _as_utc(subscription.current_period_end)
    if current_end is None or end > current_end:
        subscription.current_period_start = paid_at
        subscription.current_period_end = end
    if subscription.status not in {"canceled", "suspended"}:
        subscription.status = "active"
    subscription.grace_until = None
    subscription.updated_at = dt.datetime.now(dt.timezone.utc)


def _reconcile_pix_payment(db: Session, subscription: SaaSSubscription, payment: dict[str, Any], *, restaurante_id: int) -> bool:
    if str(payment.get("status") or "").lower() != "approved":
        return False
    if str(payment.get("payment_method_id") or "").lower() != "pix":
        return False
    if str(payment.get("currency_id") or "BRL").upper() != "BRL":
        return False
    due_at = _as_utc(subscription.current_period_end) or _as_utc(subscription.trial_ends_at)
    if due_at is None:
        return False
    if str(payment.get("external_reference") or "") != _pix_reference(restaurante_id, due_at):
        return False
    expected = _subscription_amount(db, subscription, restaurante_id)
    if _normalized_money(payment.get("transaction_amount")) != expected.quantize(_MONEY_QUANTUM):
        return False
    paid_at = _parse_provider_datetime(payment.get("date_approved"))
    if paid_at is None:
        return False
    _advance_paid_period(subscription, due_at if subscription.trial_ends_at else paid_at)
    from ..services.signup_notifications import enqueue_billing_owner
    enqueue_billing_owner(db, tenant_id=restaurante_id, invoice_id=f'subscription-{due_at:%Y%m%d}',
        period=due_at.strftime('%Y-%m'), event='paid', amount=expected)
    db.commit()
    return True


def _get_existing_pix_payment_or_fail(payment_id: str) -> dict[str, Any] | None:
    """Evita criar segundo Pix quando a consulta anterior está incerta.

    Após o corte, apenas consulta; antes, só 404/410 permitem nova tentativa.
    """
    try:
        return default_saas_mp_service.get_payment(payment_id)
    except SaasMercadoPagoError as exc:
        if exc.status_code in {404, 410}:
            return None
        raise HTTPException(
            502, "Não foi possível confirmar o estado do Pix anterior. Tente novamente."
        ) from exc


@subscription_router.post("/pix")
def generate_or_get_subscription_pix(
    user=Depends(_administrator),
    db: Session = Depends(get_db),
    manual: bool = False,
):
    """Gera ou obtém cobrança Pix para a assinatura SaaS. Suporta manual=True para faturamento direto sem gateway."""
    if manual is True:
        return generate_subscription_manual_pix(user=user, db=db)

    restaurante_id = int(user.restaurante_id)
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurante_id)
        .with_for_update()
        .one_or_none()
    )
    if subscription is None:
        raise HTTPException(404, "Assinatura não encontrada.")
    payment_method = str(subscription.payment_method_type or "").strip().lower()
    provider_name = str(subscription.provider or "").strip().lower()
    if payment_method not in {"pix", "manual_pix", "hosted_invoice"} and provider_name != "manual_pix":
        raise HTTPException(409, "Esta assinatura não utiliza Pix.")

    now = dt.datetime.now(dt.timezone.utc)
    due_at = _as_utc(subscription.current_period_end) or _as_utc(subscription.trial_ends_at)
    if subscription.trial_started_at is None:
        from ..services.acceptance_trial_policy import pending_acceptance_trial_preview
        pending=pending_acceptance_trial_preview(db,subscription)
        if pending:
            return {"status":"not_due","paymentMethodType":"pix","automaticRenewal":False,
                    "dueAt":pending["trialAnchorEndsAt"],"trialStartsAfterSetup":False,**pending,
                    "message":"O prazo grátis é contado desde o aceite. A cobrança aguarda a materialização segura do calendário."}
        return {
            "status": "not_due",
            "paymentMethodType": "pix",
            "trialStartsAfterSetup": True,
            "dueAt": None,
            "automaticRenewal": False,
            "message": "O Pix só será gerado depois da implantação essencial e dos 7 dias grátis.",
        }
    if due_at is not None and now < due_at:
        return {
            "status": "not_due",
            "paymentMethodType": "pix",
            "trialStartsAfterSetup": False,
            "dueAt": due_at.isoformat(),
            "automaticRenewal": False,
            "message": "Ainda não há cobrança Pix vencida.",
        }

    if due_at is None:
        raise HTTPException(409, "Assinatura sem vencimento verificável.")
    if str(subscription.status or "").lower() not in {"trialing", "active", "past_due"}:
        raise HTTPException(409, "Assinatura não elegível para nova cobrança.")
    if provider_name == "asaas":
        from ..services.saas_asaas_billing import ensure_asaas_invoice_charge
        if not default_saas_asaas_service.is_configured():
            raise HTTPException(503, "Asaas indisponível; nenhuma cobrança foi criada em outro provedor.")
        try:
            return ensure_asaas_invoice_charge(
                db, restaurant_id=restaurante_id,
                payer_email=str(getattr(user, "email", "") or "").strip().lower(),
                billing_type="PIX",
            )
        except SaasAsaasError as exc:
            raise HTTPException(exc.status_code or 502, str(exc)) from exc

    amount = _subscription_amount(db, subscription, restaurante_id)

    if provider_name == "manual_pix" or payment_method == "manual_pix":
        from ..services.direct_pix_billing import create_invoice_pix, ensure_subscription_invoice
        invoice = ensure_subscription_invoice(db, restaurant_id=restaurante_id, due_at=due_at, amount=amount)
        if invoice.status == "paid":
            return {
                "status": "approved",
                "invoiceId": invoice.id,
                "amount": str(amount.quantize(_MONEY_QUANTUM)),
                "paidUntil": _as_utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
                "paymentMethodType": "pix",
                "message": "Mensalidade liquidada previamente.",
            }
        payer_email = str(getattr(user, "email", "") or "").strip().lower() or "admin@koma.test"
        return create_invoice_pix(
            db,
            restaurant_id=restaurante_id,
            invoice_id=invoice.id,
            payer_email=payer_email,
            manual=True,
        )

    if provider_name != "mercado_pago":
        raise HTTPException(409, "Provedor de assinatura não reconhecido; revisão necessária.")

    # O checkout V4 permanece ativo antes do corte; a partir dele, MP fica legado.
    from ..models import DirectPixFeeInvoice, RestaurantDirectPixConfig
    from ..services.direct_pix_billing import close_month, create_invoice_pix
    legacy_checkout = not saas_checkout_cutover_enabled()
    if legacy_checkout:
        direct_config = db.query(RestaurantDirectPixConfig).filter(
            RestaurantDirectPixConfig.restaurante_id == restaurante_id,
            RestaurantDirectPixConfig.enabled.is_(True),
        ).one_or_none()
        if direct_config is not None and subscription.billing_cycle in {"monthly", "mensal"}:
            from zoneinfo import ZoneInfo
            local_now = now.astimezone(ZoneInfo("America/Sao_Paulo"))
            period = (local_now.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
            try:
                close_month(db, restaurant_id=restaurante_id, period=period)
                db.flush()
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
    consolidated = db.query(DirectPixFeeInvoice).filter(
        DirectPixFeeInvoice.restaurante_id == restaurante_id,
        DirectPixFeeInvoice.status == "open",
        DirectPixFeeInvoice.subscription_amount > 0,
        DirectPixFeeInvoice.subscription_due_at == due_at,
    ).one_or_none()
    if consolidated is not None:
        try:
            return create_invoice_pix(db,restaurant_id=restaurante_id,invoice_id=consolidated.id,
                payer_email=str(user.email or ""))
        except (ValueError,SaasMercadoPagoError) as exc:
            raise HTTPException(409,str(exc)) from exc

    amount = _subscription_amount(db, subscription, restaurante_id)
    existing_payment_id = str(subscription.provider_subscription_id or "").strip()
    if existing_payment_id:
        existing_payment = _get_existing_pix_payment_or_fail(existing_payment_id)
        if existing_payment:
            if _reconcile_pix_payment(db, subscription, existing_payment, restaurante_id=restaurante_id):
                return {
                    **_payment_qr_payload(existing_payment, due_at=due_at, amount=amount),
                    "status": "approved",
                    "paidUntil": _as_utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
                }
            provider_status = str(existing_payment.get("status") or "").lower()
            period_start = _as_utc(subscription.current_period_start)
            settled_previous_cycle = bool(
                provider_status == "approved"
                and period_start is not None and due_at is not None and period_start < due_at
                and str(existing_payment.get("external_reference") or "") == _pix_reference(restaurante_id, period_start)
            )
            if provider_status == "approved" and not settled_previous_cycle:
                raise HTTPException(409, "Pagamento anterior aprovado, mas ainda não conciliado. Aguarde a verificação administrativa.")
            # QR vencido não prova encerramento financeiro no Mercado Pago.
            # Reutilizar a tentativa enquanto o provedor ainda pode aprová-la.
            if provider_status in {"pending", "in_process", "authorized"}:
                return _payment_qr_payload(existing_payment, due_at=due_at, amount=amount)
            if not settled_previous_cycle and provider_status not in {"cancelled", "rejected", "expired"}:
                raise HTTPException(409, "O estado do Pix anterior exige verificação antes de uma nova cobrança.")

    if not legacy_checkout:
        raise HTTPException(
            409, "Mercado Pago descontinuado para novas cobranças SaaS. Concilie e migre a assinatura antes do próximo ciclo."
        )
    mp_ready = False
    ensure_ready = getattr(default_saas_mp_service, "_ensure_provider_ready", None)
    if callable(ensure_ready):
        try:
            ensure_ready()
            mp_ready = True
        except SaasMercadoPagoError:
            mp_ready = False
    else:
        mp_ready = False

    if mp_ready:
        payer_email = str(getattr(user, "email", "") or "").strip().lower()
        if not payer_email or "@" not in payer_email:
            raise HTTPException(422, "O administrador precisa ter um e-mail válido para gerar o Pix.")
        try:
            payment = _create_pix_payment(
                restaurante_id=restaurante_id,
                amount=amount,
                payer_email=payer_email,
                due_at=due_at or now,
                previous_payment_id=existing_payment_id,
            )
        except SaasMercadoPagoError as exc:
            raise HTTPException(502, str(exc)) from exc

        subscription.provider_subscription_id = str(payment["id"])
        subscription.updated_at = now
        db.commit()
        return _payment_qr_payload(payment, due_at=due_at, amount=amount)

    raise HTTPException(503, "Mercado Pago indisponível; nenhuma cobrança foi criada em outro provedor.")


@subscription_router.post("/manual-pix")
def generate_subscription_manual_pix(
    user=Depends(_administrator),
    db: Session = Depends(get_db),
) -> dict:
    """Gera fatura única e payload Pix BR Code para pagamento manual da mensalidade sem dependência de gateway externo."""
    restaurante_id = int(user.restaurante_id)
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurante_id)
        .with_for_update()
        .one_or_none()
    )
    if subscription is None:
        raise HTTPException(404, "Assinatura não encontrada.")
    payment_method = str(subscription.payment_method_type or "").strip().lower()
    provider_name = str(subscription.provider or "").strip().lower()
    legacy_manual = (
        not saas_checkout_cutover_enabled() and provider_name == "mercado_pago"
        and not subscription.provider_subscription_id
    )
    if provider_name != "manual_pix" and not legacy_manual:
        raise HTTPException(409, "Contingência manual exige migração explícita e conciliação do provedor anterior.")
    if str(subscription.status or "").lower() not in {"trialing", "active", "past_due", "onboarding"}:
        raise HTTPException(409, "Assinatura não elegível para cobrança.")
    if payment_method not in {"pix", "manual_pix", "hosted_invoice"} and provider_name != "manual_pix":
        raise HTTPException(409, "Esta assinatura não utiliza Pix.")

    now = dt.datetime.now(dt.timezone.utc)
    due_at = _as_utc(subscription.current_period_end) or _as_utc(subscription.trial_ends_at)

    if subscription.trial_started_at is None:
        return {
            "status": "not_due",
            "paymentMethodType": "pix",
            "trialStartsAfterSetup": True,
            "dueAt": None,
            "automaticRenewal": False,
            "message": "O Pix só será gerado depois da implantação essencial e dos 7 dias grátis.",
        }

    if due_at is not None and now < due_at:
        return {
            "status": "not_due",
            "paymentMethodType": "pix",
            "trialStartsAfterSetup": False,
            "dueAt": due_at.isoformat(),
            "automaticRenewal": False,
            "message": "Ainda não há cobrança Pix vencida.",
        }

    if due_at is None:
        raise HTTPException(409, "Assinatura sem vencimento verificável.")
    amount = _subscription_amount(db, subscription, restaurante_id)
    from ..services.direct_pix_billing import create_invoice_pix, ensure_subscription_invoice

    invoice = ensure_subscription_invoice(db, restaurant_id=restaurante_id, due_at=due_at, amount=amount)
    if invoice.status == "paid":
        return {
            "status": "approved",
            "invoiceId": invoice.id,
            "amount": str(amount.quantize(_MONEY_QUANTUM)),
            "paidUntil": _as_utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
            "paymentMethodType": "pix",
            "message": "Mensalidade liquidada previamente.",
        }

    payer_email = str(getattr(user, "email", "") or "").strip().lower() or "admin@koma.test"
    return create_invoice_pix(
        db,
        restaurant_id=restaurante_id,
        invoice_id=invoice.id,
        payer_email=payer_email,
        manual=True,
    )


@webhook_router.post("/webhook")
async def mercado_pago_saas_pix_webhook(
    request: Request,
    x_signature: str | None = Header(default=None),
    x_request_id: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    from ..services.http_limits import read_limited_json

    try:
        payload = await read_limited_json(request, allow_empty=True)
    except HTTPException as exc:
        if exc.status_code == 413:
            raise
        payload = {}
    raw_data = payload.get("data") if isinstance(payload, dict) else None
    data = raw_data if isinstance(raw_data, dict) else {}
    payment_id = str(
        request.query_params.get("data.id")
        or request.query_params.get("id")
        or data.get("id")
        or payload.get("id")
        or ""
    ).strip()
    if not payment_id:
        raise HTTPException(400, "Notificação inválida.")

    signature_header = (x_signature or request.headers.get("x-signature") or "").strip()
    request_id = (x_request_id or request.headers.get("x-request-id") or "").strip()
    if not default_saas_mp_service.verify_webhook_signature(
        signature_header=signature_header,
        request_id=request_id,
        data_id=payment_id,
    ):
        raise HTTPException(401, "Assinatura de webhook do Mercado Pago inválida.")

    try:
        payment = default_saas_mp_service.get_payment(payment_id)
    except SaasMercadoPagoError as exc:
        if exc.status_code in {400, 404}:
            return {"status": "received", "reconciled": False, "reason": "payment_not_found"}
        raise HTTPException(502, "Não foi possível confirmar o Pix.") from exc

    fee_reference = str(payment.get("external_reference") or "").strip()
    fee_match = re.fullmatch(r"KOMA-FEE-(\d+)-([a-f0-9-]{36})",fee_reference)
    if fee_match:
        from ..services.direct_pix_billing import reconcile_invoice_payment
        restaurant_id = int(fee_match.group(1))
        with tenant_session_scope(db,restaurant_id):
            try:
                reconciled = reconcile_invoice_payment(db,restaurant_id=restaurant_id,
                    invoice_id=fee_match.group(2),payment=payment)
                db.commit()
            except ValueError as exc:
                db.rollback()
                raise HTTPException(409,str(exc)) from exc
        return {"status":"received","reconciled":reconciled}

    reference = str(payment.get("external_reference") or "").strip().upper()
    match = _PIX_REFERENCE_RE.fullmatch(reference)
    if not match:
        return {"status": "received", "reconciled": False, "reason": "foreign_payment"}
    restaurante_id = int(match.group(1))

    with tenant_session_scope(db, restaurante_id):
        subscription = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == restaurante_id)
            .with_for_update()
            .one_or_none()
        )
        if subscription is None or subscription.provider != "mercado_pago" or str(subscription.payment_method_type or "").lower() != "pix":
            return {"status": "received", "reconciled": False, "reason": "subscription_not_found"}
        if str(subscription.provider_subscription_id or "") != payment_id:
            return {"status": "received", "reconciled": False, "reason": "stale_payment"}
        reconciled = _reconcile_pix_payment(db, subscription, payment, restaurante_id=restaurante_id)
        return {"status": "received", "reconciled": reconciled}
