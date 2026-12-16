"""SaaS revenue reconciliation (KÔMA company only, strictly isolated from restaurant consumer GMV)."""
from __future__ import annotations

import calendar
import datetime as dt
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import inspect, or_
from sqlalchemy.orm import Session

from ..database import tenant_session_scope
from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription
from ..super_admin_finance_models import OwnerFinanceAudit, SaaSCompanyReceipt
from .billing_service import (
    FounderPriceConflictError,
    effective_catalog_monthly_price,
    resolve_tenant_subscription_price,
    tenant_commercial_terms,
    tenant_founders_benefit,
)
from .saas_asaas import SaasAsaasError, default_saas_asaas_service

_FORTALEZA_TZ = ZoneInfo("America/Fortaleza")
_MONEY_QUANTUM = Decimal("0.01")
_ZERO = Decimal("0.00")

_FINANCE_AUDIT_ACTION_PREFIXES = (
    "SUPERADMIN_BILLING_",
    "SUPERADMIN_SUBSCRIPTION_",
    "SUPERADMIN_INVOICE_",
    "SUPERADMIN_TARIFF_",
    "SUPERADMIN_FINANCE_",
)


def _q2(value: Decimal | int | float | str | None) -> Decimal:
    if value is None:
        return _ZERO
    return Decimal(str(value)).quantize(_MONEY_QUANTUM)


def _as_utc(value: dt.datetime | None) -> dt.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.timezone.utc)
    return value.astimezone(dt.timezone.utc)


def _period_bounds(period: str) -> tuple[dt.datetime, dt.datetime, dt.date, dt.date]:
    year, month = map(int, period.split("-"))
    start_local = dt.datetime(year, month, 1, tzinfo=_FORTALEZA_TZ)
    end_local = start_local.replace(year=year + 1, month=1) if month == 12 else start_local.replace(month=month + 1)
    last_day = calendar.monthrange(year, month)[1]
    return (
        start_local.astimezone(dt.timezone.utc),
        end_local.astimezone(dt.timezone.utc),
        dt.date(year, month, 1),
        dt.date(year, month, last_day),
    )


def _discover_tenant_ids(db: Session) -> list[int]:
    rows = db.query(Restaurante.id).order_by(Restaurante.id.asc()).all()
    return [int(row[0]) for row in rows if row and row[0] is not None]


def _table_exists(db: Session, table_name: str) -> bool:
    try:
        bind = db.get_bind()
        return bool(bind is not None and inspect(bind).has_table(table_name))
    except Exception:
        return False


def _invoice_gross(inv: DirectPixFeeInvoice) -> Decimal:
    if inv.gross_amount is not None:
        return _q2(inv.gross_amount)
    return _q2(Decimal(str(inv.fees or 0)) + Decimal(str(inv.subscription_amount or 0)))


def _map_asaas_status(asaas_status: str | None) -> str:
    raw = (asaas_status or "").strip().upper()
    if raw in {"RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"}:
        return "paid"
    if raw == "OVERDUE":
        return "overdue"
    if raw in {"PENDING", "AWAITING_RISK_ANALYSIS"}:
        return "open"
    if raw in {
        "REFUNDED",
        "REFUND_REQUESTED",
        "REFUND_IN_PROGRESS",
        "CHARGEBACK_REQUESTED",
        "CHARGEBACK_DISPUTE",
        "AWAITING_CHARGEBACK_REVERSAL",
    }:
        return "refunded"
    if raw == "DELETED":
        return "canceled"
    return raw.lower() or "unknown"


def _add_divergence(
    divergences: list[dict[str, Any]],
    *,
    div_type: str,
    severity: str,
    restaurant_id: int | None,
    invoice_id: str | None,
    provider_payment_id: str | None,
    external_reference: str | None,
    local_status: str | None,
    asaas_status: str | None,
    local_amount: str | None,
    asaas_amount: str | None,
    detail: str,
) -> None:
    divergences.append(
        {
            "type": div_type,
            "severity": severity,
            "restaurant_id": restaurant_id,
            "invoice_id": invoice_id,
            "provider_payment_id": provider_payment_id,
            "external_reference": external_reference,
            "local_status": local_status,
            "asaas_status": asaas_status,
            "local_amount": local_amount,
            "asaas_amount": asaas_amount,
            "detail": detail,
        }
    )


def build_saas_reconciliation_report(
    db: Session,
    period: str,
    *,
    include_asaas_remote: bool = False,
    asaas_service=None,
) -> dict[str, Any]:
    """Consolidate expected, emitted, received, fees, net, overdue, canceled and Asaas divergences."""
    start_utc, end_utc, start_date, end_date = _period_bounds(period)
    now = dt.datetime.now(dt.timezone.utc)

    expected_count = 0
    expected_amount = _ZERO
    canceled_subs_count = 0

    emitted_count = 0
    emitted_amount = _ZERO
    emitted_active_count = 0
    emitted_active_amount = _ZERO

    received_count = 0
    received_amount = _ZERO
    refunded_count = 0
    refunded_amount = _ZERO
    fees_total = _ZERO
    overdue_count = 0
    overdue_amount = _ZERO
    open_count = 0
    open_amount = _ZERO
    canceled_inv_count = 0
    canceled_inv_amount = _ZERO

    divergences: list[dict[str, Any]] = []
    local_asaas_invoices: list[DirectPixFeeInvoice] = []
    known_asaas_customers: set[str] = set()

    for tenant_id in _discover_tenant_ids(db):
        with tenant_session_scope(db, tenant_id):
            rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
            sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant_id).one_or_none()
            terms = tenant_commercial_terms(db, tenant_id)
            founder = tenant_founders_benefit(db, tenant_id)

            if sub is not None and sub.provider_customer_id:
                known_asaas_customers.add(str(sub.provider_customer_id))

            if (rest is not None and rest.saas_status == "suspended") or (
                sub is not None and sub.status in {"canceled", "suspended"}
            ):
                canceled_subs_count += 1
            elif sub is not None and sub.status in {"active", "past_due"} and not (
                rest is not None and rest.billing_mode == "legacy"
            ):
                expected_count += 1
                try:
                    resolved = resolve_tenant_subscription_price(db, tenant_id, subscription=sub)
                    expected_amount += _q2(resolved.amount)
                except FounderPriceConflictError:
                    if founder is not None and founder.active:
                        expected_amount += _q2(founder.fixed_monthly_price)
                except Exception:
                    if founder is not None and founder.active:
                        expected_amount += _q2(founder.fixed_monthly_price)
                    elif terms is not None:
                        eq_val = (
                            terms.annual_monthly_equivalent
                            if terms.annual_monthly_equivalent is not None
                            else terms.fixed_monthly_price
                        )
                        expected_amount += _q2(eq_val)
                    elif rest is not None:
                        expected_amount += _q2(effective_catalog_monthly_price(db, tenant_id, rest.plano))

            period_invoices = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == tenant_id,
                    DirectPixFeeInvoice.period == period,
                )
                .all()
            )
            for inv in period_invoices:
                if inv.provider_customer_id:
                    known_asaas_customers.add(str(inv.provider_customer_id))
                gross = _invoice_gross(inv)
                expected_sum = _q2(Decimal(str(inv.fees or 0)) + Decimal(str(inv.subscription_amount or 0)))

                emitted_count += 1
                emitted_amount += gross
                if inv.status == "canceled":
                    canceled_inv_count += 1
                    canceled_inv_amount += gross
                else:
                    emitted_active_count += 1
                    emitted_active_amount += gross

                if inv.status == "open":
                    due = _as_utc(inv.due_at or inv.subscription_due_at)
                    if due is not None and due < now:
                        overdue_count += 1
                        overdue_amount += gross
                    else:
                        open_count += 1
                        open_amount += gross

                if inv.gross_amount is not None and _q2(inv.gross_amount) != expected_sum:
                    _add_divergence(
                        divergences,
                        div_type="local_amount_mismatch",
                        severity="medium",
                        restaurant_id=tenant_id,
                        invoice_id=inv.id,
                        provider_payment_id=inv.provider_payment_id,
                        external_reference=inv.external_reference,
                        local_status=inv.status,
                        asaas_status=inv.provider_status,
                        local_amount=str(_q2(inv.gross_amount)),
                        asaas_amount=str(expected_sum),
                        detail="gross_amount local diverge de fees + subscription_amount.",
                    )

                if inv.provider == "asaas":
                    local_asaas_invoices.append(inv)
                    if inv.status in {"open", "paid", "overdue", "refunded"} and not inv.provider_payment_id:
                        _add_divergence(
                            divergences,
                            div_type="missing_provider_payment_id",
                            severity="high",
                            restaurant_id=tenant_id,
                            invoice_id=inv.id,
                            provider_payment_id=None,
                            external_reference=inv.external_reference,
                            local_status=inv.status,
                            asaas_status=inv.provider_status,
                            local_amount=str(gross),
                            asaas_amount=None,
                            detail="Fatura Asaas sem provider_payment_id vinculado.",
                        )
                    if inv.status == "paid" and (inv.provider_fee_amount is None or inv.net_amount is None):
                        _add_divergence(
                            divergences,
                            div_type="missing_fee_or_net",
                            severity="low",
                            restaurant_id=tenant_id,
                            invoice_id=inv.id,
                            provider_payment_id=inv.provider_payment_id,
                            external_reference=inv.external_reference,
                            local_status=inv.status,
                            asaas_status=inv.provider_status,
                            local_amount=str(gross),
                            asaas_amount=None,
                            detail="Fatura Asaas paga sem provider_fee_amount ou net_amount registrado.",
                        )

            # Settled invoices in period (by paid_at)
            paid_in_period = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == tenant_id,
                    DirectPixFeeInvoice.status.in_(["paid", "refunded"]),
                    DirectPixFeeInvoice.paid_at >= start_utc,
                    DirectPixFeeInvoice.paid_at < end_utc,
                )
                .all()
            )
            for inv in paid_in_period:
                gross = _invoice_gross(inv)
                fee = _q2(inv.provider_fee_amount)
                if inv.status == "refunded":
                    payload = inv.payment_payload if isinstance(inv.payment_payload, dict) else {}
                    # Preserve the original credit only when Asaas refund ledger movement was posted;
                    # the debit is recognized exclusively through the dated SaaSCompanyReceipt(refunded).
                    if payload.get("asaas_posted_refund_total") != str(gross):
                        continue
                received_count += 1
                received_amount += gross
                fees_total += fee

    # Include SaaSCompanyReceipt (e.g., MP recurring, VIP onboarding, manual adjustments)
    if _table_exists(db, "super_admin_company_receipts"):
        paid_receipts = (
            db.query(SaaSCompanyReceipt)
            .filter(
                SaaSCompanyReceipt.status == "paid",
                or_(
                    (SaaSCompanyReceipt.received_at >= start_utc) & (SaaSCompanyReceipt.received_at < end_utc),
                    (SaaSCompanyReceipt.received_at.is_(None)) & (SaaSCompanyReceipt.competence_period == period),
                ),
            )
            .all()
        )
        for rec in paid_receipts:
            received_count += 1
            received_amount += _q2(rec.gross_amount)
            fees_total += _q2(rec.fee_amount)

        refund_receipts = (
            db.query(SaaSCompanyReceipt)
            .filter(
                SaaSCompanyReceipt.status == "refunded",
                or_(
                    (SaaSCompanyReceipt.received_at >= start_utc) & (SaaSCompanyReceipt.received_at < end_utc),
                    (SaaSCompanyReceipt.received_at.is_(None)) & (SaaSCompanyReceipt.competence_period == period),
                ),
            )
            .all()
        )
        for rec in refund_receipts:
            refunded_count += 1
            refunded_amount += _q2(rec.gross_amount)

    asaas_remote_status: dict[str, Any] = {"checked": False, "payments_fetched": 0, "error": None}
    if include_asaas_remote:
        svc = asaas_service or default_saas_asaas_service
        if not svc.is_configured():
            asaas_remote_status = {
                "checked": False,
                "payments_fetched": 0,
                "error": "asaas_not_configured",
            }
        else:
            try:
                remote_payments = svc.list_payments(due_date_ge=start_date, due_date_le=end_date)
                asaas_remote_status = {
                    "checked": True,
                    "payments_fetched": len(remote_payments),
                    "error": None,
                }
                local_by_pid = {
                    str(inv.provider_payment_id): inv
                    for inv in local_asaas_invoices
                    if inv.provider_payment_id
                }
                local_by_ref = {
                    str(inv.external_reference): inv
                    for inv in local_asaas_invoices
                    if inv.external_reference
                }
                # Cross-period lookup so invoices whose competence period != due-date month
                # are not misclassified as missing_local.
                all_local_by_pid: dict[str, DirectPixFeeInvoice] = dict(local_by_pid)
                all_local_by_ref: dict[str, DirectPixFeeInvoice] = dict(local_by_ref)
                for tid in _discover_tenant_ids(db):
                    with tenant_session_scope(db, tid):
                        for extra_inv in (
                            db.query(DirectPixFeeInvoice)
                            .filter(
                                DirectPixFeeInvoice.restaurante_id == tid,
                                DirectPixFeeInvoice.provider == "asaas",
                            )
                            .all()
                        ):
                            if extra_inv.provider_payment_id:
                                all_local_by_pid.setdefault(str(extra_inv.provider_payment_id), extra_inv)
                            if extra_inv.external_reference:
                                all_local_by_ref.setdefault(str(extra_inv.external_reference), extra_inv)

                seen_local_ids: set[str] = set()

                def _compare_matched_payment(matched: DirectPixFeeInvoice, p: dict[str, Any]) -> None:
                    pid = str(p.get("id") or "").strip()
                    ext_ref = str(p.get("externalReference") or "").strip() or None
                    asaas_gross = _q2(p.get("value"))
                    asaas_net = _q2(p.get("netValue")) if p.get("netValue") is not None else None
                    asaas_fee = (
                        max(_ZERO, (asaas_gross - asaas_net).quantize(_MONEY_QUANTUM))
                        if asaas_net is not None
                        else None
                    )
                    asaas_raw_status = str(p.get("status") or "").upper()
                    asaas_mapped = _map_asaas_status(asaas_raw_status)
                    local_gross = _invoice_gross(matched)

                    local_effective = matched.status
                    if local_effective == "open" and asaas_mapped == "overdue":
                        due = _as_utc(matched.due_at or matched.subscription_due_at)
                        if due is not None and due < now:
                            local_effective = "overdue"

                    if local_effective != asaas_mapped:
                        _add_divergence(
                            divergences,
                            div_type="status_mismatch",
                            severity="high",
                            restaurant_id=matched.restaurante_id,
                            invoice_id=matched.id,
                            provider_payment_id=pid,
                            external_reference=ext_ref,
                            local_status=matched.status,
                            asaas_status=asaas_raw_status,
                            local_amount=str(local_gross),
                            asaas_amount=str(asaas_gross),
                            detail=f"Status local ({matched.status}) diverge do status Asaas ({asaas_raw_status}).",
                        )

                    if local_gross != asaas_gross:
                        _add_divergence(
                            divergences,
                            div_type="amount_mismatch",
                            severity="high",
                            restaurant_id=matched.restaurante_id,
                            invoice_id=matched.id,
                            provider_payment_id=pid,
                            external_reference=ext_ref,
                            local_status=matched.status,
                            asaas_status=asaas_raw_status,
                            local_amount=str(local_gross),
                            asaas_amount=str(asaas_gross),
                            detail=f"Valor bruto local ({local_gross}) diverge do Asaas ({asaas_gross}).",
                        )

                    if (
                        asaas_fee is not None
                        and matched.provider_fee_amount is not None
                        and _q2(matched.provider_fee_amount) != asaas_fee
                    ):
                        _add_divergence(
                            divergences,
                            div_type="fee_mismatch",
                            severity="medium",
                            restaurant_id=matched.restaurante_id,
                            invoice_id=matched.id,
                            provider_payment_id=pid,
                            external_reference=ext_ref,
                            local_status=matched.status,
                            asaas_status=asaas_raw_status,
                            local_amount=str(_q2(matched.provider_fee_amount)),
                            asaas_amount=str(asaas_fee),
                            detail=f"Tarifa local ({_q2(matched.provider_fee_amount)}) diverge da tarifa Asaas ({asaas_fee}).",
                        )

                for p in remote_payments:
                    pid = str(p.get("id") or "").strip()
                    ext_ref = str(p.get("externalReference") or "").strip() or None
                    cust_id = str(p.get("customer") or "").strip() or None
                    is_koma_saas = bool(
                        (ext_ref and ext_ref.startswith("KOMA-SAAS-"))
                        or pid in all_local_by_pid
                        or (ext_ref and ext_ref in all_local_by_ref)
                        or (cust_id and cust_id in known_asaas_customers)
                    )
                    if not is_koma_saas:
                        continue

                    matched = all_local_by_pid.get(pid) or (all_local_by_ref.get(ext_ref) if ext_ref else None)
                    if matched is None:
                        _add_divergence(
                            divergences,
                            div_type="missing_local",
                            severity="high",
                            restaurant_id=None,
                            invoice_id=None,
                            provider_payment_id=pid,
                            external_reference=ext_ref,
                            local_status=None,
                            asaas_status=str(p.get("status") or "").upper(),
                            local_amount=None,
                            asaas_amount=str(_q2(p.get("value"))),
                            detail="Cobrança SaaS encontrada no Asaas sem fatura correspondente no banco local.",
                        )
                        continue

                    seen_local_ids.add(matched.id)
                    _compare_matched_payment(matched, p)

                for inv in local_asaas_invoices:
                    if inv.provider_payment_id and inv.id not in seen_local_ids and inv.status != "canceled":
                        resolved_remote: dict[str, Any] | None = None
                        if hasattr(svc, "get_payment"):
                            try:
                                resolved_remote = svc.get_payment(str(inv.provider_payment_id))
                            except SaasAsaasError as exc:
                                if exc.status_code not in {400, 404}:
                                    raise
                        if isinstance(resolved_remote, dict) and resolved_remote.get("id"):
                            seen_local_ids.add(inv.id)
                            _compare_matched_payment(inv, resolved_remote)
                            continue
                        _add_divergence(
                            divergences,
                            div_type="missing_in_asaas",
                            severity="high",
                            restaurant_id=inv.restaurante_id,
                            invoice_id=inv.id,
                            provider_payment_id=inv.provider_payment_id,
                            external_reference=inv.external_reference,
                            local_status=inv.status,
                            asaas_status=inv.provider_status,
                            local_amount=str(_invoice_gross(inv)),
                            asaas_amount=None,
                            detail="Fatura local com provider_payment_id não encontrada no Asaas.",
                        )
            except SaasAsaasError as exc:
                asaas_remote_status = {
                    "checked": False,
                    "payments_fetched": 0,
                    "error": str(exc),
                }

    net_before_fees = received_amount - refunded_amount
    net_after_fees = net_before_fees - fees_total

    by_severity = {"high": 0, "medium": 0, "low": 0}
    by_type: dict[str, int] = {}
    for item in divergences:
        sev = item["severity"]
        by_severity[sev] = by_severity.get(sev, 0) + 1
        by_type[item["type"]] = by_type.get(item["type"], 0) + 1

    return {
        "period": period,
        "currency": "BRL",
        "generated_at": now.isoformat(),
        "summary": {
            "expected_monthly": {"count": expected_count, "amount": str(_q2(expected_amount))},
            "emitted_total": {"count": emitted_count, "amount": str(_q2(emitted_amount))},
            "emitted_active": {"count": emitted_active_count, "amount": str(_q2(emitted_active_amount))},
            "open": {"count": open_count, "amount": str(_q2(open_amount))},
            "overdue": {"count": overdue_count, "amount": str(_q2(overdue_amount))},
            "received_gross": {"count": received_count, "amount": str(_q2(received_amount))},
            "refunded": {"count": refunded_count, "amount": str(_q2(refunded_amount))},
            "gateway_fees_total": str(_q2(fees_total)),
            "net_received_before_fees": str(_q2(net_before_fees)),
            "net_received_after_fees": str(_q2(net_after_fees)),
            "canceled": {
                "invoices_count": canceled_inv_count,
                "invoices_amount": str(_q2(canceled_inv_amount)),
                "subscriptions_count": canceled_subs_count,
            },
        },
        "asaas_remote": asaas_remote_status,
        "divergences": divergences,
        "divergence_counts": {
            "total": len(divergences),
            "by_severity": by_severity,
            "by_type": by_type,
        },
        "domain_separation": {
            "koma_saas_only": True,
            "restaurant_consumer_payments_excluded_from_koma_revenue": True,
        },
    }


def _is_finance_or_billing_action(action: str | None) -> bool:
    raw = (action or "").strip().upper()
    if raw.startswith(_FINANCE_AUDIT_ACTION_PREFIXES):
        return True
    return any(token in raw for token in ("BILLING", "FINANCE", "RECONCILE", "SUBSCRIPTION", "INVOICE", "TARIFF"))


def build_finance_audit_history(
    db: Session,
    *,
    period: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """Return chronological audit history of SaaS finance costs and billing/reconciliation changes."""
    cap = max(1, min(int(limit), 200))
    events: list[dict[str, Any]] = []

    if _table_exists(db, "super_admin_finance_audit"):
        q_finance = db.query(OwnerFinanceAudit)
        if period:
            q_finance = q_finance.filter(OwnerFinanceAudit.period == period)
        for row in q_finance.order_by(OwnerFinanceAudit.created_at.desc()).limit(cap).all():
            created = _as_utc(row.created_at)
            events.append(
                {
                    "id": row.id,
                    "source": "owner_finance_audit",
                    "period": row.period,
                    "restaurant_id": None,
                    "action": "OWNER_COSTS_UPDATE",
                    "actor": row.actor,
                    "reason": row.reason,
                    "before_data": row.before_data,
                    "after_data": row.after_data,
                    "created_at": created.isoformat() if created else None,
                }
            )

    if _table_exists(db, "super_admin_audit_logs"):
        action_predicates = or_(
            *[
                SuperAdminAuditLog.action.ilike(f"%{token}%")
                for token in ("BILLING", "FINANCE", "RECONCILE", "SUBSCRIPTION", "INVOICE", "TARIFF")
            ]
        )
        period_bounds = _period_bounds(period) if period else None
        for tenant_id in _discover_tenant_ids(db):
            with tenant_session_scope(db, tenant_id):
                q_audit = db.query(SuperAdminAuditLog).filter(
                    SuperAdminAuditLog.restaurante_id == tenant_id,
                    action_predicates,
                )
                if period_bounds is not None:
                    start_utc, end_utc, _, _ = period_bounds
                    q_audit = q_audit.filter(
                        SuperAdminAuditLog.created_at >= start_utc,
                        SuperAdminAuditLog.created_at < end_utc,
                    )
                rows = (
                    q_audit.order_by(SuperAdminAuditLog.created_at.desc(), SuperAdminAuditLog.id.desc())
                    .limit(cap)
                    .all()
                )
                for row in rows:
                    if not _is_finance_or_billing_action(row.action):
                        continue
                    created = _as_utc(row.created_at)
                    events.append(
                        {
                            "id": str(row.id),
                            "source": "super_admin_audit",
                            "period": created.astimezone(_FORTALEZA_TZ).strftime("%Y-%m") if created else None,
                            "restaurant_id": row.restaurante_id,
                            "action": row.action,
                            "actor": row.actor,
                            "reason": row.reason,
                            "before_data": row.before_data,
                            "after_data": row.after_data,
                            "created_at": created.isoformat() if created else None,
                        }
                    )

    events.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    return {
        "period": period,
        "count": min(len(events), cap),
        "events": events[:cap],
    }
