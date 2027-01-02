"""Orquestração Asaas para cobrança SaaS: fatura única, idempotência, webhooks e migração segura."""
from __future__ import annotations

import calendar
import json
import datetime as dt
import logging
import os
import re
import threading
import time
import uuid
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import event, or_, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import settings
from ..database import tenant_session_scope
from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from ..saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from ..super_admin_finance_models import SaaSBillingWebhookEvent, SaaSCompanyReceipt
from .billing_service import (
    ASAAS_REFUND_ACCESS_PROTECTED_TENANTS,
    FounderPriceConflictError,
    resolve_tenant_subscription_price,
)
from .direct_pix_billing import (
    BILLING_TIMEZONE,
    NOTICE_LEAD_DAYS,
    SUBSCRIPTION_GRACE_DAYS,
    ensure_subscription_invoice,
    utc,
)
from .saas_asaas import SaasAsaasError, SaasAsaasService, default_saas_asaas_service
from .saas_mercadopago import SaasMercadoPagoError, default_saas_mp_service
from .saas_pricing_catalog import estimate_charge_financials, method_availability_flags
from .sanitized_ops_notifier import notify_ops_channels
from .signup_notifications import enqueue_billing_owner

logger = logging.getLogger("koma.saas_asaas_billing")

_ASAAS_REF_RE = re.compile(
    r"^KOMA-SAAS-INV-(\d+)-([a-f0-9-]{36})$",
    re.IGNORECASE,
)
_MONEY_QUANTUM = Decimal("0.01")
_TERMINAL_ASAAS_STATUSES = {"DELETED", "REFUNDED", "CHARGEBACK_REQUESTED"}
_CONFIRMED_ASAAS_STATUSES = {"CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH"}
_ACTIVE_ASAAS_STATUSES = {"PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS", "DUNNING_REQUESTED"}


def _is_payment_deleted(payment: dict[str, Any] | None) -> bool:
    if not isinstance(payment, dict):
        return False
    return bool(payment.get("deleted")) or str(payment.get("status") or "").upper() == "DELETED"


def _get_payment_conflict(invoice: DirectPixFeeInvoice) -> dict[str, Any] | None:
    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    conflict = payload.get("asaas_conflict")
    return conflict if isinstance(conflict, dict) and conflict.get("reason") else None


_AMBIGUOUS_ATTEMPT_STATUSES = {"creating", "uncertain"}


def _get_uncertain_charge_attempt(invoice: DirectPixFeeInvoice) -> dict[str, Any] | None:
    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    attempt = payload.get("asaas_charge_attempt")
    if not isinstance(attempt, dict):
        return None
    if str(attempt.get("status") or "").strip().lower() in _AMBIGUOUS_ATTEMPT_STATUSES:
        return attempt
    return None


def _is_invoice_charge_verifying(invoice: DirectPixFeeInvoice) -> bool:
    if invoice.status != "open" or invoice.provider_payment_id:
        return False
    return (
        _get_uncertain_charge_attempt(invoice) is not None
        or str(invoice.provider_status or "").strip().upper() in {"CREATING", "UNCERTAIN"}
    )


def _clear_uncertain_charge_attempt(invoice: DirectPixFeeInvoice) -> None:
    payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
    if "asaas_charge_attempt" in payload:
        payload.pop("asaas_charge_attempt", None)
        invoice.payment_payload = payload or None


def derive_invoice_operator_state(
    invoice: DirectPixFeeInvoice,
    *,
    price_conflict: str | None = None,
    has_disputed_webhook: bool = False,
) -> dict[str, Any]:
    """Deriva estado legível (pendente, pago, estorno em andamento, divergência) e próximo passo."""
    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    conflict = _get_payment_conflict(invoice)
    refund_state_raw = payload.get("asaas_refund_state") if isinstance(payload.get("asaas_refund_state"), dict) else {}
    refund_status = str(refund_state_raw.get("status") or "").strip().lower()
    if not refund_status:
        if invoice.status == "refunded":
            refund_status = "refunded"
        elif _money(payload.get("asaas_settled_partial_refund_total")) is not None:
            refund_status = "partial"
        else:
            refund_status = "none"

    refunded_total = refund_state_raw.get("refundedTotal") or payload.get("asaas_settled_partial_refund_total")
    inv_status = str(invoice.status or "open").strip().lower()

    if conflict is not None or price_conflict or has_disputed_webhook or refund_status == "denied":
        if conflict is not None:
            next_step = (
                "Conflito de cobrança: uma cobrança anterior foi restaurada após substituição. "
                "Revise no Super Admin antes de reemitir."
            )
            reason = str(conflict.get("reason") or "payment_conflict")
        elif price_conflict:
            next_step = "Divergência de valor contratual/Founders. Revise no Super Admin antes de cobrar."
            reason = "price_conflict"
        elif refund_status == "denied":
            next_step = "Estorno recusado pelo provedor. Verifique o extrato e a cobrança no Super Admin."
            reason = "refund_denied"
        else:
            next_step = "Divergência detectada na conciliação do webhook. Revise os eventos no Super Admin."
            reason = "webhook_disputed"
        return {
            "operatorStatus": "divergência",
            "operatorNextStep": next_step,
            "refundState": refund_status,
            "hasConflict": True,
            "conflictReason": reason,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    if refund_status == "in_progress":
        return {
            "operatorStatus": "estorno em andamento",
            "operatorNextStep": "Estorno em processamento no Asaas. Aguarde a confirmação final sem alterar o acesso.",
            "refundState": "in_progress",
            "hasConflict": False,
            "conflictReason": None,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    if inv_status == "refunded":
        return {
            "operatorStatus": "estornada",
            "operatorNextStep": "Estorno integral concluído e conciliado.",
            "refundState": "refunded",
            "hasConflict": False,
            "conflictReason": None,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    if inv_status == "paid":
        next_step = (
            f"Cobrança liquidada com estorno parcial conciliado (R$ {refunded_total})."
            if refund_status == "partial" and refunded_total
            else "Cobrança liquidada e conciliada."
        )
        return {
            "operatorStatus": "pago",
            "operatorNextStep": next_step,
            "refundState": refund_status,
            "hasConflict": False,
            "conflictReason": None,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    if inv_status == "canceled":
        return {
            "operatorStatus": "cancelada",
            "operatorNextStep": "Cobrança cancelada/removida no provedor. Reemita se a competência ainda for devida.",
            "refundState": refund_status,
            "hasConflict": False,
            "conflictReason": None,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    if _is_invoice_charge_verifying(invoice):
        return {
            "operatorStatus": "verificando",
            "operatorNextStep": "Verificando cobrança no provedor. Aguarde a confirmação antes de tentar novamente.",
            "refundState": refund_status,
            "hasConflict": False,
            "conflictReason": None,
            "refundedTotal": str(refunded_total) if refunded_total is not None else None,
        }

    return {
        "operatorStatus": "pendente",
        "operatorNextStep": "Aguardando pagamento ou confirmação do Asaas. Use 'Verificar confirmação' se já foi pago.",
        "refundState": refund_status,
        "hasConflict": False,
        "conflictReason": None,
        "refundedTotal": str(refunded_total) if refunded_total is not None else None,
    }

_TENANT_CHARGE_LOCKS_GUARD = threading.Lock()
_TENANT_CHARGE_LOCKS: dict[int, threading.RLock] = {}


def _tenant_charge_lock(restaurant_id: int) -> threading.RLock:
    with _TENANT_CHARGE_LOCKS_GUARD:
        lock = _TENANT_CHARGE_LOCKS.get(int(restaurant_id))
        if lock is None:
            lock = threading.RLock()
            _TENANT_CHARGE_LOCKS[int(restaurant_id)] = lock
        return lock


def asaas_invoice_reference(restaurant_id: int, invoice_id: str) -> str:
    return f"KOMA-SAAS-INV-{int(restaurant_id)}-{invoice_id}"


def parse_asaas_invoice_reference(reference: str | None) -> tuple[int, str] | None:
    clean = (reference or "").strip()
    match = _ASAAS_REF_RE.fullmatch(clean)
    if not match:
        return None
    return int(match.group(1)), match.group(2).lower()


_ASAAS_SUB_REF_RE = re.compile(r"^koma-sub-(\d+)$", re.IGNORECASE)


def parse_asaas_subscription_reference(reference: str | None) -> int | None:
    clean = (reference or "").strip()
    match = _ASAAS_SUB_REF_RE.fullmatch(clean)
    if not match:
        return None
    return int(match.group(1))


def _money(value: object) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        parsed = Decimal(str(value)).quantize(_MONEY_QUANTUM)
    except (InvalidOperation, TypeError, ValueError):
        return None
    return parsed if parsed.is_finite() else None


def _parse_asaas_datetime(value: object, *, fallback: dt.datetime | None = None) -> dt.datetime:
    if value:
        raw = str(value).strip()
        try:
            if len(raw) == 10 and raw[4] == "-" and raw[7] == "-":
                d = dt.date.fromisoformat(raw)
                return dt.datetime(d.year, d.month, d.day, 12, 0, 0, tzinfo=BILLING_TIMEZONE).astimezone(
                    dt.timezone.utc
                )
            parsed = dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return parsed.replace(tzinfo=dt.timezone.utc) if parsed.tzinfo is None else parsed.astimezone(dt.timezone.utc)
        except ValueError:
            pass
    return fallback or dt.datetime.now(dt.timezone.utc)


def _calculate_paid_period(
    subscription: SaaSSubscription,
    *,
    due_at: dt.datetime | None,
    paid_at: dt.datetime,
    preserve_due_cycle: bool = False,
    preserve_annual_cycle: bool = False,
) -> tuple[dt.datetime, dt.datetime]:
    """Calcula a cobertura contratada preservando âncora local e dias grátis restantes.

    - Pagamento antecipado (`paid_at <= due_at`): mantém `due_at` como início do novo período pago,
      garantindo que nenhum dia restante do trial/ciclo atual seja perdido.
    - Fevereiro e meses de 28/29/30/31 dias: preserva o dia âncora original com clamp seguro.
    """
    paid_utc = utc(paid_at) or dt.datetime.now(dt.timezone.utc)
    due_utc = utc(due_at) or utc(subscription.current_period_end) or utc(subscription.trial_ends_at) or paid_utc
    anchor_utc = utc(subscription.trial_ends_at) or due_utc
    anchor_local = anchor_utc.astimezone(BILLING_TIMEZONE)
    months = 12 if str(subscription.billing_cycle or "").strip().lower() in {"annual", "anual"} else 1

    def _add_months_anchored(base_local: dt.datetime) -> dt.datetime:
        month_index = base_local.year * 12 + base_local.month - 1 + months
        year, month_zero = divmod(month_index, 12)
        month = month_zero + 1
        anchor_day = int(getattr(subscription, "billing_due_day", None) or anchor_local.day)
        anchor_day = max(1, min(anchor_day, 31))
        target_day = min(anchor_day, calendar.monthrange(year, month)[1])
        return base_local.replace(
            year=year,
            month=month,
            day=target_day,
            hour=anchor_local.hour,
            minute=anchor_local.minute,
            second=anchor_local.second,
            microsecond=anchor_local.microsecond,
        ).astimezone(dt.timezone.utc)

    if (preserve_due_cycle and months == 1) or (preserve_annual_cycle and months == 12) or paid_utc <= due_utc:
        # A monthly receipt settles the billed month, however late it is.
        # Later installments keep their own anchor and require separate payment.
        period_start = due_utc
        period_end = _add_months_anchored(due_utc.astimezone(BILLING_TIMEZONE))
    else:
        candidate_end = _add_months_anchored(due_utc.astimezone(BILLING_TIMEZONE))
        if candidate_end > paid_utc:
            period_start = due_utc
            period_end = candidate_end
        else:
            period_start = paid_utc
            period_end = _add_months_anchored(paid_utc.astimezone(BILLING_TIMEZONE))

    return period_start, period_end


def advance_paid_period_preserving_anchor(
    subscription: SaaSSubscription, *, due_at: dt.datetime | None, paid_at: dt.datetime,
    preserve_due_cycle: bool = False, preserve_annual_cycle: bool = False, now: dt.datetime | None = None,
) -> None:
    period_start, period_end = _calculate_paid_period(
        subscription, due_at=due_at, paid_at=paid_at, preserve_due_cycle=preserve_due_cycle,
        preserve_annual_cycle=preserve_annual_cycle,
    )
    current_end = utc(subscription.current_period_end)
    monthly = str(subscription.billing_cycle or "").strip().lower() not in {"annual", "anual"}
    preserve_billed_cycle=(preserve_due_cycle and monthly) or (preserve_annual_cycle and not monthly)
    if preserve_billed_cycle and current_end is not None and period_end <= current_end:
        # An older or replayed receipt cannot clear a newer delinquency.
        return
    if current_end is None or period_end > current_end:
        subscription.current_period_start = period_start
        subscription.current_period_end = period_end
        term_days = max(0, int(getattr(subscription, "payment_term_days", 0) or 0))
        if term_days > 0 or subscription.next_emission_at is not None:
            subscription.next_emission_at = period_end - dt.timedelta(days=term_days)
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    if subscription.status not in {"canceled", "suspended"}:
        if preserve_billed_cycle and period_end < now:
            subscription.status = "past_due"
            days = getattr(subscription, "grace_days", None)
            days = SUBSCRIPTION_GRACE_DAYS if days is None else max(0, int(days))
            subscription.grace_until = period_end + dt.timedelta(days=days)
        else:
            subscription.status = "active"
            subscription.grace_until = None
    subscription.updated_at = now


def _check_no_active_mp_conflict(
    db: Session,
    *,
    subscription: SaaSSubscription,
    invoice: DirectPixFeeInvoice | None,
) -> None:
    if invoice is not None and invoice.provider == "mercado_pago" and invoice.provider_payment_id:
        pid = str(invoice.provider_payment_id).strip()
        if not pid.startswith("manual-"):
            try:
                mp_payment = default_saas_mp_service.get_payment(pid)
            except SaasMercadoPagoError as exc:
                if exc.status_code not in {404, 410}:
                    raise HTTPException(
                        502,
                        "Não foi possível confirmar o encerramento da cobrança Mercado Pago anterior.",
                    ) from exc
                mp_payment = None
            if mp_payment is not None:
                mp_status = str(mp_payment.get("status") or "").lower()
                if mp_status in {"pending", "in_process", "approved"}:
                    raise HTTPException(
                        409,
                        "Já existe cobrança Mercado Pago ativa ou aprovada para este ciclo; "
                        "concilie antes de emitir no Asaas.",
                    )

    if (
        str(subscription.provider or "").lower() == "mercado_pago"
        and subscription.provider_subscription_id
    ):
        sub_ref = str(subscription.provider_subscription_id).strip()
        method = str(subscription.payment_method_type or "").lower()
        try:
            if method == "pix":
                mp_obj = default_saas_mp_service.get_payment(sub_ref)
            else:
                mp_obj = default_saas_mp_service.get_preapproval(sub_ref)
        except SaasMercadoPagoError as exc:
            if exc.status_code not in {404, 410}:
                raise HTTPException(
                    502,
                    "Não foi possível verificar a assinatura Mercado Pago existente antes de cobrar via Asaas.",
                ) from exc
            mp_obj = None
        if mp_obj is not None:
            mp_status = str(mp_obj.get("status") or "").lower()
            if mp_status in {"pending", "in_process", "authorized", "active"}:
                raise HTTPException(
                    409,
                    "Existe recorrência ou cobrança Mercado Pago ativa para este restaurante. "
                    "Execute a conciliação/migração antes de gerar cobrança no Asaas.",
                )


def _resolve_customer_tax_id(db: Session, restaurant_id: int, explicit_cpf_cnpj: str | None) -> str | None:
    if explicit_cpf_cnpj and re.sub(r"\D", "", explicit_cpf_cnpj):
        return explicit_cpf_cnpj
    from ..crypt import decrypt_field

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .one_or_none()
    )
    if sub is not None and getattr(sub, "payer_tax_id_encrypted", None):
        try:
            decrypted_sub_tax_id = decrypt_field(sub.payer_tax_id_encrypted)
            if decrypted_sub_tax_id and re.sub(r"\D", "", str(decrypted_sub_tax_id)):
                return str(decrypted_sub_tax_id)
        except Exception:
            pass

    if db.get_bind().dialect.name == "postgresql":
        # The same tenant-scoped receipt used by Meu Plano. Global acceptance
        # tables intentionally remain inaccessible to the application role.
        encrypted = db.execute(text(
            "SELECT receipt_snapshot_encrypted FROM koma_internal.current_contract_receipt() "
            "WHERE current_setting('app.current_restaurante_id', true) = :tenant"
        ), {"tenant": str(restaurant_id)}).scalar_one_or_none()
        if not encrypted:
            return None
        try:
            receipt = json.loads(decrypt_field(encrypted))
        except (TypeError, ValueError):
            return None
        party = receipt.get("contractingParty") if isinstance(receipt, dict) else None
        return party.get("taxId") if isinstance(party, dict) else None

    from ..contract_models import ContractAcceptance, RestaurantContractAcceptance
    link = db.query(RestaurantContractAcceptance).filter_by(restaurante_id=restaurant_id).order_by(
        RestaurantContractAcceptance.linked_at.desc(), RestaurantContractAcceptance.id.desc(),
    ).first()
    if link is not None:
        acc = db.get(ContractAcceptance, link.acceptance_id)
        if acc and acc.contracting_party_tax_id_encrypted:
            return decrypt_field(acc.contracting_party_tax_id_encrypted)
    return None


def _expected_invoice_charge_amount(invoice: DirectPixFeeInvoice) -> Decimal:
    base_total = (
        Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))
    ).quantize(_MONEY_QUANTUM)
    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    surcharge = _money(payload.get("fee_pass_through_amount") or payload.get("feePassThroughAmount"))
    if surcharge is not None and surcharge > Decimal("0.00"):
        return (base_total + surcharge).quantize(_MONEY_QUANTUM)
    return base_total


def _apply_overdue_grace_rule(
    subscription: SaaSSubscription,
    *,
    due_at: dt.datetime | None,
    now: dt.datetime | None = None,
    db: Session | None = None,
    contractual_due_at: dt.datetime | None = None,
) -> None:
    """Preserve legacy grace; prospective acceptance-origin uses contractual due+5."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    if not bool(getattr(subscription, "delinquency_block_enabled", True)):
        subscription.grace_until = None
    elif due_at is not None:
        from .acceptance_trial_policy import has_acceptance_anchored_calendar
        strict=bool(db is not None and has_acceptance_anchored_calendar(db,subscription))
        if strict:
            due_at=contractual_due_at or utc(subscription.current_period_end) or due_at
        raw_grace_days = 5 if strict else getattr(subscription, "grace_days", None)
        effective_grace_days = (
            max(0, int(raw_grace_days))
            if raw_grace_days is not None
            else SUBSCRIPTION_GRACE_DAYS
        )
        computed_grace_until = due_at + dt.timedelta(days=effective_grace_days)
        existing_grace_until = utc(getattr(subscription, "grace_until", None))
        if strict or existing_grace_until is None or existing_grace_until < computed_grace_until:
            subscription.grace_until = computed_grace_until
    if subscription.status in {"trialing", "active"}:
        subscription.status = "past_due"
    subscription.updated_at = now


def _charge_response_payload(
    *,
    invoice: DirectPixFeeInvoice,
    subscription: SaaSSubscription,
    plan_label: str,
    is_founder: bool,
    pix_qr: dict[str, Any] | None = None,
) -> dict[str, Any]:
    base_total = (Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))).quantize(
        _MONEY_QUANTUM
    )
    payload = dict(invoice.payment_payload or {})
    if pix_qr:
        if pix_qr.get("payload"):
            payload["qrCode"] = pix_qr["payload"]
        if pix_qr.get("encodedImage"):
            payload["qrCodeBase64"] = pix_qr["encodedImage"]
        if pix_qr.get("expirationDate"):
            payload["expiresAt"] = pix_qr["expirationDate"]

    surcharge = _money(payload.get("fee_pass_through_amount") or payload.get("feePassThroughAmount")) or Decimal("0.00")
    total = (base_total + surcharge).quantize(_MONEY_QUANTUM)
    est_fee = _money(payload.get("estimated_provider_fee_amount") or payload.get("estimatedProviderFeeAmount"))
    est_net = _money(payload.get("estimated_net_amount") or payload.get("estimatedNetAmount"))

    provider_status = str(invoice.provider_status or payload.get("providerStatus") or "PENDING").upper()
    normalized_status = (
        "approved"
        if invoice.status == "paid" or provider_status in _CONFIRMED_ASAAS_STATUSES
        else "overdue"
        if provider_status == "OVERDUE"
        else "pending"
    )
    return {
        "invoiceId": invoice.id,
        "status": normalized_status,
        "provider": invoice.provider or "asaas",
        "providerStatus": provider_status,
        "billingType": payload.get("billingType") or _cycle_billing_type_safe(str(subscription.payment_method_type or "pix")),
        "paymentId": invoice.provider_payment_id,
        "externalReference": invoice.external_reference,
        "hostedInvoiceUrl": invoice.hosted_invoice_url or payload.get("ticketUrl"),
        "ticketUrl": invoice.hosted_invoice_url or payload.get("ticketUrl"),
        "amount": str(total),
        "baseAmount": str(base_total),
        "fees": str(Decimal(str(invoice.fees or 0)).quantize(_MONEY_QUANTUM)),
        "subscriptionAmount": str(Decimal(str(invoice.subscription_amount or 0)).quantize(_MONEY_QUANTUM)),
        "feePassThroughAmount": str(surcharge),
        "feePolicy": payload.get("fee_policy") or payload.get("feePolicy"),
        "grossAmount": str(invoice.gross_amount) if invoice.gross_amount is not None else str(total),
        "providerFeeAmount": str(invoice.provider_fee_amount) if invoice.provider_fee_amount is not None else None,
        "estimatedProviderFeeAmount": str(est_fee) if est_fee is not None else None,
        "netAmount": str(invoice.net_amount) if invoice.net_amount is not None else None,
        "estimatedNetAmount": str(est_net) if est_net is not None else None,
        "dueAt": invoice.due_at.isoformat() if invoice.due_at else None,
        "paidAt": invoice.paid_at.isoformat() if invoice.paid_at else None,
        "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
        "qrCode": payload.get("qrCode"),
        "qrCodeBase64": payload.get("qrCodeBase64") or "",
        "expiresAt": payload.get("expiresAt"),
        "paymentMethodType": str(subscription.payment_method_type or "pix"),
        "planLabel": plan_label,
        "isFounder": is_founder,
        "automaticRenewal": False,
    }


def _cycle_billing_type_safe(method: str) -> str:
    clean = (method or "pix").strip().lower()
    return {
        "pix": "PIX",
        "boleto": "BOLETO",
        "credit_card": "CREDIT_CARD",
        "hosted_invoice": "UNDEFINED",
    }.get(clean, "PIX")


def _verifying_charge_payload(
    *,
    invoice: DirectPixFeeInvoice,
    subscription: SaaSSubscription,
    plan_label: str,
    is_founder: bool,
) -> dict[str, Any]:
    total = (Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))).quantize(
        _MONEY_QUANTUM
    )
    return {
        "invoiceId": invoice.id,
        "status": "verifying",
        "provider": "asaas",
        "providerStatus": str(invoice.provider_status or "UNCERTAIN").upper(),
        "paymentId": None,
        "externalReference": invoice.external_reference,
        "hostedInvoiceUrl": invoice.hosted_invoice_url,
        "ticketUrl": invoice.hosted_invoice_url,
        "amount": str(total),
        "fees": str(Decimal(str(invoice.fees or 0)).quantize(_MONEY_QUANTUM)),
        "subscriptionAmount": str(Decimal(str(invoice.subscription_amount or 0)).quantize(_MONEY_QUANTUM)),
        "dueAt": invoice.due_at.isoformat() if invoice.due_at else None,
        "paidAt": None,
        "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
        "qrCode": None,
        "qrCodeBase64": "",
        "expiresAt": None,
        "paymentMethodType": str(subscription.payment_method_type or "pix"),
        "planLabel": plan_label,
        "isFounder": is_founder,
        "automaticRenewal": False,
        "reconciling": True,
        "message": "Verificando cobrança no provedor. Aguarde a confirmação antes de tentar novamente.",
    }


def _validate_asaas_invoice_charge(invoice, subscription, charge) -> None:
    expected_amount = _expected_invoice_charge_amount(invoice)
    expected_customer = invoice.provider_customer_id or (
        subscription.provider_customer_id if subscription.provider == "asaas" else None
    )
    if (
        invoice.provider != "asaas"
        or (invoice.provider_payment_id and charge.payment_id != invoice.provider_payment_id)
        or not invoice.external_reference or charge.external_reference != invoice.external_reference
        or not expected_customer or charge.customer_id != expected_customer
        or charge.gross_amount != expected_amount
    ):
        raise HTTPException(409, "Identidade ou valor da cobrança Asaas diverge da fatura.")


def _apply_asaas_settlement(
    db: Session,
    *,
    invoice: DirectPixFeeInvoice,
    subscription: SaaSSubscription,
    payment: dict[str, Any],
    event_type: str,
    asaas: SaasAsaasService,
) -> bool:
    """Aplica liquidação/confirmação autoritativa Asaas de forma estritamente idempotente."""
    charge = asaas.normalize_payment(payment)
    provider_status = charge.status
    _validate_asaas_invoice_charge(invoice, subscription, charge)
    if provider_status not in _CONFIRMED_ASAAS_STATUSES:
        return False
    # Historical paid evidence is immutable; a new realigned cycle must
    # correspond to its service competence before access can advance.
    from .saas_cycle_competence import active_cycle_mapping, subscription_competence
    mapping = None
    if invoice.status != "paid" and Decimal(str(invoice.subscription_amount or 0)) > 0:
        mapping = active_cycle_mapping(db, invoice.restaurante_id)
        if mapping is not None:
            due = utc(invoice.subscription_due_at)
            if due is None or invoice.period != subscription_competence(db, invoice.restaurante_id, due):
                raise HTTPException(409, "Competência realinhada diverge da fatura confirmada.")
    invoice.provider = "asaas"
    invoice.provider_payment_id = charge.payment_id
    if charge.customer_id:
        invoice.provider_customer_id = charge.customer_id
    if charge.hosted_invoice_url:
        invoice.hosted_invoice_url = charge.hosted_invoice_url
    invoice.provider_status = provider_status
    _clear_uncertain_charge_attempt(invoice)
    # Preserve the original credited cash and fees when a later lookup contains refund data.
    if invoice.paid_at is None:
        invoice.gross_amount = charge.gross_amount
        if charge.fee_amount is not None:
            invoice.provider_fee_amount = charge.fee_amount
        if charge.net_amount is not None:
            invoice.net_amount = charge.net_amount

    now = dt.datetime.now(dt.timezone.utc)
    confirmed_ts = _parse_asaas_datetime(charge.confirmed_at or payment.get("confirmedDate"), fallback=now)
    paid_ts = _parse_asaas_datetime(charge.paid_at or payment.get("paymentDate"), fallback=confirmed_ts)

    if invoice.confirmed_at is None:
        invoice.confirmed_at = confirmed_ts
    # Financial reports recognize a gateway receipt only when funds are credited.
    if provider_status == "RECEIVED" and charge.billing_type != "RECEIVED_IN_CASH":
        if invoice.paid_at is None:
            invoice.paid_at = _parse_asaas_datetime(payment.get("creditDate"), fallback=now)

    already_paid = invoice.status == "paid"
    if not already_paid:
        if Decimal(str(invoice.subscription_amount or 0)) > Decimal("0.00"):
            due_at = utc(invoice.subscription_due_at) or utc(invoice.due_at) or paid_ts
            previous_end = utc(subscription.current_period_end)
            from .commercial_auto_billing_scope import fixed_due_calendar_started
            from .acceptance_trial_policy import acceptance_anchored_calendar_started
            advance_paid_period_preserving_anchor(subscription, due_at=due_at, paid_at=paid_ts,
                preserve_due_cycle=mapping is not None or fixed_due_calendar_started(db, subscription),
                preserve_annual_cycle=acceptance_anchored_calendar_started(db,subscription))
            payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
            cycle = None
            if utc(subscription.current_period_end) != previous_end:
                cycle = _paid_period_identity(subscription)
            # Persist even a non-advance (null): an out-of-order receipt cannot
            # later be mistaken for the invoice that extended paid access.
            invoice.payment_payload = {**payload, "asaas_paid_cycle": cycle}
        invoice.status = "paid"
        enqueue_billing_owner(
            db,
            tenant_id=int(invoice.restaurante_id),
            invoice_id=invoice.id,
            period=invoice.period,
            event="paid",
            amount=Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0)),
        )
        db.add(
            SuperAdminAuditLog(
                restaurante_id=int(invoice.restaurante_id),
                actor="gateway:asaas",
                action="SAAS_ASAAS_PAYMENT_CONFIRMED",
                reason=f"Confirmação financeira Asaas ({event_type or provider_status})",
                before_data={"invoice_id": invoice.id, "status": "open"},
                after_data={
                    "invoice_id": invoice.id,
                    "provider_payment_id": charge.payment_id,
                    "provider_status": provider_status,
                    "gross_amount": str(charge.gross_amount),
                    "fee_amount": str(charge.fee_amount) if charge.fee_amount is not None else None,
                    "net_amount": str(charge.net_amount) if charge.net_amount is not None else None,
                    "subscription_status": subscription.status,
                    "current_period_end": utc(subscription.current_period_end).isoformat()
                    if subscription.current_period_end
                    else None,
                },
            )
        )

    return True


_REALIGNED_EMISSION_BLOCK_MESSAGES = {
    "realigned_cycle_emission_not_authorized": "Calendário realinhado aguarda autorização operacional de emissão.",
    "realigned_cycle_manual_only": "A primeira cobrança realinhada foi autorizada apenas para emissão manual.",
    "realigned_cycle_authorization_window_expired": "A janela de emissão automática da primeira cobrança expirou; confira a cobrança.",
    "realigned_cycle_calendar_conflict": "Calendário ou carência divergem da liberação autorizada.",
    "realigned_cycle_terms_conflict": "Competência ou valor diverge da liberação autorizada.",
    "realigned_cycle_first_invoice_not_settled": "Mensalidade de realinhamento ainda não liquidada.",
}


def ensure_asaas_invoice_charge(
    db: Session,
    *,
    restaurant_id: int,
    payer_email: str,
    payer_name: str | None = None,
    payer_cpf_cnpj: str | None = None,
    billing_type: str = "PIX",
    allow_early: bool = False,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
    allow_reissue: bool = True,
    automatic: bool = False,
    expected_due_at: dt.datetime | None = None,
) -> dict[str, Any]:
    """Gera ou reutiliza a cobrança única da assinatura no Asaas (Pix + Fatura hospedada)."""
    with _tenant_charge_lock(restaurant_id):
        return _ensure_asaas_invoice_charge_locked(
            db,
            restaurant_id=restaurant_id,
            payer_email=payer_email,
            payer_name=payer_name,
            payer_cpf_cnpj=payer_cpf_cnpj,
            billing_type=billing_type,
            allow_early=allow_early,
            allow_reissue=allow_reissue,
            automatic=automatic,
            expected_due_at=expected_due_at,
            now=now,
            asaas_service=asaas_service,
        )


def _ensure_asaas_invoice_charge_locked(
    db: Session,
    *,
    restaurant_id: int,
    payer_email: str,
    payer_name: str | None = None,
    payer_cpf_cnpj: str | None = None,
    billing_type: str = "PIX",
    allow_early: bool = False,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
    allow_reissue: bool = True,
    automatic: bool = False,
    expected_due_at: dt.datetime | None = None,
) -> dict[str, Any]:
    from .saas_cycle_competence import active_cycle_mapping, realigned_emission_block_reason
    from .saas_cycle_realign import CycleRealignmentConflict
    asaas = asaas_service or default_saas_asaas_service
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    clean_billing_type = (billing_type or "PIX").strip().upper()
    if clean_billing_type not in {"PIX", "BOLETO", "CREDIT_CARD", "UNDEFINED"}:
        raise HTTPException(409, "Modalidade indisponível para emissão de fatura da assinatura.")
    if clean_billing_type != "PIX":
        boleto_ok = os.getenv("KOMA_SAAS_ASAAS_BOLETO_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}
        card_ok = os.getenv("KOMA_SAAS_ASAAS_CREDIT_CARD_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}
        if clean_billing_type == "BOLETO" and not boleto_ok:
            raise HTTPException(409, "Modalidade indisponível para emissão de fatura da assinatura.")
        if clean_billing_type == "CREDIT_CARD" and not card_ok:
            raise HTTPException(409, "Modalidade indisponível para emissão de fatura da assinatura.")
        if clean_billing_type == "UNDEFINED" and not (boleto_ok or card_ok):
            raise HTTPException(409, "Modalidade indisponível para emissão de fatura da assinatura.")

    restaurant = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .populate_existing()
        .one_or_none()
    )
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")

    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .populate_existing()
        .one_or_none()
    )
    if subscription is None:
        raise HTTPException(404, "Assinatura não encontrada.")
    if str(restaurant.billing_mode or "").strip().lower() != "subscription":
        raise HTTPException(409, "Restaurante não opera em modo de assinatura.")
    if str(restaurant.saas_status or "").strip().lower() == "canceled":
        raise HTTPException(409, "Restaurante cancelado; nenhuma nova cobrança pode ser emitida.")
    if str(subscription.provider or "").strip().lower() != "asaas":
        raise HTTPException(409, "Emissão Asaas disponível apenas quando o provedor da assinatura é Asaas.")
    if str(subscription.status or "").lower() == "canceled":
        raise HTTPException(409, "Assinatura cancelada; nenhuma nova cobrança pode ser emitida.")
    if str(subscription.provider or "").lower() == "asaas" and subscription.provider_subscription_id:
        raise HTTPException(
            409,
            "Assinatura gerenciada por recorrência nativa no Asaas; "
            "não é permitido emitir cobrança avulsa concorrente.",
        )
    sub_method = str(subscription.payment_method_type or "pix").strip().lower()
    allowed_methods_for_type = {
        "PIX": {"pix"},
        "BOLETO": {"boleto", "hosted_invoice"},
        "CREDIT_CARD": {"credit_card", "hosted_invoice"},
        "UNDEFINED": {"boleto", "credit_card", "hosted_invoice"},
    }[clean_billing_type]
    if sub_method not in allowed_methods_for_type:
        raise HTTPException(
            409,
            f"Modalidade da assinatura ({sub_method}) incompatível com emissão '{clean_billing_type}' no Asaas.",
        )

    due_at = utc(subscription.current_period_end) or utc(subscription.trial_ends_at)
    if subscription.trial_started_at is None or str(subscription.status or "").lower() == "onboarding" or due_at is None:
        from .acceptance_trial_policy import pending_acceptance_trial_preview
        pending=pending_acceptance_trial_preview(db,subscription)
        if pending:
            return {"status":"not_due","provider":"asaas","paymentMethodType":"pix",
                    "dueAt":pending["trialAnchorEndsAt"],"trialStartsAfterSetup":False,"automaticRenewal":False,**pending,
                    "message":"O prazo grátis é contado desde o aceite. A cobrança aguarda materialização segura do calendário."}
        return {
            "status": "not_due",
            "provider": "asaas",
            "paymentMethodType": str(subscription.payment_method_type or "pix"),
            "trialStartsAfterSetup": True,
            "dueAt": None,
            "automaticRenewal": False,
            "message": "A cobrança só será gerada após a implantação e os dias grátis.",
        }

    trial_end = utc(subscription.trial_ends_at)
    if trial_end and trial_end > due_at:
        due_at = trial_end
    first_eligible = utc(getattr(subscription, "first_charge_eligible_at", None))
    if first_eligible is not None and now < first_eligible:
        return {
            "status": "not_due",
            "provider": "asaas",
            "paymentMethodType": str(subscription.payment_method_type or "pix"),
            "trialStartsAfterSetup": False,
            "dueAt": due_at.isoformat(),
            "firstChargeEligibleAt": first_eligible.isoformat(),
            "automaticRenewal": False,
            "message": "A primeira cobrança ainda está dentro do período gratuito configurado.",
        }
    emission_at = utc(getattr(subscription, "next_emission_at", None))
    default_early_start = due_at - dt.timedelta(days=NOTICE_LEAD_DAYS)
    if emission_at is not None and emission_at <= due_at:
        early_window_start = min(emission_at, default_early_start)
    else:
        early_window_start = default_early_start
    within_trial = trial_end is not None and now < trial_end
    deferred_after_due = emission_at is not None and emission_at > due_at and now < emission_at
    if deferred_after_due or (now < due_at and (within_trial or not (allow_early and now >= early_window_start))):
        return {
            "status": "not_due",
            "provider": "asaas",
            "paymentMethodType": str(subscription.payment_method_type or "pix"),
            "trialStartsAfterSetup": False,
            "dueAt": due_at.isoformat(),
            "nextEmissionAt": emission_at.isoformat() if emission_at else None,
            "automaticRenewal": False,
            "message": "Ainda não há cobrança vencida.",
        }

    # Fail closed before payer/price/provider work for an unreleased exception.
    from .saas_cycle_competence import authorized_cycle_release
    try:
        mapping = active_cycle_mapping(db, restaurant_id)
        if mapping and not authorized_cycle_release(db, restaurant_id, mapping):
            raise HTTPException(409, _REALIGNED_EMISSION_BLOCK_MESSAGES["realigned_cycle_emission_not_authorized"])
    except CycleRealignmentConflict as exc:
        raise HTTPException(409, str(exc)) from None

    try:
        resolved_price = resolve_tenant_subscription_price(db, restaurant_id, subscription=subscription)
    except FounderPriceConflictError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(409, str(exc)) from exc

    if not resolved_price.contract_protocol:
        raise HTTPException(409, "É necessário vincular a condição comercial aceita antes de emitir a fatura.")
    from .commercial_auto_billing_scope import enabled as commercial_scope_enabled
    general_scope = automatic and commercial_scope_enabled()

    def validate_commercial_scope_locked(sub):
        if not commercial_scope_enabled() or not is_auto_billing_enabled():
            raise HTTPException(409, "Emissão comercial automática foi desativada.")
        # The same pure preflight used by the scheduler is evaluated against
        # the refreshed rows after every lock acquisition. In particular a
        # new first eligibility/extended free period/postponed emission date
        # can invalidate this attempt without changing the contractual due.
        eligible, reason, meta = is_subscription_eligible_for_auto_billing(db, sub, now=now)
        if not eligible:
            message = _REALIGNED_EMISSION_BLOCK_MESSAGES.get(reason)
            if reason in {"before_due_at", "before_first_charge_eligible_at", "before_next_emission_at"}:
                message = "A data de emissão foi adiada; aguarde o calendário autorizado."
            raise HTTPException(409, message or "Assinatura fora do escopo comercial automático autorizado.")
        if meta["dueAt"] != due_at or meta["method"] != "pix" or clean_billing_type != "PIX":
            raise HTTPException(409, "A competência ou forma de pagamento mudou durante a emissão.")
        fresh_price = meta["resolvedPrice"]
        if (fresh_price.amount != resolved_price.amount or fresh_price.contract_protocol != resolved_price.contract_protocol
                or fresh_price.billing_cycle != resolved_price.billing_cycle):
            raise HTTPException(409, "Condição comercial mudou antes da emissão.")

    if general_scope:
        validate_commercial_scope_locked(subscription)
    if expected_due_at is not None and utc(expected_due_at) != due_at:
        raise HTTPException(409, "A competência mudou durante a emissão; consulte o calendário novamente.")
    try:
        mapping=active_cycle_mapping(db,restaurant_id)
        reason=realigned_emission_block_reason(db,restaurant_id,subscription,due_at,resolved_price,
            now=now,automatic=automatic,billing_type=clean_billing_type,mapping=mapping)
    except CycleRealignmentConflict as exc:
        raise HTTPException(409,str(exc)) from None
    if reason:
        raise HTTPException(409, _REALIGNED_EMISSION_BLOCK_MESSAGES[reason])
    asaas._ensure_ready()
    invoice = ensure_subscription_invoice(
        db,
        restaurant_id=restaurant_id,
        due_at=due_at,
        amount=resolved_price.amount,
    )
    if utc(invoice.subscription_due_at) != due_at or Decimal(str(invoice.subscription_amount or 0)) != resolved_price.amount:
        raise HTTPException(409, "Fatura existente não corresponde ao ciclo e preço aceitos.")
    if invoice.status != "paid" and invoice.provider_payment_id and invoice.provider != "asaas":
        raise HTTPException(409, "Cobrança anterior de outro provedor ou sem classificação; concilie antes de emitir.")
    if invoice.status != "paid" and invoice.provider == "manual_pix":
        raise HTTPException(409, "Fatura manual em aberto; concilie antes de emitir.")
    if not invoice.external_reference or invoice.provider != "asaas":
        invoice.external_reference = invoice.external_reference or asaas_invoice_reference(restaurant_id, invoice.id)
        if invoice.provider is None:
            invoice.provider = "asaas"
        # Persistir a fatura e sua referência antes da chamada externa para sobreviver a timeouts.
        db.commit()

    if general_scope:
        restaurant = db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().populate_existing().one()
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .populate_existing()
        .one()
    )
    invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.id == invoice.id)
        .with_for_update()
        .populate_existing()
        .one()
    )

    if invoice.status == "paid":
        return _charge_response_payload(
            invoice=invoice,
            subscription=subscription,
            plan_label=resolved_price.plan_label,
            is_founder=resolved_price.is_founder,
        )

    if expected_due_at is not None and (utc(subscription.current_period_end) or utc(subscription.trial_ends_at)) != utc(expected_due_at):
        raise HTTPException(409, "A competência mudou durante a emissão; consulte o calendário novamente.")
    if general_scope:
        validate_commercial_scope_locked(subscription)
        if invoice.provider_customer_id and invoice.provider_customer_id != subscription.provider_customer_id:
            raise HTTPException(409, "Pagador da assinatura mudou; concilie a fatura antes de emitir.")
    if invoice.status == "refunded":
        raise HTTPException(409, "Ciclo estornado no Asaas; reemissão exige revisão administrativa.")
    if _get_payment_conflict(invoice) is not None:
        raise HTTPException(
            409,
            "Conflito de cobrança detectado para esta competência (cobrança anterior restaurada após substituição). Revise antes de emitir novamente.",
        )

    _check_no_active_mp_conflict(db, subscription=subscription, invoice=invoice)
    if invoice.provider == "manual_pix" or str(invoice.provider_payment_id or "").startswith("manual-"):
        raise HTTPException(409, "Fatura Pix manual em aberto; concilie antes de emitir no Asaas.")
    if invoice.provider == "mercado_pago" and invoice.provider_payment_id:
        raise HTTPException(409, "Fatura Mercado Pago requer migração explícita.")

    reference = invoice.external_reference or asaas_invoice_reference(restaurant_id, invoice.id)
    invoice.external_reference = reference
    invoice.provider = "asaas"
    db.flush()

    asaas._ensure_ready()

    existing_payment: dict[str, Any] | None = None
    is_verifying = _is_invoice_charge_verifying(invoice)
    if invoice.provider_payment_id:
        try:
            existing_payment = asaas.get_payment(str(invoice.provider_payment_id))
        except SaasAsaasError as exc:
            if exc.status_code in {401, 403}:
                raise HTTPException(exc.status_code, f"Credencial Asaas rejeitada: {exc}") from exc
            if exc.status_code not in {404, 410}:
                raise HTTPException(502, f"Não foi possível consultar a cobrança no Asaas: {exc}") from exc
            if not allow_reissue:
                raise HTTPException(409, "Cobrança anterior indisponível; revise antes de reemitir.") from exc
            existing_payment = None
    else:
        # Recuperação automática após timeout: buscar por externalReference antes de criar nova cobrança.
        try:
            existing_payment = asaas.find_payment_by_external_reference(reference)
        except SaasAsaasError as exc:
            if is_verifying:
                return _verifying_charge_payload(
                    invoice=invoice,
                    subscription=subscription,
                    plan_label=resolved_price.plan_label,
                    is_founder=resolved_price.is_founder,
                )
            raise HTTPException(
                exc.status_code if exc.status_code in {401, 403, 429, 502, 503, 504} else 502,
                f"Não foi possível verificar cobranças existentes no Asaas: {exc}",
            ) from exc
        if existing_payment is None and is_verifying:
            # Busca vazia não prova inexistência da cobrança quando há tentativa incerta persistida.
            return _verifying_charge_payload(
                invoice=invoice,
                subscription=subscription,
                plan_label=resolved_price.plan_label,
                is_founder=resolved_price.is_founder,
            )

    if existing_payment is not None:
        ext_status = str(existing_payment.get("status") or "").upper()
        ext_deleted = _is_payment_deleted(existing_payment)
        if ext_status in {"REFUNDED", "CHARGEBACK_REQUESTED"}:
            raise HTTPException(409, "Cobrança anterior estornada ou contestada; revise antes de reemitir.")
        if not ext_deleted and ext_status in _CONFIRMED_ASAAS_STATUSES:
            _apply_asaas_settlement(
                db,
                invoice=invoice,
                subscription=subscription,
                payment=existing_payment,
                event_type="PAYMENT_CONFIRMED" if ext_status == "CONFIRMED" else "PAYMENT_RECEIVED",
                asaas=asaas,
            )
            notify_saas_billing_realtime(
                restaurant_id,
                event_type="invoice_settled",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
            db.commit()
            return _charge_response_payload(
                invoice=invoice,
                subscription=subscription,
                plan_label=resolved_price.plan_label,
                is_founder=resolved_price.is_founder,
            )
        if not ext_deleted and ext_status in _ACTIVE_ASAAS_STATUSES:
            invoice.provider_payment_id = str(existing_payment["id"])
            invoice.provider_customer_id = str(existing_payment.get("customer") or invoice.provider_customer_id or "") or None
            invoice.hosted_invoice_url = str(existing_payment.get("invoiceUrl") or invoice.hosted_invoice_url or "") or None
            invoice.provider_status = ext_status
            pix_qr = None
            if not (invoice.payment_payload or {}).get("qrCode") and str(existing_payment.get("billingType") or "PIX").upper() in {"PIX", "UNDEFINED"}:
                try:
                    pix_qr = asaas.get_pix_qr_code(str(existing_payment["id"]))
                except SaasAsaasError:
                    pix_qr = None
            response = _charge_response_payload(
                invoice=invoice,
                subscription=subscription,
                plan_label=resolved_price.plan_label,
                is_founder=resolved_price.is_founder,
                pix_qr=pix_qr,
            )
            invoice.payment_payload = response
            notify_saas_billing_realtime(
                restaurant_id,
                event_type="invoice_emitted",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
            db.commit()
            return response
        if not allow_reissue:
            raise HTTPException(409, "Cobrança anterior exige revisão antes da reemissão automática.")
        if (ext_deleted or ext_status in _TERMINAL_ASAAS_STATUSES) and invoice.provider_payment_id:
            prev_ids = list(invoice.previous_payment_ids or [])
            if invoice.provider_payment_id not in prev_ids:
                prev_ids.append(invoice.provider_payment_id)
            invoice.previous_payment_ids = prev_ids
            invoice.payment_attempt = (invoice.payment_attempt or 0) + 1
            invoice.provider_payment_id = None
            invoice.provider_status = None
            invoice.payment_payload = None
            if invoice.status == "canceled":
                invoice.status = "open"
            db.flush()
    elif invoice.status == "canceled":
        if not allow_reissue:
            raise HTTPException(409, "Cobrança anterior cancelada; revise antes da reemissão.")
        invoice.status = "open"
        invoice.provider_status = None
        invoice.payment_payload = None
        db.flush()

    customer_id = (
        invoice.provider_customer_id
        or (subscription.provider_customer_id if str(subscription.provider or "").lower() == "asaas" else None)
    )
    if not customer_id:
        tax_id = _resolve_customer_tax_id(db, restaurant_id, payer_cpf_cnpj)
        if automatic and commercial_scope_enabled():
            from ..tax_ids import tax_id_kind
            if tax_id_kind(tax_id) is None:
                raise HTTPException(422, "CPF/CNPJ comercial inválido; emissão automática pausada.")
        if not tax_id:
            raise HTTPException(
                422,
                "CPF ou CNPJ do responsável financeiro é obrigatório para emitir cobrança no Asaas.",
            )
        try:
            customer = asaas.ensure_customer(
                tenant_id=restaurant_id,
                name=payer_name or restaurant.nome,
                cpf_cnpj=tax_id,
                email=payer_email,
            )
        except SaasAsaasError as exc:
            raise HTTPException(exc.status_code or 502, str(exc)) from exc
        customer_id = customer.customer_id
        if str(subscription.provider or "").lower() == "asaas" or not subscription.provider_customer_id:
            subscription.provider_customer_id = customer_id

    base_total = (
        Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))
    ).quantize(_MONEY_QUANTUM)
    catalog_method = {
        "PIX": "pix",
        "BOLETO": "boleto",
        "CREDIT_CARD": "credit_card",
        "UNDEFINED": "credit_card" if sub_method == "credit_card" else "boleto",
    }[clean_billing_type]
    financials = estimate_charge_financials(
        method=catalog_method,
        billing_cycle=str(subscription.billing_cycle or "monthly"),
        net_desired=base_total,
        is_founder=resolved_price.is_founder,
        force_absorb=bool(resolved_price.is_founder or resolved_price.source == "founder_grant"),
        as_of=now.astimezone(BILLING_TIMEZONE).date(),
    )
    surcharge_amount = financials["surchargeAmount"]
    total_amount = (base_total + surcharge_amount).quantize(_MONEY_QUANTUM)
    due_local_date = due_at.astimezone(BILLING_TIMEZONE).date()
    today_local_date = now.astimezone(BILLING_TIMEZONE).date()
    effective_due_date = max(due_local_date, today_local_date)
    # The realigned period is an internal uniqueness key, not the commercial
    # month displayed by Asaas. Preserve externalReference and historical payload.
    description = (f"{resolved_price.plan_label} — mensalidade {due_local_date:%m/%Y}, vencimento {due_local_date:%d/%m/%Y}"
                   if mapping else f"{resolved_price.plan_label} — competência {invoice.period}")

    # Persistir a tentativa ANTES do POST externo para sobreviver a timeout/reinício/concorrência.
    attempt_number = int(invoice.payment_attempt or 0) + 1
    attempt_payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
    attempt_payload["billingType"] = clean_billing_type
    attempt_payload["fee_pass_through_amount"] = str(surcharge_amount)
    attempt_payload["fee_policy"] = financials["appliedPolicy"]
    if financials["estimatedFeeAmount"] is not None:
        attempt_payload["estimated_provider_fee_amount"] = str(financials["estimatedFeeAmount"])
    if financials["estimatedNetAmount"] is not None:
        attempt_payload["estimated_net_amount"] = str(financials["estimatedNetAmount"])
    attempt_record = {
        "attemptId": str(uuid.uuid4()),
        "attemptNumber": attempt_number,
        "externalReference": reference,
        "status": "creating",
        "billingType": clean_billing_type,
        "amount": str(total_amount),
        "startedAt": now.isoformat(),
        "updatedAt": now.isoformat(),
    }
    attempt_payload["asaas_charge_attempt"] = attempt_record
    invoice.provider = "asaas"
    invoice.provider_customer_id = customer_id
    invoice.external_reference = reference
    invoice.provider_status = "CREATING"
    invoice.payment_payload = attempt_payload
    if str(subscription.provider or "").lower() == "asaas" or not subscription.provider_customer_id:
        subscription.provider_customer_id = customer_id
    invoice_id = str(invoice.id)
    db.commit()

    if general_scope:
        # The persisted attempt is recovery evidence, not permanent consent.
        # Re-lock in canonical order and validate again before the external POST.
        restaurant = db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().populate_existing().one()
        subscription = db.query(SaaSSubscription).filter_by(restaurante_id=restaurant_id).with_for_update().populate_existing().one()
        invoice = db.query(DirectPixFeeInvoice).filter_by(id=invoice_id,restaurante_id=restaurant_id).with_for_update().populate_existing().one()
        current_attempt = _get_uncertain_charge_attempt(invoice)
        if not current_attempt or current_attempt.get("attemptId") != attempt_record["attemptId"]:
            raise HTTPException(409, "Tentativa de cobrança mudou; concilie antes de emitir.")
        try:
            validate_commercial_scope_locked(subscription)
            if (invoice.status != "open" or invoice.provider_payment_id or invoice.provider_customer_id != customer_id
                    or subscription.provider_customer_id != customer_id
                    or invoice.external_reference != reference or utc(invoice.subscription_due_at) != due_at
                    or Decimal(str(invoice.subscription_amount or 0)) != resolved_price.amount):
                raise HTTPException(409, "Fatura mudou durante a emissão; concilie antes de emitir.")
        except HTTPException:
            # No POST was sent from this attempt. Release only our own marker;
            # never discard evidence from a different attempt or provider receipt.
            if invoice.status == "open" and not invoice.provider_payment_id:
                _clear_uncertain_charge_attempt(invoice)
                if invoice.provider_status == "CREATING":
                    invoice.provider_status = None
                db.commit()
            raise
    try:
        created = asaas.create_payment(
            customer_id=customer_id,
            value=total_amount,
            due_date=effective_due_date,
            description=description,
            external_reference=reference,
            billing_type=clean_billing_type,
        )
    except SaasAsaasError as exc:
        is_definite_rejection = exc.status_code in {400, 401, 403, 404, 422}
        subscription = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == restaurant_id)
            .with_for_update()
            .populate_existing()
            .one()
        )
        invoice = (
            db.query(DirectPixFeeInvoice)
            .filter(DirectPixFeeInvoice.id == invoice_id)
            .with_for_update()
            .populate_existing()
            .one()
        )
        if is_definite_rejection:
            _clear_uncertain_charge_attempt(invoice)
            if invoice.provider_status == "CREATING":
                invoice.provider_status = None
            db.commit()
            raise HTTPException(exc.status_code or 422, str(exc)) from exc

        payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
        cur_attempt = dict(payload.get("asaas_charge_attempt") or attempt_record)
        cur_attempt["status"] = "uncertain"
        cur_attempt["lastError"] = str(exc)[:300]
        cur_attempt["updatedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
        payload["asaas_charge_attempt"] = cur_attempt
        invoice.payment_payload = payload
        if not invoice.provider_payment_id:
            invoice.provider_status = "UNCERTAIN"
        db.commit()

        # Reconciliação imediata best-effort caso o provedor já tenha indexado.
        try:
            recovered = asaas.find_payment_by_external_reference(reference)
        except SaasAsaasError:
            recovered = None
        if recovered is not None:
            subscription = (
                db.query(SaaSSubscription)
                .filter(SaaSSubscription.restaurante_id == restaurant_id)
                .with_for_update()
                .populate_existing()
                .one()
            )
            invoice = (
                db.query(DirectPixFeeInvoice)
                .filter(DirectPixFeeInvoice.id == invoice_id)
                .with_for_update()
                .populate_existing()
                .one()
            )
            rec_status = str(recovered.get("status") or "").upper()
            if not _is_payment_deleted(recovered) and rec_status in _CONFIRMED_ASAAS_STATUSES:
                _apply_asaas_settlement(
                    db,
                    invoice=invoice,
                    subscription=subscription,
                    payment=recovered,
                    event_type="PAYMENT_CONFIRMED" if rec_status == "CONFIRMED" else "PAYMENT_RECEIVED",
                    asaas=asaas,
                )
                notify_saas_billing_realtime(
                    restaurant_id,
                    event_type="invoice_settled",
                    invoice_id=invoice_id,
                    status=str(invoice.status),
                    db=db,
                )
                db.commit()
                return _charge_response_payload(
                    invoice=invoice,
                    subscription=subscription,
                    plan_label=resolved_price.plan_label,
                    is_founder=resolved_price.is_founder,
                )
            if not _is_payment_deleted(recovered) and rec_status in _ACTIVE_ASAAS_STATUSES:
                pix_qr_rec: dict[str, Any] | None = None
                if str(recovered.get("billingType") or billing_type).upper() in {"PIX", "UNDEFINED"}:
                    try:
                        pix_qr_rec = asaas.get_pix_qr_code(str(recovered["id"]))
                    except SaasAsaasError:
                        pix_qr_rec = None
                charge_rec = asaas.normalize_payment(recovered, pix_qr=pix_qr_rec)
                invoice.provider_payment_id = charge_rec.payment_id
                invoice.provider_customer_id = charge_rec.customer_id or customer_id
                invoice.hosted_invoice_url = charge_rec.hosted_invoice_url
                invoice.provider_status = charge_rec.status
                invoice.gross_amount = charge_rec.gross_amount
                invoice.provider_fee_amount = charge_rec.fee_amount
                invoice.net_amount = charge_rec.net_amount
                _clear_uncertain_charge_attempt(invoice)
                resp_rec = _charge_response_payload(
                    invoice=invoice,
                    subscription=subscription,
                    plan_label=resolved_price.plan_label,
                    is_founder=resolved_price.is_founder,
                    pix_qr=pix_qr_rec,
                )
                invoice.payment_payload = resp_rec
                db.commit()
                return resp_rec

        return _verifying_charge_payload(
            invoice=invoice,
            subscription=subscription,
            plan_label=resolved_price.plan_label,
            is_founder=resolved_price.is_founder,
        )

    pix_qr: dict[str, Any] | None = None
    if str(created.get("billingType") or billing_type).upper() in {"PIX", "UNDEFINED"}:
        try:
            pix_qr = asaas.get_pix_qr_code(str(created["id"]))
        except SaasAsaasError as exc:
            logger.warning("Pix QR ainda indisponível para cobrança Asaas %s: %s", created.get("id"), exc)

    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .populate_existing()
        .one()
    )
    invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.id == invoice_id)
        .with_for_update()
        .populate_existing()
        .one()
    )
    if invoice.status == "paid":
        _clear_uncertain_charge_attempt(invoice)
        db.commit()
        return _charge_response_payload(
            invoice=invoice,
            subscription=subscription,
            plan_label=resolved_price.plan_label,
            is_founder=resolved_price.is_founder,
        )

    charge = asaas.normalize_payment(created, pix_qr=pix_qr)
    invoice.provider = "asaas"
    invoice.provider_customer_id = customer_id
    invoice.provider_payment_id = charge.payment_id
    invoice.hosted_invoice_url = charge.hosted_invoice_url
    invoice.provider_status = charge.status
    invoice.gross_amount = charge.gross_amount
    invoice.provider_fee_amount = charge.fee_amount
    invoice.net_amount = charge.net_amount
    _clear_uncertain_charge_attempt(invoice)

    response_payload = _charge_response_payload(
        invoice=invoice,
        subscription=subscription,
        plan_label=resolved_price.plan_label,
        is_founder=resolved_price.is_founder,
        pix_qr=pix_qr,
    )
    invoice.payment_payload = response_payload

    if subscription.provider == "asaas" and not subscription.provider_customer_id:
        subscription.provider_customer_id = customer_id
    subscription.updated_at = now
    notify_saas_billing_realtime(
        restaurant_id,
        event_type="invoice_reissued" if allow_reissue and (invoice.payment_attempt or 0) > 0 else "invoice_emitted",
        invoice_id=str(invoice.id),
        status=str(invoice.status),
        db=db,
    )
    db.commit()
    return response_payload


def _post_asaas_refund(
    db: Session,
    invoice: DirectPixFeeInvoice,
    *,
    total: Decimal,
    billing_type: object,
) -> Decimal:
    """Append the verified increment against credited cash; caller holds the invoice row lock."""
    if invoice.paid_at is None:
        return Decimal("0.00")

    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    key = "asaas_posted_refund_total"
    previous = _money(payload.get(key)) or Decimal("0.00")
    delta = total - previous
    if delta <= 0:
        return Decimal("0.00")

    confirmed_at = dt.datetime.now(dt.timezone.utc)
    method = {"PIX": "pix", "BOLETO": "boleto", "CREDIT_CARD": "credit_card"}.get(
        str(billing_type or "").upper(), "other",
    )
    db.add(
        SaaSCompanyReceipt(
            restaurante_id=invoice.restaurante_id,
            source_type="asaas_subscription_refund",
            provider="asaas",
            external_reference=f"asaas_refund:{invoice.id}:{int(total * 100)}",
            payment_method=method,
            status="refunded",
            competence_period=confirmed_at.astimezone(BILLING_TIMEZONE).strftime("%Y-%m"),
            gross_amount=delta,
            received_at=confirmed_at,
        )
    )
    # Marker and ledger movement are committed together with the invoice and its audit/inbox.
    invoice.payment_payload = {**payload, key: str(total)}
    return delta


def _completed_refunds_total(refunds: list[Any]) -> Decimal | None:
    total = Decimal("0.00")
    for item in refunds:
        if not isinstance(item, dict) or item.get("status") != "DONE":
            continue
        amount = _money(item.get("value"))
        if amount is None or amount <= 0:
            return None
        total += amount
    return total


def _record_partial_asaas_refund(db: Session, invoice: DirectPixFeeInvoice, payment: dict[str, Any]) -> str:
    """Audita o incremento confirmado pelo provedor, inclusive com eventos fora de ordem."""
    if invoice.status != "paid":
        return "partial_refund_without_local_payment"

    refunds = payment.get("refunds")
    if not isinstance(refunds, list):
        return "partial_refund_without_completed_items"

    total = _completed_refunds_total(refunds)
    gross = _expected_invoice_charge_amount(invoice)
    if total is None or total >= gross:
        return "invalid_partial_refund_amount"

    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    previous_total = _money(payload.get("asaas_settled_partial_refund_total")) or Decimal("0.00")
    if total < previous_total:
        return "no_new_completed_partial_refund"

    posted = _post_asaas_refund(db, invoice, total=total, billing_type=payment.get("billingType"))
    if total == previous_total and posted == 0:
        return "no_new_completed_partial_refund"

    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    invoice.payment_payload = {
        **payload,
        "asaas_settled_partial_refund_total": str(total),
        "asaas_refund_state": {
            "status": "partial",
            "eventType": "PAYMENT_PARTIALLY_REFUNDED",
            "refundedTotal": str(total),
            "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        },
    }
    db.add(
        SuperAdminAuditLog(
            restaurante_id=invoice.restaurante_id,
            actor="gateway:asaas",
            action="SAAS_ASAAS_PARTIAL_REFUND" if total > previous_total else "SAAS_ASAAS_REFUND_CASH_POSTED",
            reason="Conciliação de estorno parcial confirmado pelo Asaas",
            before_data={"invoice_id": invoice.id, "refunded_total": str(previous_total)},
            after_data={
                "invoice_id": invoice.id,
                "provider_payment_id": invoice.provider_payment_id,
                "refunded_total": str(total),
                "refunded_delta": str(total - previous_total),
                "cash_reversal_posted": str(posted),
            },
        )
    )
    return "payment_partially_refunded"


def _paid_period_identity(subscription: SaaSSubscription) -> dict[str, str] | None:
    start = utc(subscription.current_period_start)
    end = utc(subscription.current_period_end)
    if start is None or end is None or start >= end:
        return None
    return {"start": start.astimezone(dt.timezone.utc).isoformat(), "end": end.astimezone(dt.timezone.utc).isoformat()}


def _refund_access_window(
    invoice: DirectPixFeeInvoice, subscription: SaaSSubscription, *, db: Session | None = None,
) -> tuple[dt.datetime, dt.datetime] | None:
    if (
        invoice.restaurante_id != subscription.restaurante_id
        or invoice.restaurante_id in ASAAS_REFUND_ACCESS_PROTECTED_TENANTS
        or invoice.provider != "asaas"
        or invoice.status not in {"paid", "refunded"}
        or Decimal(str(invoice.subscription_amount or 0)) <= 0
    ):
        return None
    current_start = utc(subscription.current_period_start)
    current_end = utc(subscription.current_period_end)
    if current_start is None or current_end is None or current_start >= current_end:
        return None

    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    if "asaas_paid_cycle" in payload:
        cycle = payload["asaas_paid_cycle"]
        if not isinstance(cycle, dict):
            return None  # A known non-advance must not be mistaken for paid coverage.
        try:
            start = utc(dt.datetime.fromisoformat(cycle["start"]))
            end = utc(dt.datetime.fromisoformat(cycle["end"]))
        except (KeyError, TypeError, ValueError):
            return None
        if db is not None:
            from .saas_cycle_competence import active_cycle_mapping
            mapping = active_cycle_mapping(db, invoice.restaurante_id)
            if mapping and mapping["historical_invoice_id"] == invoice.id:
                plan = mapping["plan"]
                if (start.isoformat() != plan["historical_start"] or end.isoformat() != plan["historical_end"]):
                    return None
                end = mapping["first_due"]  # corrected coverage, historical payload untouched
        if start >= end or ((start, end) != (current_start, current_end) and end != current_start):
            return None
    else:
        # Historic records are safe to match only by both exact current
        # boundaries. Do not guess a cycle for a late, shifted payment.
        due = utc(invoice.subscription_due_at) or utc(invoice.due_at)
        confirmed = utc(invoice.confirmed_at) or utc(invoice.paid_at)
        if due is None or confirmed is None or due != current_start:
            return None
        start, end = _calculate_paid_period(subscription, due_at=due, paid_at=due)
        if (start, end) != (current_start, current_end):
            return None

    old_start = utc(subscription.asaas_refunded_period_start)
    old_end = utc(subscription.asaas_refunded_period_end)
    if old_start is not None and old_end is not None:
        if old_start <= start and old_end >= end:
            return None
        if old_start <= end and start <= old_end:
            # Two adjacent refunded periods may coexist when one was prepaid.
            return min(start, old_start), max(end, old_end)
        if old_end > end:
            return None
    return start, end


def _record_full_asaas_refund(
    db: Session, invoice: DirectPixFeeInvoice, subscription: SaaSSubscription, payment: dict[str, Any],
) -> bool | None:
    """Registra estorno terminal. None indica divergência nas parcelas informadas."""
    previous_status = invoice.status
    gross = _expected_invoice_charge_amount(invoice)
    refunds = payment.get("refunds")
    if refunds is not None and (not isinstance(refunds, list) or _completed_refunds_total(refunds) != gross):
        # Older/chargeback responses can omit the array; when supplied, it must
        # agree with the authoritative terminal payment status.
        return None
    posted = _post_asaas_refund(db, invoice, total=gross, billing_type=payment.get("billingType"))
    revoked = _refund_access_window(invoice, subscription, db=db)
    if revoked is not None:
        subscription.asaas_refunded_period_start, subscription.asaas_refunded_period_end = revoked
    if previous_status == "refunded" and posted == 0 and not revoked:
        return False
    invoice.status = "refunded"
    invoice.provider_status = "REFUNDED"
    payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
    payload["asaas_refund_state"] = {
        "status": "refunded",
        "eventType": "PAYMENT_REFUNDED",
        "refundedTotal": str(gross),
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    invoice.payment_payload = payload
    db.add(
        SuperAdminAuditLog(
            restaurante_id=invoice.restaurante_id,
            actor="gateway:asaas",
            action=(
                "SAAS_ASAAS_REFUNDED_ACCESS_RECONCILED" if previous_status == "refunded" and revoked
                else "SAAS_ASAAS_REFUND_CASH_POSTED" if previous_status == "refunded"
                else "SAAS_ASAAS_PAYMENT_REFUNDED"
            ),
            reason="Estorno integral confirmado pelo Asaas",
            before_data={"invoice_id": invoice.id, "status": previous_status},
            after_data={
                "invoice_id": invoice.id,
                "provider_payment_id": invoice.provider_payment_id,
                "status": "refunded",
                "provider_status": "REFUNDED",
                "cash_reversal_posted": str(posted),
                "original_credit_recorded": invoice.paid_at is not None,
                "paid_cycle_revoked": {"start": revoked[0].isoformat(), "end": revoked[1].isoformat()}
                if revoked else None,
            },
        )
    )
    return True


_SAAS_BILLING_SA_AFTER_COMMIT_KEY = "saas_billing_super_admin_after_commit"
_SAAS_BILLING_SA_SAVEPOINTS_KEY = "saas_billing_super_admin_savepoints"


@event.listens_for(Session, "after_commit")
def _flush_saas_billing_super_admin_after_commit(session: Session) -> None:
    if session.in_nested_transaction():
        return
    pending = session.info.pop(_SAAS_BILLING_SA_AFTER_COMMIT_KEY, [])
    if not pending:
        return
    try:
        from ..websocket_manager import manager

        for scope, reason in pending:
            manager.broadcast_super_admin_sync(scope, reason=reason)
    except Exception as exc:  # pragma: no cover - defensive realtime notification
        logger.warning("SaaS billing super admin after-commit notify skipped: %s", type(exc).__name__)


@event.listens_for(Session, "after_transaction_create")
def _snapshot_saas_billing_super_admin_savepoint(session: Session, transaction) -> None:
    if transaction.nested:
        session.info.setdefault(_SAAS_BILLING_SA_SAVEPOINTS_KEY, {})[transaction] = list(
            session.info.get(_SAAS_BILLING_SA_AFTER_COMMIT_KEY, [])
        )


@event.listens_for(Session, "after_rollback")
def _discard_saas_billing_super_admin_on_rollback(session: Session) -> None:
    nested = session.get_nested_transaction()
    snapshots = session.info.get(_SAAS_BILLING_SA_SAVEPOINTS_KEY, {})
    if nested in snapshots:
        session.info[_SAAS_BILLING_SA_AFTER_COMMIT_KEY] = list(snapshots[nested])
        return
    session.info.pop(_SAAS_BILLING_SA_AFTER_COMMIT_KEY, None)


@event.listens_for(Session, "after_transaction_end")
def _clean_saas_billing_super_admin_notifications(session: Session, transaction) -> None:
    session.info.get(_SAAS_BILLING_SA_SAVEPOINTS_KEY, {}).pop(transaction, None)
    if transaction.parent is None:
        session.info.pop(_SAAS_BILLING_SA_AFTER_COMMIT_KEY, None)
        session.info.pop(_SAAS_BILLING_SA_SAVEPOINTS_KEY, None)


def _build_billing_realtime_payload(
    *,
    event_type: str,
    invoice_id: str | None = None,
    status: str | None = None,
) -> dict[str, Any]:
    """Monta payload mínimo e sanitizado (zero PII, CPF/CNPJ, e-mail ou QR Code)."""
    safe_event_type = str(event_type or "billing_updated").strip()[:64]
    safe_invoice_id = str(invoice_id).strip()[:64] if invoice_id else None
    safe_status = str(status).strip()[:32] if status else None
    return {
        "event": "billing_updated",
        "event_type": safe_event_type,
        "invoice_id": safe_invoice_id,
        "status": safe_status,
    }


def notify_saas_billing_realtime(
    restaurant_id: int | None,
    *,
    event_type: str,
    invoice_id: str | None = None,
    status: str | None = None,
    db: Session | None = None,
) -> None:
    """Agenda/dispara broadcast WebSocket para painel operacional e KÔMA Central.

    Quando `db` é informado, enfileira via `manager.queue_committed_broadcast` e
    hook `after_commit` (garantindo ZERO broadcast se ocorrer rollback).
    Sem `db`, mantém fallback síncrono imediato via `broadcast_sync`.
    """
    try:
        from ..websocket_manager import manager

        valid_tenant = (
            isinstance(restaurant_id, int)
            and not isinstance(restaurant_id, bool)
            and restaurant_id > 0
        )
        payload = _build_billing_realtime_payload(
            event_type=event_type,
            invoice_id=invoice_id,
            status=status,
        )
        sa_reason = f"billing:{payload['event_type']}:{int(restaurant_id) if valid_tenant else 0}"

        if db is not None and hasattr(db, "info"):
            if valid_tenant:
                manager.queue_committed_broadcast(db, payload, int(restaurant_id))
            db.info.setdefault(_SAAS_BILLING_SA_AFTER_COMMIT_KEY, []).append(("billing", sa_reason))
            return

        if valid_tenant:
            manager.broadcast_sync(payload, int(restaurant_id))
        manager.broadcast_super_admin_sync("billing", reason=sa_reason)
    except Exception as exc:  # pragma: no cover - defensive realtime notification
        logger.warning("SaaS billing realtime notify skipped: %s", type(exc).__name__)


def reconcile_asaas_invoice_status(
    db: Session,
    *,
    restaurant_id: int,
    invoice_id: str | None = None,
    refresh_settled: bool = False,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Consulta o estado autoritativo no Asaas e reconcilia fatura e assinatura."""
    asaas = asaas_service or default_saas_asaas_service
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if subscription is None:
        raise HTTPException(404, "Assinatura não encontrada.")

    query = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id)
    if invoice_id:
        query = query.filter(DirectPixFeeInvoice.id == invoice_id)
    else:
        query = query.order_by(DirectPixFeeInvoice.created_at.desc(), DirectPixFeeInvoice.period.desc())
    invoice = query.with_for_update().populate_existing().first()
    if invoice is None:
        return {"status": "no_invoice", "reconciled": False}
    terminal_refund = {"status": "refunded", "invoiceId": invoice.id, "reconciled": False}
    if invoice.status == "refunded":
        payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
        gross = Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))
        posted = _money(payload.get("asaas_posted_refund_total")) or Decimal("0.00")
        # Do not reopen the invoice. Admin may explicitly reconcile a historical
        # terminal refund that predates the cash ledger, after provider validation.
        if not (
            refresh_settled and invoice.provider == "asaas" and invoice.provider_payment_id
            and ((invoice.paid_at is not None and posted < gross) or _refund_access_window(invoice, subscription, db=db) is not None)
        ):
            return terminal_refund
    if invoice.status == "paid" and (
        invoice.provider != "asaas"
        or (invoice.provider_status != "CONFIRMED" and not refresh_settled)
    ):
        return {
            "status": "approved",
            "invoiceId": invoice.id,
            "reconciled": False,
            "paidAt": invoice.paid_at.isoformat() if invoice.paid_at else None,
            "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
            "hostedInvoiceUrl": invoice.hosted_invoice_url,
        }
    if invoice.provider != "asaas":
        return {"status": "not_generated", "invoiceId": invoice.id, "reconciled": False}
    if not invoice.provider_payment_id:
        if not _is_invoice_charge_verifying(invoice) or not invoice.external_reference:
            return {"status": "not_generated", "invoiceId": invoice.id, "reconciled": False}
        try:
            recovered = asaas.find_payment_by_external_reference(str(invoice.external_reference))
        except SaasAsaasError as exc:
            if exc.status_code in {401, 403}:
                raise HTTPException(exc.status_code, f"Credencial Asaas rejeitada: {exc}") from exc
            return {
                "status": "verifying",
                "invoiceId": invoice.id,
                "provider": "asaas",
                "providerStatus": "UNCERTAIN",
                "reconciled": False,
                "reconciling": True,
                "message": "Verificando cobrança no provedor.",
            }
        if recovered is None:
            return {
                "status": "verifying",
                "invoiceId": invoice.id,
                "provider": "asaas",
                "providerStatus": "UNCERTAIN",
                "reconciled": False,
                "reconciling": True,
                "message": "Verificando cobrança no provedor.",
            }
        rec_charge = asaas.normalize_payment(recovered)
        _validate_asaas_invoice_charge(invoice, subscription, rec_charge)
        pix_qr_rec: dict[str, Any] | None = None
        if str(recovered.get("billingType") or "PIX").upper() in {"PIX", "UNDEFINED"} and rec_charge.status not in _CONFIRMED_ASAAS_STATUSES:
            try:
                pix_qr_rec = asaas.get_pix_qr_code(rec_charge.payment_id)
            except SaasAsaasError:
                pix_qr_rec = None
        invoice.provider_payment_id = rec_charge.payment_id
        if rec_charge.customer_id:
            invoice.provider_customer_id = rec_charge.customer_id
        if rec_charge.hosted_invoice_url:
            invoice.hosted_invoice_url = rec_charge.hosted_invoice_url
        invoice.provider_status = rec_charge.status
        invoice.gross_amount = rec_charge.gross_amount
        invoice.provider_fee_amount = rec_charge.fee_amount
        invoice.net_amount = rec_charge.net_amount
        _clear_uncertain_charge_attempt(invoice)
        if rec_charge.status in _CONFIRMED_ASAAS_STATUSES:
            _apply_asaas_settlement(
                db,
                invoice=invoice,
                subscription=subscription,
                payment=recovered,
                event_type="PAYMENT_CONFIRMED" if rec_charge.status == "CONFIRMED" else "PAYMENT_RECEIVED",
                asaas=asaas,
            )
            notify_saas_billing_realtime(
                int(invoice.restaurante_id),
                event_type="invoice_settled",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
            db.commit()
            return {
                "status": "approved",
                "invoiceId": invoice.id,
                "paymentId": invoice.provider_payment_id,
                "providerStatus": rec_charge.status,
                "reconciled": True,
                "paidAt": invoice.paid_at.isoformat() if invoice.paid_at else None,
                "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
                "hostedInvoiceUrl": invoice.hosted_invoice_url,
            }
        resolved_price = resolve_tenant_subscription_price(db, restaurant_id, subscription=subscription)
        response_payload = _charge_response_payload(
            invoice=invoice,
            subscription=subscription,
            plan_label=resolved_price.plan_label,
            is_founder=resolved_price.is_founder,
            pix_qr=pix_qr_rec,
        )
        invoice.payment_payload = response_payload
        db.commit()
        return {**response_payload, "reconciled": True}

    try:
        verified = asaas.get_payment(str(invoice.provider_payment_id))
    except SaasAsaasError as exc:
        if exc.status_code in {401, 403}:
            notify_ops_channels(
                event_type="SAAS_PROVIDER_INVALID_CREDENTIALS",
                severity="error",
                tenant_id=restaurant_id,
                summary="Credencial Asaas rejeitada ao reconciliar fatura SaaS.",
                details={"status_code": exc.status_code, "invoice_id": invoice.id},
                cooldown_seconds=300.0,
                dedup_key="reconcile_status",
            )
        raise HTTPException(502, f"Falha ao consultar cobrança no Asaas: {exc}") from exc

    verified_status = str(verified.get("status") or "").upper()
    verified_deleted = _is_payment_deleted(verified)
    if verified_status not in _CONFIRMED_ASAAS_STATUSES and not verified_deleted:
        _validate_asaas_invoice_charge(invoice, subscription, asaas.normalize_payment(verified))
    if verified_status == "REFUNDED":
        changed = _record_full_asaas_refund(db, invoice, subscription, verified)
        if changed is None:
            raise HTTPException(409, "Detalhamento do estorno Asaas diverge do total da fatura.")
        if changed:
            notify_saas_billing_realtime(
                int(invoice.restaurante_id),
                event_type="invoice_refunded",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
        db.commit()
        return {"status": "refunded", "invoiceId": invoice.id, "providerStatus": verified_status, "reconciled": changed}

    if invoice.status == "refunded":
        return terminal_refund

    if verified_deleted:
        if invoice.status == "paid":
            return {
                "status": "approved",
                "invoiceId": invoice.id,
                "reconciled": False,
                "paidAt": invoice.paid_at.isoformat() if invoice.paid_at else None,
                "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
                "hostedInvoiceUrl": invoice.hosted_invoice_url,
            }
        reconciled = invoice.status != "canceled" or invoice.provider_status != "DELETED"
        if invoice.provider == "asaas":
            invoice.provider_status = "DELETED"
            invoice.status = "canceled"
            if reconciled:
                notify_saas_billing_realtime(
                    int(invoice.restaurante_id),
                    event_type="invoice_canceled",
                    invoice_id=str(invoice.id),
                    status=str(invoice.status),
                    db=db,
                )
                db.commit()
        return {
            "status": "canceled",
            "invoiceId": invoice.id,
            "providerStatus": "DELETED",
            "reconciled": reconciled,
            "hostedInvoiceUrl": invoice.hosted_invoice_url,
        }

    if verified_status in _CONFIRMED_ASAAS_STATUSES:
        settled = _apply_asaas_settlement(
            db,
            invoice=invoice,
            subscription=subscription,
            payment=verified,
            event_type="PAYMENT_CONFIRMED" if verified_status == "CONFIRMED" else "PAYMENT_RECEIVED",
            asaas=asaas,
        )
        if verified.get("refunds"):
            reason = _record_partial_asaas_refund(db, invoice, verified)
            settled = settled or reason == "payment_partially_refunded"
        if settled:
            notify_saas_billing_realtime(
                int(invoice.restaurante_id),
                event_type="invoice_settled",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
        db.commit()
        return {
            "status": "approved",
            "invoiceId": invoice.id,
            "providerStatus": verified_status,
            "reconciled": settled,
            "paidAt": invoice.paid_at.isoformat() if invoice.paid_at else None,
            "paidUntil": utc(subscription.current_period_end).isoformat() if subscription.current_period_end else None,
            "hostedInvoiceUrl": invoice.hosted_invoice_url,
        }

    # A pending or denied attempt may coexist with an earlier completed partial refund.
    if refresh_settled and invoice.status == "paid" and verified.get("refunds"):
        reason = _record_partial_asaas_refund(db, invoice, verified)
        if reason == "payment_partially_refunded":
            notify_saas_billing_realtime(
                int(invoice.restaurante_id),
                event_type="invoice_partially_refunded",
                invoice_id=str(invoice.id),
                status=str(invoice.status),
                db=db,
            )
            db.commit()
            return {
                "status": "approved", "invoiceId": invoice.id,
                "providerStatus": verified_status, "reconciled": True,
            }

    # Status reads must never undo a confirmed invoice or import a different provider's data.
    was_verifying = _get_uncertain_charge_attempt(invoice) is not None
    existing_payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    missing_charge_details = not existing_payload.get("paymentId")
    if invoice.status != "paid" and invoice.provider == "asaas":
        if was_verifying or missing_charge_details:
            pix_qr_ver: dict[str, Any] | None = None
            if str(verified.get("billingType") or "PIX").upper() in {"PIX", "UNDEFINED"}:
                try:
                    pix_qr_ver = asaas.get_pix_qr_code(str(invoice.provider_payment_id))
                except SaasAsaasError:
                    pix_qr_ver = None
            charge_ver = asaas.normalize_payment(verified, pix_qr=pix_qr_ver)
            if charge_ver.customer_id:
                invoice.provider_customer_id = charge_ver.customer_id
            if charge_ver.hosted_invoice_url:
                invoice.hosted_invoice_url = charge_ver.hosted_invoice_url
            invoice.provider_status = verified_status
            invoice.gross_amount = charge_ver.gross_amount
            invoice.provider_fee_amount = charge_ver.fee_amount
            invoice.net_amount = charge_ver.net_amount
            _clear_uncertain_charge_attempt(invoice)
            resolved_price = resolve_tenant_subscription_price(db, restaurant_id, subscription=subscription)
            response_payload = _charge_response_payload(
                invoice=invoice,
                subscription=subscription,
                plan_label=resolved_price.plan_label,
                is_founder=resolved_price.is_founder,
                pix_qr=pix_qr_ver,
            )
            invoice.payment_payload = response_payload
            db.commit()
            return {
                **response_payload,
                "status": "overdue" if verified_status == "OVERDUE" else "pending",
                "reconciled": True,
            }
        if invoice.provider_status != verified_status:
            invoice.provider_status = verified_status
            notify_saas_billing_realtime(
                int(invoice.restaurante_id),
                event_type="invoice_overdue" if verified_status == "OVERDUE" else "invoice_status_updated",
                invoice_id=str(invoice.id),
                status=verified_status.lower(),
                db=db,
            )
            db.commit()
    return {
        "status": "overdue" if verified_status == "OVERDUE" else "pending",
        "invoiceId": invoice.id,
        "paymentId": invoice.provider_payment_id,
        "providerStatus": verified_status,
        "reconciled": False,
        "hostedInvoiceUrl": invoice.hosted_invoice_url,
    }


def recover_missed_asaas_events(
    db: Session,
    *,
    restaurant_id: int,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
    stale_received_minutes: int = 5,
) -> dict[str, Any]:
    """Recupera faturas órfãs, cobranças de assinatura e webhooks Asaas presos/perdidos."""
    asaas = asaas_service or default_saas_asaas_service
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    if not asaas.is_configured():
        return {"restaurantId": restaurant_id, "skipped": True, "reason": "asaas_not_configured"}

    recovered_orphans = 0
    recovered_subscription_payments = 0
    reprocessed_webhooks = 0

    with _tenant_charge_lock(restaurant_id):
        subscription = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == restaurant_id)
            .with_for_update()
            .populate_existing()
            .one_or_none()
        )
        if subscription is None or str(subscription.provider or "").lower() != "asaas":
            return {"restaurantId": restaurant_id, "skipped": True, "reason": "not_asaas_subscription"}

        # 1. Faturas abertas sem provider_payment_id (ex: timeout no POST /payments)
        orphan_invoices = (
            db.query(DirectPixFeeInvoice)
            .filter(
                DirectPixFeeInvoice.restaurante_id == restaurant_id,
                DirectPixFeeInvoice.provider == "asaas",
                DirectPixFeeInvoice.status == "open",
                DirectPixFeeInvoice.provider_payment_id.is_(None),
                DirectPixFeeInvoice.external_reference.isnot(None),
            )
            .order_by(DirectPixFeeInvoice.created_at.asc())
            .limit(5)
            .all()
        )
        for inv in orphan_invoices:
            try:
                found = asaas.find_payment_by_external_reference(str(inv.external_reference))
            except SaasAsaasError:
                continue
            if not found or _is_payment_deleted(found):
                continue
            found_status = str(found.get("status") or "").upper()
            if found_status in _CONFIRMED_ASAAS_STATUSES:
                try:
                    _apply_asaas_settlement(
                        db,
                        invoice=inv,
                        subscription=subscription,
                        payment=found,
                        event_type="PAYMENT_CONFIRMED" if found_status == "CONFIRMED" else "PAYMENT_RECEIVED",
                        asaas=asaas,
                    )
                    recovered_orphans += 1
                except HTTPException:
                    continue
            elif found_status in _ACTIVE_ASAAS_STATUSES:
                charge = asaas.normalize_payment(found)
                inv.provider_payment_id = charge.payment_id
                inv.provider_customer_id = charge.customer_id or inv.provider_customer_id
                inv.hosted_invoice_url = charge.hosted_invoice_url or inv.hosted_invoice_url
                inv.provider_status = found_status
                inv.gross_amount = charge.gross_amount
                inv.provider_fee_amount = charge.fee_amount
                inv.net_amount = charge.net_amount
                _clear_uncertain_charge_attempt(inv)
                if found_status == "OVERDUE":
                    _apply_overdue_grace_rule(
                        subscription,
                        due_at=utc(inv.due_at) or utc(subscription.current_period_end) or utc(subscription.trial_ends_at),
                        now=now,db=db,contractual_due_at=utc(inv.subscription_due_at),
                    )
                recovered_orphans += 1

        # 2. Cobranças de assinatura recorrente nativa (/v3/subscriptions/{id}/payments)
        if subscription.provider_subscription_id:
            try:
                sub_payments = asaas.list_subscription_payments(str(subscription.provider_subscription_id), limit=10)
            except SaasAsaasError:
                sub_payments = []
            for pmt in sub_payments:
                pmt_id = str(pmt.get("id") or "").strip()
                if not pmt_id or _is_payment_deleted(pmt):
                    continue
                pmt_ext_ref = str(pmt.get("externalReference") or "").strip()
                parsed_sub_rid = parse_asaas_subscription_reference(pmt_ext_ref)
                if pmt_ext_ref and parsed_sub_rid is not None and parsed_sub_rid != int(restaurant_id):
                    continue
                pmt_status = str(pmt.get("status") or "").upper()
                inv = (
                    db.query(DirectPixFeeInvoice)
                    .filter(
                        DirectPixFeeInvoice.restaurante_id == restaurant_id,
                        DirectPixFeeInvoice.provider_payment_id == pmt_id,
                    )
                    .with_for_update()
                    .one_or_none()
                )
                if inv is None and pmt_status in (_CONFIRMED_ASAAS_STATUSES | {"OVERDUE", "PENDING"}):
                    due_raw = str(pmt.get("dueDate") or "").strip()
                    period_str = due_raw[:7] if len(due_raw) >= 7 and due_raw[4] == "-" else now.strftime("%Y-%m")
                    due_dt = (
                        dt.datetime.fromisoformat(f"{due_raw[:10]}T23:59:59+00:00")
                        if len(due_raw) >= 10
                        else now
                    )
                    try:
                        resolved_price = resolve_tenant_subscription_price(
                            db,
                            restaurant_id,
                            billing_cycle=str(subscription.billing_cycle or "monthly"),
                            subscription=subscription,
                        )
                    except (ValueError, FounderPriceConflictError):
                        continue
                    inv = DirectPixFeeInvoice(
                        id=str(uuid.uuid4()),
                        restaurante_id=restaurant_id,
                        period=period_str,
                        fees=Decimal("0.00"),
                        subscription_amount=Decimal(str(resolved_price.amount)).quantize(_MONEY_QUANTUM),
                        status="open",
                        provider="asaas",
                        external_reference=pmt_ext_ref or f"koma-sub-{restaurant_id}",
                        provider_payment_id=pmt_id,
                        provider_customer_id=str(pmt.get("customer") or subscription.provider_customer_id or "").strip() or None,
                        provider_status=pmt_status,
                        hosted_invoice_url=str(pmt.get("invoiceUrl") or "").strip() or None,
                        due_at=due_dt,
                        subscription_due_at=due_dt,
                    )
                    db.add(inv)
                    db.flush()
                if inv is not None and inv.status == "open":
                    if pmt_status in _CONFIRMED_ASAAS_STATUSES:
                        try:
                            _apply_asaas_settlement(
                                db,
                                invoice=inv,
                                subscription=subscription,
                                payment=pmt,
                                event_type="PAYMENT_CONFIRMED" if pmt_status == "CONFIRMED" else "PAYMENT_RECEIVED",
                                asaas=asaas,
                            )
                            recovered_subscription_payments += 1
                        except HTTPException:
                            continue
                    elif pmt_status == "OVERDUE":
                        inv.provider_status = "OVERDUE"
                        _apply_overdue_grace_rule(
                            subscription,
                            due_at=utc(inv.due_at) or utc(subscription.current_period_end) or utc(subscription.trial_ends_at),
                            now=now,db=db,contractual_due_at=utc(inv.subscription_due_at),
                        )
                        recovered_subscription_payments += 1

        if recovered_orphans or recovered_subscription_payments:
            db.commit()

    # 3. Webhooks Asaas presos em failed ou received antigo (inclusive sem restaurante_id ainda atribuído)
    stale_cutoff = now - dt.timedelta(minutes=max(1, int(stale_received_minutes)))
    stuck_events = (
        db.query(SaaSBillingWebhookEvent)
        .filter(
            SaaSBillingWebhookEvent.provider == "asaas",
            or_(
                SaaSBillingWebhookEvent.restaurante_id == restaurant_id,
                SaaSBillingWebhookEvent.restaurante_id.is_(None),
            ),
            or_(
                SaaSBillingWebhookEvent.processing_status == "failed",
                (SaaSBillingWebhookEvent.processing_status == "received")
                & (SaaSBillingWebhookEvent.received_at <= stale_cutoff),
            ),
        )
        .order_by(SaaSBillingWebhookEvent.received_at.asc())
        .limit(10)
        .all()
    )
    for ev in stuck_events:
        if ev.restaurante_id is None:
            ext_ref = str(ev.external_reference or "").strip()
            parsed_inv = parse_asaas_invoice_reference(ext_ref) if ext_ref else None
            parsed_sub = parse_asaas_subscription_reference(ext_ref) if (ext_ref and parsed_inv is None) else None
            ref_rid = parsed_inv[0] if parsed_inv is not None else parsed_sub
            if ref_rid is not None and ref_rid != int(restaurant_id):
                continue
        try:
            if str(ev.event_type or "").startswith("SUBSCRIPTION_"):
                summary = ev.payload_summary if isinstance(ev.payload_summary, dict) else {}
                sub_id = str(summary.get("subscriptionId") or "").strip()
                if not sub_id:
                    continue
                res = reconcile_asaas_subscription_event(
                    db,
                    event_id=ev.provider_event_id,
                    event_type=ev.event_type,
                    subscription_payload={
                        "id": sub_id,
                        "customer": ev.provider_customer_id,
                        "externalReference": ev.external_reference,
                    },
                    asaas_service=asaas,
                )
            elif ev.provider_payment_id:
                res = reconcile_asaas_payment_event(
                    db,
                    event_id=ev.provider_event_id,
                    event_type=ev.event_type,
                    payment_payload={
                        "id": ev.provider_payment_id,
                        "customer": ev.provider_customer_id,
                        "externalReference": ev.external_reference,
                    },
                    asaas_service=asaas,
                )
            else:
                continue
            if res.get("reconciled"):
                reprocessed_webhooks += 1
        except Exception:
            db.rollback()
            continue

    return {
        "restaurantId": restaurant_id,
        "recoveredOrphans": recovered_orphans,
        "recoveredSubscriptionPayments": recovered_subscription_payments,
        "reprocessedWebhooks": reprocessed_webhooks,
    }


def reconcile_asaas_payment_event(
    db: Session,
    *,
    event_id: str,
    event_type: str,
    payment_payload: dict[str, Any],
    asaas_service: SaasAsaasService | None = None,
    raw_event_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Processa webhook Asaas com inbox idempotente, consulta autoritativa e isolamento de tenant."""
    asaas = asaas_service or default_saas_asaas_service
    clean_event_id = (event_id or "").strip()
    clean_event_type = (event_type or "").strip().upper()
    payment_id = str(payment_payload.get("id") or "").strip()
    if not 0 < len(clean_event_id) <= 128 or not 0 < len(clean_event_type) <= 64 or len(payment_id) > 128:
        raise HTTPException(400, "Evento de webhook Asaas inválido.")

    inbox = SaaSBillingWebhookEvent(
        id=str(uuid.uuid4()),
        provider="asaas",
        provider_event_id=clean_event_id[:128],
        event_type=clean_event_type[:64],
        provider_payment_id=payment_id[:128] or None,
        provider_customer_id=str(payment_payload.get("customer") or "")[:100] or None,
        external_reference=str(payment_payload.get("externalReference") or "")[:128] or None,
        processing_status="received",
        payload_summary=raw_event_summary
        or {
            "event": clean_event_type,
            "payment_id": payment_id,
            "status": payment_payload.get("status"),
            "externalReference": payment_payload.get("externalReference"),
        },
    )
    try:
        with db.begin_nested():
            db.add(inbox)
            db.flush()
    except IntegrityError:
        existing = db.query(SaaSBillingWebhookEvent).filter_by(
            provider="asaas", provider_event_id=clean_event_id,
        ).with_for_update().populate_existing().one_or_none()
        if existing is None:
            raise
        if existing.event_type != clean_event_type or existing.provider_payment_id != (payment_id or None):
            raise HTTPException(409, "O identificador do evento pertence a outra notificação.")
        if existing.processing_status not in {"failed", "received"}:
            return {"status": "received", "duplicate": True, "reconciled": False}
        inbox = existing
        summary = dict(inbox.payload_summary or {})
        summary["retry_count"] = int(summary.get("retry_count", 0)) + 1
        if inbox.processing_status == "failed":
            summary["last_failure"] = inbox.processing_reason
        inbox.payload_summary = summary

    def _finish_event(status_val: str, reason: str, *, restaurant_id: int | None = None, invoice_id: str | None = None):
        inbox.processing_status = status_val
        inbox.processing_reason = reason[:255]
        if restaurant_id is not None:
            inbox.restaurante_id = restaurant_id
        if invoice_id is not None:
            inbox.invoice_id = invoice_id
        inbox.processed_at = dt.datetime.now(dt.timezone.utc)
        if restaurant_id is not None and (
            status_val in {"processed", "disputed"}
            or clean_event_type in {"PAYMENT_REFUND_IN_PROGRESS", "PAYMENT_REFUND_DENIED"}
        ):
            notify_saas_billing_realtime(
                int(restaurant_id),
                event_type=clean_event_type,
                invoice_id=str(invoice_id) if invoice_id is not None else None,
                status=status_val,
                db=db,
            )
        if status_val in {"disputed", "failed"}:
            alert_type = (
                "SAAS_BILLING_WEBHOOK_DISPUTED"
                if status_val == "disputed"
                else "SAAS_BILLING_WEBHOOK_FAILED"
            )
            severity = "error" if reason == "restored_superseded_payment" or status_val == "failed" else "warning"
            logger.warning(
                "Saas Asaas webhook %s reason=%s tenant_id=%s event_type=%s",
                status_val,
                reason,
                restaurant_id,
                clean_event_type,
            )
            notify_ops_channels(
                event_type=alert_type,
                severity=severity,
                tenant_id=int(restaurant_id) if restaurant_id is not None else None,
                summary=f"Webhook Asaas {status_val}: {reason} ({clean_event_type}).",
                details={
                    "status": status_val,
                    "reason": reason,
                    "event_type": clean_event_type,
                    "invoice_id": str(invoice_id) if invoice_id is not None else None,
                },
                cooldown_seconds=60.0,
                dedup_key=reason,
            )
        db.commit()

    if not payment_id:
        _finish_event("ignored", "missing_payment_id")
        return {"status": "received", "reconciled": False, "reason": "missing_payment_id"}

    try:
        verified = asaas.get_payment(payment_id)
    except SaasAsaasError as exc:
        if exc.status_code in {400, 404}:
            _finish_event("ignored", "payment_not_found")
            return {"status": "received", "reconciled": False, "reason": "payment_not_found"}
        if exc.status_code in {401, 403}:
            notify_ops_channels(
                event_type="SAAS_PROVIDER_INVALID_CREDENTIALS",
                severity="error",
                summary="Credencial Asaas rejeitada ao validar cobrança de webhook.",
                details={"status_code": exc.status_code, "event_type": clean_event_type},
                cooldown_seconds=300.0,
                dedup_key="webhook_payment_lookup",
            )
        _finish_event("failed", f"gateway_lookup_failed:{exc.status_code or 502}")
        raise HTTPException(502, "Não foi possível validar a cobrança no Asaas.") from exc

    external_ref = str(verified.get("externalReference") or "").strip()
    inbox.external_reference = external_ref[:128] or inbox.external_reference
    inbox.provider_customer_id = str(verified.get("customer") or inbox.provider_customer_id or "")[:100] or None

    parsed_ref = parse_asaas_invoice_reference(external_ref)
    recurring_restaurant_id = parse_asaas_subscription_reference(external_ref) if parsed_ref is None else None
    verified_subscription_id = str(verified.get("subscription") or "").strip()

    if parsed_ref is None and (recurring_restaurant_id is None or not verified_subscription_id):
        _finish_event("ignored", "foreign_external_reference")
        return {"status": "received", "reconciled": False, "reason": "foreign_external_reference"}

    restaurant_id = parsed_ref[0] if parsed_ref is not None else int(recurring_restaurant_id)
    invoice_id = parsed_ref[1] if parsed_ref is not None else None

    # Switching tenant opens a fresh transaction. Make delivery durable first;
    # a concurrent redelivery can finish a received row left by a stopped worker.
    inbox.restaurante_id = restaurant_id
    inbox.invoice_id = invoice_id
    inbox.processing_status = "received"
    row_id = inbox.id
    db.commit()

    with tenant_session_scope(db, restaurant_id):
        inbox = db.query(SaaSBillingWebhookEvent).filter_by(
            id=row_id, restaurante_id=restaurant_id,
        ).with_for_update().populate_existing().one()
        if inbox.processing_status != "received":
            return {"status": "received", "duplicate": True, "reconciled": False}
        # Same lock order as emission and manual reconciliation.
        subscription = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == restaurant_id)
            .with_for_update()
            .populate_existing()
            .one_or_none()
        )
        invoice = None
        if invoice_id is not None:
            invoice = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.id == invoice_id,
                )
                .with_for_update()
                .populate_existing()
                .one_or_none()
            )
        elif subscription is not None and subscription.provider == "asaas" and subscription.provider_subscription_id == verified_subscription_id:
            invoice = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.provider_payment_id == payment_id,
                )
                .with_for_update()
                .populate_existing()
                .one_or_none()
            )
            if invoice is None:
                due_raw = str(verified.get("dueDate") or "").strip()
                period_str = due_raw[:7] if len(due_raw) >= 7 and due_raw[4] == "-" else dt.datetime.now(dt.timezone.utc).strftime("%Y-%m")
                due_dt = (
                    dt.datetime.fromisoformat(f"{due_raw[:10]}T23:59:59+00:00")
                    if len(due_raw) >= 10
                    else dt.datetime.now(dt.timezone.utc)
                )
                resolved_price = resolve_tenant_subscription_price(
                    db,
                    restaurant_id,
                    billing_cycle=str(subscription.billing_cycle or "monthly"),
                    subscription=subscription,
                )
                invoice = DirectPixFeeInvoice(
                    id=str(uuid.uuid4()),
                    restaurante_id=restaurant_id,
                    period=period_str,
                    fees=Decimal("0.00"),
                    subscription_amount=Decimal(str(resolved_price.amount)).quantize(_MONEY_QUANTUM),
                    status="open",
                    provider="asaas",
                    external_reference=external_ref,
                    provider_payment_id=payment_id,
                    provider_customer_id=str(verified.get("customer") or subscription.provider_customer_id or "").strip() or None,
                    provider_status=str(verified.get("status") or "").upper() or None,
                    hosted_invoice_url=str(verified.get("invoiceUrl") or "").strip() or None,
                    due_at=due_dt,
                    subscription_due_at=due_dt,
                )
                db.add(invoice)
                db.flush()
                inbox.invoice_id = invoice.id
        if invoice is None or subscription is None:
            _finish_event("ignored", "invoice_or_subscription_not_found", restaurant_id=restaurant_id, invoice_id=invoice_id)
            return {"status": "received", "reconciled": False, "reason": "invoice_or_subscription_not_found"}

        if invoice.provider_payment_id and str(invoice.provider_payment_id) != payment_id:
            prev_ids = [str(item) for item in (invoice.previous_payment_ids or []) if item]
            if (
                payment_id in prev_ids
                and clean_event_type in {"PAYMENT_RESTORED", "PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"}
                and not _is_payment_deleted(verified)
            ):
                payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
                conflict_info = {
                    "reason": "restored_superseded_payment",
                    "conflicting_payment_id": payment_id,
                    "active_payment_id": invoice.provider_payment_id,
                    "event_type": clean_event_type,
                    "provider_status": str(verified.get("status") or "").upper(),
                    "detected_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                }
                payload["asaas_conflict"] = conflict_info
                invoice.payment_payload = payload
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=restaurant_id,
                        actor="gateway:asaas",
                        action="SAAS_ASAAS_PAYMENT_CONFLICT",
                        reason=(
                            f"Cobrança anterior {payment_id} restaurada/movimentada após emissão substituta "
                            f"{invoice.provider_payment_id}; novas emissões bloqueadas para a competência {invoice.period}."
                        ),
                        before_data={"invoice_id": invoice.id, "active_payment_id": invoice.provider_payment_id},
                        after_data=conflict_info,
                    )
                )
                _finish_event("disputed", "restored_superseded_payment", restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": "restored_superseded_payment", "conflict": True}
            _finish_event("ignored", "stale_payment_id", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "stale_payment_id"}

        if (invoice.provider != "asaas" or invoice.external_reference != external_ref
                or str(verified.get("id") or "") != payment_id):
            _finish_event("disputed", "payment_identity_mismatch", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "payment_identity_mismatch"}

        expected_customer = invoice.provider_customer_id or (
            subscription.provider_customer_id if subscription.provider == "asaas" else None
        )
        verified_customer = str(verified.get("customer") or "").strip()
        if not expected_customer or expected_customer != verified_customer:
            _finish_event("disputed", "customer_mismatch", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "customer_mismatch"}

        expected_amount = _expected_invoice_charge_amount(invoice)
        verified_amount = _money(verified.get("value"))
        if verified_amount is None or verified_amount <= 0 or verified_amount != expected_amount:
            _finish_event("disputed", "amount_mismatch", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "amount_mismatch"}

        verified_status = str(verified.get("status") or "").upper()
        if invoice.status == "refunded" and clean_event_type in {
            "PAYMENT_CONFIRMED",
            "PAYMENT_RECEIVED",
            "PAYMENT_OVERDUE",
            "PAYMENT_PARTIALLY_REFUNDED",
            "PAYMENT_REFUND_IN_PROGRESS",
            "PAYMENT_REFUND_DENIED",
        }:
            _finish_event("ignored", "event_after_refund", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "event_after_refund"}
        if clean_event_type == "PAYMENT_OVERDUE" and invoice.status == "paid":
            _finish_event("ignored", "overdue_after_paid", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "overdue_after_paid"}
        required_status = {
            "PAYMENT_OVERDUE": "OVERDUE",
            "PAYMENT_REFUNDED": "REFUNDED",
            "PAYMENT_CHARGEBACK_REQUESTED": "CHARGEBACK_REQUESTED",
        }.get(clean_event_type)
        if required_status and verified_status != required_status:
            _finish_event("ignored", "superseded_status", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": "superseded_status"}

        if clean_event_type in {"PAYMENT_REFUND_IN_PROGRESS", "PAYMENT_REFUND_DENIED"}:
            # In-flight/failed refunds are recorded in the inbox and non-financial metadata, never posted as cash movements.
            payload = dict(invoice.payment_payload) if isinstance(invoice.payment_payload, dict) else {}
            payload["asaas_refund_state"] = {
                "status": "in_progress" if clean_event_type == "PAYMENT_REFUND_IN_PROGRESS" else "denied",
                "eventType": clean_event_type,
                "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            }
            invoice.payment_payload = payload
            reason = clean_event_type.lower()
            _finish_event("ignored", reason, restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": False, "reason": reason}

        if invoice.status not in {"refunded", "canceled"} and clean_event_type not in {"PAYMENT_REFUNDED", "PAYMENT_DELETED"}:
            if not invoice.provider_payment_id and not _is_payment_deleted(verified):
                invoice.provider_payment_id = payment_id
                _clear_uncertain_charge_attempt(invoice)
            invoice.provider_status = verified_status
            if verified.get("invoiceUrl"):
                invoice.hosted_invoice_url = str(verified["invoiceUrl"])

        if clean_event_type in {"PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"} and verified_status in _CONFIRMED_ASAAS_STATUSES:
            settled = _apply_asaas_settlement(
                db,
                invoice=invoice,
                subscription=subscription,
                payment=verified,
                event_type=clean_event_type,
                asaas=asaas,
            )
            if verified.get("refunds"):
                _record_partial_asaas_refund(db, invoice, verified)
            _finish_event("processed", f"settled:{clean_event_type}", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": settled, "event": clean_event_type}

        if clean_event_type == "PAYMENT_OVERDUE":
            due_at = utc(invoice.due_at) or utc(subscription.current_period_end) or utc(subscription.trial_ends_at)
            _apply_overdue_grace_rule(subscription,due_at=due_at,db=db,contractual_due_at=utc(invoice.subscription_due_at))
            _finish_event("processed", "marked_past_due", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        if clean_event_type == "PAYMENT_REFUNDED":
            changed = _record_full_asaas_refund(db, invoice, subscription, verified)
            if changed is None:
                reason = "full_refund_amount_mismatch"
                _finish_event("disputed", reason, restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": reason}
            _finish_event("processed", "payment_refunded", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": changed, "event": clean_event_type}

        if clean_event_type == "PAYMENT_PARTIALLY_REFUNDED":
            reason = _record_partial_asaas_refund(db, invoice, verified)
            reconciled = reason == "payment_partially_refunded"
            inbox_status = "processed" if reconciled else "ignored"
            if reason == "invalid_partial_refund_amount":
                inbox_status = "disputed"
            _finish_event(inbox_status, reason, restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": reconciled, "reason": reason, "event": clean_event_type}

        if clean_event_type == "PAYMENT_DELETED":
            if not _is_payment_deleted(verified):
                _finish_event("ignored", "superseded_status", restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": "superseded_status"}
            if invoice.status in {"paid", "refunded"}:
                _finish_event("ignored", "deleted_after_settled", restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": "deleted_after_settled"}
            was_canceled = invoice.status == "canceled"
            invoice.provider_status = "DELETED"
            invoice.status = "canceled"
            if not was_canceled:
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=restaurant_id,
                        actor="gateway:asaas",
                        action="SAAS_ASAAS_PAYMENT_DELETED",
                        reason=f"Cobrança {payment_id} removida/cancelada no Asaas via webhook PAYMENT_DELETED",
                        before_data={"invoice_id": invoice.id, "status": "open"},
                        after_data={
                            "invoice_id": invoice.id,
                            "provider_payment_id": payment_id,
                            "provider_status": "DELETED",
                            "status": "canceled",
                        },
                    )
                )
            _finish_event("processed", "payment_deleted", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        if clean_event_type == "PAYMENT_RESTORED":
            if _is_payment_deleted(verified) or verified_status not in (_ACTIVE_ASAAS_STATUSES | _CONFIRMED_ASAAS_STATUSES):
                _finish_event("ignored", "superseded_status", restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": "superseded_status"}
            if invoice.status in {"paid", "refunded"}:
                _finish_event("ignored", "restored_after_settled", restaurant_id=restaurant_id, invoice_id=invoice.id)
                return {"status": "received", "reconciled": False, "reason": "restored_after_settled"}
            was_canceled = invoice.status == "canceled"
            invoice.provider_status = verified_status
            invoice.status = "open"
            if was_canceled:
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=restaurant_id,
                        actor="gateway:asaas",
                        action="SAAS_ASAAS_PAYMENT_RESTORED",
                        reason=f"Cobrança {payment_id} restaurada no Asaas via webhook PAYMENT_RESTORED (competência {invoice.period})",
                        before_data={"invoice_id": invoice.id, "status": "canceled"},
                        after_data={
                            "invoice_id": invoice.id,
                            "provider_payment_id": payment_id,
                            "provider_status": verified_status,
                            "status": "open",
                        },
                    )
                )
            _finish_event("processed", "payment_restored", restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        if "CHARGEBACK" in clean_event_type:
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor="gateway:asaas",
                    action="SAAS_ASAAS_CHARGEBACK",
                    reason=f"Contestação Asaas ({clean_event_type}) para cobrança {payment_id}; revisão necessária",
                    before_data={"invoice_id": invoice.id, "status": invoice.status},
                    after_data={
                        "invoice_id": invoice.id,
                        "provider_payment_id": payment_id,
                        "provider_status": verified_status,
                        "event_type": clean_event_type,
                    },
                )
            )
            _finish_event("disputed", clean_event_type.lower(), restaurant_id=restaurant_id, invoice_id=invoice.id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        _finish_event("ignored", f"unhandled_event:{clean_event_type}", restaurant_id=restaurant_id, invoice_id=invoice.id)
        return {"status": "received", "reconciled": False, "event": clean_event_type}


def migrate_tenant_to_asaas(
    db: Session,
    *,
    restaurant_id: int,
    actor: str,
    reason: str,
    payer_email: str,
    payer_name: str | None = None,
    payer_cpf_cnpj: str | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Migra uma assinatura existente para o Asaas sem perder datas, ciclo ou benefício Founder."""
    asaas = asaas_service or default_saas_asaas_service
    asaas._ensure_ready()

    restaurant = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if restaurant is None:
        raise HTTPException(404, "Restaurante não encontrado.")
    subscription = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if subscription is None:
        raise HTTPException(404, "Assinatura não encontrada.")

    open_mp_invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.status == "open",
            DirectPixFeeInvoice.provider == "mercado_pago",
        )
        .first()
    )
    _check_no_active_mp_conflict(db, subscription=subscription, invoice=open_mp_invoice)

    customer_id = subscription.provider_customer_id if subscription.provider == "asaas" else None
    if not customer_id:
        tax_id = _resolve_customer_tax_id(db, restaurant_id, payer_cpf_cnpj)
        if not tax_id:
            raise HTTPException(422, "CPF ou CNPJ válido é obrigatório para migrar o cliente para o Asaas.")
        try:
            customer = asaas.ensure_customer(
                tenant_id=restaurant_id,
                name=payer_name or restaurant.nome,
                cpf_cnpj=tax_id,
                email=payer_email,
            )
        except SaasAsaasError as exc:
            raise HTTPException(exc.status_code or 502, str(exc)) from exc
        customer_id = customer.customer_id

    before = {
        "provider": subscription.provider,
        "provider_customer_id": subscription.provider_customer_id,
        "provider_subscription_id": subscription.provider_subscription_id,
        "payment_method_type": subscription.payment_method_type,
    }
    subscription.provider = "asaas"
    subscription.provider_customer_id = customer_id
    subscription.provider_subscription_id = None
    if str(subscription.payment_method_type or "").lower() in {"account_money", "pix_automatic", ""}:
        subscription.payment_method_type = "pix"
    subscription.updated_at = dt.datetime.now(dt.timezone.utc)

    after = {
        "provider": subscription.provider,
        "provider_customer_id": subscription.provider_customer_id,
        "provider_subscription_id": subscription.provider_subscription_id,
        "payment_method_type": subscription.payment_method_type,
    }
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SAAS_PROVIDER_MIGRATED_TO_ASAAS",
            reason=reason,
            before_data=before,
            after_data=after,
        )
    )
    notify_saas_billing_realtime(
        restaurant_id,
        event_type="provider_migrated_asaas",
        status=str(subscription.status),
        db=db,
    )
    db.commit()
    return {
        "success": True,
        "restaurantId": restaurant_id,
        "provider": "asaas",
        "providerCustomerId": customer_id,
        "paymentMethodType": subscription.payment_method_type,
    }


def _resolve_auto_billing_payer(
    db: Session,
    *,
    restaurant_id: int,
    restaurant: Restaurante,
    subscription: SaaSSubscription,
) -> tuple[str, str, str | None]:
    """Obtém e-mail/nome/CPF-CNPJ de cobrança sem expor dados sensíveis fora do adaptador."""
    email = str(getattr(subscription, "payer_email", None) or "").strip().lower()
    name = (
        str(getattr(subscription, "payer_name", None) or "").strip()
        or (restaurant.nome or f"Restaurante {restaurant_id}").strip()
    )
    tax_id = _resolve_customer_tax_id(db, restaurant_id, None)

    admin_user = None
    if not email or not getattr(subscription, "payer_name", None):
        admin_user = (
            db.query(Usuario)
            .filter(
                Usuario.restaurante_id == restaurant_id,
                Usuario.cargo.in_(["admin", "superadmin"]),
                Usuario.status == "ativo",
                Usuario.qa_access_expires_at.is_(None),
            )
            .order_by(Usuario.id.asc())
            .first()
        )
    if not email and admin_user is not None and admin_user.email:
        email = str(admin_user.email).strip().lower()
    if not getattr(subscription, "payer_name", None) and admin_user is not None and admin_user.nome:
        name = str(admin_user.nome).strip() or name

    if not email:
        try:
            from ..services.billing_service import tenant_commercial_terms

            _ = tenant_commercial_terms(db, restaurant_id)
        except Exception:
            pass
        if db.get_bind().dialect.name != "postgresql":
            from ..contract_models import ContractAcceptance, RestaurantContractAcceptance

            link = (
                db.query(RestaurantContractAcceptance)
                .filter(RestaurantContractAcceptance.restaurante_id == restaurant_id)
                .order_by(RestaurantContractAcceptance.linked_at.desc())
                .first()
            )
            if link is not None:
                acc = db.get(ContractAcceptance, link.acceptance_id)
                if acc is not None and acc.email:
                    email = str(acc.email).strip().lower()

    return email, name, tax_id


def is_subscription_eligible_for_auto_billing(
    db: Session,
    subscription: SaaSSubscription | None,
    *,
    now: dt.datetime | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    """
    Valida elegibilidade comercial estrita para emissão automática server-side.
    Nunca trata restaurantes históricos apenas com trial_ends_at passado como cobráveis.
    """
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    if subscription is None:
        return False, "missing_subscription", {}

    rest = db.query(Restaurante).filter(Restaurante.id == subscription.restaurante_id).one_or_none()
    if rest is None:
        return False, "missing_restaurant", {}
    if str(rest.billing_mode or "").strip().lower() != "subscription":
        return False, "non_subscription_billing_mode", {}
    if str(rest.saas_status or "").strip().lower() == "canceled":
        return False, "restaurant_canceled", {}

    from .commercial_auto_billing_scope import enabled as commercial_scope_enabled, commercial_block_reason
    if commercial_scope_enabled():
        scope_reason = commercial_block_reason(db, rest, subscription)
        if scope_reason:
            return False, scope_reason, {}

    provider = str(subscription.provider or "").strip().lower()
    if provider != "asaas":
        return False, f"provider_not_asaas:{provider or 'unset'}", {}
    if subscription.provider_subscription_id:
        return (
            False,
            "managed_by_asaas_recurring_subscription",
            {"providerSubscriptionId": str(subscription.provider_subscription_id)},
        )

    status = str(subscription.status or "").strip().lower()
    if status not in {"trialing", "active", "past_due"}:
        return False, f"ineligible_status:{status}", {}

    if subscription.trial_started_at is None:
        return False, "onboarding_incomplete", {}

    due_at = utc(subscription.current_period_end) or utc(subscription.trial_ends_at)
    if due_at is None:
        return False, "missing_due_at", {}

    # Preservar dias grátis completos no fuso operacional (America/Fortaleza).
    trial_end = utc(subscription.trial_ends_at)
    first_eligible = utc(getattr(subscription, "first_charge_eligible_at", None))
    if trial_end is not None and now < trial_end:
        return False, "before_due_at", {"dueAt": max(due_at, trial_end).isoformat()}
    if first_eligible is not None and now < first_eligible:
        return False, "before_first_charge_eligible_at", {"firstChargeEligibleAt": first_eligible.isoformat()}

    emission_at = utc(getattr(subscription, "next_emission_at", None))
    if emission_at is not None:
        if now < emission_at:
            return False, "before_next_emission_at", {"nextEmissionAt": emission_at.isoformat(), "dueAt": due_at.isoformat()}
    elif now < due_at:
        return False, "before_due_at", {"dueAt": due_at.isoformat()}

    method = str(subscription.payment_method_type or "pix").strip().lower()
    if method == "pix_automatic" and not subscription.provider_subscription_id:
        return False, "pix_automatic_missing_authorization", {}
    if method == "credit_card" and not subscription.provider_subscription_id:
        return False, "credit_card_missing_authorization", {}

    try:
        resolved_price = resolve_tenant_subscription_price(db, int(subscription.restaurante_id), subscription=subscription)
    except FounderPriceConflictError as exc:
        return False, f"founder_price_conflict:{exc}", {}
    except (ValueError, RuntimeError) as exc:
        return False, f"unresolved_price:{exc}", {}

    if not resolved_price.contract_protocol:
        return False, "missing_accepted_contract", {}
    if method != "pix":
        return False, "payment_method_pending_homologation", {}
    if resolved_price.amount <= Decimal("0.00"):
        return False, "zero_subscription_amount", {}

    from .saas_cycle_competence import realigned_emission_block_reason, subscription_competence
    from .saas_cycle_realign import CycleRealignmentConflict
    try:
        block_reason=realigned_emission_block_reason(db,int(subscription.restaurante_id),subscription,
            due_at,resolved_price,now=now,automatic=True)
        if block_reason:
            return False, block_reason, {"dueAt":due_at,"period":subscription_competence(db,int(subscription.restaurante_id),due_at)}
    except CycleRealignmentConflict:
        return False,"realigned_cycle_calendar_conflict",{"dueAt":due_at}

    allow_early_emit = bool(emission_at is not None and now >= emission_at and now < due_at)
    return True, "eligible", {
        "dueAt": due_at,
        "resolvedPrice": resolved_price,
        "restaurant": rest,
        "method": method,
        "allowEarly": allow_early_emit,
    }


def _cycle_billing_type(method: str) -> str:
    clean = (method or "pix").strip().lower()
    mapping = {
        "pix": "PIX",
        "boleto": "BOLETO",
        "credit_card": "CREDIT_CARD",
    }
    if clean in mapping:
        return mapping[clean]
    raise ValueError(
        f"Modalidade de pagamento '{clean}' não suportada ou pendente de homologação no Asaas."
    )


def is_auto_billing_enabled() -> bool:
    """Fonte única de verdade para saber se a emissão automática SaaS Asaas está habilitada."""
    return (
        os.getenv("KOMA_SAAS_ASAAS_ENABLED", "false").strip().lower() == "true"
        and os.getenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "false").strip().lower() == "true"
    )


def get_auto_billing_tenant_allowlist() -> set[int]:
    """Lê a allowlist explícita de tenants autorizados para emissão automática."""
    raw_allowlist = (
        os.getenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS")
        or getattr(settings, "KOMA_SAAS_AUTO_BILLING_TENANT_IDS", "")
        or ""
    )
    return {
        int(v.strip())
        for v in raw_allowlist.split(",")
        if v.strip().isdigit() and int(v.strip()) > 0
    }


def is_tenant_in_auto_billing_allowlist(
    restaurant_id: int,
    *,
    allowlist: set[int] | None = None,
) -> bool:
    effective = allowlist if allowlist is not None else get_auto_billing_tenant_allowlist()
    return int(restaurant_id) in effective


def process_auto_billing_for_tenant(
    db: Session,
    restaurant_id: int,
    *,
    now: dt.datetime | None = None,
    dry_run: bool = False,
    asaas_service: SaasAsaasService | None = None,
    max_retries: int = 2,
    respect_auto_billing_gate: bool = True,
    allowed_tenant_ids: set[int] | None = None,
) -> dict[str, Any]:
    """Executa emissão server-side idempotente de cobrança vencida para um único restaurante."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    from .commercial_auto_billing_scope import enabled as commercial_scope_enabled
    general_scope = commercial_scope_enabled()
    if not dry_run and respect_auto_billing_gate:
        if not is_auto_billing_enabled():
            return {"restaurantId": restaurant_id, "action": "skipped", "reason": "auto_billing_disabled"}
        if not general_scope and not is_tenant_in_auto_billing_allowlist(restaurant_id, allowlist=allowed_tenant_ids):
            return {"restaurantId": restaurant_id, "action": "skipped", "reason": "tenant_not_in_allowlist"}
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .one_or_none()
    )
    eligible, reason, meta = is_subscription_eligible_for_auto_billing(db, sub, now=now)
    if not eligible:
        if reason.startswith("founder_price_conflict:") and not dry_run:
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor="worker:saas_auto_billing",
                    action="SAAS_AUTO_BILLING_CONFLICT_BLOCKED",
                    reason=reason[:255],
                    before_data=None,
                    after_data={"at": now.isoformat(), "reason": reason},
                )
            )
            db.commit()
            notify_ops_channels(
                event_type="SAAS_BILLING_PRICE_DIVERGENCE",
                severity="warning",
                tenant_id=restaurant_id,
                summary="Divergência de preço Founder bloqueou emissão automática.",
                details={"reason": reason[:200]},
                cooldown_seconds=300.0,
                dedup_key="price_divergence",
            )
        result={"restaurantId": restaurant_id, "action": "skipped", "reason": reason}
        if reason.startswith("realigned_cycle_"):
            result["manualRequired"]=True
            if meta.get("period"):
                result["period"]=meta["period"]
        return result

    due_at: dt.datetime = meta["dueAt"]
    resolved_price = meta["resolvedPrice"]
    restaurant: Restaurante = meta["restaurant"]
    method: str = meta["method"]

    from .saas_cycle_competence import subscription_competence
    period_key = subscription_competence(db, restaurant_id, due_at)
    existing_invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.period == period_key,
        )
        .one_or_none()
    )

    if existing_invoice is not None:
        if existing_invoice.status == "paid":
            return {
                "restaurantId": restaurant_id,
                "action": "skipped",
                "reason": "period_already_paid",
                "invoiceId": existing_invoice.id,
                "period": period_key,
            }
        if existing_invoice.provider == "mercado_pago" and existing_invoice.provider_payment_id:
            return {
                "restaurantId": restaurant_id,
                "action": "skipped",
                "reason": "existing_mp_invoice",
                "invoiceId": existing_invoice.id,
                "period": period_key,
            }
        payload = existing_invoice.payment_payload if isinstance(existing_invoice.payment_payload, dict) else {}
        next_retry_raw = payload.get("next_auto_retry_at")
        if next_retry_raw and not existing_invoice.provider_payment_id:
            try:
                next_retry_at = _parse_asaas_datetime(next_retry_raw)
                if now < next_retry_at:
                    return {
                        "restaurantId": restaurant_id,
                        "action": "skipped",
                        "reason": "retry_backoff_active",
                        "invoiceId": existing_invoice.id,
                        "nextRetryAt": next_retry_at.isoformat(),
                    }
            except Exception:
                pass

    # Recheck authorization at the worker boundary as well as in eligibility;
    # the provider path validates it again under the subscription row lock.
    from .saas_cycle_competence import active_cycle_mapping, realigned_emission_block_reason
    from .saas_cycle_realign import CycleRealignmentConflict
    try:
        mapping=active_cycle_mapping(db,restaurant_id)
        block_reason=realigned_emission_block_reason(db,restaurant_id,sub,due_at,resolved_price,
            now=now,automatic=True,mapping=mapping)
    except CycleRealignmentConflict:
        block_reason="realigned_cycle_calendar_conflict"
    if block_reason:
        return {"restaurantId":restaurant_id,"action":"skipped","reason":block_reason,
                "period":period_key,"manualRequired":True}
    # An explicit operator-scoped batch is not authority to broaden automatic
    # realigned issuance; preserve both global flags and configured allowlist.
    if (mapping or general_scope) and not dry_run and not respect_auto_billing_gate:
        if not is_auto_billing_enabled():
            return {"restaurantId":restaurant_id,"action":"skipped","reason":"auto_billing_disabled"}
        if not general_scope and not is_tenant_in_auto_billing_allowlist(restaurant_id):
            return {"restaurantId":restaurant_id,"action":"skipped","reason":"tenant_not_in_allowlist"}

    email, name, tax_id = _resolve_auto_billing_payer(
        db,
        restaurant_id=restaurant_id,
        restaurant=restaurant,
        subscription=sub,
    )
    if general_scope and not sub.provider_customer_id:
        from ..tax_ids import tax_id_kind
        if tax_id_kind(tax_id) is None:
            return {"restaurantId":restaurant_id,"action":"skipped","reason":"missing_customer_or_fiscal_identity"}
    if not sub.provider_customer_id and not tax_id:
        return {
            "restaurantId": restaurant_id,
            "action": "skipped",
            "reason": "missing_customer_or_fiscal_identity",
        }
    if not email or (general_scope and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+",email)):
        return {
            "restaurantId": restaurant_id,
            "action": "skipped",
            "reason": "missing_payer_email",
        }

    if dry_run:
        return {
            "restaurantId": restaurant_id,
            "action": "would_emit",
            "reason": "eligible",
            "period": period_key,
            "dueAt": due_at.isoformat(),
            "amount": f"{resolved_price.amount:.2f}",
            "planLabel": resolved_price.plan_label,
            "isFounder": resolved_price.is_founder,
            "billingCycle": sub.billing_cycle,
            "paymentMethodType": method,
            "existingInvoiceId": existing_invoice.id if existing_invoice else None,
            "hasProviderPaymentId": bool(existing_invoice and existing_invoice.provider_payment_id),
        }

    billing_type = _cycle_billing_type(method)
    last_exc: Exception | None = None
    attempts = max(1, int(max_retries))
    for attempt in range(attempts):
        try:
            res = ensure_asaas_invoice_charge(
                db,
                restaurant_id=restaurant_id,
                payer_email=email,
                payer_name=name,
                payer_cpf_cnpj=tax_id,
                billing_type=billing_type,
                allow_early=bool(meta.get("allowEarly", False)),
                allow_reissue=False,
                automatic=True,
                expected_due_at=due_at,
                now=now,
                asaas_service=asaas_service,
            )
            return {
                "restaurantId": restaurant_id,
                "action": "verifying" if res.get("status") == "verifying" else "emitted_or_reused",
                "period": period_key,
                "invoiceId": res.get("invoiceId"),
                "paymentId": res.get("paymentId"),
                "status": res.get("status"),
                "amount": res.get("amount"),
            }
        except HTTPException as exc:
            last_exc = exc
            if exc.status_code < 500 and exc.status_code != 429:
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=restaurant_id,
                        actor="worker:saas_auto_billing",
                        action="SAAS_AUTO_BILLING_REJECTED",
                        reason=str(exc.detail)[:255],
                        before_data=None,
                        after_data={"status_code": exc.status_code, "period": period_key},
                    )
                )
                db.commit()
                if exc.status_code in {401, 403}:
                    notify_ops_channels(
                        event_type="SAAS_PROVIDER_INVALID_CREDENTIALS",
                        severity="error",
                        tenant_id=restaurant_id,
                        summary=f"Credencial Asaas rejeitada na emissão automática ({exc.status_code}).",
                        details={"status_code": exc.status_code, "period": period_key},
                        cooldown_seconds=300.0,
                        dedup_key="auto_billing_auth",
                    )
                else:
                    notify_ops_channels(
                        event_type="SAAS_AUTO_BILLING_REJECTED",
                        severity="warning",
                        tenant_id=restaurant_id,
                        summary=f"Emissão automática SaaS rejeitada ({exc.status_code}).",
                        details={"status_code": exc.status_code, "period": period_key},
                        cooldown_seconds=300.0,
                        dedup_key=f"rejected:{period_key}",
                    )
                return {
                    "restaurantId": restaurant_id,
                    "action": "failed",
                    "reason": f"http_{exc.status_code}:{exc.detail}",
                    "period": period_key,
                }
        except Exception as exc:
            last_exc = exc

        if attempt + 1 < attempts:
            time.sleep(0.05 * (2**attempt))

    # Falha transitória esgotada: registra backoff na fatura e auditoria sem perder external_reference.
    failed_inv = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.period == period_key,
        )
        .one_or_none()
    )
    if failed_inv is not None and not failed_inv.provider_payment_id:
        current_payload = dict(failed_inv.payment_payload or {}) if isinstance(failed_inv.payment_payload, dict) else {}
        failure_count = int(current_payload.get("auto_retry_count") or 0) + 1
        backoff_minutes = min(360, 15 * (2 ** min(failure_count - 1, 4)))
        current_payload["auto_retry_count"] = failure_count
        current_payload["last_auto_error"] = str(last_exc)[:240]
        current_payload["next_auto_retry_at"] = (now + dt.timedelta(minutes=backoff_minutes)).isoformat()
        failed_inv.payment_payload = current_payload
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor="worker:saas_auto_billing",
            action="SAAS_AUTO_BILLING_TRANSIENT_ERROR",
            reason=str(last_exc)[:255],
            before_data=None,
            after_data={"period": period_key, "at": now.isoformat()},
        )
    )
    db.commit()
    notify_ops_channels(
        event_type="SAAS_AUTO_BILLING_TRANSIENT_ERROR",
        severity="error",
        tenant_id=restaurant_id,
        summary="Falha transitória esgotada na emissão automática SaaS.",
        details={"period": period_key, "error": str(last_exc)[:200]},
        cooldown_seconds=300.0,
        dedup_key=f"transient:{period_key}",
    )
    return {
        "restaurantId": restaurant_id,
        "action": "error",
        "reason": str(last_exc)[:240],
        "period": period_key,
    }


def list_auto_billing_candidate_ids(
    db: Session,
    *,
    tenant_ids: set[int] | None = None,
) -> list[int]:
    query = (
        db.query(SaaSSubscription.restaurante_id)
        .filter(
            SaaSSubscription.provider == "asaas",
            SaaSSubscription.trial_started_at.isnot(None),
            SaaSSubscription.status.in_(["trialing", "active", "past_due"]),
        )
        .order_by(SaaSSubscription.restaurante_id.asc())
    )
    if tenant_ids:
        query = query.filter(SaaSSubscription.restaurante_id.in_(sorted(tenant_ids)))
    return [int(row[0]) for row in query.all()]


def emit_due_subscription_charges(
    db: Session,
    *,
    now: dt.datetime | None = None,
    dry_run: bool = False,
    tenant_ids: set[int] | None = None,
    asaas_service: SaasAsaasService | None = None,
    max_retries: int = 2,
) -> dict[str, Any]:
    """Processa em lote (ou via allowlist) cobranças Asaas elegíveis no servidor."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    from .commercial_auto_billing_scope import enabled as commercial_scope_enabled, discover_ids
    general_scope = commercial_scope_enabled()
    explicit_tenant_ids = tenant_ids is not None
    if tenant_ids is None and not general_scope:
        tenant_ids = get_auto_billing_tenant_allowlist() or None

    if not dry_run and not explicit_tenant_ids and not is_auto_billing_enabled():
        return {"at": now.isoformat(), "dryRun": False, "candidates": [], "results": [], "reason": "auto_billing_disabled"}

    if not dry_run and not tenant_ids and not general_scope:
        return {"at": now.isoformat(), "dryRun": False, "candidates": [], "results": [], "reason": "explicit_allowlist_required"}
    # A caller's explicit empty set remains empty. General discovery is bounded;
    # the recurring worker uses rotating batches for fairness rather than an
    # unbounded transaction.
    if general_scope:
        candidate_ids = sorted(tenant_ids) if explicit_tenant_ids else discover_ids(db,limit=100)
    else:
        candidate_ids = list_auto_billing_candidate_ids(db, tenant_ids=tenant_ids)
    results: list[dict[str, Any]] = []
    for rid in candidate_ids:
        with tenant_session_scope(db, rid):
            res = process_auto_billing_for_tenant(
                db,
                rid,
                now=now,
                dry_run=dry_run,
                asaas_service=asaas_service,
                max_retries=max_retries,
                respect_auto_billing_gate=not explicit_tenant_ids,
                allowed_tenant_ids=tenant_ids,
            )
        results.append(res)

    return {
        "at": now.isoformat(),
        "dryRun": dry_run,
        "candidates": candidate_ids,
        "results": results,
    }


def reconcile_asaas_subscription_event(
    db: Session,
    *,
    event_id: str,
    event_type: str,
    subscription_payload: dict[str, Any],
    raw_event_summary: dict[str, Any] | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Concilia eventos SUBSCRIPTION_* do Asaas (criação/alteração/inativação no painel Asaas)."""
    asaas = asaas_service or default_saas_asaas_service
    clean_event_id = (event_id or "").strip()
    clean_event_type = (event_type or "").strip().upper()
    subscription_id = str(subscription_payload.get("id") or "").strip()

    if not clean_event_id or not clean_event_type or not subscription_id:
        raise HTTPException(400, "Payload de evento de assinatura Asaas incompleto.")

    inbox = SaaSBillingWebhookEvent(
        provider="asaas",
        provider_event_id=clean_event_id,
        event_type=clean_event_type,
        provider_payment_id=None,
        provider_customer_id=str(subscription_payload.get("customer") or "").strip()[:100] or None,
        external_reference=str(subscription_payload.get("externalReference") or "").strip()[:128] or None,
        processing_status="received",
        payload_summary=raw_event_summary or subscription_payload,
    )
    db.add(inbox)
    try:
        db.commit()
        db.refresh(inbox)
    except IntegrityError:
        db.rollback()
        existing = (
            db.query(SaaSBillingWebhookEvent)
            .filter_by(provider="asaas", provider_event_id=clean_event_id)
            .with_for_update()
            .populate_existing()
            .one_or_none()
        )
        if existing is None:
            raise
        if existing.event_type != clean_event_type:
            raise HTTPException(409, "O identificador do evento pertence a outra notificação.")
        if existing.processing_status not in {"failed", "received"}:
            return {"status": "received", "duplicate": True, "reconciled": False}
        inbox = existing
        summary = dict(inbox.payload_summary or {})
        summary["retry_count"] = int(summary.get("retry_count", 0)) + 1
        if inbox.processing_status == "failed":
            summary["last_failure"] = inbox.processing_reason
        inbox.payload_summary = summary

    def _finish(status: str, reason: str, *, restaurant_id: int | None = None) -> None:
        inbox.restaurante_id = restaurant_id
        inbox.processing_status = status
        inbox.processing_reason = reason[:255]
        inbox.processed_at = dt.datetime.now(dt.timezone.utc)
        if restaurant_id is not None and status == "processed":
            notify_saas_billing_realtime(
                int(restaurant_id),
                event_type=clean_event_type,
                status=status,
                db=db,
            )
        if status in {"disputed", "failed"}:
            alert_type = (
                "SAAS_BILLING_WEBHOOK_DISPUTED"
                if status == "disputed"
                else "SAAS_BILLING_WEBHOOK_FAILED"
            )
            notify_ops_channels(
                event_type=alert_type,
                severity="error" if status == "failed" else "warning",
                tenant_id=int(restaurant_id) if restaurant_id is not None else None,
                summary=f"Webhook Asaas assinatura {status}: {reason} ({clean_event_type}).",
                details={
                    "status": status,
                    "reason": reason,
                    "event_type": clean_event_type,
                    "subscription_id": subscription_id,
                },
                cooldown_seconds=60.0,
                dedup_key=reason,
            )
        db.commit()

    verified: dict[str, Any] | None = None
    try:
        verified = asaas.get_subscription(subscription_id)
    except SaasAsaasError as exc:
        if exc.status_code in {400, 404} and clean_event_type in {"SUBSCRIPTION_DELETED", "SUBSCRIPTION_INACTIVATED"}:
            verified = dict(subscription_payload)
        elif exc.status_code in {400, 404}:
            _finish("ignored", "subscription_not_found")
            return {"status": "received", "reconciled": False, "reason": "subscription_not_found"}
        else:
            if exc.status_code in {401, 403}:
                notify_ops_channels(
                    event_type="SAAS_PROVIDER_INVALID_CREDENTIALS",
                    severity="error",
                    summary="Credencial Asaas rejeitada ao validar assinatura de webhook.",
                    details={"status_code": exc.status_code, "event_type": clean_event_type},
                    cooldown_seconds=300.0,
                    dedup_key="webhook_subscription_lookup",
                )
            _finish("failed", f"gateway_lookup_failed:{exc.status_code or 502}")
            raise HTTPException(502, "Não foi possível validar a assinatura no Asaas.") from exc

    external_ref = str((verified or {}).get("externalReference") or subscription_payload.get("externalReference") or "").strip()
    inbox.external_reference = external_ref[:128] or inbox.external_reference
    verified_customer = str((verified or {}).get("customer") or subscription_payload.get("customer") or "").strip() or None
    if verified_customer:
        inbox.provider_customer_id = verified_customer[:100]

    restaurant_id = parse_asaas_subscription_reference(external_ref)
    if restaurant_id is None:
        _finish("ignored", "foreign_external_reference")
        return {"status": "received", "reconciled": False, "reason": "foreign_external_reference"}

    inbox.restaurante_id = restaurant_id
    inbox.processing_status = "received"
    row_id = inbox.id
    db.commit()

    with tenant_session_scope(db, restaurant_id):
        inbox = (
            db.query(SaaSBillingWebhookEvent)
            .filter_by(id=row_id, restaurante_id=restaurant_id)
            .with_for_update()
            .populate_existing()
            .one()
        )
        if inbox.processing_status != "received":
            return {"status": "received", "duplicate": True, "reconciled": False}
        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == restaurant_id)
            .with_for_update()
            .populate_existing()
            .one_or_none()
        )
        if sub is None:
            _finish("ignored", "subscription_not_found_local", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": False, "reason": "subscription_not_found_local"}

        if str(sub.provider or "").lower() == "mercado_pago" and sub.provider_subscription_id:
            _finish("ignored", "active_mercado_pago_conflict", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": False, "reason": "active_mercado_pago_conflict"}

        asaas_status = str((verified or {}).get("status") or "").upper()
        is_deleted = bool((verified or {}).get("deleted"))
        before_sub_id = sub.provider_subscription_id

        if sub.provider_customer_id and verified_customer and sub.provider_customer_id != verified_customer:
            _finish("disputed", "customer_mismatch", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": False, "reason": "customer_mismatch"}

        if before_sub_id and before_sub_id != subscription_id:
            _finish("ignored", "stale_subscription_event", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": False, "reason": "stale_subscription_event"}

        if clean_event_type in {"SUBSCRIPTION_DELETED", "SUBSCRIPTION_INACTIVATED"} or asaas_status in {"INACTIVE", "EXPIRED"} or is_deleted:
            if before_sub_id is None:
                _finish("ignored", "already_unlinked_or_stale", restaurant_id=restaurant_id)
                return {"status": "received", "reconciled": False, "reason": "already_unlinked_or_stale"}
            if sub.provider_subscription_id == subscription_id:
                sub.provider_subscription_id = None
                sub.updated_at = dt.datetime.now(dt.timezone.utc)
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=restaurant_id,
                        actor="webhook:asaas",
                        action="ASAAS_WEBHOOK_SUBSCRIPTION_INACTIVATED",
                        reason=f"Evento {clean_event_type} recebido do Asaas",
                        before_data={"providerSubscriptionId": before_sub_id, "asaasStatus": asaas_status},
                        after_data={"providerSubscriptionId": None},
                    )
                )
            _finish("processed", f"subscription_inactivated:{clean_event_type}", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        if asaas_status == "ACTIVE" or clean_event_type in {"SUBSCRIPTION_CREATED", "SUBSCRIPTION_UPDATED"}:
            if str(sub.status or "").strip().lower() == "canceled":
                _finish("ignored", "subscription_canceled_locally", restaurant_id=restaurant_id)
                return {"status": "received", "reconciled": False, "reason": "subscription_canceled_locally"}
            raw_cycle = str((verified or {}).get("cycle") or "").upper()
            mapped_cycle = (
                "annual"
                if raw_cycle == "YEARLY"
                else ("monthly" if raw_cycle == "MONTHLY" else str(sub.billing_cycle or "monthly"))
            )
            try:
                resolved_price = resolve_tenant_subscription_price(
                    db,
                    restaurant_id,
                    billing_cycle=mapped_cycle,
                    subscription=sub,
                )
            except (ValueError, FounderPriceConflictError):
                _finish("disputed", "contract_or_amount_mismatch", restaurant_id=restaurant_id)
                return {"status": "received", "reconciled": False, "reason": "contract_or_amount_mismatch"}

            verified_val = _money((verified or {}).get("value"))
            if verified_val is not None and verified_val != resolved_price.amount:
                _finish("disputed", "contract_or_amount_mismatch", restaurant_id=restaurant_id)
                return {"status": "received", "reconciled": False, "reason": "contract_or_amount_mismatch"}

            sub.provider = "asaas"
            if verified_customer and not sub.provider_customer_id:
                sub.provider_customer_id = verified_customer
            sub.provider_subscription_id = subscription_id
            if raw_cycle in {"YEARLY", "MONTHLY"}:
                sub.billing_cycle = mapped_cycle
            sub.updated_at = dt.datetime.now(dt.timezone.utc)
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor="webhook:asaas",
                    action="ASAAS_WEBHOOK_SUBSCRIPTION_SYNCED",
                    reason=f"Evento {clean_event_type} recebido do Asaas",
                    before_data={"providerSubscriptionId": before_sub_id},
                    after_data={"providerSubscriptionId": subscription_id, "asaasStatus": asaas_status},
                )
            )
            _finish("processed", f"subscription_synced:{clean_event_type}", restaurant_id=restaurant_id)
            return {"status": "received", "reconciled": True, "event": clean_event_type}

        _finish("ignored", f"unhandled_subscription_status:{asaas_status}", restaurant_id=restaurant_id)
        return {"status": "received", "reconciled": False, "reason": f"unhandled_subscription_status:{asaas_status}"}


def grant_temporary_operational_release(
    db: Session,
    *,
    restaurant_id: int,
    invoice_id: str,
    billing_type: str,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Concede liberação operacional temporária uma única vez por fatura atrasada."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        return {"granted": False, "releaseUntil": None}

    existing_until = utc(getattr(sub, "delinquency_block_after_at", None))
    if str(sub.status or "").lower() != "past_due":
        return {
            "granted": False,
            "releaseUntil": existing_until.isoformat() if existing_until else None,
        }
    if getattr(sub, "delinquency_block_enabled", True) is False:
        return {
            "granted": False,
            "releaseUntil": existing_until.isoformat() if existing_until else None,
        }

    prior_logs = (
        db.query(SuperAdminAuditLog)
        .filter(
            SuperAdminAuditLog.restaurante_id == restaurant_id,
            SuperAdminAuditLog.action == "TENANT_TEMPORARY_RELEASE_GRANTED",
        )
        .order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
        .limit(20)
        .all()
    )
    if any(isinstance(log.after_data, dict) and log.after_data.get("invoice_id") == str(invoice_id) for log in prior_logs):
        return {
            "granted": False,
            "releaseUntil": existing_until.isoformat() if existing_until else None,
        }

    try:
        hours = max(1, min(168, int(os.getenv("KOMA_SAAS_TEMPORARY_RELEASE_HOURS", "24") or "24")))
    except ValueError:
        hours = 24
    release_until = now + dt.timedelta(hours=hours)
    if existing_until is None or existing_until < release_until:
        sub.delinquency_block_after_at = release_until
    else:
        release_until = existing_until

    sub.updated_at = now
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=f"tenant_admin:{restaurant_id}",
            action="TENANT_TEMPORARY_RELEASE_GRANTED",
            reason=f"Liberação operacional temporária ({hours}h) ao selecionar {billing_type} para fatura {invoice_id}",
            before_data={"delinquencyBlockAfterAt": existing_until.isoformat() if existing_until else None},
            after_data={
                "invoice_id": str(invoice_id),
                "billing_type": billing_type,
                "release_until": release_until.isoformat(),
            },
        )
    )
    notify_saas_billing_realtime(
        restaurant_id,
        event_type="temporary_release_granted",
        invoice_id=str(invoice_id),
        status=str(sub.status),
        db=db,
    )
    db.commit()
    return {"granted": True, "releaseUntil": release_until.isoformat()}
