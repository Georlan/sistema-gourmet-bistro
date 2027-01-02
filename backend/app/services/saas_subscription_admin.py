"""Gerenciamento administrativo completo de assinaturas SaaS KÔMA (Super Admin V5)."""
from __future__ import annotations

import datetime as dt
import logging
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..database import SessionLocal
from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog, Usuario
from ..saas_billing_models import SaaSCommercialGrant, SaaSSubscription
from ..subscription import (
    ANNUAL_DISCOUNT_RATE,
    FOUNDERS_COHORT_CODE,
    FOUNDERS_MAX_BENEFICIARIES,
    FOUNDERS_MONTHLY_PRICE,
    normalize_subscription_plan,
)
from .billing_service import (
    FounderPriceConflictError,
    resolve_tenant_subscription_price,
    tenant_commercial_terms,
    tenant_founders_benefit,
)
from .direct_pix_billing import billing_summary, ensure_subscription_invoice, utc
from .saas_cycle_competence import active_cycle_mapping, subscription_competence
from .saas_cycle_realign import CycleRealignmentConflict
from .saas_asaas import SaasAsaasError, SaasAsaasService, default_saas_asaas_service
from .saas_asaas_billing import (
    _check_no_active_mp_conflict,
    _cycle_billing_type,
    _resolve_auto_billing_payer,
    advance_paid_period_preserving_anchor,
    derive_invoice_operator_state,
    ensure_asaas_invoice_charge,
    is_subscription_eligible_for_auto_billing,
    parse_asaas_subscription_reference,
    reconcile_asaas_invoice_status,
)

logger = logging.getLogger("koma.saas_subscription_admin")

FORTALEZA_TZ = ZoneInfo("America/Fortaleza")
ALLOWED_SUBSCRIPTION_STATUSES = frozenset(
    {"onboarding", "trialing", "active", "past_due", "canceled", "suspended"}
)
ALLOWED_PROVIDERS = frozenset({"asaas", "mercado_pago", "manual_pix"})
ALLOWED_PAYMENT_METHODS = frozenset(
    {"pix", "boleto", "credit_card", "pix_automatic", "hosted_invoice", "account_money"}
)
CONFIRMED_ASAAS_STATUSES = frozenset({"RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"})


def _to_fortaleza_date(value: dt.datetime | None, *, inclusive_end: bool = False) -> str | None:
    normalized = utc(value)
    if normalized is None:
        return None
    if inclusive_end:
        normalized = normalized - dt.timedelta(microseconds=1)
    return normalized.astimezone(FORTALEZA_TZ).date().isoformat()


def _parse_fortaleza_start(date_str: str | None) -> dt.datetime | None:
    if not date_str:
        return None
    parsed = dt.date.fromisoformat(str(date_str).strip())
    return dt.datetime(parsed.year, parsed.month, parsed.day, 0, 0, 0, tzinfo=FORTALEZA_TZ).astimezone(
        dt.timezone.utc
    )


def _parse_fortaleza_exclusive_end(date_str: str | None) -> dt.datetime | None:
    """Converte o último dia inclusivo (YYYY-MM-DD em Fortaleza) para 00:00 do dia seguinte em UTC."""
    if not date_str:
        return None
    parsed = dt.date.fromisoformat(str(date_str).strip()) + dt.timedelta(days=1)
    return dt.datetime(parsed.year, parsed.month, parsed.day, 0, 0, 0, tzinfo=FORTALEZA_TZ).astimezone(
        dt.timezone.utc
    )


def _canonical_cycle(raw: str | None) -> str:
    clean = str(raw or "monthly").strip().lower()
    if clean in {"annual", "anual"}:
        return "annual"
    if clean in {"monthly", "mensal"}:
        return "monthly"
    raise HTTPException(422, f"Ciclo de cobrança inválido: {raw}")


def _collect_founder_slots(db: Session, *, lock: bool = False) -> tuple[set[int], int]:
    """Lê beneficiários históricos e ativos respeitando RLS multi-tenant e escopo global."""
    from ..routes.super_admin_founders import _collect_founders_grants

    if lock and db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(hashtext('koma_founders_5'))"))
    with SessionLocal() as scan_db:
        all_grants = _collect_founders_grants(scan_db)
    historical_ids = {int(item["restaurantId"]) for item in all_grants}
    active_count = sum(1 for item in all_grants if item.get("active"))
    return historical_ids, active_count


def _format_date_pair(value: dt.datetime | None, *, inclusive_end: bool = False) -> dict[str, Any]:
    normalized = utc(value)
    return {
        "utc": normalized.isoformat() if normalized is not None else None,
        "fortalezaDate": _to_fortaleza_date(normalized, inclusive_end=inclusive_end),
    }


def _snapshot_subscription(
    sub: SaaSSubscription | None,
    rest: Restaurante,
    grant: SaaSCommercialGrant | None,
) -> dict[str, Any]:
    return {
        "restaurant": {
            "id": int(rest.id),
            "name": rest.nome,
            "plan": rest.plano,
            "billingMode": rest.billing_mode,
            "saasStatus": rest.saas_status,
        },
        "grant": (
            {
                "id": grant.id,
                "cohortCode": grant.cohort_code,
                "active": bool(grant.active),
                "fixedMonthlyPrice": f"{Decimal(str(grant.fixed_monthly_price)):.2f}",
                "freeAddonLicenses": bool(grant.free_addon_licenses),
            }
            if grant is not None
            else None
        ),
        "subscription": (
            {
                "status": sub.status,
                "provider": sub.provider,
                "billingCycle": sub.billing_cycle,
                "paymentMethodType": sub.payment_method_type,
                "providerCustomerId": sub.provider_customer_id,
                "providerSubscriptionId": sub.provider_subscription_id,
                "onboardingCompletedAt": _format_date_pair(getattr(sub, "onboarding_completed_at", None)),
                "trialStartedAt": _format_date_pair(sub.trial_started_at),
                "trialEndsAt": _format_date_pair(sub.trial_ends_at),
                "lastFreeDay": _to_fortaleza_date(sub.trial_ends_at, inclusive_end=True),
                "firstChargeEligibleAt": _format_date_pair(getattr(sub, "first_charge_eligible_at", None)),
                "nextEmissionAt": _format_date_pair(getattr(sub, "next_emission_at", None)),
                "nextDueAt": _format_date_pair(sub.current_period_end or sub.trial_ends_at),
                "currentPeriodStart": _format_date_pair(sub.current_period_start),
                "currentPeriodEnd": _format_date_pair(sub.current_period_end),
                "billingDueDay": getattr(sub, "billing_due_day", None),
                "paymentTermDays": int(getattr(sub, "payment_term_days", 0) or 0),
                "graceDays": int(getattr(sub, "grace_days", 5) if getattr(sub, "grace_days", None) is not None else 5),
                "graceUntil": _format_date_pair(sub.grace_until),
                "delinquencyBlockEnabled": bool(getattr(sub, "delinquency_block_enabled", True)),
                "delinquencyBlockAfterAt": _format_date_pair(getattr(sub, "delinquency_block_after_at", None)),
                "refundedPeriodStart": _format_date_pair(getattr(sub, "asaas_refunded_period_start", None)),
                "refundedPeriodEnd": _format_date_pair(getattr(sub, "asaas_refunded_period_end", None)),
            }
            if sub is not None
            else None
        ),
    }


def _serialize_invoice(
    invoice: DirectPixFeeInvoice,
    *,
    price_conflict: str | None = None,
    has_disputed_webhook: bool = False,
) -> dict[str, Any]:
    payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
    total = (Decimal(str(invoice.fees or 0)) + Decimal(str(invoice.subscription_amount or 0))).quantize(
        Decimal("0.01")
    )
    refunded_at = payload.get("refundedAt")
    op_state = derive_invoice_operator_state(
        invoice,
        price_conflict=price_conflict,
        has_disputed_webhook=has_disputed_webhook,
    )
    return {
        "id": invoice.id,
        "period": invoice.period,
        "status": invoice.status,
        "provider": invoice.provider,
        "providerStatus": invoice.provider_status,
        "providerPaymentId": invoice.provider_payment_id,
        "canPrepareAsaas": _is_nonpayable_manual_invoice(invoice),
        "externalReference": invoice.external_reference,
        "hostedInvoiceUrl": invoice.hosted_invoice_url or payload.get("ticketUrl"),
        "paymentMethodType": payload.get("paymentMethodType"),
        "fees": f"{Decimal(str(invoice.fees or 0)):.2f}",
        "subscriptionAmount": f"{Decimal(str(invoice.subscription_amount or 0)):.2f}",
        "totalAmount": f"{total:.2f}",
        "grossAmount": f"{Decimal(str(invoice.gross_amount)):.2f}" if invoice.gross_amount is not None else None,
        "providerFeeAmount": (
            f"{Decimal(str(invoice.provider_fee_amount)):.2f}"
            if invoice.provider_fee_amount is not None
            else None
        ),
        "netAmount": f"{Decimal(str(invoice.net_amount)):.2f}" if invoice.net_amount is not None else None,
        "dueAt": _format_date_pair(invoice.due_at),
        "paidAt": _format_date_pair(invoice.paid_at),
        "confirmedAt": _format_date_pair(invoice.confirmed_at),
        "refundedAt": refunded_at,
        "createdAt": _format_date_pair(invoice.created_at),
        **op_state,
    }


def get_restaurant_subscription_detail(
    db: Session,
    restaurant_id: int,
    *,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Retorna o estado completo da assinatura, 9+ datas em Fortaleza, faturas e auditoria."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    rest = db.query(Restaurante).filter(Restaurante.id == restaurant_id).one_or_none()
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .one_or_none()
    )
    grant = tenant_founders_benefit(db, restaurant_id)
    historical_ids, active_founders = _collect_founder_slots(db, lock=False)
    terms = tenant_commercial_terms(db, restaurant_id)

    resolved_price_info: dict[str, Any] | None = None
    pricing_breakdown: dict[str, Any] | None = None
    price_conflict: str | None = None
    try:
        resolved = resolve_tenant_subscription_price(db, restaurant_id, subscription=sub)
        resolved_price_info = {
            "amount": f"{resolved.amount:.2f}",
            "monthlyEquivalent": f"{resolved.monthly_equivalent:.2f}",
            "billingCycle": resolved.billing_cycle,
            "source": resolved.source,
            "planCode": resolved.plan_code,
            "planLabel": resolved.plan_label,
            "isFounder": resolved.is_founder,
            "contractProtocol": resolved.contract_protocol,
        }
        try:
            from .saas_pricing_catalog import calculate_final_price, resolve_fee_rule

            method_type = (sub.payment_method_type if sub is not None else "pix") or "pix"
            cycle_key = "annual" if resolved.billing_cycle in {"annual", "anual"} else "monthly"
            rule = resolve_fee_rule(method=method_type, cycle=cycle_key, installments=1, standard_reference=True)
            quote = calculate_final_price(
                net_desired=resolved.amount,
                rule=rule,
                installments=1,
                force_absorb=bool(resolved.is_founder),
            )
            pricing_breakdown = {
                "method": method_type,
                "baseAmount": f"{Decimal(str(quote['net_desired'])):.2f}",
                "grossAmount": f"{Decimal(str(quote['final_total'])):.2f}",
                "surchargeAmount": f"{Decimal(str(quote['surcharge'])):.2f}",
                "absorbedFee": f"{Decimal(str(quote['absorbed_fee'])):.2f}" if quote["absorbed_fee"] is not None else None,
                "effectiveFee": f"{Decimal(str(quote['estimated_fee'])):.2f}" if quote["estimated_fee"] is not None else None,
                "estimatedNet": f"{Decimal(str(quote['estimated_net'])):.2f}" if quote["estimated_net"] is not None else None,
                "appliedPolicy": quote["applied_policy"],
            }
        except ValueError:
            pricing_breakdown = None
    except FounderPriceConflictError as exc:
        price_conflict = str(exc)
    except (ValueError, RuntimeError) as exc:
        price_conflict = str(exc)

    summary = billing_summary(db, restaurant_id, now=now) if sub is not None else None
    eligible, worker_reason, worker_meta = is_subscription_eligible_for_auto_billing(db, sub, now=now)
    safe_worker_meta = {
        key: (value.isoformat() if isinstance(value, dt.datetime) else str(value))
        for key, value in (worker_meta or {}).items()
        if key in {"dueAt", "firstChargeEligibleAt", "nextEmissionAt", "method"}
    }

    invoices = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.restaurante_id == restaurant_id)
        .order_by(DirectPixFeeInvoice.created_at.desc(), DirectPixFeeInvoice.period.desc())
        .all()
    )
    last_paid_invoice = next((inv for inv in invoices if inv.paid_at is not None), None)

    audits = (
        db.query(SuperAdminAuditLog)
        .filter(SuperAdminAuditLog.restaurante_id == restaurant_id)
        .order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
        .limit(25)
        .all()
    )

    payer_email = ""
    payer_name = rest.nome or f"Restaurante {restaurant_id}"
    has_payer_tax_id = False
    tax_id_masked = None
    payer_email, payer_name, tax_id = _resolve_auto_billing_payer(
        db,
        restaurant_id=restaurant_id,
        restaurant=rest,
        subscription=sub or SaaSSubscription(restaurante_id=restaurant_id, provider="asaas", billing_cycle="monthly", status="onboarding"),
    )
    has_payer_tax_id = bool(tax_id)
    if tax_id:
        digits = "".join(ch for ch in str(tax_id) if ch.isdigit())
        if len(digits) >= 4:
            tax_id_masked = f"***{digits[-4:]}"

    snapshot = _snapshot_subscription(sub, rest, grant)
    if snapshot["subscription"] is not None:
        snapshot["subscription"]["lastPaidAt"] = _format_date_pair(
            last_paid_invoice.paid_at if last_paid_invoice is not None else None
        )

    from .saas_cycle_competence import invoice_commercial_reference
    serialized_invoices = [{**_serialize_invoice(inv, price_conflict=price_conflict),
                            **invoice_commercial_reference(db, restaurant_id, inv)} for inv in invoices]
    from .saas_nfse_preview import previews

    fiscal = previews(invoices, terms, restaurant_id, price_conflict)
    for row in serialized_invoices:
        row["nfsePreview"] = fiscal.get(row["id"])
    latest_inv = invoices[0] if invoices else None
    latest_inv_serialized = serialized_invoices[0] if serialized_invoices else None

    operational_states: list[dict[str, str]] = []
    if terms is not None:
        operational_states.append({"key": "contract", "label": "Contrato aceito", "tone": "emerald"})
    else:
        operational_states.append({"key": "contract", "label": "Aguardando contrato", "tone": "amber"})

    if sub is not None and str(sub.provider or "").lower() == "asaas":
        if sub.provider_customer_id:
            operational_states.append({"key": "asaas", "label": "Asaas vinculado", "tone": "emerald"})
        else:
            operational_states.append({"key": "asaas", "label": "Sincronização Asaas pendente", "tone": "amber"})

    if sub is not None:
        sub_st = str(sub.status or "").lower()
        t_end = utc(sub.trial_ends_at)
        if sub_st == "onboarding" and sub.trial_started_at is None:
            operational_states.append({"key": "trial", "label": "Em preparação", "tone": "neutral"})
        elif sub_st == "trialing" and (t_end is None or now < t_end):
            operational_states.append({"key": "trial", "label": "Em período gratuito", "tone": "emerald"})
        elif t_end is not None and now >= t_end:
            operational_states.append({"key": "trial", "label": "Trial encerrado", "tone": "neutral"})

    if latest_inv_serialized is not None:
        op_st = str(latest_inv_serialized.get("operatorStatus") or "")
        if op_st == "divergência":
            operational_states.append({"key": "finance", "label": "Divergência financeira", "tone": "rose"})
        elif op_st == "estorno em andamento":
            operational_states.append({"key": "finance", "label": "Estorno em andamento", "tone": "amber"})
        elif op_st == "pago":
            operational_states.append({"key": "finance", "label": "Mensalidade paga", "tone": "emerald"})
        elif op_st == "pendente":
            operational_states.append({"key": "finance", "label": "Mensalidade pendente", "tone": "amber"})

    restricted_now = bool(summary and not summary.get("new_sales_allowed", True))
    grace_dt = utc(getattr(sub, "grace_until", None)) if sub is not None else None
    has_unpaid_past_due = bool(
        sub is not None
        and (
            str(sub.status or "").lower() == "past_due"
            or (latest_inv is not None and latest_inv.status == "open")
        )
    )
    admin_release_banner: str | None = None
    if has_unpaid_past_due and not restricted_now:
        if grace_dt is not None and grace_dt > now:
            ddmm = grace_dt.astimezone(FORTALEZA_TZ).strftime("%d/%m")
            admin_release_banner = f"Operação liberada administrativamente até {ddmm} — mensalidade continua pendente."
            operational_states.append({"key": "operation", "label": "Operação liberada administrativamente", "tone": "amber"})
        elif sub is not None and not bool(getattr(sub, "delinquency_block_enabled", True)):
            admin_release_banner = "Operação liberada administrativamente (restrição desativada) — mensalidade continua pendente."
            operational_states.append({"key": "operation", "label": "Operação liberada administrativamente", "tone": "amber"})
    elif restricted_now:
        operational_states.append({"key": "operation", "label": "Operação restringida", "tone": "rose"})

    next_action = (
        latest_inv_serialized["operatorNextStep"]
        if latest_inv_serialized and latest_inv_serialized.get("operatorNextStep")
        else (
            "Enviar/aguardar aceite contratual do proprietário."
            if terms is None
            else "Acompanhar próximo vencimento."
        )
    )

    return {
        "timezone": "America/Fortaleza",
        "restaurant": snapshot["restaurant"],
        "payerReadiness": {
            "hasEmail": bool(payer_email),
            "emailPreview": payer_email or None,
            "name": payer_name,
            "hasTaxId": has_payer_tax_id,
            "taxIdMasked": tax_id_masked,
        },
        "contract": (
            {
                "protocol": terms.protocol,
                "plan": terms.plan,
                "billingCycle": terms.billing_cycle,
                "fixedMonthlyPrice": f"{terms.fixed_monthly_price:.2f}",
                "billingAmount": f"{terms.billing_amount:.2f}",
                "legalVersion": terms.legal_version,
                "pricingVersion": getattr(terms, "pricing_version", None),
            }
            if terms is not None
            else None
        ),
        "founders": {
            "cohortCode": FOUNDERS_COHORT_CODE,
            "monthlyPrice": f"{FOUNDERS_MONTHLY_PRICE:.2f}",
            "isBeneficiary": grant is not None and bool(grant.active),
            "grant": snapshot["grant"],
            "usedHistoricalSlots": len(historical_ids),
            "activeSlots": active_founders,
            "maxSlots": int(FOUNDERS_MAX_BENEFICIARIES or 5),
            "tenantInHistory": restaurant_id in historical_ids,
        },
        "resolvedPrice": resolved_price_info,
        "pricingBreakdown": pricing_breakdown,
        "origin": "landing" if terms is not None else "administrativa",
        "priceConflict": price_conflict,
        "operationalStates": operational_states,
        "nextAction": next_action,
        "adminReleaseBanner": admin_release_banner,
        "subscription": snapshot["subscription"],
        "billingSummary": summary,
        "workerReadiness": {
            "eligible": eligible,
            "reason": worker_reason,
            "meta": safe_worker_meta,
        },
        "invoices": serialized_invoices,
        "auditLogs": [
            {
                "id": row.id,
                "actor": row.actor,
                "action": row.action,
                "reason": row.reason,
                "beforeData": row.before_data,
                "afterData": row.after_data,
                "createdAt": _format_date_pair(row.created_at),
            }
            for row in audits
        ],
    }


def _compute_expected_price(
    *,
    plan_code: str,
    cycle: str,
    is_founder: bool,
    terms: Any = None,
) -> Decimal:
    if is_founder:
        if cycle == "annual":
            return (
                FOUNDERS_MONTHLY_PRICE * Decimal("12") * (Decimal("1") - ANNUAL_DISCOUNT_RATE)
            ).quantize(Decimal("0.01"))
        return FOUNDERS_MONTHLY_PRICE
    if (
        terms is not None
        and normalize_subscription_plan(getattr(terms, "plan", None)) == plan_code
        and _canonical_cycle(getattr(terms, "billing_cycle", None)) == cycle
    ):
        return Decimal(str(terms.billing_amount)).quantize(Decimal("0.01"))
    from ..subscription import subscription_annual_total, subscription_monthly_price

    return subscription_annual_total(plan_code) if cycle == "annual" else subscription_monthly_price(plan_code)


def preview_or_apply_subscription_config(
    db: Session,
    restaurant_id: int,
    payload: dict[str, Any],
    *,
    actor: str,
    apply: bool = False,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Pré-visualiza impacto completo ou aplica alterações comerciais/datas com sincronização Asaas."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    asaas = asaas_service or default_saas_asaas_service
    reason = str(payload.get("reason") or "").strip()
    if apply and len(reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    grant = (
        db.query(SaaSCommercialGrant)
        .filter(SaaSCommercialGrant.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    before_snapshot = _snapshot_subscription(sub, rest, grant)

    plan_input = payload.get("plan") or getattr(rest, "plano", "pocket") or "pocket"
    plan_code = normalize_subscription_plan(plan_input)
    is_founder = bool(payload["is_founder"]) if "is_founder" in payload and payload["is_founder"] is not None else bool(grant and grant.active)
    cycle = _canonical_cycle(payload.get("billing_cycle") or (sub.billing_cycle if sub else "monthly"))
    provider = str(payload.get("provider") or (sub.provider if sub else "asaas")).strip().lower()
    if provider not in ALLOWED_PROVIDERS:
        raise HTTPException(422, f"Provedor inválido: {provider}")
    payment_method = str(
        payload.get("payment_method_type") or (sub.payment_method_type if sub else "pix")
    ).strip().lower()
    if payment_method not in ALLOWED_PAYMENT_METHODS:
        raise HTTPException(422, f"Método de pagamento inválido: {payment_method}")
    target_status = str(payload.get("status") or (sub.status if sub else "trialing")).strip().lower()
    if target_status not in ALLOWED_SUBSCRIPTION_STATUSES:
        raise HTTPException(422, f"Status de assinatura inválido: {target_status}")

    historical_ids, _ = _collect_founder_slots(db, lock=apply)
    max_founders = int(FOUNDERS_MAX_BENEFICIARIES or 5)

    divergences: list[str] = []
    warnings: list[str] = []
    mapping = active_cycle_mapping(db, restaurant_id)
    if mapping and (provider!="asaas" or cycle!="monthly" or payment_method!="pix"):
        divergences.append("Calendário realinhado requer assinatura Asaas mensal por Pix.")

    if is_founder and restaurant_id not in historical_ids and len(historical_ids) >= max_founders:
        divergences.append(
            f"Limite histórico de {max_founders} beneficiários Founders atingido; vagas não são reutilizáveis."
        )

    # Resolver datas com precisão no fuso America/Fortaleza.
    onboarding_completed_at = (
        _parse_fortaleza_start(payload["onboarding_completed_date"])
        if payload.get("onboarding_completed_date")
        else utc(getattr(sub, "onboarding_completed_at", None))
    )
    trial_started_at = (
        _parse_fortaleza_start(payload["trial_started_date"])
        if payload.get("trial_started_date")
        else utc(sub.trial_started_at if sub else None)
    )
    if target_status != "onboarding" and trial_started_at is None:
        trial_started_at = now
        warnings.append("Início do trial será marcado agora pois o status deixa de ser onboarding.")

    trial_ends_at = (
        _parse_fortaleza_exclusive_end(payload["last_free_day"])
        if payload.get("last_free_day")
        else utc(sub.trial_ends_at if sub else None)
    )
    extend_free_days = int(payload.get("extend_free_days") or 0)
    if extend_free_days < 0 or extend_free_days > 365:
        raise HTTPException(422, "extend_free_days deve estar entre 0 e 365.")
    if extend_free_days > 0:
        base_end = trial_ends_at or (
            (trial_started_at or now) + dt.timedelta(days=7)
        )
        trial_ends_at = base_end + dt.timedelta(days=extend_free_days)
        warnings.append(f"Período gratuito estendido em +{extend_free_days} dia(s).")

    if target_status == "trialing" and trial_started_at is not None and trial_ends_at is None:
        trial_ends_at = trial_started_at + dt.timedelta(days=7)
    if trial_started_at is not None and trial_ends_at is not None:
        min_trial_end = trial_started_at + dt.timedelta(days=7)
        if trial_ends_at < min_trial_end:
            divergences.append("O fim do período gratuito não pode ser anterior a 7 dias do início do trial.")

    first_charge_eligible_at = (
        _parse_fortaleza_start(payload["first_charge_eligible_date"])
        if payload.get("first_charge_eligible_date")
        else (
            utc(getattr(sub, "first_charge_eligible_at", None))
            or trial_ends_at
        )
    )
    if extend_free_days > 0 and not payload.get("first_charge_eligible_date"):
        first_charge_eligible_at = trial_ends_at
    if trial_ends_at is not None and first_charge_eligible_at is not None and first_charge_eligible_at < trial_ends_at:
        divergences.append("A elegibilidade da primeira cobrança não pode anteceder o último dia grátis.")

    current_period_start = utc(sub.current_period_start if sub else None) or trial_started_at
    if payload.get("next_due_date"):
        next_due_at = _parse_fortaleza_start(payload["next_due_date"])
    elif extend_free_days > 0 and target_status == "trialing":
        next_due_at = trial_ends_at
    else:
        next_due_at = utc((sub.current_period_end or sub.trial_ends_at) if sub else None) or trial_ends_at

    if target_status == "trialing" and trial_ends_at is not None and next_due_at is not None and next_due_at < trial_ends_at:
        next_due_at = trial_ends_at

    billing_due_day = payload.get("billing_due_day")
    if billing_due_day is None and payload.get("next_due_date") and next_due_at is not None:
        billing_due_day = next_due_at.astimezone(FORTALEZA_TZ).day
    if billing_due_day is None and sub is not None:
        billing_due_day = getattr(sub, "billing_due_day", None)
    if billing_due_day is None and next_due_at is not None:
        billing_due_day = next_due_at.astimezone(FORTALEZA_TZ).day
    if billing_due_day is not None and (int(billing_due_day) < 1 or int(billing_due_day) > 31):
        raise HTTPException(422, "billing_due_day deve estar entre 1 e 31.")

    payment_term_days = int(
        payload["payment_term_days"]
        if payload.get("payment_term_days") is not None
        else (getattr(sub, "payment_term_days", 0) or 0 if sub else 0)
    )
    if payment_term_days < 0 or payment_term_days > 60:
        raise HTTPException(422, "payment_term_days deve estar entre 0 e 60.")

    grace_days = int(
        payload["grace_days"]
        if payload.get("grace_days") is not None
        else (getattr(sub, "grace_days", 5) if sub and getattr(sub, "grace_days", None) is not None else 5)
    )
    if grace_days < 0 or grace_days > 60:
        raise HTTPException(422, "grace_days deve estar entre 0 e 60.")

    if payload.get("next_emission_date"):
        next_emission_at = _parse_fortaleza_start(payload["next_emission_date"])
    elif next_due_at is not None:
        next_emission_at = next_due_at - dt.timedelta(days=payment_term_days)
    else:
        next_emission_at = utc(getattr(sub, "next_emission_at", None))
    if first_charge_eligible_at is not None and next_emission_at is not None and next_emission_at < first_charge_eligible_at:
        next_emission_at = first_charge_eligible_at

    grace_until = (
        _parse_fortaleza_exclusive_end(payload["grace_until_date"])
        if payload.get("grace_until_date")
        else (
            (next_due_at + dt.timedelta(days=grace_days))
            if (target_status == "past_due" and next_due_at is not None)
            else utc(sub.grace_until if sub else None)
        )
    )
    if target_status == "active":
        grace_until = None

    if mapping:
        # Generic configuration must neither shorten a notice-derived grace
        # deadline nor change the immutable recurring calendar. Lifecycle has
        # its own explicit suspend/cancel/reactivate actions.
        if (target_status != sub.status or int(billing_due_day or 0) != mapping["anchor_day"]
                or grace_days != 5 or payment_term_days != int(sub.payment_term_days or 0)
                or next_due_at != utc(sub.current_period_end)
                or trial_started_at != utc(sub.trial_started_at)
                or trial_ends_at != utc(sub.trial_ends_at)
                or first_charge_eligible_at != utc(sub.first_charge_eligible_at)
                or next_emission_at != utc(sub.next_emission_at)
                or onboarding_completed_at != utc(sub.onboarding_completed_at)
                or plan_code != normalize_subscription_plan(rest.plano)
                or is_founder != bool(grant and grant.active)):
            divergences.append("Calendário realinhado não permite editar ciclo, carência, plano ou estado pelo editor genérico.")
        existing_grace = utc(sub.grace_until)
        if utc(sub.current_period_end)==mapping["first_due"] and sub.status in {"past_due","suspended"}:
            existing_grace=mapping["transition_grace_until"]
        if payload.get("grace_until_date") and grace_until != existing_grace:
            divergences.append("Carência realinhada deve preservar o prazo auditado.")
        grace_until=existing_grace
        next_emission_at=utc(sub.next_emission_at)

    from .acceptance_trial_policy import has_acceptance_anchored_calendar
    strict_acceptance=has_acceptance_anchored_calendar(db,sub)
    if strict_acceptance and not mapping:
        if (trial_started_at!=utc(sub.trial_started_at) or trial_ends_at!=utc(sub.trial_ends_at)
                or first_charge_eligible_at!=utc(sub.first_charge_eligible_at)
                or onboarding_completed_at!=utc(sub.onboarding_completed_at) or grace_days!=5):
            divergences.append("Primeiro período gratuito e carência da contratação não podem ser reescritos pelo editor.")
        strict_deadline=next_due_at+dt.timedelta(days=5) if target_status=="past_due" and next_due_at else None
        if payload.get("grace_until_date") and grace_until!=strict_deadline:
            divergences.append("Carência exige cinco dias corridos após o vencimento contratual.")
        grace_until=strict_deadline

    delinquency_block_enabled = (
        bool(payload["delinquency_block_enabled"])
        if payload.get("delinquency_block_enabled") is not None
        else (bool(getattr(sub, "delinquency_block_enabled", True)) if sub is not None else True)
    )
    if payload.get("clear_delinquency_block_after"):
        delinquency_block_after_at = None
    elif payload.get("delinquency_block_after_date"):
        delinquency_block_after_at = _parse_fortaleza_start(payload["delinquency_block_after_date"])
    else:
        delinquency_block_after_at = utc(getattr(sub, "delinquency_block_after_at", None))

    if (mapping or strict_acceptance) and (delinquency_block_enabled != bool(sub.delinquency_block_enabled)
            or delinquency_block_after_at != utc(sub.delinquency_block_after_at)):
        divergences.append("Liberação operacional do calendário realinhado requer fluxo explícito.")

    if not delinquency_block_enabled:
        warnings.append(
            "Bloqueio automático por inadimplência desativado: o restaurante verá apenas avisos de vencimento, sem restrição automática."
        )
    elif delinquency_block_after_at is not None:
        warnings.append(
            f"Bloqueio automático liberado somente a partir de {_to_fortaleza_date(delinquency_block_after_at)}."
        )

    terms = tenant_commercial_terms(db, restaurant_id)
    expected_amount = _compute_expected_price(
        plan_code=plan_code, cycle=cycle, is_founder=is_founder, terms=terms
    )
    if terms is None:
        msg = "Restaurante sem contrato comercial aceito vinculado."
        if provider == "asaas" and target_status in {"trialing", "active", "past_due"}:
            divergences.append(msg + " Emissão no Asaas exige aceite contratual.")
        else:
            warnings.append(msg)
    else:
        contract_cycle = _canonical_cycle(terms.billing_cycle)
        if Decimal(str(terms.billing_amount)).quantize(Decimal("0.01")) != expected_amount or contract_cycle != cycle:
            divergences.append(
                f"Contrato vinculado ({terms.protocol}) prevê R$ {terms.billing_amount:.2f} ({contract_cycle}), "
                f"divergindo da configuração proposta R$ {expected_amount:.2f} ({cycle})."
            )

    open_invoices = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.status == "open",
        )
        .with_for_update()
        .all()
    )
    try:
        if sub is not None and provider == "asaas":
            _check_no_active_mp_conflict(db, subscription=sub, invoice=open_invoices[0] if open_invoices else None)
    except HTTPException as exc:
        divergences.append(str(exc.detail))

    sync_open_invoice = bool(payload.get("sync_open_invoice_due_date", True))
    invoice_sync_actions: list[dict[str, Any]] = []
    old_due_date_fortaleza = _to_fortaleza_date((sub.current_period_end or sub.trial_ends_at) if sub else None)
    new_due_date_fortaleza = _to_fortaleza_date(next_due_at)

    # Changing a due date onto a paid monthly competence cannot create the
    # next cycle: invoice lookup is keyed by tenant + UTC month. Stop before
    # altering access or calling the provider; preserve the historical receipt.
    if next_due_at is not None and old_due_date_fortaleza != new_due_date_fortaleza:
        try:
            selected_period = subscription_competence(db, restaurant_id, next_due_at)
        except CycleRealignmentConflict as exc:
            selected_period = None
            divergences.append(str(exc))
        paid_collision = (
            db.query(DirectPixFeeInvoice)
            .filter(
                DirectPixFeeInvoice.restaurante_id == restaurant_id,
                DirectPixFeeInvoice.period == selected_period,
                DirectPixFeeInvoice.status == "paid",
                DirectPixFeeInvoice.subscription_amount > 0,
            )
            .with_for_update().one_or_none()
        )
        if paid_collision is not None:
            divergences.append(
                f"A competência {paid_collision.period} já liquidada não pode receber outro ciclo "
                "por simples alteração de vencimento. Revise a cobertura e a competência antes de aplicar."
            )

    for inv in open_invoices:
        inv_sub_amount = Decimal(str(inv.subscription_amount or 0)).quantize(Decimal("0.01"))
        if inv_sub_amount > 0 and inv_sub_amount != expected_amount:
            divergences.append(
                f"Fatura aberta {inv.id} ({inv.period}) tem valor R$ {inv_sub_amount:.2f}, diferente de R$ {expected_amount:.2f}. "
                "Cancele a fatura aberta antes de alterar o valor."
            )
            continue
        inv_due_fortaleza = _to_fortaleza_date(inv.due_at)
        if (
            sync_open_invoice
            and inv.provider == "asaas"
            and inv.provider_payment_id
            and new_due_date_fortaleza
            and inv_due_fortaleza != new_due_date_fortaleza
        ):
            invoice_sync_actions.append(
                {
                    "invoiceId": inv.id,
                    "providerPaymentId": inv.provider_payment_id,
                    "oldDueDate": inv_due_fortaleza,
                    "newDueDate": new_due_date_fortaleza,
                }
            )
        elif not sync_open_invoice and inv.provider == "asaas" and new_due_date_fortaleza != inv_due_fortaleza:
            warnings.append(
                f"Fatura aberta {inv.id} manterá vencimento antigo ({inv_due_fortaleza}) pois a sincronização foi desmarcada."
            )

    after_preview = {
        "restaurant": {
            "id": int(rest.id),
            "name": rest.nome,
            "plan": plan_code,
            "billingMode": "subscription" if target_status != "onboarding" or rest.billing_mode == "subscription" else rest.billing_mode,
            "saasStatus": "suspended" if target_status == "suspended" else "active",
        },
        "grant": (
            {
                "cohortCode": FOUNDERS_COHORT_CODE,
                "active": True,
                "fixedMonthlyPrice": f"{FOUNDERS_MONTHLY_PRICE:.2f}",
                "freeAddonLicenses": True,
            }
            if is_founder
            else None
        ),
        "expectedAmount": f"{expected_amount:.2f}",
        "subscription": {
            "status": target_status,
            "provider": provider,
            "billingCycle": cycle,
            "paymentMethodType": payment_method,
            "onboardingCompletedAt": _format_date_pair(onboarding_completed_at),
            "trialStartedAt": _format_date_pair(trial_started_at),
            "trialEndsAt": _format_date_pair(trial_ends_at),
            "lastFreeDay": _to_fortaleza_date(trial_ends_at, inclusive_end=True),
            "firstChargeEligibleAt": _format_date_pair(first_charge_eligible_at),
            "nextEmissionAt": _format_date_pair(next_emission_at),
            "nextDueAt": _format_date_pair(next_due_at),
            "currentPeriodStart": _format_date_pair(current_period_start),
            "currentPeriodEnd": _format_date_pair(next_due_at),
            "billingDueDay": int(billing_due_day) if billing_due_day is not None else None,
            "paymentTermDays": payment_term_days,
            "graceDays": grace_days,
            "graceUntil": _format_date_pair(grace_until),
            "delinquencyBlockEnabled": delinquency_block_enabled,
            "delinquencyBlockAfterAt": _format_date_pair(delinquency_block_after_at),
        },
        "invoiceSyncActions": invoice_sync_actions,
        "dueDateChanged": old_due_date_fortaleza != new_due_date_fortaleza,
    }

    if not apply:
        return {
            "mode": "preview",
            "applied": False,
            "canApply": len(divergences) == 0,
            "divergences": divergences,
            "warnings": warnings,
            "before": before_snapshot,
            "after": after_preview,
        }

    if divergences:
        raise HTTPException(409, "; ".join(divergences))

    # Sincroniza faturas Asaas abertas ANTES de alterar vencimento local (fail closed).
    for sync_item in invoice_sync_actions:
        inv = next((item for item in open_invoices if item.id == sync_item["invoiceId"]), None)
        if inv is None or not inv.provider_payment_id:
            continue
        new_due_date = dt.date.fromisoformat(sync_item["newDueDate"])
        try:
            updated_payment = asaas.update_payment(inv.provider_payment_id, due_date=new_due_date)
        except SaasAsaasError as exc:
            raise HTTPException(
                502,
                f"Falha ao atualizar vencimento no Asaas para a fatura {inv.id}: {exc}. "
                "Nenhuma alteração local foi aplicada.",
            ) from exc
        inv.due_at = next_due_at
        inv.subscription_due_at = next_due_at
        if isinstance(inv.payment_payload, dict):
            inv.payment_payload = {
                **inv.payment_payload,
                "syncedDueDate": updated_payment.get("dueDate") or new_due_date.isoformat(),
                "syncedAt": now.isoformat(),
            }

    rest.plano = plan_code
    if target_status != "onboarding":
        rest.billing_mode = "subscription"
    if target_status == "suspended":
        rest.saas_status = "suspended"
        db.info.setdefault("revoked_websocket_sessions", set()).add((restaurant_id, None))
    elif target_status != "canceled" and str(rest.saas_status or "").lower() != "active":
        rest.saas_status = "active"

    if is_founder:
        if grant is None:
            grant = SaaSCommercialGrant(
                restaurante_id=restaurant_id,
                cohort_code=FOUNDERS_COHORT_CODE,
                fixed_monthly_price=FOUNDERS_MONTHLY_PRICE,
                free_addon_licenses=True,
                active=True,
                granted_by=actor,
                reason=reason,
                granted_at=now,
            )
            db.add(grant)
        else:
            grant.fixed_monthly_price = FOUNDERS_MONTHLY_PRICE
            grant.free_addon_licenses = True
            grant.active = True
            grant.granted_by = actor
            grant.reason = reason
    elif grant is not None and grant.active:
        grant.active = False

    if sub is None:
        sub = SaaSSubscription(
            restaurante_id=restaurant_id,
            provider=provider,
            payment_method_type=payment_method,
            status=target_status,
            billing_cycle=cycle,
            onboarding_completed_at=onboarding_completed_at,
            trial_started_at=trial_started_at,
            trial_ends_at=trial_ends_at,
            first_charge_eligible_at=first_charge_eligible_at,
            billing_due_day=int(billing_due_day) if billing_due_day is not None else None,
            payment_term_days=payment_term_days,
            next_emission_at=next_emission_at,
            grace_days=grace_days,
            current_period_start=current_period_start,
            current_period_end=next_due_at,
            grace_until=grace_until,
            delinquency_block_enabled=delinquency_block_enabled,
            delinquency_block_after_at=delinquency_block_after_at,
            updated_at=now,
        )
        db.add(sub)
    else:
        sub.provider = provider
        sub.payment_method_type = payment_method
        sub.status = target_status
        sub.billing_cycle = cycle
        sub.onboarding_completed_at = onboarding_completed_at
        sub.trial_started_at = trial_started_at
        sub.trial_ends_at = trial_ends_at
        sub.first_charge_eligible_at = first_charge_eligible_at
        sub.billing_due_day = int(billing_due_day) if billing_due_day is not None else None
        sub.payment_term_days = payment_term_days
        sub.next_emission_at = next_emission_at
        sub.grace_days = grace_days
        sub.current_period_start = current_period_start
        sub.current_period_end = next_due_at
        sub.grace_until = grace_until
        sub.delinquency_block_enabled = delinquency_block_enabled
        sub.delinquency_block_after_at = delinquency_block_after_at
        sub.updated_at = now

    db.flush()
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_CONFIG",
            reason=reason,
            before_data=before_snapshot,
            after_data=after_preview,
        )
    )
    if getattr(rest, "account_type", "real") == "real" and target_status in {"onboarding", "trialing", "active", "past_due"}:
        from ..contract_models import RestaurantContractAcceptance
        from .signup_notifications import enqueue_contract_offer, is_deliverable_contract_email

        has_contract = (
            db.query(RestaurantContractAcceptance.id)
            .filter(RestaurantContractAcceptance.restaurante_id == restaurant_id)
            .first()
            is not None
        )
        if not has_contract:
            admin_user = (
                db.query(Usuario)
                .filter(Usuario.restaurante_id == restaurant_id, Usuario.cargo == "admin", Usuario.status == "ativo")
                .order_by(Usuario.id.asc())
                .first()
            )
            offer_email = (getattr(sub, "payer_email", None) or getattr(admin_user, "email", None) or "").strip()
            if is_deliverable_contract_email(offer_email):
                enqueue_contract_offer(
                    db,
                    tenant_id=restaurant_id,
                    restaurant_name=rest.nome,
                    representative_name=(getattr(sub, "payer_name", None) or getattr(admin_user, "nome", None) or "Responsável"),
                    email=offer_email,
                    plan_label="KÔMA Founders" if is_founder else f"Kôma {plan_code.title()}",
                    amount_label=f"R$ {after_preview.get('expectedAmount')}" if after_preview.get("expectedAmount") else "",
                    billing_cycle="anual" if cycle == "annual" else "mensal",
                    has_password=bool(admin_user and admin_user.senha_hash),
                    activation_token=getattr(admin_user, "token_convite", None) if admin_user else None,
                )
    db.commit()

    return {
        "mode": "applied",
        "applied": True,
        "divergences": [],
        "warnings": warnings,
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }


def emit_restaurant_eligible_invoice(
    db: Session,
    restaurant_id: int,
    *,
    actor: str,
    reason: str,
    force_early: bool = False,
    allow_reissue: bool = False,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Emite cobrança Asaas elegível idempotentemente sem violar período gratuito."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        raise HTTPException(404, "Assinatura não configurada para o restaurante.")
    if str(sub.provider or "").lower() != "asaas":
        raise HTTPException(409, "Emissão Asaas disponível apenas quando o provedor da assinatura é Asaas.")
    if sub.provider_subscription_id:
        raise HTTPException(
            409,
            "Este restaurante já possui assinatura recorrente ativa no Asaas; "
            "a emissão avulsa fica bloqueada para evitar dupla cobrança.",
        )
    if str(sub.status or "").lower() in {"canceled", "suspended", "onboarding"} or sub.trial_started_at is None:
        raise HTTPException(409, f"Assinatura no estado '{sub.status}' não é elegível para emissão.")

    trial_end = utc(sub.trial_ends_at)
    first_eligible = utc(getattr(sub, "first_charge_eligible_at", None))
    if (trial_end is not None and now < trial_end) or (first_eligible is not None and now < first_eligible):
        raise HTTPException(
            409,
            "Não é permitido emitir cobrança antes do encerramento do período gratuito / data elegível.",
        )

    emission_at = utc(getattr(sub, "next_emission_at", None))
    if not force_early and emission_at is not None and now < emission_at:
        raise HTTPException(
            409,
            f"Cobrança programada apenas a partir de {_to_fortaleza_date(emission_at)}. "
            "Marque antecipação explícita apenas se autorizado após o fim do trial.",
        )

    email, name, tax_id = _resolve_auto_billing_payer(
        db, restaurant_id=restaurant_id, restaurant=rest, subscription=sub
    )
    if not email:
        raise HTTPException(409, "Restaurante sem e-mail de cobrador configurado.")

    try:
        billing_type = _cycle_billing_type(str(sub.payment_method_type or "pix"))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    result = ensure_asaas_invoice_charge(
        db,
        restaurant_id=restaurant_id,
        payer_email=email,
        payer_name=name,
        payer_cpf_cnpj=tax_id,
        billing_type=billing_type,
        allow_early=force_early or (emission_at is not None and now >= emission_at),
        allow_reissue=allow_reissue,
        now=now,
        asaas_service=asaas_service,
    )
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_EMIT_INVOICE",
            reason=clean_reason,
            before_data={"forceEarly": force_early},
            after_data=result,
        )
    )
    db.commit()
    return result


def _is_nonpayable_manual_invoice(invoice: DirectPixFeeInvoice) -> bool:
    reference = f"manual-{invoice.id}"
    previous = invoice.previous_payment_ids or []
    payload = invoice.payment_payload
    return not (
        invoice.status != "open"
        or invoice.provider != "manual_pix"
        or invoice.provider_payment_id != reference
        or invoice.provider_status not in {None, "", "PENDING"}
        or invoice.external_reference
        or invoice.hosted_invoice_url
        or invoice.provider_customer_id
        or invoice.paid_at
        or invoice.confirmed_at
        or previous
        or Decimal(str(invoice.fees or 0)) != 0
        or Decimal(str(invoice.subscription_amount or 0)) <= 0
        or not isinstance(payload, dict)
        or payload.get("provider") != "manual_pix"
        or payload.get("status") != "pending"
        or payload.get("invoiceId") != invoice.id
        or payload.get("paymentId") != reference
        or not payload.keys() <= {
            "amount", "automaticRenewal", "dueAt", "expiresAt", "fees", "invoiceId",
            "message", "paymentId", "paymentMethodType", "provider", "qrCode",
            "qrCodeBase64", "status", "subscriptionAmount", "ticketUrl",
        }
        or any(payload.get(key) for key in ("qrCode", "qrCodeBase64", "ticketUrl"))
    )


def prepare_manual_invoice_for_asaas(
    db: Session,
    restaurant_id: int,
    invoice_id: str,
    *,
    actor: str,
    reason: str,
    external_unpaid_verified: bool,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Preserve the cycle and retire only a reconciled, non-payable manual reference.

    No provider call, charge, contract acceptance or change in access occurs here.
    The regular Asaas flow still requires a valid acceptance and due cycle.
    """
    clean_reason = reason.strip()
    if not external_unpaid_verified or len(clean_reason) < 5:
        raise HTTPException(422, "Confirme a ausência de pagamento no extrato e informe o motivo.")
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    # Same lock order as the canonical charge flow.
    restaurant = db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
    subscription = db.query(SaaSSubscription).filter_by(
        restaurante_id=restaurant_id,
    ).with_for_update().one_or_none()
    invoice = db.query(DirectPixFeeInvoice).filter_by(
        id=invoice_id, restaurante_id=restaurant_id,
    ).with_for_update().one_or_none()
    if not restaurant or not subscription or not invoice:
        raise HTTPException(404, "Assinatura ou fatura não encontrada.")
    reference = f"manual-{invoice.id}"
    previous = list(invoice.previous_payment_ids or [])
    if reference in previous and invoice.provider in {None, "asaas"}:
        return {"prepared": True, "alreadyPrepared": True, "invoiceId": invoice.id}
    cycle_due = utc(subscription.current_period_end) or utc(subscription.trial_ends_at)
    if (
        restaurant.billing_mode != "subscription"
        or subscription.provider not in {"asaas", "manual_pix"}
        or subscription.status not in {"active", "past_due", "trialing"}
        or subscription.provider_subscription_id
        or not subscription.trial_started_at
        or not cycle_due
        or utc(invoice.subscription_due_at) != cycle_due
        or invoice.period != subscription_competence(db, restaurant_id, cycle_due)
        or any(now < d for d in (cycle_due, utc(subscription.trial_ends_at),
                                 utc(subscription.first_charge_eligible_at)) if d)
    ):
        raise HTTPException(409, "A fatura não pertence ao ciclo SaaS atual e vencido.")
    if not _is_nonpayable_manual_invoice(invoice):
        raise HTTPException(409, "A referência manual não pode ser substituída com segurança.")
    before_data = {
        "invoice_id": invoice.id, "provider": invoice.provider, "reference": reference,
        "status": invoice.status, "period": invoice.period,
        "amount": str(invoice.subscription_amount),
    }
    invoice.previous_payment_ids = [reference]
    invoice.provider = None
    invoice.provider_payment_id = None
    invoice.provider_status = None
    invoice.payment_payload = None
    db.add(SuperAdminAuditLog(
        restaurante_id=restaurant_id, actor=actor, action="SUPERADMIN_PREPARE_MANUAL_ASAAS",
        reason=clean_reason, before_data=before_data,
        after_data={"invoice_id": invoice.id, "status": "open", "external_unpaid_verified": True},
    ))
    db.commit()
    return {"prepared": True, "alreadyPrepared": False, "invoiceId": invoice.id}


def cancel_unpaid_restaurant_invoice(
    db: Session,
    restaurant_id: int,
    invoice_id: str,
    *,
    actor: str,
    reason: str,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Cancela fatura em aberto (não paga), sincronizando DELETE /payments/{id} no Asaas."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    asaas = asaas_service or default_saas_asaas_service
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.id == invoice_id,
        )
        .with_for_update()
        .one_or_none()
    )
    if invoice is None:
        raise HTTPException(404, "Fatura não encontrada.")
    if invoice.status == "paid":
        raise HTTPException(409, "Fatura já liquidada; não pode ser cancelada.")
    if invoice.status == "canceled":
        return {"canceled": True, "alreadyCanceled": True, "invoiceId": invoice.id}

    before_data = _serialize_invoice(invoice)
    provider_deleted = False

    if invoice.provider == "asaas" and invoice.provider_payment_id:
        pid = str(invoice.provider_payment_id).strip()
        try:
            remote = asaas.get_payment(pid)
        except SaasAsaasError as exc:
            if exc.status_code not in {404, 410}:
                raise HTTPException(502, f"Não foi possível consultar a cobrança no Asaas antes de cancelar: {exc}") from exc
            remote = None

        if remote is not None:
            remote_status = str(remote.get("status") or "").upper()
            if remote_status in CONFIRMED_ASAAS_STATUSES:
                raise HTTPException(
                    409,
                    "Cobrança já confirmada/recebida no Asaas; execute conciliação em vez de cancelar.",
                )
            if remote_status != "DELETED" and not bool(remote.get("deleted")):
                try:
                    asaas.cancel_payment(pid)
                except SaasAsaasError as exc:
                    if exc.status_code not in {404, 410}:
                        raise HTTPException(502, f"Erro ao cancelar cobrança no Asaas: {exc}") from exc
            provider_deleted = True

    invoice.status = "canceled"
    if invoice.provider == "asaas":
        invoice.provider_status = "DELETED"
    payload = dict(invoice.payment_payload or {}) if isinstance(invoice.payment_payload, dict) else {}
    payload["canceledAt"] = now.isoformat()
    payload["canceledBy"] = actor
    payload["cancelReason"] = clean_reason
    invoice.payment_payload = payload

    after_data = _serialize_invoice(invoice)
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_CANCEL_INVOICE",
            reason=clean_reason,
            before_data=before_data,
            after_data={**after_data, "providerDeleted": provider_deleted},
        )
    )
    db.commit()
    return {
        "canceled": True,
        "invoiceId": invoice.id,
        "providerDeleted": provider_deleted,
        "invoice": after_data,
    }


def transition_subscription_lifecycle(
    db: Session,
    restaurant_id: int,
    *,
    action: str,
    actor: str,
    reason: str,
    grace_days: int | None = None,
    emit_charge: bool = True,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Executa transições explícitas e auditadas de ciclo de vida (suspender/reativar/inadimplente/cancelar)."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    asaas = asaas_service or default_saas_asaas_service
    clean_action = (action or "").strip().lower()
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")
    if clean_action not in {"suspend", "reactivate", "mark_past_due", "cancel"}:
        raise HTTPException(422, f"Ação de ciclo de vida inválida: {action}")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        raise HTTPException(404, "Assinatura não encontrada para este restaurante.")

    grant = tenant_founders_benefit(db, restaurant_id)
    before_data = _snapshot_subscription(sub, rest, grant)
    mapping=active_cycle_mapping(db,restaurant_id)
    from .acceptance_trial_policy import has_acceptance_anchored_calendar
    strict_acceptance=has_acceptance_anchored_calendar(db,sub)
    if strict_acceptance and not mapping and clean_action in {"reactivate","mark_past_due"}:
        if grace_days is not None and grace_days!=5:
            raise HTTPException(409,"Contratação exige cinco dias corridos após o vencimento.")
    if mapping and clean_action in {"reactivate","mark_past_due"}:
        if grace_days is not None and grace_days!=5:
            raise HTTPException(409,"Calendário realinhado preserva carência de cinco dias e aviso auditado.")
        due=utc(sub.current_period_end)
        if due is None or (clean_action=="mark_past_due" and now<=due):
            raise HTTPException(409,"Não marque como atrasado um ciclo ainda não vencido.")
        if sub.status=="canceled":
            raise HTTPException(409,"Assinatura cancelada exige revisão antes de reativação.")
        rest.saas_status="active"
        sub.status="active" if now<=due else "past_due"
        sub.grace_until=(None if sub.status=="active" else
            mapping["transition_grace_until"] if due==mapping["first_due"] else due+dt.timedelta(days=5))
        sub.grace_days=5
        # These lifecycle actions never authorize a corrective emission.
        emit_charge=False
    elif clean_action == "suspend":
        rest.saas_status = "suspended"
        sub.status = "suspended"
        db.info.setdefault("revoked_websocket_sessions", set()).add((restaurant_id, None))
    elif clean_action == "reactivate":
        rest.saas_status = "active"
        if sub.trial_started_at is None:
            sub.status = "onboarding"
        else:
            trial_end = utc(sub.trial_ends_at)
            period_end = utc(sub.current_period_end)
            if trial_end is not None and now < trial_end and sub.current_period_start == sub.trial_started_at:
                sub.status = "trialing"
            elif period_end is not None and now <= period_end:
                sub.status = "active"
                sub.grace_until = None
            else:
                sub.status = "active" if sub.current_period_end is None else "past_due"
                if sub.status == "past_due":
                    eff_grace = grace_days if grace_days is not None else int(getattr(sub, "grace_days", 5) or 5)
                    sub.grace_until = ((period_end or now) if strict_acceptance else max(now, period_end or now)) + dt.timedelta(days=5 if strict_acceptance else max(0, eff_grace))
    elif clean_action == "mark_past_due":
        trial_end = utc(sub.trial_ends_at)
        eligible_at = utc(getattr(sub, "first_charge_eligible_at", None))
        if sub.trial_started_at is None or (trial_end is not None and now < trial_end) or (eligible_at is not None and now < eligible_at):
            raise HTTPException(
                409,
                "Período gratuito ainda vigente; não é permitido marcar mensalidade como atrasada antes do fim do trial.",
            )
        period_end = utc(sub.current_period_end)
        if str(sub.status or "").lower() == "active" and period_end is not None and now <= period_end:
            paid_cycle_inv = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.status == "paid",
                )
                .order_by(DirectPixFeeInvoice.paid_at.desc(), DirectPixFeeInvoice.created_at.desc())
                .first()
            )
            open_cycle_inv = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.status.in_(["open", "overdue", "pending"]),
                )
                .first()
            )
            if paid_cycle_inv is not None and open_cycle_inv is None:
                raise HTTPException(
                    409,
                    "O ciclo atual já possui pagamento confirmado; não é permitido marcar como atrasada.",
                )

        if strict_acceptance and (period_end is None or now<=period_end):
            raise HTTPException(409,"Mensalidade ainda não vencida.")
        eff_grace = 5 if strict_acceptance else (grace_days if grace_days is not None else int(getattr(sub, "grace_days", 5) or 5))
        if eff_grace < 0 or eff_grace > 60:
            raise HTTPException(422, "grace_days deve estar entre 0 e 60.")
        sub.grace_days = eff_grace
        due_ref = utc(sub.current_period_end) or utc(sub.trial_ends_at) or now
        sub.grace_until = (due_ref if strict_acceptance else max(due_ref, now)) + dt.timedelta(days=eff_grace)
        sub.status = "past_due"
        rest.saas_status = "active"
    elif clean_action == "cancel":
        if sub.provider_subscription_id:
            if sub.provider == "asaas":
                try:
                    asaas.cancel_subscription(str(sub.provider_subscription_id))
                except SaasAsaasError as exc:
                    if exc.status_code not in {404, 410}:
                        raise HTTPException(502, f"Falha ao cancelar recorrência no Asaas: {exc}") from exc
            elif sub.provider == "mercado_pago":
                from .saas_mercadopago import SaasMercadoPagoError, default_saas_mp_service

                try:
                    default_saas_mp_service.cancel_preapproval(str(sub.provider_subscription_id))
                except SaasMercadoPagoError as exc:
                    if exc.status_code not in {404, 410}:
                        raise HTTPException(502, f"Falha ao cancelar recorrência no Mercado Pago: {exc}") from exc
        sub.status = "canceled"
        from .signup_notifications import cancel_pending_subscription_reminders
        cancel_pending_subscription_reminders(db, restaurant_id)

    sub.updated_at = now
    db.flush()

    invoice_result: dict[str, Any] | None = None
    invoice_emission_status: str | None = None
    invoice_emission_reason: str | None = None
    if (
        clean_action == "mark_past_due"
        and emit_charge
        and str(sub.provider or "").lower() == "asaas"
        and not sub.provider_subscription_id
    ):
        email, name, tax_id = _resolve_auto_billing_payer(
            db, restaurant_id=restaurant_id, restaurant=rest, subscription=sub
        )
        if not email:
            invoice_emission_status = "blocked"
            invoice_emission_reason = "Restaurante sem e-mail de cobrador configurado."
        else:
            try:
                billing_type = _cycle_billing_type(str(sub.payment_method_type or "pix"))
                invoice_result = ensure_asaas_invoice_charge(
                    db,
                    restaurant_id=restaurant_id,
                    payer_email=email,
                    payer_name=name,
                    payer_cpf_cnpj=tax_id,
                    billing_type=billing_type,
                    allow_early=False,
                    allow_reissue=False,
                    now=now,
                    asaas_service=asaas,
                )
                invoice_emission_status = "emitted"
            except (ValueError, HTTPException, SaasAsaasError) as exc:
                invoice_emission_status = "blocked"
                invoice_emission_reason = getattr(exc, "detail", None) or str(exc)

    after_data = _snapshot_subscription(sub, rest, grant)
    if invoice_result is not None:
        after_data["invoice"] = {
            "invoiceId": invoice_result.get("invoiceId"),
            "status": invoice_result.get("status"),
            "providerPaymentId": invoice_result.get("providerPaymentId"),
        }
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action=f"SUPERADMIN_SUBSCRIPTION_{clean_action.upper()}",
            reason=clean_reason,
            before_data=before_data,
            after_data=after_data,
        )
    )
    db.commit()
    return {
        "action": clean_action,
        "invoiceEmissionStatus": invoice_emission_status,
        "invoiceEmissionReason": invoice_emission_reason,
        "invoice": invoice_result,
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }


def confirm_external_manual_payment(
    db: Session,
    restaurant_id: int,
    *,
    amount: Decimal | None = None,
    payment_reference: str = "",
    paid_date: str | None = None,
    actor: str,
    reason: str,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Registra recebimento externo/manual auditado, quita o ciclo e avança preservando o dia âncora."""
    from ..super_admin_finance_models import SaaSCompanyReceipt

    if active_cycle_mapping(db, restaurant_id):
        raise HTTPException(409, "Calendário realinhado aguarda autorização operacional de conciliação manual.")
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")
    paid_utc = _parse_fortaleza_start(paid_date) if paid_date else now

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")
    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        raise HTTPException(404, "Assinatura não configurada para este restaurante.")

    if amount is not None:
        paid_amount = Decimal(str(amount)).quantize(Decimal("0.01"))
    else:
        try:
            paid_amount = resolve_tenant_subscription_price(db, restaurant_id, subscription=sub).amount
        except (FounderPriceConflictError, ValueError, RuntimeError):
            grant = tenant_founders_benefit(db, restaurant_id)
            cycle = _canonical_cycle(sub.billing_cycle)
            paid_amount = _compute_expected_price(
                plan_code=normalize_subscription_plan(rest.plano),
                cycle=cycle,
                is_founder=bool(grant and grant.active),
                terms=tenant_commercial_terms(db, restaurant_id),
            )
    if paid_amount <= Decimal("0.00"):
        raise HTTPException(422, "O valor confirmado deve ser positivo.")

    due_at = utc(sub.current_period_end) or utc(sub.trial_ends_at) or paid_utc
    before_snapshot = _snapshot_subscription(sub, rest, tenant_founders_benefit(db, restaurant_id))

    invoice = ensure_subscription_invoice(
        db,
        restaurant_id=restaurant_id,
        due_at=due_at,
        amount=paid_amount,
    )
    invoice_payload = dict(invoice.payment_payload or {}) if isinstance(invoice.payment_payload, dict) else {}
    invoice_payload["externalPaymentConfirmedAt"] = paid_utc.isoformat()
    invoice_payload["externalPaymentConfirmedBy"] = actor
    if payment_reference.strip():
        invoice_payload["externalPaymentReference"] = payment_reference.strip()
    invoice.payment_payload = invoice_payload
    if not invoice.provider:
        invoice.provider = "manual_pix"
    invoice.provider_status = "RECEIVED"
    invoice.status = "paid"
    invoice.paid_at = paid_utc
    invoice.confirmed_at = paid_utc
    invoice.gross_amount = paid_amount
    invoice.provider_fee_amount = Decimal("0.00")
    invoice.net_amount = paid_amount

    if sub.trial_started_at is None:
        sub.trial_started_at = paid_utc
    advance_paid_period_preserving_anchor(sub, due_at=due_at, paid_at=paid_utc)
    rest.billing_mode = "subscription"
    if str(rest.saas_status or "").lower() != "suspended":
        rest.saas_status = "active"

    receipt_ref = f"manual_ext:{invoice.id}"
    existing_receipt = (
        db.query(SaaSCompanyReceipt)
        .filter(
            SaaSCompanyReceipt.provider == "pix",
            SaaSCompanyReceipt.external_reference == receipt_ref,
        )
        .one_or_none()
    )
    if existing_receipt is None:
        db.add(
            SaaSCompanyReceipt(
                restaurante_id=restaurant_id,
                source_type="manual_adjustment",
                provider="pix",
                external_reference=receipt_ref,
                plan_code=normalize_subscription_plan(rest.plano),
                payment_method="pix",
                status="paid",
                competence_period=paid_utc.astimezone(FORTALEZA_TZ).strftime("%Y-%m"),
                gross_amount=paid_amount,
                fee_amount=Decimal("0.00"),
                net_amount=paid_amount,
                received_at=paid_utc,
                due_at=due_at,
            )
        )

    db.flush()
    after_snapshot = _snapshot_subscription(sub, rest, tenant_founders_benefit(db, restaurant_id))
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_EXTERNAL_PAYMENT_CONFIRMED",
            reason=clean_reason,
            before_data=before_snapshot,
            after_data={
                **after_snapshot,
                "invoiceId": invoice.id,
                "confirmedAmount": f"{paid_amount:.2f}",
                "paymentReference": payment_reference.strip() or None,
            },
        )
    )
    db.commit()
    return {
        "confirmed": True,
        "invoice": _serialize_invoice(invoice),
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }


def update_subscription_payer(
    db: Session,
    restaurant_id: int,
    *,
    payer_name: str,
    payer_email: str,
    payer_cpf_cnpj: str | None = None,
    actor: str,
    reason: str,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Atualiza dados do pagador SaaS (nome, e-mail e CPF/CNPJ criptografado) para cobrança Asaas."""
    from ..crypt import encrypt_field

    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    clean_name = (payer_name or "").strip()
    if len(clean_name) < 2:
        raise HTTPException(422, "Informe o nome do pagador.")

    clean_email = (payer_email or "").strip().lower()
    if "@" not in clean_email or "." not in clean_email.split("@", 1)[-1]:
        raise HTTPException(422, "Informe um e-mail de cobrança válido.")

    tax_digits = "".join(ch for ch in str(payer_cpf_cnpj or "") if ch.isdigit())
    if payer_cpf_cnpj is not None and payer_cpf_cnpj.strip() != "" and len(tax_digits) not in {11, 14}:
        raise HTTPException(422, "CPF deve ter 11 dígitos ou CNPJ deve ter 14 dígitos.")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        sub = SaaSSubscription(
            restaurante_id=restaurant_id,
            provider="asaas",
            billing_cycle="monthly",
            payment_method_type="pix",
            status="onboarding",
        )
        db.add(sub)
        db.flush()

    before_masked = None
    if sub.payer_tax_id_encrypted:
        before_masked = "configured"

    sub.payer_name = clean_name[:160]
    sub.payer_email = clean_email[:254]
    if tax_digits:
        sub.payer_tax_id_encrypted = encrypt_field(tax_digits)

    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_UPDATE_PAYER",
            reason=clean_reason,
            before_data={"hasTaxId": bool(before_masked)},
            after_data={
                "hasName": True,
                "hasEmail": True,
                "hasTaxId": bool(sub.payer_tax_id_encrypted),
                "taxIdLast4": tax_digits[-4:] if tax_digits else None,
            },
        )
    )
    db.commit()
    return {
        "updated": True,
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }


def sync_subscription_with_asaas(
    db: Session,
    restaurant_id: int,
    *,
    create_recurring_subscription: bool = False,
    replace_existing_subscription: bool = False,
    actor: str,
    reason: str,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Garante o cliente no Asaas e, quando solicitado, cria/atualiza a assinatura recorrente (/subscriptions)."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    asaas = asaas_service or default_saas_asaas_service
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        raise HTTPException(404, "Configure e salve a assinatura antes de sincronizar com o Asaas.")
    if str(sub.provider or "").lower() != "asaas":
        raise HTTPException(409, "Sincronização Asaas exige provedor configurado como Asaas.")
    if active_cycle_mapping(db,restaurant_id) and (create_recurring_subscription or replace_existing_subscription):
        raise HTTPException(409,"Calendário realinhado não admite recorrência nativa concorrente.")

    payer_email, payer_name, tax_id = _resolve_auto_billing_payer(
        db, restaurant_id=restaurant_id, restaurant=rest, subscription=sub
    )
    if not payer_email:
        raise HTTPException(409, "Informe um e-mail de cobrança para sincronizar o cliente no Asaas.")
    if not tax_id:
        raise HTTPException(409, "Informe CPF ou CNPJ do pagador para sincronizar o cliente no Asaas.")

    try:
        customer = asaas.ensure_customer(
            tenant_id=restaurant_id,
            name=payer_name,
            email=payer_email,
            cpf_cnpj=tax_id,
        )
    except SaasAsaasError as exc:
        raise HTTPException(502, f"Falha ao sincronizar cliente no Asaas: {exc}") from exc

    customer_id = str(getattr(customer, "customer_id", "") or "").strip()
    if not customer_id:
        raise HTTPException(502, "Asaas não retornou o identificador do cliente.")
    sub.provider_customer_id = customer_id

    asaas_subscription_id = sub.provider_subscription_id
    if create_recurring_subscription:
        if str(sub.status or "").lower() in {"onboarding", "canceled", "suspended"} or sub.trial_started_at is None:
            raise HTTPException(
                409,
                f"Assinatura no status '{sub.status}' ou sem trial iniciado não permite ativar recorrência no Asaas. "
                "Conclua a implantação/liberação e defina como trialing ou active antes.",
            )
        _check_no_active_mp_conflict(db, subscription=sub, invoice=None)

        method = str(sub.payment_method_type or "pix").strip().lower()
        if method != "pix":
            raise HTTPException(
                409,
                f"Modalidade '{method}' ainda não está homologada para recorrência direta no Asaas. "
                "Somente 'pix' está liberado nesta etapa.",
            )
        try:
            billing_type = _cycle_billing_type(method)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

        try:
            resolved_price = resolve_tenant_subscription_price(
                db,
                restaurant_id,
                billing_cycle=_canonical_cycle(sub.billing_cycle),
                subscription=sub,
            )
            expected_amount = resolved_price.amount
        except (ValueError, FounderPriceConflictError) as exc:
            raise HTTPException(
                409,
                f"Não é possível ativar recorrência no Asaas sem condição comercial válida/aceite: {exc}",
            ) from exc
        if expected_amount <= Decimal("0"):
            raise HTTPException(409, "Valor da assinatura inválido para recorrência no Asaas.")

        due_dt = utc(sub.current_period_end) or utc(sub.trial_ends_at) or (now + dt.timedelta(days=1))
        trial_end = utc(sub.trial_ends_at)
        first_eligible = utc(getattr(sub, "first_charge_eligible_at", None))
        effective_due_dt = max(
            d for d in (due_dt, trial_end, first_eligible) if d is not None
        )
        next_due_date = effective_due_dt.astimezone(FORTALEZA_TZ).date()
        today_fortaleza = now.astimezone(FORTALEZA_TZ).date()
        if next_due_date < today_fortaleza:
            next_due_date = today_fortaleza

        if sub.provider_subscription_id and replace_existing_subscription:
            old_subscription_id = str(sub.provider_subscription_id)
            try:
                asaas.cancel_subscription(old_subscription_id)
            except SaasAsaasError as exc:
                raise HTTPException(502, f"Falha ao cancelar assinatura anterior no Asaas: {exc}") from exc
            sub.provider_subscription_id = None
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor=actor,
                    action="SUPERADMIN_SUBSCRIPTION_ASAAS_CANCELLED_ON_REPLACE",
                    reason=clean_reason,
                    before_data={"providerSubscriptionId": old_subscription_id},
                    after_data={"providerSubscriptionId": None},
                )
            )
            db.commit()
            asaas_subscription_id = None

        if not sub.provider_subscription_id:
            try:
                created_sub = asaas.create_subscription(
                    customer_id=customer_id,
                    value=expected_amount,
                    next_due_date=next_due_date,
                    cycle=_canonical_cycle(sub.billing_cycle),
                    description=f"KÔMA {normalize_subscription_plan(rest.plano).upper()} — {rest.nome}",
                    external_reference=f"koma-sub-{restaurant_id}",
                    billing_type=billing_type,
                )
            except SaasAsaasError as exc:
                raise HTTPException(502, f"Falha ao criar assinatura recorrente no Asaas: {exc}") from exc
            asaas_subscription_id = str(created_sub.get("id") or "").strip() or None
            sub.provider_subscription_id = asaas_subscription_id

    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_SYNC_ASAAS",
            reason=clean_reason,
            before_data={},
            after_data={
                "providerCustomerId": customer_id,
                "providerSubscriptionId": asaas_subscription_id,
                "createRecurringSubscription": create_recurring_subscription,
            },
        )
    )
    db.commit()
    return {
        "synced": True,
        "providerCustomerId": customer_id,
        "providerSubscriptionId": asaas_subscription_id,
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }


def pull_subscription_from_asaas(
    db: Session,
    restaurant_id: int,
    *,
    provider_customer_id: str | None = None,
    provider_subscription_id: str | None = None,
    actor: str,
    reason: str,
    now: dt.datetime | None = None,
    asaas_service: SaasAsaasService | None = None,
) -> dict[str, Any]:
    """Sincroniza estado autoritativo do Asaas -> SuperAdmin sem criar barreiras operacionais."""
    now = utc(now) or dt.datetime.now(dt.timezone.utc)
    asaas = asaas_service or default_saas_asaas_service
    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(422, "Informe um motivo auditável com pelo menos 5 caracteres.")

    rest = (
        db.query(Restaurante)
        .filter(Restaurante.id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if rest is None:
        raise HTTPException(404, f"Restaurante {restaurant_id} não encontrado.")

    sub = (
        db.query(SaaSSubscription)
        .filter(SaaSSubscription.restaurante_id == restaurant_id)
        .with_for_update()
        .one_or_none()
    )
    if sub is None:
        raise HTTPException(404, "Configure e salve a assinatura antes de puxar dados do Asaas.")
    if active_cycle_mapping(db,restaurant_id):
        raise HTTPException(409,"Calendário realinhado requer conciliação por fatura, não substituição da assinatura.")
    _check_no_active_mp_conflict(db, subscription=sub, invoice=None)

    target_sub_id = (provider_subscription_id or sub.provider_subscription_id or "").strip() or None
    target_cust_id = (provider_customer_id or sub.provider_customer_id or "").strip() or None

    asaas_sub: dict[str, Any] | None = None
    try:
        if target_sub_id:
            asaas_sub = asaas.get_subscription(target_sub_id)
        else:
            found_by_ref = asaas.find_subscriptions(external_reference=f"koma-sub-{restaurant_id}", limit=5)
            if found_by_ref:
                asaas_sub = found_by_ref[0]
            else:
                if not target_cust_id:
                    cust = asaas.find_customer_by_external_reference(f"KOMA-TENANT-{int(restaurant_id)}")
                    if cust and cust.get("id"):
                        target_cust_id = str(cust["id"]).strip()
                if target_cust_id:
                    found_by_cust = asaas.find_subscriptions(customer_id=target_cust_id, limit=10)
                    active_match = [s for s in found_by_cust if str(s.get("status") or "").upper() == "ACTIVE"]
                    asaas_sub = active_match[0] if active_match else (found_by_cust[0] if found_by_cust else None)
    except SaasAsaasError as exc:
        raise HTTPException(502, f"Falha ao consultar assinatura no Asaas: {exc}") from exc

    before_snapshot = {
        "provider": sub.provider,
        "providerCustomerId": sub.provider_customer_id,
        "providerSubscriptionId": sub.provider_subscription_id,
        "billingCycle": sub.billing_cycle,
    }

    if asaas_sub is not None:
        asaas_sub_id = str(asaas_sub.get("id") or "").strip() or None
        asaas_cust_id = str(asaas_sub.get("customer") or "").strip() or None
        asaas_ext_ref = str(asaas_sub.get("externalReference") or "").strip()
        sub_status = str(asaas_sub.get("status") or "").upper()
        is_inactive = sub_status in {"INACTIVE", "EXPIRED"} or bool(asaas_sub.get("deleted"))

        # 1. Correspondência inequívoca entre assinatura Asaas e restaurante
        parsed_ref_rid = parse_asaas_subscription_reference(asaas_ext_ref) if asaas_ext_ref else None
        if asaas_ext_ref and parsed_ref_rid is None:
            raise HTTPException(
                409,
                f"Referência externa '{asaas_ext_ref}' da assinatura Asaas não corresponde ao padrão KÔMA deste restaurante.",
            )
        if parsed_ref_rid is not None and parsed_ref_rid != int(restaurant_id):
            raise HTTPException(
                409,
                f"Assinatura Asaas pertence a outro restaurante (#{parsed_ref_rid}).",
            )

        # 2. Identidade do pagador / cliente
        canonical_cust = None
        if not asaas_ext_ref or (sub.provider_customer_id and asaas_cust_id and sub.provider_customer_id != asaas_cust_id):
            if sub.provider_customer_id and asaas_cust_id and sub.provider_customer_id != asaas_cust_id:
                raise HTTPException(
                    409,
                    "Cliente Asaas da assinatura diverge do cliente já vinculado a este restaurante.",
                )
            try:
                canonical_cust = asaas.find_customer_by_external_reference(f"KOMA-TENANT-{int(restaurant_id)}")
            except SaasAsaasError:
                canonical_cust = None
            if not asaas_ext_ref:
                expected_cid = str((canonical_cust or {}).get("id") or sub.provider_customer_id or "").strip()
                if not expected_cid or not asaas_cust_id or expected_cid != asaas_cust_id:
                    raise HTTPException(
                        409,
                        "Assinatura Asaas sem externalReference KÔMA e sem correspondência inequívoca com o cliente do restaurante.",
                    )

        # 3. Impedir sobrescrita silenciosa de outra recorrência válida já vinculada
        if (
            sub.provider_subscription_id
            and asaas_sub_id
            and sub.provider_subscription_id != asaas_sub_id
            and not is_inactive
        ):
            raise HTTPException(
                409,
                f"Este restaurante já possui outra assinatura Asaas vinculada ({sub.provider_subscription_id}). "
                "Use 'Recriar assinatura no Asaas' ou cancele a anterior antes de vincular outra.",
            )

        # 4. Validar valor, periodicidade e condições do contrato aceito
        raw_cycle = str(asaas_sub.get("cycle") or "").upper()
        mapped_cycle = "annual" if raw_cycle == "YEARLY" else ("monthly" if raw_cycle == "MONTHLY" else _canonical_cycle(sub.billing_cycle))
        if not is_inactive:
            try:
                resolved_price = resolve_tenant_subscription_price(
                    db,
                    restaurant_id,
                    billing_cycle=mapped_cycle,
                    subscription=sub,
                )
            except (ValueError, FounderPriceConflictError) as exc:
                raise HTTPException(
                    409,
                    f"Não é possível vincular assinatura Asaas sem contrato/benefício válido: {exc}",
                ) from exc
            asaas_value_raw = asaas_sub.get("value")
            if asaas_value_raw is not None:
                asaas_value = Decimal(str(asaas_value_raw)).quantize(Decimal("0.01"))
                if asaas_value != resolved_price.amount:
                    raise HTTPException(
                        409,
                        f"Valor da assinatura no Asaas (R$ {asaas_value}) diverge do contrato/benefício vigente (R$ {resolved_price.amount}).",
                    )

        sub.provider = "asaas"
        sub.provider_customer_id = asaas_cust_id or target_cust_id or sub.provider_customer_id
        if is_inactive:
            if sub.provider_subscription_id == asaas_sub_id:
                sub.provider_subscription_id = None
        else:
            sub.provider_subscription_id = asaas_sub_id
            if raw_cycle in {"YEARLY", "MONTHLY"}:
                sub.billing_cycle = mapped_cycle
    elif target_cust_id:
        if sub.provider_customer_id and sub.provider_customer_id != target_cust_id:
            raise HTTPException(
                409,
                "Cliente Asaas informado diverge do cliente já vinculado a este restaurante.",
            )
        try:
            cust_obj = asaas.get_customer(target_cust_id)
        except SaasAsaasError as exc:
            raise HTTPException(502, f"Falha ao validar cliente no Asaas: {exc}") from exc
        cust_ext_ref = str((cust_obj or {}).get("externalReference") or "").strip()
        expected_cust_ref = f"KOMA-TENANT-{int(restaurant_id)}"
        if cust_ext_ref and cust_ext_ref != expected_cust_ref:
            raise HTTPException(
                409,
                f"Cliente Asaas informado pertence a outra referência ({cust_ext_ref}).",
            )
        sub.provider = "asaas"
        sub.provider_customer_id = target_cust_id
    else:
        raise HTTPException(
            404,
            "Nenhum cliente ou assinatura correspondente encontrado no Asaas para este restaurante.",
        )

    sub.updated_at = now
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurant_id,
            actor=actor,
            action="SUPERADMIN_SUBSCRIPTION_PULL_ASAAS",
            reason=clean_reason,
            before_data=before_snapshot,
            after_data={
                "provider": sub.provider,
                "providerCustomerId": sub.provider_customer_id,
                "providerSubscriptionId": sub.provider_subscription_id,
                "billingCycle": sub.billing_cycle,
                "asaasStatus": asaas_sub.get("status") if asaas_sub else None,
            },
        )
    )
    db.commit()
    return {
        "pulled": True,
        "foundSubscription": asaas_sub is not None,
        "providerCustomerId": sub.provider_customer_id,
        "providerSubscriptionId": sub.provider_subscription_id,
        "asaasStatus": asaas_sub.get("status") if asaas_sub else None,
        "detail": get_restaurant_subscription_detail(db, restaurant_id, now=now),
    }
