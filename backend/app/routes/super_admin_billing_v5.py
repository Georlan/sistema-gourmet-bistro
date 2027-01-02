"""Endpoints Super Admin V5 para acompanhamento Asaas, inadimplência, webhooks e conciliação."""
from __future__ import annotations
from ..services.super_admin_rbac import require_super_admin_permission

import datetime as dt
from dataclasses import replace
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import SessionLocal, tenant_session_scope
from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription
from ..services.billing_service import (
    FounderPriceConflictError,
    resolve_tenant_subscription_price,
    tenant_founders_benefit,
)
from ..services.direct_pix_billing import billing_summary, utc
from ..services.saas_asaas import default_saas_asaas_service
from ..services.saas_asaas_billing import (
    notify_saas_billing_realtime,
    reconcile_asaas_invoice_status,
    reconcile_asaas_payment_event,
    reconcile_asaas_subscription_event,
)
from ..services.saas_billing_provider import resolve_active_saas_provider
from ..services.saas_pricing_catalog import calculate_final_price, resolve_fee_rule
from ..services.saas_subscription_admin import (
    cancel_unpaid_restaurant_invoice,
    prepare_manual_invoice_for_asaas,
    confirm_external_manual_payment,
    emit_restaurant_eligible_invoice,
    get_restaurant_subscription_detail,
    preview_or_apply_subscription_config,
    pull_subscription_from_asaas,
    sync_subscription_with_asaas,
    transition_subscription_lifecycle,
    update_subscription_payer,
)
from ..services.saas_tariff_revisions import build_tariff_revision, tariff_today
from ..subscription import FOUNDERS_MONTHLY_PRICE, subscription_annual_total, subscription_monthly_price
from ..super_admin_finance_models import SaaSBillingWebhookEvent, SaaSTariffApproval, SaaSTariffRevision
from .super_admin import _discover_restaurant_ids, get_current_admin

router = APIRouter(prefix="/billing", tags=["SuperAdmin Billing V5"])


@router.get("/pricing-simulation")
def super_admin_billing_pricing_simulation(
    plan: Literal["pocket", "pro", "premium", "founders"],
    cycle: Literal["monthly", "annual"],
    method: Literal["pix", "boleto", "credit_card"],
    installments: int = Query(default=1, ge=1, le=12),
    discount: Decimal = Query(default=Decimal("0"), ge=0, le=100),
    absorption: Decimal = Query(default=Decimal("100"), ge=0, le=100),
    fee_period: Literal["promotional", "standard"] = "standard",
    admin: dict = Depends(require_super_admin_permission("billing:read")),
):
    """Simulação isolada. O contrato e o checkout não consomem esta oferta."""
    if plan == "founders":
        if cycle != "monthly" or discount:
            raise HTTPException(422, "Simule Founders na condição mensal histórica.")
        base = FOUNDERS_MONTHLY_PRICE
    else:
        base = subscription_annual_total(plan) if cycle == "annual" else subscription_monthly_price(plan)

    if installments > 1 and (method != "credit_card" or cycle != "annual"):
        raise HTTPException(422, "Parcelas são simuladas apenas em cartão anual.")
    try:
        rule = resolve_fee_rule(
            method=method, cycle=cycle, installments=installments, standard_reference=True,
        )
        effective_rule = (
            resolve_fee_rule(method=method, cycle=cycle, installments=installments)
            if fee_period == "promotional" else rule
        )
        discounted_base = Decimal(str(base)) * (1 - discount / 100)
        if plan == "founders" or method == "pix":
            absorption = Decimal("100")
        share = absorption / 100
        price = calculate_final_price(
            net_desired=discounted_base,
            rule=replace(
                rule,
                absorption_policy="partial",
                partial_absorption_share=share,
            ),
            installments=installments,
            force_absorb=share == 1,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    # Hold the customer total fixed when modeling a lower provider cost.
    effective = calculate_final_price(
        net_desired=price["final_total"], rule=effective_rule,
        installments=installments, force_absorb=True,
    )
    effective_fee = effective["estimated_fee"]
    effective_net = effective["estimated_net"]

    def money(value):
        return f"{value:.2f}" if value is not None else None

    return {
        "total": money(price["final_total"]),
        "installments": [money(value) for value in price["installment_amounts"]],
        "gatewayFeeEstimate": money(price["estimated_fee"]),
        "netAfterGatewayEstimate": money(price["estimated_net"]),
        "feeAbsorbedEstimate": money(
            max(Decimal(0), effective_fee - price["surcharge"]) if effective_fee is not None else None
        ),
        "effectiveGatewayFeeEstimate": money(effective_fee),
        "effectiveNetAfterGatewayEstimate": money(effective_net),
        "hasEffectivePromotion": effective_rule.is_promotional,
        "differenceVsPix": money(price["surcharge"]),
        "settlementDays": rule.settlement_days,
        "isPromotional": rule.is_promotional,
        "feeSource": rule.source,
        "feeVerification": rule.verification,
        "feeEffectiveUntil": effective_rule.effective_until.isoformat() if effective_rule.effective_until else None,
    }


class TariffDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason")
    @classmethod
    def clean_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 3:
            raise ValueError("Informe o motivo administrativo.")
        return value


class TariffDraft(TariffDecision):
    version: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
    effective_from: dt.date


def _tariff_record(revision, approval, *, include_snapshots: bool = False) -> dict:
    row = {
        "version": revision.version,
        "catalogVersion": revision.catalog_version,
        "effectiveFrom": revision.effective_from,
        "createdAt": utc(revision.created_at),
        "actor": revision.actor,
        "reason": revision.reason,
        "approval": {
            "approvedAt": utc(approval.approved_at),
            "actor": approval.actor,
            "reason": approval.reason,
        } if approval else None,
        "publication": "disabled",
    }
    if include_snapshots:
        row.update(tariffSnapshot=revision.tariff_snapshot, offerSnapshot=revision.offer_snapshot)
    return row


@router.get("/tariff-revisions")
def super_admin_list_tariff_revisions(
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    effective_on: dt.date | None = Query(default=None),
    admin: dict = Depends(require_super_admin_permission("billing:read")),
):
    del admin
    with SessionLocal() as db:
        rows = (
            db.query(SaaSTariffRevision, SaaSTariffApproval)
            .outerjoin(SaaSTariffApproval, SaaSTariffApproval.version == SaaSTariffRevision.version)
            .order_by(SaaSTariffRevision.created_at.desc(), SaaSTariffRevision.version.desc())
            .offset(offset)
            .limit(limit).all()
        )
        reference = (
            db.query(SaaSTariffApproval)
            .filter(SaaSTariffApproval.effective_from <= (effective_on or tariff_today()))
            .order_by(SaaSTariffApproval.effective_from.desc())
            .first()
        )
        return {
            "revisions": [_tariff_record(revision, approval) for revision, approval in rows],
            "referenceVersion": reference.version if reference else None,
        }


@router.get("/tariff-revisions/{version}")
def super_admin_get_tariff_revision(version: str, admin: dict = Depends(require_super_admin_permission("billing:read"))):
    del admin
    with SessionLocal() as db:
        revision = db.get(SaaSTariffRevision, version)
        if revision is None:
            raise HTTPException(404, "Revisão tarifária inexistente.")
        return _tariff_record(revision, db.get(SaaSTariffApproval, version), include_snapshots=True)


@router.post("/tariff-revisions", status_code=201)
def super_admin_create_tariff_revision(body: TariffDraft, admin: dict = Depends(require_super_admin_permission("billing:manage"))):
    if body.effective_from < tariff_today():
        raise HTTPException(422, "A vigência não pode ser retroativa.")
    with SessionLocal() as db:
        revision = build_tariff_revision(
            version=body.version, effective_from=body.effective_from, actor=admin["user"], reason=body.reason,
        )
        db.add(revision)
        try:
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "A versão já existe e não pode ser sobrescrita.") from exc
        return _tariff_record(revision, None, include_snapshots=True)


@router.post("/tariff-revisions/{version}/approve", status_code=201)
def super_admin_approve_tariff_revision(
    version: str, body: TariffDecision, admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    with SessionLocal() as db:
        revision = db.get(SaaSTariffRevision, version)
        if revision is None:
            raise HTTPException(404, "Revisão tarifária inexistente.")
        if revision.effective_from < tariff_today():
            raise HTTPException(409, "A vigência ficou no passado; registre nova revisão.")
        approval = SaaSTariffApproval(
            version=version, effective_from=revision.effective_from, actor=admin["user"], reason=body.reason,
        )
        db.add(approval)
        try:
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "Já existe aprovação para esta revisão ou data de vigência.") from exc
        return _tariff_record(revision, approval, include_snapshots=True)


@router.get("/overview")
def super_admin_billing_overview(admin: dict = Depends(require_super_admin_permission("billing:read"))):
    del admin
    from ..services.saas_cycle_competence import invoice_commercial_reference
    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        tenants: list[dict[str, Any]] = []
        counts = {"total": 0, "asaas": 0, "mercado_pago": 0, "overdue": 0, "restricted": 0, "founders": 0}

        for tenant_id in _discover_restaurant_ids(db):
            with tenant_session_scope(db, tenant_id):
                rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
                if rest is None:
                    continue
                sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
                grant = tenant_founders_benefit(db, tenant_id)
                summary = billing_summary(db, tenant_id, now=now)
                latest_invoice = (
                    db.query(DirectPixFeeInvoice)
                    .filter(DirectPixFeeInvoice.restaurante_id == tenant_id)
                    .order_by(DirectPixFeeInvoice.created_at.desc(), DirectPixFeeInvoice.period.desc())
                    .first()
                )

                resolved_amount = None
                plan_label = rest.plano
                price_conflict = None
                try:
                    resolved = resolve_tenant_subscription_price(db, tenant_id, subscription=sub)
                    resolved_amount = str(resolved.amount)
                    plan_label = resolved.plan_label
                except FounderPriceConflictError as exc:
                    price_conflict = str(exc)
                    plan_label = "KÔMA Founders (conflito)"
                except Exception:
                    resolved_amount = None

                counts["total"] += 1
                provider_name = str(sub.provider if sub else "unconfigured")
                if provider_name == "asaas":
                    counts["asaas"] += 1
                elif provider_name == "mercado_pago":
                    counts["mercado_pago"] += 1
                if summary.get("status") == "overdue":
                    counts["overdue"] += 1
                if summary.get("status") == "restricted":
                    counts["restricted"] += 1
                if grant is not None and grant.active:
                    counts["founders"] += 1

                tenants.append(
                    {
                        "restaurantId": str(tenant_id),
                        "restaurantName": rest.nome,
                        "plan": rest.plano,
                        "planLabel": plan_label,
                        "isFounder": bool(grant and grant.active),
                        "expectedAmount": resolved_amount,
                        "priceConflict": price_conflict,
                        "billingMode": rest.billing_mode,
                        "provider": sub.provider if sub else None,
                        "paymentMethodType": sub.payment_method_type if sub else None,
                        "billingCycle": sub.billing_cycle if sub else None,
                        "subscriptionStatus": sub.status if sub else "unconfigured",
                        "noticeStatus": summary.get("status"),
                        "newSalesAllowed": bool(summary.get("new_sales_allowed", True)),
                        "dueAt": summary.get("due_at"),
                        "graceUntil": summary.get("grace_until"),
                        "paidUntil": utc(sub.current_period_end).isoformat() if sub and sub.current_period_end else None,
                        "delinquencyBlockEnabled": bool(getattr(sub, "delinquency_block_enabled", True)) if sub is not None else True,
                        "delinquencyBlockAfterAt": (
                            utc(sub.delinquency_block_after_at).isoformat()
                            if sub is not None and getattr(sub, "delinquency_block_after_at", None) is not None
                            else None
                        ),
                        "delinquencyBlockSuppressed": bool(summary.get("delinquency_block_suppressed", False)),
                        "latestInvoice": (
                            {
                                "id": latest_invoice.id,
                                "period": latest_invoice.period,
                                **invoice_commercial_reference(db, tenant_id, latest_invoice),
                                "status": latest_invoice.status,
                                "provider": latest_invoice.provider,
                                "providerStatus": latest_invoice.provider_status,
                                "providerPaymentId": latest_invoice.provider_payment_id,
                                "hostedInvoiceUrl": latest_invoice.hosted_invoice_url,
                                "grossAmount": str(
                                    latest_invoice.gross_amount
                                    if latest_invoice.gross_amount is not None
                                    else (latest_invoice.fees + latest_invoice.subscription_amount)
                                ),
                                "providerFeeAmount": str(latest_invoice.provider_fee_amount)
                                if latest_invoice.provider_fee_amount is not None
                                else None,
                                "netAmount": str(latest_invoice.net_amount)
                                if latest_invoice.net_amount is not None
                                else None,
                                "dueAt": latest_invoice.due_at.isoformat() if latest_invoice.due_at else None,
                                "paidAt": latest_invoice.paid_at.isoformat() if latest_invoice.paid_at else None,
                            }
                            if latest_invoice is not None
                            else None
                        ),
                    }
                )

        recent_failures = (
            db.query(SaaSBillingWebhookEvent)
            .filter(SaaSBillingWebhookEvent.processing_status.in_(["failed", "disputed"]))
            .count()
        )
        return {
            "activeProvider": resolve_active_saas_provider(),
            "asaas": default_saas_asaas_service.status_summary(),
            "counts": {**counts, "integrationAlerts": recent_failures},
            "tenants": tenants,
        }


@router.get("/webhooks")
def list_billing_webhooks(
    limit: int = Query(default=50, ge=1, le=200),
    status_filter: str | None = Query(default=None),
    admin: dict = Depends(require_super_admin_permission("billing:read")),
):
    del admin
    with SessionLocal() as db:
        query = db.query(SaaSBillingWebhookEvent)
        if status_filter:
            query = query.filter(SaaSBillingWebhookEvent.processing_status == status_filter.strip().lower())
        rows = query.order_by(SaaSBillingWebhookEvent.received_at.desc()).limit(limit).all()
        return {
            "events": [
                {
                    "id": row.id,
                    "provider": row.provider,
                    "providerEventId": row.provider_event_id,
                    "eventType": row.event_type,
                    "providerPaymentId": row.provider_payment_id,
                    "externalReference": row.external_reference,
                    "restauranteId": row.restaurante_id,
                    "invoiceId": row.invoice_id,
                    "processingStatus": row.processing_status,
                    "processingReason": row.processing_reason,
                    "payloadSummary": row.payload_summary,
                    "receivedAt": row.received_at.isoformat() if row.received_at else None,
                    "processedAt": row.processed_at.isoformat() if row.processed_at else None,
                }
                for row in rows
            ]
        }


@router.post("/invoices/{restaurant_id}/{invoice_id}/reconcile")
def super_admin_reconcile_invoice(
    restaurant_id: int,
    invoice_id: str,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            invoice = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.id == invoice_id,
                )
                .one_or_none()
            )
            if invoice is None:
                raise HTTPException(404, "Fatura não encontrada.")
            if invoice.provider != "asaas":
                raise HTTPException(409, "Reconciliação Asaas disponível apenas para faturas Asaas.")
            result = reconcile_asaas_invoice_status(
                db,
                restaurant_id=restaurant_id,
                invoice_id=invoice_id,
                refresh_settled=True,
            )
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor=actor,
                    action="SUPERADMIN_BILLING_RECONCILE",
                    reason="Conciliação administrativa idempotente no Asaas",
                    before_data={"invoice_id": invoice_id},
                    after_data=result,
                )
            )
            notify_saas_billing_realtime(
                restaurant_id,
                event_type="admin_reconcile",
                invoice_id=invoice_id,
                status=str(result.get("status")) if isinstance(result, dict) and result.get("status") else None,
                db=db,
            )
            db.commit()
            return result


@router.post("/webhooks/{event_id}/reprocess")
def super_admin_reprocess_webhook(
    event_id: str,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    del admin
    with SessionLocal() as db:
        row = db.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.id == event_id).one_or_none()
        if row is None:
            raise HTTPException(404, "Evento de webhook não encontrado.")
        if row.provider != "asaas":
            raise HTTPException(409, "Reprocessamento disponível apenas para eventos Asaas.")
        if row.processing_status not in {"failed", "received"}:
            raise HTTPException(409, "Somente eventos com falha técnica ou presos em recebimento admitem reprocessamento.")

        if str(row.event_type or "").upper().startswith("SUBSCRIPTION_"):
            summary = row.payload_summary if isinstance(row.payload_summary, dict) else {}
            sub_id = str(summary.get("subscriptionId") or "").strip()
            if not sub_id:
                raise HTTPException(409, "Evento de assinatura sem identificador de assinatura para reprocessamento.")
            result = reconcile_asaas_subscription_event(
                db,
                event_id=row.provider_event_id,
                event_type=row.event_type,
                subscription_payload={
                    "id": sub_id,
                    "customer": row.provider_customer_id,
                    "externalReference": row.external_reference,
                },
                raw_event_summary={"reprocessed_from": row.id, "original_event": row.provider_event_id},
            )
            return {"reprocessed": True, "originalEventId": row.id, **result}

        if not row.provider_payment_id:
            raise HTTPException(409, "Evento sem identificador de pagamento para reprocessamento.")

        result = reconcile_asaas_payment_event(
            db,
            event_id=row.provider_event_id,
            event_type=row.event_type,
            payment_payload={
                "id": row.provider_payment_id,
                "customer": row.provider_customer_id,
                "externalReference": row.external_reference,
            },
            raw_event_summary={"reprocessed_from": row.id, "original_event": row.provider_event_id},
        )
        return {"reprocessed": True, "originalEventId": row.id, **result}


class SuperAdminSubscriptionConfigPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plan: Literal["pocket", "pro", "premium"] | None = None
    is_founder: bool | None = None
    billing_cycle: Literal["monthly", "annual", "mensal", "anual"] | None = None
    provider: Literal["asaas", "mercado_pago", "manual_pix"] | None = None
    payment_method_type: Literal[
        "pix", "boleto", "credit_card", "pix_automatic", "hosted_invoice", "account_money"
    ] | None = None
    status: Literal["onboarding", "trialing", "active", "past_due", "suspended", "canceled"] | None = None
    onboarding_completed_date: str | None = Field(default=None, max_length=10)
    trial_started_date: str | None = Field(default=None, max_length=10)
    last_free_day: str | None = Field(default=None, max_length=10)
    extend_free_days: int = Field(default=0, ge=0, le=365)
    first_charge_eligible_date: str | None = Field(default=None, max_length=10)
    next_due_date: str | None = Field(default=None, max_length=10)
    billing_due_day: int | None = Field(default=None, ge=1, le=31)
    payment_term_days: int | None = Field(default=None, ge=0, le=60)
    next_emission_date: str | None = Field(default=None, max_length=10)
    grace_days: int | None = Field(default=None, ge=0, le=60)
    grace_until_date: str | None = Field(default=None, max_length=10)
    delinquency_block_enabled: bool | None = None
    delinquency_block_after_date: str | None = Field(default=None, max_length=10)
    clear_delinquency_block_after: bool = False
    sync_open_invoice_due_date: bool = True
    reason: str = Field(default="", max_length=500)


class SuperAdminExternalPaymentPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount: Decimal | None = Field(default=None, gt=0)
    payment_reference: str = Field(default="", max_length=128)
    paid_date: str | None = Field(default=None, max_length=10)
    reason: str = Field(min_length=5, max_length=500)


class SuperAdminEmitInvoicePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    force_early: bool = False
    allow_reissue: bool = False
    reason: str = Field(min_length=5, max_length=500)


class SuperAdminPrepareManualAsaasPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    external_unpaid_verified: Literal[True]
    reason: str = Field(min_length=5, max_length=500)


class SuperAdminCancelInvoicePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=5, max_length=500)


class SuperAdminLifecyclePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["suspend", "reactivate", "mark_past_due", "cancel"]
    grace_days: int | None = Field(default=None, ge=0, le=60)
    emit_charge: bool = True
    reason: str = Field(min_length=5, max_length=500)


class SuperAdminUpdatePayerPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payer_name: str = Field(min_length=2, max_length=160)
    payer_email: str = Field(min_length=5, max_length=254)
    payer_cpf_cnpj: str | None = Field(default=None, max_length=32)
    reason: str = Field(min_length=5, max_length=500)


class SuperAdminSyncAsaasPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    create_recurring_subscription: bool = False
    replace_existing_subscription: bool = False
    reason: str = Field(min_length=5, max_length=500)


@router.get("/restaurants/{restaurant_id}/subscription")
def super_admin_get_restaurant_subscription(
    restaurant_id: int,
    admin: dict = Depends(require_super_admin_permission("billing:read")),
):
    del admin
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            return get_restaurant_subscription_detail(db, restaurant_id)


@router.post("/restaurants/{restaurant_id}/subscription/preview")
def super_admin_preview_restaurant_subscription(
    restaurant_id: int,
    payload: SuperAdminSubscriptionConfigPayload,
    admin: dict = Depends(require_super_admin_permission("billing:read")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            return preview_or_apply_subscription_config(
                db,
                restaurant_id,
                payload.model_dump(),
                actor=actor,
                apply=False,
            )


@router.put("/restaurants/{restaurant_id}/subscription")
def super_admin_apply_restaurant_subscription(
    restaurant_id: int,
    payload: SuperAdminSubscriptionConfigPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = preview_or_apply_subscription_config(
                db,
                restaurant_id,
                payload.model_dump(),
                actor=actor,
                apply=True,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="subscription_updated")
    return result


@router.post("/restaurants/{restaurant_id}/subscription/emit-invoice")
def super_admin_emit_restaurant_invoice(
    restaurant_id: int,
    payload: SuperAdminEmitInvoicePayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = emit_restaurant_eligible_invoice(
                db,
                restaurant_id,
                actor=actor,
                reason=payload.reason,
                force_early=payload.force_early,
                allow_reissue=payload.allow_reissue,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="invoice_emitted")
    return result


@router.post("/restaurants/{restaurant_id}/invoices/{invoice_id}/prepare-asaas")
def super_admin_prepare_manual_invoice_for_asaas(
    restaurant_id: int,
    invoice_id: str,
    payload: SuperAdminPrepareManualAsaasPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db, tenant_session_scope(db, restaurant_id):
        return prepare_manual_invoice_for_asaas(
            db, restaurant_id, invoice_id, actor=actor, reason=payload.reason,
            external_unpaid_verified=payload.external_unpaid_verified,
        )


@router.post("/restaurants/{restaurant_id}/invoices/{invoice_id}/cancel")
def super_admin_cancel_restaurant_invoice(
    restaurant_id: int,
    invoice_id: str,
    payload: SuperAdminCancelInvoicePayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = cancel_unpaid_restaurant_invoice(
                db,
                restaurant_id,
                invoice_id,
                actor=actor,
                reason=payload.reason,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="invoice_canceled", invoice_id=invoice_id)
    return result


@router.post("/restaurants/{restaurant_id}/subscription/lifecycle")
def super_admin_transition_restaurant_subscription(
    restaurant_id: int,
    payload: SuperAdminLifecyclePayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = transition_subscription_lifecycle(
                db,
                restaurant_id,
                action=payload.action,
                actor=actor,
                reason=payload.reason,
                grace_days=payload.grace_days,
                emit_charge=payload.emit_charge,
            )
    notify_saas_billing_realtime(restaurant_id, event_type=f"lifecycle_{payload.action}")
    return result


@router.post("/restaurants/{restaurant_id}/subscription/confirm-external-payment")
def super_admin_confirm_external_payment(
    restaurant_id: int,
    payload: SuperAdminExternalPaymentPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = confirm_external_manual_payment(
                db,
                restaurant_id,
                amount=payload.amount,
                payment_reference=payload.payment_reference,
                paid_date=payload.paid_date,
                actor=actor,
                reason=payload.reason,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="external_payment_confirmed")
    return result


@router.put("/restaurants/{restaurant_id}/payer")
def super_admin_update_subscription_payer(
    restaurant_id: int,
    payload: SuperAdminUpdatePayerPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = update_subscription_payer(
                db,
                restaurant_id,
                payer_name=payload.payer_name,
                payer_email=payload.payer_email,
                payer_cpf_cnpj=payload.payer_cpf_cnpj,
                actor=actor,
                reason=payload.reason,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="payer_updated")
    return result


@router.post("/restaurants/{restaurant_id}/subscription/sync-asaas")
def super_admin_sync_subscription_with_asaas(
    restaurant_id: int,
    payload: SuperAdminSyncAsaasPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = sync_subscription_with_asaas(
                db,
                restaurant_id,
                create_recurring_subscription=payload.create_recurring_subscription,
                replace_existing_subscription=payload.replace_existing_subscription,
                actor=actor,
                reason=payload.reason,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="asaas_synced")
    return result


class SuperAdminPullAsaasPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider_customer_id: str | None = Field(default=None, max_length=100)
    provider_subscription_id: str | None = Field(default=None, max_length=100)
    reason: str = Field(min_length=5, max_length=255)


@router.post("/restaurants/{restaurant_id}/subscription/pull-asaas")
def super_admin_pull_subscription_from_asaas(
    restaurant_id: int,
    payload: SuperAdminPullAsaasPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    actor = str(admin.get("user") or admin.get("email") or "superadmin")
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            result = pull_subscription_from_asaas(
                db,
                restaurant_id,
                provider_customer_id=payload.provider_customer_id,
                provider_subscription_id=payload.provider_subscription_id,
                actor=actor,
                reason=payload.reason,
            )
    notify_saas_billing_realtime(restaurant_id, event_type="asaas_pulled")
    return result


agent_mcp_router = APIRouter(prefix="/api/mcp/billing", tags=["MCP Agentes KÔMA"])


class SuperAdminMcpRpcPayload(BaseModel):
    jsonrpc: str = "2.0"
    id: str | int | None = None
    method: str = Field(min_length=1, max_length=64)
    params: dict = Field(default_factory=dict)


def _execute_billing_mcp_rpc(payload: SuperAdminMcpRpcPayload, admin: dict) -> dict[str, Any]:
    """Executa MCP administrativo com permissões granulares, limites para agentes e auditoria."""
    try:
        return _dispatch_billing_mcp_rpc(payload, admin)
    except HTTPException as exc:
        if exc.status_code in {401, 403, 409}:
            from ..services.sanitized_ops_notifier import notify_ops_channels

            args = payload.params.get("arguments") or {} if isinstance(payload.params, dict) else {}
            raw_tid = args.get("tenant_id") or args.get("restaurant_id")
            tid = int(raw_tid) if str(raw_tid or "").isdigit() else None
            tool_name = str(payload.params.get("name") or payload.method) if isinstance(payload.params, dict) else payload.method
            notify_ops_channels(
                event_type="MCP_BILLING_ACTION_DENIED",
                severity="warning",
                tenant_id=tid,
                summary=f"Ação MCP billing '{tool_name}' negada ou bloqueada ({exc.status_code}).",
                details={"tool": str(tool_name), "status_code": exc.status_code},
            )
        raise


def _dispatch_billing_mcp_rpc(payload: SuperAdminMcpRpcPayload, admin: dict) -> dict[str, Any]:
    """Despacha chamadas MCP administrativas com permissões granulares e auditoria."""
    perms = set(admin.get("permissions") or ())
    has_full_manage = "billing:manage" in perms
    role = str(admin.get("sa_role") or admin.get("role") or "operator")
    actor = f"mcp_admin:{role}:{admin.get('username') or admin.get('user') or admin.get('email') or 'operator'}"
    method = payload.method.strip()
    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": payload.id,
            "result": {
                "tools": [
                    {
                        "name": "admin_get_billing_status",
                        "description": "Consulta somente leitura da situação contratual, assinatura, faturas e política de acesso.",
                        "requiredPermission": "billing:regularize:preview",
                        "annotations": {"readOnlyHint": True},
                    },
                    {
                        "name": "admin_extend_trial",
                        "description": "Pré-visualiza ou aplica extensão do período grátis em dias (limite 30d em 30d para agentes).",
                        "requiredPermission": "billing:trial:extend",
                        "annotations": {"readOnlyHint": False},
                    },
                    {
                        "name": "admin_grant_operational_release",
                        "description": "Concede liberação operacional temporária sem quitar a mensalidade (limite 7d em 30d para agentes).",
                        "requiredPermission": "billing:operation:release",
                        "annotations": {"readOnlyHint": False},
                    },
                    {
                        "name": "admin_adjust_due_date",
                        "description": "Pré-visualiza ou ajusta o dia recorrente / próximo vencimento.",
                        "requiredPermission": "billing:due_date:adjust",
                        "annotations": {"readOnlyHint": False},
                    },
                    {
                        "name": "admin_regularize_billing",
                        "description": "Pré-visualiza (apply=false) ou aplica regularização (sync_asaas exige billing:asaas:sync; reconcile exige billing:invoice:reconcile; emit_invoice exige billing:manage + confirm_impact).",
                        "requiredPermission": "billing:regularize:preview",
                        "annotations": {"readOnlyHint": False},
                    },
                ]
            },
        }

    if method != "tools/call":
        raise HTTPException(400, f"Método MCP não suportado: {method}")

    tool_name = str((payload.params or {}).get("name") or "").strip()
    args = dict((payload.params or {}).get("arguments") or {})
    tenant_id = args.get("tenant_id")
    if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
        raise HTTPException(422, "tenant_id deve ser um inteiro positivo.")
    reason = str(args.get("reason") or "").strip()
    if len(reason) < 5:
        raise HTTPException(422, "reason obrigatório com pelo menos 5 caracteres.")

    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            if tool_name == "admin_get_billing_status":
                if not (has_full_manage or "billing:read" in perms or "billing:regularize:preview" in perms):
                    raise HTTPException(403, "Permissão insuficiente: requer billing:regularize:preview.")
                from ..models import Restaurante
                from ..saas_billing_models import SaaSSubscription
                from .super_admin_contracts import _build_contract_offer_status

                rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
                if rest is None:
                    raise HTTPException(404, "Restaurante não encontrado.")
                sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
                invoices = (
                    db.query(DirectPixFeeInvoice)
                    .filter(DirectPixFeeInvoice.restaurante_id == tenant_id)
                    .order_by(DirectPixFeeInvoice.id.desc())
                    .limit(5)
                    .all()
                )
                contract_status = _build_contract_offer_status(db, tenant_id)
                result = {
                    "tenantId": tenant_id,
                    "restaurantName": rest.nome,
                    "plan": rest.plano,
                    "contract": contract_status,
                    "subscription": {
                        "status": sub.status if sub else None,
                        "provider": sub.provider if sub else None,
                        "providerCustomerId": sub.provider_customer_id if sub else None,
                        "billingCycle": sub.billing_cycle if sub else None,
                        "billingDueDay": getattr(sub, "billing_due_day", None) if sub else None,
                        "delinquencyBlockEnabled": bool(getattr(sub, "delinquency_block_enabled", True)) if sub else None,
                    } if sub else None,
                    "invoices": [
                        {
                            "id": str(inv.id),
                            "competence": getattr(inv, "competence", None),
                            "status": inv.status,
                            "providerStatus": getattr(inv, "provider_status", None),
                            "providerPaymentId": getattr(inv, "provider_payment_id", None),
                            "amountCents": getattr(inv, "amount_cents", None),
                            "dueAt": inv.due_at.isoformat() if getattr(inv, "due_at", None) else None,
                        }
                        for inv in invoices
                    ],
                }
            elif tool_name == "admin_extend_trial":
                if not (has_full_manage or "billing:trial:extend" in perms):
                    raise HTTPException(403, "Permissão insuficiente: requer billing:trial:extend.")
                extra_days = int(args.get("extra_days") or 0)
                max_days = 60 if has_full_manage else 30
                if extra_days <= 0 or extra_days > max_days:
                    raise HTTPException(422, f"extra_days deve estar entre 1 e {max_days}.")
                apply_change = bool(args.get("apply", False))
                if apply_change and not has_full_manage:
                    from datetime import datetime, timedelta, timezone
                    from ..models import SuperAdminAuditLog

                    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
                    recent = (
                        db.query(SuperAdminAuditLog)
                        .filter(
                            SuperAdminAuditLog.restaurante_id == tenant_id,
                            SuperAdminAuditLog.actor.like("mcp_admin:%"),
                            SuperAdminAuditLog.created_at >= cutoff,
                        )
                        .all()
                    )
                    used_days = sum(
                        int((row.after_data or {}).get("extend_trial_days") or 0)
                        for row in recent
                    )
                    if used_days + extra_days > 30:
                        raise HTTPException(
                            409,
                            f"Limite acumulado de extensão de trial por agente excedido ({used_days}/30 dias nos últimos 30 dias).",
                        )
                result = preview_or_apply_subscription_config(
                    db,
                    tenant_id,
                    {"extend_free_days": extra_days, "reason": reason},
                    apply=apply_change,
                    actor=actor,
                )
                if apply_change and not has_full_manage:
                    from ..models import SuperAdminAuditLog

                    db.add(
                        SuperAdminAuditLog(
                            restaurante_id=tenant_id,
                            actor=actor,
                            action="MCP_TRIAL_EXTENDED",
                            reason=reason,
                            after_data={"extend_trial_days": extra_days},
                        )
                    )
                    db.commit()
            elif tool_name == "admin_grant_operational_release":
                if not (has_full_manage or "billing:operation:release" in perms):
                    raise HTTPException(403, "Permissão insuficiente: requer billing:operation:release.")
                grace_days = int(args.get("grace_days") or 1)
                max_grace = 30 if has_full_manage else 7
                if grace_days <= 0 or grace_days > max_grace:
                    raise HTTPException(422, f"grace_days deve estar entre 1 e {max_grace}.")
                if not has_full_manage:
                    from datetime import datetime, timedelta, timezone
                    from ..models import SuperAdminAuditLog

                    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
                    recent = (
                        db.query(SuperAdminAuditLog)
                        .filter(
                            SuperAdminAuditLog.restaurante_id == tenant_id,
                            SuperAdminAuditLog.action == "MCP_OPERATIONAL_RELEASE",
                            SuperAdminAuditLog.created_at >= cutoff,
                        )
                        .all()
                    )
                    used_grace = sum(
                        int((row.after_data or {}).get("grace_days") or 0)
                        for row in recent
                    )
                    if used_grace + grace_days > 7:
                        raise HTTPException(
                            409,
                            f"Limite acumulado de liberação operacional por agente excedido ({used_grace}/7 dias nos últimos 30 dias).",
                        )
                result = transition_subscription_lifecycle(
                    db,
                    tenant_id,
                    action="reactivate",
                    grace_days=grace_days,
                    emit_charge=False,
                    actor=actor,
                    reason=reason,
                )
                from ..models import SuperAdminAuditLog

                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=tenant_id,
                        actor=actor,
                        action="MCP_OPERATIONAL_RELEASE",
                        reason=reason,
                        after_data={"grace_days": grace_days},
                    )
                )
                notify_saas_billing_realtime(
                    tenant_id,
                    event_type="mcp:admin_grant_operational_release",
                    db=db,
                )
                db.commit()
            elif tool_name == "admin_adjust_due_date":
                if not (has_full_manage or "billing:due_date:adjust" in perms):
                    raise HTTPException(403, "Permissão insuficiente: requer billing:due_date:adjust.")
                changes: dict = {"reason": reason}
                if args.get("billing_due_day") is not None:
                    changes["billing_due_day"] = int(args["billing_due_day"])
                if args.get("next_due_date"):
                    changes["next_due_date"] = str(args["next_due_date"])
                if len(changes) == 1:
                    raise HTTPException(422, "Informe billing_due_day ou next_due_date.")
                result = preview_or_apply_subscription_config(
                    db,
                    tenant_id,
                    changes,
                    apply=bool(args.get("apply", False)),
                    actor=actor,
                )
            elif tool_name == "admin_regularize_billing":
                action = str(args.get("action") or "").strip().lower()
                if action == "emit_invoice":
                    if not has_full_manage:
                        raise HTTPException(403, "Emissão financeira via MCP exige permissão billing:manage.")
                    if not bool(args.get("confirm_impact", False)):
                        raise HTTPException(409, "Emissão financeira via MCP exige confirm_impact=true.")
                    result = emit_restaurant_eligible_invoice(
                        db,
                        tenant_id,
                        allow_early=bool(args.get("allow_early", False)),
                        allow_reissue=bool(args.get("allow_reissue", False)),
                        actor=actor,
                        reason=reason,
                    )
                elif action == "sync_asaas":
                    apply_change = bool(args.get("apply", False))
                    if not apply_change:
                        if not (has_full_manage or "billing:regularize:preview" in perms or "billing:asaas:sync" in perms):
                            raise HTTPException(403, "Permissão insuficiente: requer billing:regularize:preview.")
                        from ..saas_billing_models import SaaSSubscription

                        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
                        result = {
                            "preview": True,
                            "action": "sync_asaas",
                            "tenantId": tenant_id,
                            "provider": sub.provider if sub else None,
                            "providerCustomerId": sub.provider_customer_id if sub else None,
                            "needsCustomerSync": bool(sub and not sub.provider_customer_id),
                        }
                    else:
                        if not (has_full_manage or "billing:asaas:sync" in perms):
                            raise HTTPException(403, "Permissão insuficiente para mutação: requer billing:asaas:sync.")
                        result = sync_subscription_with_asaas(
                            db,
                            tenant_id,
                            create_recurring_subscription=bool(args.get("create_recurring_subscription", False)) if has_full_manage else False,
                            actor=actor,
                            reason=reason,
                        )
                elif action == "reconcile":
                    apply_change = bool(args.get("apply", False))
                    if not apply_change:
                        if not (has_full_manage or "billing:regularize:preview" in perms or "billing:invoice:reconcile" in perms):
                            raise HTTPException(403, "Permissão insuficiente: requer billing:regularize:preview.")
                        invs = (
                            db.query(DirectPixFeeInvoice)
                            .filter(DirectPixFeeInvoice.restaurante_id == tenant_id)
                            .order_by(DirectPixFeeInvoice.id.desc())
                            .limit(5)
                            .all()
                        )
                        result = {
                            "preview": True,
                            "action": "reconcile",
                            "tenantId": tenant_id,
                            "invoices": [
                                {
                                    "id": str(inv.id),
                                    "status": inv.status,
                                    "providerStatus": getattr(inv, "provider_status", None),
                                    "providerPaymentId": getattr(inv, "provider_payment_id", None),
                                }
                                for inv in invs
                            ],
                        }
                    else:
                        if not (has_full_manage or "billing:invoice:reconcile" in perms):
                            raise HTTPException(403, "Permissão insuficiente para mutação: requer billing:invoice:reconcile.")
                        result = reconcile_asaas_invoice_status(
                            db,
                            restaurant_id=tenant_id,
                            invoice_id=args.get("invoice_id"),
                            refresh_settled=bool(args.get("refresh_settled", False)),
                        )
                        from ..models import SuperAdminAuditLog

                        db.add(
                            SuperAdminAuditLog(
                                restaurante_id=tenant_id,
                                actor=actor,
                                action="MCP_INVOICE_RECONCILED",
                                reason=reason,
                                after_data={"invoice_id": args.get("invoice_id"), "refresh_settled": bool(args.get("refresh_settled", False))},
                            )
                        )
                        notify_saas_billing_realtime(
                            tenant_id,
                            event_type="mcp:admin_regularize_billing",
                            invoice_id=str(args.get("invoice_id")) if args.get("invoice_id") else None,
                            db=db,
                        )
                        db.commit()
                else:
                    raise HTTPException(422, f"Ação de regularização inválida: {action}")
            else:
                raise HTTPException(404, f"Ferramenta MCP desconhecida: {tool_name}")

    already_queued_in_tx = (
        tool_name == "admin_grant_operational_release"
        or (
            tool_name == "admin_regularize_billing"
            and str(args.get("action") or "").strip().lower() == "reconcile"
            and bool(args.get("apply", False))
        )
    )
    if not already_queued_in_tx and (
        tool_name in {"admin_extend_trial", "admin_adjust_due_date", "admin_regularize_billing"}
        and (bool(args.get("apply", False)) or str(args.get("action") or "").strip().lower() == "emit_invoice")
    ):
        notify_saas_billing_realtime(tenant_id, event_type=f"mcp:{tool_name}")

    return {"jsonrpc": "2.0", "id": payload.id, "result": {"structuredContent": result}}


@router.post("/mcp")
def super_admin_billing_mcp_rpc(
    payload: SuperAdminMcpRpcPayload,
    admin: dict = Depends(require_super_admin_permission("billing:manage")),
):
    """Endpoint MCP administrativo completo (Super Admin com billing:manage)."""
    return _execute_billing_mcp_rpc(payload, admin)


@agent_mcp_router.post("")
def delegated_agent_billing_mcp_rpc(
    payload: SuperAdminMcpRpcPayload,
    admin: dict = Depends(require_super_admin_permission("billing:regularize:preview")),
):
    """Endpoint MCP delegado para agentes autorizados (permissões granulares, limites e auditoria)."""
    return _execute_billing_mcp_rpc(payload, admin)


# Separate preview, approval, publication, activation and manual release.
# No endpoint in this group sends a provider charge.
class CycleRealignPreviewPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    invoice_id: str = Field(min_length=1,max_length=36)
    first_due_date: dt.date


class CycleRealignConfirmPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirm_explicit: Literal[True]
    reason: str = Field(min_length=5,max_length=500)


class CycleRealignApprovePayload(CycleRealignPreviewPayload,CycleRealignConfirmPayload):
    pass


class CycleRealignReleasePayload(CycleRealignConfirmPayload):
    automatic_allowed: bool = Field(default=False, strict=True)


def _realign_domain(fn, *args, **kwargs):
    from ..services.saas_cycle_realign import CycleRealignmentConflict
    try:
        return fn(*args,**kwargs)
    except CycleRealignmentConflict as exc:
        raise HTTPException(409,str(exc)) from None


def _realign_due(value):
    from ..services.saas_cycle_realign import FORTALEZA
    return dt.datetime.combine(value,dt.time.min,tzinfo=FORTALEZA).astimezone(dt.timezone.utc)


def _realign_actor(admin):
    return str(admin.get("user") or admin.get("email") or "superadmin")


@router.post("/restaurants/{restaurant_id}/cycle-realignment/preview")
def cycle_realign_preview(restaurant_id:int,payload:CycleRealignPreviewPayload,
                           admin:dict=Depends(require_super_admin_permission("billing:read"))):
    from ..services.saas_cycle_realign_persistence import preview_confirmation
    return _realign_domain(preview_confirmation,restaurant_id,payload.invoice_id,
        first_due=_realign_due(payload.first_due_date))


@router.post("/restaurants/{restaurant_id}/cycle-realignment/approve")
def cycle_realign_approve(restaurant_id:int,payload:CycleRealignApprovePayload,
                           admin:dict=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_realign_persistence import confirm_realignment
    return _realign_domain(confirm_realignment,restaurant_id,payload.invoice_id,
        first_due=_realign_due(payload.first_due_date),revision=payload.revision,
        confirm_explicit=payload.confirm_explicit,actor=_realign_actor(admin),reason=payload.reason)


@router.get("/restaurants/{restaurant_id}/cycle-realignment/{approval_id}/notice-preview")
def cycle_realign_notice_preview(restaurant_id:int,approval_id:str,
                                  admin:dict=Depends(require_super_admin_permission("billing:read"))):
    from ..services.saas_cycle_realign_activation import preview_notice
    return _realign_domain(preview_notice,restaurant_id,approval_id)


@router.post("/restaurants/{restaurant_id}/cycle-realignment/{approval_id}/publish")
def cycle_realign_publish(restaurant_id:int,approval_id:str,payload:CycleRealignConfirmPayload,
                           admin:dict=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_realign_activation import publish_notice
    return _realign_domain(publish_notice,restaurant_id,approval_id,revision=payload.revision,
        confirm_explicit=payload.confirm_explicit,actor=_realign_actor(admin),reason=payload.reason)


@router.get("/restaurants/{restaurant_id}/cycle-realignment/{approval_id}/activation-preview")
def cycle_realign_activation_preview(restaurant_id:int,approval_id:str,
                                      admin:dict=Depends(require_super_admin_permission("billing:read"))):
    from ..services.saas_cycle_realign_activation import preview_activation
    return _realign_domain(preview_activation,restaurant_id,approval_id)


@router.post("/restaurants/{restaurant_id}/cycle-realignment/{approval_id}/activate")
def cycle_realign_activate(restaurant_id:int,approval_id:str,payload:CycleRealignConfirmPayload,
                            admin:dict=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_realign_activation import activate_realignment
    return _realign_domain(activate_realignment,restaurant_id,approval_id,revision=payload.revision,
        confirm_explicit=payload.confirm_explicit,actor=_realign_actor(admin),reason=payload.reason)


@router.get("/restaurants/{restaurant_id}/cycle-realignment/release-preview")
def cycle_realign_release_preview(restaurant_id:int, automatic_allowed:bool=False,
                                   admin:dict=Depends(require_super_admin_permission("billing:read"))):
    from ..services.saas_cycle_realign_activation import preview_release
    return _realign_domain(preview_release,restaurant_id,automatic_allowed=automatic_allowed)


@router.post("/restaurants/{restaurant_id}/cycle-realignment/release")
def cycle_realign_release(restaurant_id:int,payload:CycleRealignReleasePayload,
                           admin:dict=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_realign_activation import release_manual_emission
    return _realign_domain(release_manual_emission,restaurant_id,revision=payload.revision,
        confirm_explicit=payload.confirm_explicit,actor=_realign_actor(admin),reason=payload.reason,
        automatic_allowed=payload.automatic_allowed)


@router.get("/restaurants/{restaurant_id}/cycle-realignment/grace-correction-preview")
def grace_correction_preview(restaurant_id:int, admin=Depends(require_super_admin_permission("billing:read"))):
    from ..services.saas_cycle_grace_correction import preview
    return _realign_domain(preview,restaurant_id)


@router.post("/restaurants/{restaurant_id}/cycle-realignment/grace-correction-publish")
def grace_correction_publish(restaurant_id:int,payload:CycleRealignConfirmPayload,
                             admin=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_grace_correction import publish
    return _realign_domain(publish,restaurant_id,revision=payload.revision,confirm_explicit=payload.confirm_explicit,
                           actor=_realign_actor(admin),reason=payload.reason)


@router.post("/restaurants/{restaurant_id}/cycle-realignment/grace-correction-apply")
def grace_correction_apply(restaurant_id:int,payload:CycleRealignConfirmPayload,
                           admin=Depends(require_super_admin_permission("billing:manage"))):
    from ..services.saas_cycle_grace_correction import apply
    return _realign_domain(apply,restaurant_id,revision=payload.revision,confirm_explicit=payload.confirm_explicit,
                           actor=_realign_actor(admin),reason=payload.reason)


@router.get("/restaurants/{restaurant_id}/cycle-realignment/status")
def cycle_realign_status(restaurant_id:int,
                          admin:dict=Depends(require_super_admin_permission("billing:read"))):
    from ..saas_billing_models import (SaaSCycleRealignment,SaaSCycleRealignmentActivation,
        SaaSCycleRealignmentPublication,SaaSCycleRealignmentNotice,SaaSCycleRealignmentRelease)
    with SessionLocal(restaurante_id=restaurant_id) as db:
        a=db.query(SaaSCycleRealignment).filter_by(restaurante_id=restaurant_id).order_by(
            SaaSCycleRealignment.approved_at.desc()).first()
        if not a:
            return {"approval":None}
        pub=db.query(SaaSCycleRealignmentPublication).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        notice=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        act=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        release=db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        from ..services.saas_cycle_grace_correction import status
        from ..services.saas_cycle_competence import active_cycle_mapping
        mapping=active_cycle_mapping(db,restaurant_id) if act else None
        correction=status(db,restaurant_id,mapping)
        return {"correction":correction,"approval":{"id":a.id,"revision":a.revision,"historical_invoice_id":a.historical_invoice_id,
                "first_due":a.plan.get("first_due"),"first_competence":a.plan.get("first_competence"),"amount":a.plan.get("amount")},
                "publication":{"id":pub.id,"published_at":pub.published_at} if pub else None,
                "display":{"at":notice.seen_at,"evidence_type":notice.evidence_type} if notice else None,
                "activation":{"at":act.activated_at,"grace_until":act.transition_grace_until} if act else None,
                "release":{"at":release.released_at,"manual_only":not release.automatic_allowed} if release else None}
