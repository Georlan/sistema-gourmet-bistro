"""Endpoints Super Admin V5 para acompanhamento Asaas, inadimplência, webhooks e conciliação."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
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
    reconcile_asaas_invoice_status,
    reconcile_asaas_payment_event,
)
from ..services.saas_billing_provider import resolve_active_saas_provider
from ..super_admin_finance_models import SaaSBillingWebhookEvent
from .super_admin import _discover_restaurant_ids, get_current_admin

router = APIRouter(prefix="/billing", tags=["SuperAdmin Billing V5"])


@router.get("/overview")
def super_admin_billing_overview(admin: dict = Depends(get_current_admin)):
    del admin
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
                        "latestInvoice": (
                            {
                                "id": latest_invoice.id,
                                "period": latest_invoice.period,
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
    admin: dict = Depends(get_current_admin),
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
    admin: dict = Depends(get_current_admin),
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
            db.commit()
            return result


@router.post("/webhooks/{event_id}/reprocess")
def super_admin_reprocess_webhook(
    event_id: str,
    admin: dict = Depends(get_current_admin),
):
    del admin
    with SessionLocal() as db:
        row = db.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.id == event_id).one_or_none()
        if row is None:
            raise HTTPException(404, "Evento de webhook não encontrado.")
        if row.provider != "asaas":
            raise HTTPException(409, "Reprocessamento disponível apenas para eventos Asaas.")
        if not row.provider_payment_id:
            raise HTTPException(409, "Evento sem identificador de pagamento para reprocessamento.")

        if row.processing_status != "failed":
            raise HTTPException(409, "Somente eventos com falha técnica admitem reprocessamento.")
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
