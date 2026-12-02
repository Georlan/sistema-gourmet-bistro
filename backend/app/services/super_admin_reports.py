"""Canonical operational intelligence, reports, action queue, and safe CSV export for KÔMA Central."""
from __future__ import annotations

import csv
import datetime as dt
import io
import statistics
from decimal import Decimal
from typing import Any, Literal
from zoneinfo import ZoneInfo

from sqlalchemy import func, inspect, or_, text
from sqlalchemy.orm import Session

from ..database import tenant_session_scope
from ..models import (
    CaixaTurno,
    Comanda,
    ConfigFidelizacao,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    HistoricoFidelidade,
    IntegrationOutbox,
    Lancamento,
    OnlinePaymentIntent,
    OnlinePaymentWebhookEvent,
    Pagamento,
    PrintAgentToken,
    PrintJob,
    Produto,
    RestaurantPaymentAccount,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from ..restaurant_profile_models import RestauranteOperationProfile
from ..saas_billing_models import SaaSSubscription
from ..smartpos_models import RestauranteCapability, SmartPosPaymentIntent
from ..super_admin_finance_models import FINANCE_SCHEMA, OwnerFinanceMonth, SaaSCompanyReceipt
from ..support_models import CustomerSupportFeedback, SupportInvestigation, SupportSession
from .billing_service import (
    effective_catalog_monthly_price,
    tenant_commercial_terms,
    tenant_founders_benefit,
)
from .direct_pix_billing import billing_summary
from .incident_service import IncidentSeverity, diagnose_all_incidents

REPORT_TIMEZONE = ZoneInfo("America/Fortaleza")
VALID_REPORT_DOMAINS = ("business", "activation", "operation", "reliability", "support")
COST_CATEGORIES = ("chatgpt", "database", "railway", "tools", "taxes", "other")
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_ONLINE_DEVICE_SECONDS = 90
_STALE_PHANTOM_DAYS = 7
_INACTIVITY_DAYS = 14


class ReportValidationError(ValueError):
    """Raised when report parameters are invalid."""


class ReportTargetNotFoundError(LookupError):
    """Raised when a filtered tenant_id does not exist."""


def _as_utc(value: dt.datetime | str | None) -> dt.datetime | None:
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.timezone.utc)
    return value.astimezone(dt.timezone.utc)


def _normalize_period(
    start_dt: dt.datetime | None,
    end_dt: dt.datetime | None,
) -> tuple[dt.datetime, dt.datetime]:
    now_utc = dt.datetime.now(dt.timezone.utc)
    if start_dt is None and end_dt is None:
        local_now = now_utc.astimezone(REPORT_TIMEZONE)
        local_month_start = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start_utc = local_month_start.astimezone(dt.timezone.utc)
        end_utc = max(now_utc, start_utc + dt.timedelta(seconds=1))
        return start_utc, end_utc

    if start_dt is None:
        end_utc = _as_utc(end_dt)
        assert end_utc is not None
        start_utc = end_utc - dt.timedelta(days=30)
    elif end_dt is None:
        start_utc = _as_utc(start_dt)
        assert start_utc is not None
        end_utc = max(now_utc, start_utc + dt.timedelta(seconds=1))
    else:
        start_utc = _as_utc(start_dt)
        end_utc = _as_utc(end_dt)

    if start_utc is None or end_utc is None or start_utc >= end_utc:
        raise ReportValidationError("Período inválido: 'start' deve ser anterior a 'end'.")
    return start_utc, end_utc


def _discover_restaurant_ids(db: Session) -> list[int]:
    from ..routes.super_admin import _discover_restaurant_ids as discover_ids

    return discover_ids(db)


def _resolve_target_tenants(db: Session, tenant_id: int | None) -> list[int]:
    discovered = _discover_restaurant_ids(db)
    if tenant_id is None:
        return discovered
    if int(tenant_id) not in discovered:
        raise ReportTargetNotFoundError(f"Restaurante '{tenant_id}' não encontrado.")
    return [int(tenant_id)]


def _table_exists(db: Session, table_name: str, schema: str | None = None) -> bool:
    try:
        bind = db.get_bind()
        if bind is None:
            return False
        eff_schema = None if bind.dialect.name == "sqlite" else schema
        return bool(inspect(bind).has_table(table_name, schema=eff_schema))
    except Exception:
        return False


def _metric(
    *,
    key: str,
    label: str,
    value: float | int | str | None,
    unit: str,
    data_quality: Literal["real", "unavailable", "stale", "estimated"],
    formula: str,
    source: str,
    start_dt: dt.datetime,
    end_dt: dt.datetime,
    updated_at: str,
) -> dict[str, Any]:
    if data_quality == "unavailable":
        value = None
    return {
        "key": key,
        "label": label,
        "value": value,
        "unit": unit,
        "dataQuality": data_quality,
        "formula": formula,
        "source": source,
        "period": {
            "start": start_dt.isoformat(),
            "end": end_dt.isoformat(),
        },
        "updatedAt": updated_at,
    }


def _months_in_range(start_dt: dt.datetime, end_dt: dt.datetime) -> list[str]:
    start_local = start_dt.astimezone(REPORT_TIMEZONE)
    end_inclusive = (end_dt - dt.timedelta(microseconds=1)).astimezone(REPORT_TIMEZONE)
    if end_inclusive < start_local:
        end_inclusive = start_local
    months: list[str] = []
    cur_year, cur_month = start_local.year, start_local.month
    while (cur_year, cur_month) <= (end_inclusive.year, end_inclusive.month):
        months.append(f"{cur_year:04d}-{cur_month:02d}")
        if cur_month == 12:
            cur_year += 1
            cur_month = 1
        else:
            cur_month += 1
    return months


def _is_phantom_stale_agent(incident: Any, stale_non_primary_ids: set[str] | None = None) -> bool:
    if getattr(incident, "action_type", None) == "deactivate_stale_agents":
        return True
    sev = getattr(incident, "severity", None)
    inc_id = str(getattr(incident, "id", "") or "")
    ev = getattr(incident, "evidence", None) or {}
    if isinstance(ev, dict):
        token_id = str(ev.get("token_id") or "")
        if stale_non_primary_ids and token_id in stale_non_primary_ids:
            return True
        if ev.get("is_primary") is False:
            last_seen = _as_utc(ev.get("last_seen_at"))
            if last_seen is not None:
                age = dt.datetime.now(dt.timezone.utc) - last_seen
                if age >= dt.timedelta(days=_STALE_PHANTOM_DAYS):
                    return True
    if sev == IncidentSeverity.LOW and inc_id.startswith("print_agent_stale_"):
        return True
    return False


def _stale_non_primary_agent_token_ids(db: Session, tenant_ids: list[int], now_utc: dt.datetime) -> set[str]:
    cutoff = now_utc - dt.timedelta(days=_STALE_PHANTOM_DAYS)
    ids: set[str] = set()
    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rows = (
                db.query(PrintAgentToken.id, PrintAgentToken.last_seen_at)
                .filter(
                    PrintAgentToken.restaurante_id == tid,
                    PrintAgentToken.ativo.is_(True),
                    PrintAgentToken.is_primary.is_(False),
                )
                .all()
            )
            for row_id, last_seen in rows:
                seen = _as_utc(last_seen)
                if seen is not None and seen <= cutoff:
                    ids.add(str(row_id))
    return ids


def _resolved_incident_keys_for_tenant(db: Session, tenant_id: int) -> set[str]:
    if not _table_exists(db, "super_admin_incident_states"):
        return set()
    rows = db.execute(
        text(
            "SELECT incident_key FROM super_admin_incident_states "
            "WHERE restaurante_id = :tid AND state = 'resolved'"
        ),
        {"tid": tenant_id},
    ).scalars().all()
    return {str(r) for r in rows if r is not None}


def _contracted_monthly_price(db: Session, tenant_id: int, rest: Restaurante | None) -> Decimal:
    terms = tenant_commercial_terms(db, tenant_id)
    founder = tenant_founders_benefit(db, tenant_id)
    if founder is not None and founder.active:
        if terms is not None:
            eq_val = terms.annual_monthly_equivalent if terms.annual_monthly_equivalent is not None else terms.fixed_monthly_price
            return Decimal(str(eq_val))
        return Decimal(str(founder.fixed_monthly_price))
    if terms is not None:
        eq_val = terms.annual_monthly_equivalent if terms.annual_monthly_equivalent is not None else terms.fixed_monthly_price
        return Decimal(str(eq_val))
    if rest is not None:
        return Decimal(str(effective_catalog_monthly_price(db, tenant_id, rest.plano)))
    return Decimal("0.00")


def _in_period(ts: dt.datetime | str | None, start_dt: dt.datetime, end_dt: dt.datetime) -> bool:
    parsed = _as_utc(ts)
    if parsed is None:
        return False
    return start_dt <= parsed < end_dt


def _duration_hours(start_ts: dt.datetime, end_ts: dt.datetime) -> float | None:
    s = _as_utc(start_ts)
    e = _as_utc(end_ts)
    if s is None or e is None or e < s:
        return None
    return round((e - s).total_seconds() / 3600.0, 2)


def _stats_hours(values: list[float]) -> tuple[float | None, float | None]:
    if not values:
        return None, None
    return round(float(statistics.mean(values)), 2), round(float(statistics.median(values)), 2)


# ---------------------------------------------------------------------------
# 1. BUSINESS REPORT
# ---------------------------------------------------------------------------
def build_business_report(
    db: Session,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    start_utc, end_utc = _normalize_period(start_dt, end_dt)
    now_utc = dt.datetime.now(dt.timezone.utc)
    updated_at = now_utc.isoformat()
    tenant_ids = _resolve_target_tenants(db, tenant_id)

    active_count = 0
    paying_count = 0
    onboarding_count = 0
    trialing_count = 0
    delinquent_count = 0
    canceled_count = 0
    conversion_base = 0
    mrr_contracted = Decimal("0.00")
    saas_receipts_total = Decimal("0.00")
    saas_outstanding_total = Decimal("0.00")
    tenant_receipts_map: dict[int, Decimal] = {}
    tenant_rows: list[dict[str, Any]] = []

    has_direct_pix_table = _table_exists(db, "direct_pix_fee_invoices")
    has_saas_sub_table = _table_exists(db, "saas_subscriptions")
    has_company_receipts_table = _table_exists(db, "super_admin_company_receipts", schema=FINANCE_SCHEMA)
    has_owner_finance_table = _table_exists(db, "super_admin_finance_months", schema=FINANCE_SCHEMA)

    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue
            sub = (
                db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).one_or_none()
                if has_saas_sub_table
                else None
            )

            is_canceled = (rest.saas_status == "suspended") or (
                sub is not None and sub.status in ("canceled", "suspended")
            )
            sub_status = sub.status if sub is not None else ("legacy" if rest.billing_mode == "legacy" else "unconfigured")

            if not is_canceled and rest.saas_status == "active":
                active_count += 1

            is_paying = (not is_canceled) and sub is not None and sub.status in ("active", "past_due")
            is_onboarding = (not is_canceled) and sub is not None and sub.status == "onboarding"
            is_trialing = (not is_canceled) and sub is not None and sub.status == "trialing"

            if is_canceled:
                canceled_count += 1
            elif is_trialing:
                trialing_count += 1
            elif is_onboarding:
                onboarding_count += 1
            elif is_paying:
                paying_count += 1

            if rest.billing_mode == "subscription" and sub is not None and sub.status != "onboarding":
                conversion_base += 1

            summary = billing_summary(
                db,
                tid,
                now=now_utc,
                subscription_row=(sub, rest.billing_mode) if sub is not None else None,
            ) if (has_saas_sub_table and has_direct_pix_table) else {}

            is_delinquent = (
                (sub is not None and sub.status == "past_due")
                or summary.get("status") in ("overdue", "restricted")
            )
            if is_delinquent:
                delinquent_count += 1

            tenant_mrr = _contracted_monthly_price(db, tid, rest) if is_paying else Decimal("0.00")
            mrr_contracted += tenant_mrr

            tenant_paid = Decimal("0.00")
            tenant_open = Decimal("0.00")
            if has_direct_pix_table:
                paid_invs = (
                    db.query(DirectPixFeeInvoice)
                    .filter(
                        DirectPixFeeInvoice.restaurante_id == tid,
                        or_(
                            (DirectPixFeeInvoice.provider == "asaas")
                            & DirectPixFeeInvoice.status.in_(["paid", "refunded"]),
                            (DirectPixFeeInvoice.status == "paid")
                            & or_(DirectPixFeeInvoice.provider.is_(None), DirectPixFeeInvoice.provider != "asaas"),
                        ),
                        DirectPixFeeInvoice.paid_at >= start_utc,
                        DirectPixFeeInvoice.paid_at < end_utc,
                    )
                    .all()
                )
                for inv in paid_invs:
                    val = Decimal(str(inv.fees or 0)) + Decimal(str(inv.subscription_amount or 0))
                    if inv.status == "refunded":
                        payload = inv.payment_payload if isinstance(inv.payment_payload, dict) else {}
                        if payload.get("asaas_posted_refund_total") != str(val.quantize(Decimal(".01"))):
                            continue
                    tenant_paid += val

                open_invs = (
                    db.query(DirectPixFeeInvoice)
                    .filter(
                        DirectPixFeeInvoice.restaurante_id == tid,
                        DirectPixFeeInvoice.status == "open",
                    )
                    .all()
                )
                for inv in open_invs:
                    tenant_open += Decimal(str(inv.fees or 0)) + Decimal(str(inv.subscription_amount or 0))

            tenant_receipts_map[tid] = tenant_paid
            saas_receipts_total += tenant_paid
            saas_outstanding_total += tenant_open

            tenant_rows.append(
                {
                    "tenantId": str(tid),
                    "tenantName": rest.nome,
                    "plan": rest.plano,
                    "billingMode": rest.billing_mode,
                    "saasStatus": rest.saas_status,
                    "subscriptionStatus": sub_status,
                    "isDelinquent": bool(is_delinquent),
                    "mrrContracted": float(tenant_mrr.quantize(Decimal("0.01"))),
                    "saasReceiptsPeriod": float(tenant_paid.quantize(Decimal("0.01"))),
                    "saasOutstanding": float(tenant_open.quantize(Decimal("0.01"))),
                }
            )

    if has_company_receipts_table:
        rec_query = db.query(SaaSCompanyReceipt).filter(
            SaaSCompanyReceipt.status == "paid",
            SaaSCompanyReceipt.received_at >= start_utc,
            SaaSCompanyReceipt.received_at < end_utc,
        )
        if tenant_id is not None:
            rec_query = rec_query.filter(SaaSCompanyReceipt.restaurante_id == int(tenant_id))
        for rec in rec_query.all():
            val = Decimal(str(rec.gross_amount or 0))
            saas_receipts_total += val
            rid = int(rec.restaurante_id)
            tenant_receipts_map[rid] = tenant_receipts_map.get(rid, Decimal("0.00")) + val
            for row in tenant_rows:
                if row["tenantId"] == str(rid):
                    row["saasReceiptsPeriod"] = float(tenant_receipts_map[rid].quantize(Decimal("0.01")))

    conversion_rate: float | None = None
    conversion_quality: Literal["real", "unavailable"] = "unavailable"
    if conversion_base > 0:
        conversion_rate = round((paying_count / conversion_base) * 100.0, 2)
        conversion_quality = "real"

    # Company costs & margin are global to KÔMA (OwnerFinanceMonth)
    periods = _months_in_range(start_utc, end_utc)
    costs_value: float | None = None
    costs_quality: Literal["real", "unavailable"] = "unavailable"
    margin_value: float | None = None
    margin_quality: Literal["real", "unavailable"] = "unavailable"
    known_costs_partial = Decimal("0.00")
    missing_cost_months: list[str] = []
    incomplete_cost_categories: dict[str, list[str]] = {}

    if tenant_id is None and has_owner_finance_table and periods:
        all_complete = True
        total_costs = Decimal("0.00")
        for period in periods:
            row = db.get(OwnerFinanceMonth, period)
            if row is None or not isinstance(row.costs, dict):
                all_complete = False
                missing_cost_months.append(period)
                continue
            unknown_cats = [cat for cat in COST_CATEGORIES if row.costs.get(cat) is None]
            for cat, raw_val in row.costs.items():
                if raw_val is not None:
                    known_costs_partial += Decimal(str(raw_val))
            if unknown_cats:
                all_complete = False
                incomplete_cost_categories[period] = unknown_cats
            else:
                for cat in COST_CATEGORIES:
                    total_costs += Decimal(str(row.costs[cat]))

        if all_complete:
            costs_value = float(total_costs.quantize(Decimal("0.01")))
            costs_quality = "real"
            margin_value = float((saas_receipts_total - total_costs).quantize(Decimal("0.01")))
            margin_quality = "real"

    metrics = [
        _metric(
            key="active_restaurants",
            label="Restaurantes ativos",
            value=active_count,
            unit="count",
            data_quality="real",
            formula="COUNT(restaurantes WHERE saas_status = 'active' e assinatura não suspensa/cancelada)",
            source="restaurantes + saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="paying_restaurants",
            label="Restaurantes pagantes",
            value=paying_count,
            unit="count",
            data_quality="real",
            formula="COUNT(saas_subscriptions WHERE status IN ('active', 'past_due') e restaurante ativo)",
            source="restaurantes + saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="onboarding_restaurants",
            label="Restaurantes em preparação",
            value=onboarding_count,
            unit="count",
            data_quality="real",
            formula="COUNT(saas_subscriptions WHERE status = 'onboarding' e restaurante ativo)",
            source="saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="trialing_restaurants",
            label="Restaurantes em trial",
            value=trialing_count,
            unit="count",
            data_quality="real",
            formula="COUNT(saas_subscriptions WHERE status = 'trialing' e restaurante ativo)",
            source="saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="delinquent_restaurants",
            label="Restaurantes inadimplentes",
            value=delinquent_count,
            unit="count",
            data_quality="real",
            formula="COUNT(assinatura past_due OU billing_summary.status IN ('overdue', 'restricted'))",
            source="saas_subscriptions + direct_pix_fee_invoices",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="canceled_restaurants",
            label="Restaurantes cancelados/suspensos",
            value=canceled_count,
            unit="count",
            data_quality="real",
            formula="COUNT(restaurantes.saas_status = 'suspended' OU saas_subscriptions.status IN ('canceled', 'suspended'))",
            source="restaurantes + saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="trial_to_paid_conversion_rate",
            label="Taxa de conversão (trial/assinatura -> pagante)",
            value=conversion_rate,
            unit="percent",
            data_quality=conversion_quality,
            formula="(paying_restaurants / conversion_base) * 100; null quando conversion_base = 0",
            source="restaurantes + saas_subscriptions",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="mrr_contracted",
            label="MRR contratado",
            value=float(mrr_contracted.quantize(Decimal("0.01"))),
            unit="BRL",
            data_quality="real",
            formula="SUM(preço mensal contratado efetivo dos restaurantes pagantes; Founders usa R$ 79,90)",
            source="saas_subscriptions + saas_commercial_grants + contract_acceptances",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="saas_receipts_period",
            label="Recebimentos SaaS no período",
            value=float(saas_receipts_total.quantize(Decimal("0.01"))),
            unit="BRL",
            data_quality="real",
            formula="SUM(faturas SaaS pagas no período + SaaSCompanyReceipt pagas); exclui GMV dos restaurantes",
            source="direct_pix_fee_invoices + super_admin_company_receipts",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="company_costs_period",
            label="Custos lançados da empresa KÔMA",
            value=costs_value,
            unit="BRL",
            data_quality=costs_quality,
            formula="SUM(OwnerFinanceMonth.costs) para todos os meses do período; null se qualquer categoria estiver pendente ou filtro por tenant ativo",
            source="koma_internal.super_admin_finance_months",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="company_margin_period",
            label="Margem operacional apurada (KÔMA)",
            value=margin_value,
            unit="BRL",
            data_quality=margin_quality,
            formula="saas_receipts_period - company_costs_period; null se custos estiverem incompletos",
            source="direct_pix_fee_invoices + super_admin_company_receipts + super_admin_finance_months",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
    ]

    return {
        "domain": "business",
        "period": {"start": start_utc.isoformat(), "end": end_utc.isoformat()},
        "tenantId": tenant_id,
        "updatedAt": updated_at,
        "metrics": metrics,
        "metricsByKey": {m["key"]: m for m in metrics},
        "breakdown": {
            "conversionBase": conversion_base,
            "saasOutstanding": float(saas_outstanding_total.quantize(Decimal("0.01"))),
            "costPeriodsChecked": periods,
            "missingCostMonths": missing_cost_months,
            "incompleteCostCategories": incomplete_cost_categories,
            "knownCostsPartial": float(known_costs_partial.quantize(Decimal("0.01"))),
        },
        "domainSeparation": {
            "koma_company_finance": "Custos operacionais e margem da empresa KÔMA",
            "saas_subscription_billing": "MRR contratado e recebimentos de assinaturas SaaS",
            "restaurant_consumer_payments_excluded_from_koma_revenue": True,
        },
        "rows": tenant_rows,
    }


# ---------------------------------------------------------------------------
# 2. ACTIVATION REPORT
# ---------------------------------------------------------------------------
def build_activation_report(
    db: Session,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    start_utc, end_utc = _normalize_period(start_dt, end_dt)
    now_utc = dt.datetime.now(dt.timezone.utc)
    updated_at = now_utc.isoformat()
    tenant_ids = _resolve_target_tenants(db, tenant_id)

    has_last_login_col = hasattr(Usuario, "last_login_at")
    has_produto_created_col = hasattr(Produto, "created_at")
    has_profile_table = _table_exists(db, "restaurante_operation_profiles")
    has_saas_sub_table = _table_exists(db, "saas_subscriptions")

    first_access_hours: list[float] = []
    first_order_hours: list[float] = []
    first_sale_hours: list[float] = []
    first_cash_close_hours: list[float] = []

    tenants_with_active_user = 0
    tenants_with_published_menu = 0
    tenants_with_first_order = 0
    tenants_with_first_sale = 0
    tenants_with_first_cash_close = 0
    tenant_rows: list[dict[str, Any]] = []

    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue
            sub = (
                db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).one_or_none()
                if has_saas_sub_table
                else None
            )
            min_user_created = db.query(func.min(Usuario.created_at)).filter(Usuario.restaurante_id == tid).scalar()
            anchor_at = _as_utc(getattr(sub, "created_at", None)) or _as_utc(min_user_created)

            active_user_exists = (
                db.query(Usuario.id)
                .filter(
                    Usuario.restaurante_id == tid,
                    Usuario.removed_at.is_(None),
                    Usuario.status == "ativo",
                )
                .first()
                is not None
            )
            first_access_at = None
            if has_last_login_col:
                first_access_at = _as_utc(
                    db.query(func.min(getattr(Usuario, "last_login_at")))
                    .filter(Usuario.restaurante_id == tid)
                    .scalar()
                )

            product_count = int(
                db.query(func.count(Produto.pk))
                .filter(Produto.restaurante_id == tid, Produto.ativo.is_(True))
                .scalar()
                or 0
            )
            profile = (
                db.query(RestauranteOperationProfile)
                .filter(RestauranteOperationProfile.restaurante_id == tid)
                .one_or_none()
                if has_profile_table
                else None
            )
            menu_published = product_count >= 1

            first_order_at = _as_utc(
                db.query(func.min(Lancamento.timestamp))
                .filter(
                    Lancamento.restaurante_id == tid,
                    Lancamento.timestamp <= end_utc,
                )
                .scalar()
            )
            first_sale_at = _as_utc(
                db.query(func.min(Pagamento.criado_em))
                .join(Comanda, Comanda.id == Pagamento.comanda_id)
                .filter(
                    Pagamento.restaurante_id == tid,
                    Pagamento.status == "aprovado",
                    Comanda.onboarding_test.is_(False),
                    Pagamento.criado_em <= end_utc,
                )
                .scalar()
            )
            first_cash_close_at = _as_utc(
                db.query(func.min(CaixaTurno.fechado_em))
                .filter(
                    CaixaTurno.restaurante_id == tid,
                    CaixaTurno.status == "fechado",
                    CaixaTurno.fechado_em.isnot(None),
                    CaixaTurno.fechado_em <= end_utc,
                )
                .scalar()
            )

            anchor_in_period = _in_period(anchor_at, start_utc, end_utc)
            if active_user_exists and (anchor_at is None or anchor_in_period or _in_period(first_access_at, start_utc, end_utc)):
                tenants_with_active_user += 1
            if menu_published and (anchor_at is None or anchor_in_period):
                tenants_with_published_menu += 1

            if first_access_at is not None and anchor_at is not None and (anchor_in_period or _in_period(first_access_at, start_utc, end_utc)):
                delta = _duration_hours(anchor_at, first_access_at)
                if delta is not None:
                    first_access_hours.append(delta)

            if first_order_at is not None and (_in_period(first_order_at, start_utc, end_utc) or anchor_in_period):
                tenants_with_first_order += 1
                if anchor_at is not None:
                    delta = _duration_hours(anchor_at, first_order_at)
                    if delta is not None:
                        first_order_hours.append(delta)

            if first_sale_at is not None and (_in_period(first_sale_at, start_utc, end_utc) or anchor_in_period):
                tenants_with_first_sale += 1
                if anchor_at is not None:
                    delta = _duration_hours(anchor_at, first_sale_at)
                    if delta is not None:
                        first_sale_hours.append(delta)

            if first_cash_close_at is not None and (_in_period(first_cash_close_at, start_utc, end_utc) or anchor_in_period):
                tenants_with_first_cash_close += 1
                if anchor_at is not None:
                    delta = _duration_hours(anchor_at, first_cash_close_at)
                    if delta is not None:
                        first_cash_close_hours.append(delta)

            tenant_rows.append(
                {
                    "tenantId": str(tid),
                    "tenantName": rest.nome,
                    "operationProfile": profile.profile_key if profile else None,
                    "anchorAt": anchor_at.isoformat() if anchor_at else None,
                    "hasActiveUser": active_user_exists,
                    "firstAccessAt": first_access_at.isoformat() if first_access_at else None,
                    "menuPublished": menu_published,
                    "activeProductsCount": product_count,
                    "firstOrderAt": first_order_at.isoformat() if first_order_at else None,
                    "firstSaleAt": first_sale_at.isoformat() if first_sale_at else None,
                    "firstCashCloseAt": first_cash_close_at.isoformat() if first_cash_close_at else None,
                }
            )

    access_avg, access_med = _stats_hours(first_access_hours)
    order_avg, order_med = _stats_hours(first_order_hours)
    sale_avg, sale_med = _stats_hours(first_sale_hours)
    close_avg, close_med = _stats_hours(first_cash_close_hours)

    access_formula = (
        "AVG/MEDIAN(Usuario.last_login_at - anchor_at) em horas"
        if has_last_login_col
        else "Indisponível: tabela usuarios não possui coluna last_login_at nem log dedicado de primeiro login"
    )
    menu_time_formula = (
        "AVG(Produto.created_at - anchor_at) em horas"
        if has_produto_created_col
        else "Indisponível: tabela produtos não possui timestamp created_at para calcular tempo até publicação"
    )

    metrics = [
        _metric(
            key="time_to_first_access_avg_hours",
            label="Tempo médio até primeiro acesso",
            value=access_avg,
            unit="hours",
            data_quality="real" if access_avg is not None else "unavailable",
            formula=access_formula,
            source="usuarios.last_login_at" if has_last_login_col else "usuarios (sem timestamp de login)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_access_median_hours",
            label="Tempo mediano até primeiro acesso",
            value=access_med,
            unit="hours",
            data_quality="real" if access_med is not None else "unavailable",
            formula=access_formula,
            source="usuarios.last_login_at" if has_last_login_col else "usuarios (sem timestamp de login)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="tenants_with_active_user",
            label="Restaurantes com usuário ativado",
            value=tenants_with_active_user,
            unit="count",
            data_quality="real",
            formula="COUNT(DISTINCT restaurante_id com usuario.status = 'ativo')",
            source="usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="tenants_with_published_menu",
            label="Restaurantes com cardápio publicado",
            value=tenants_with_published_menu,
            unit="count",
            data_quality="real",
            formula="COUNT(DISTINCT restaurante_id com >= 1 produto ativo)",
            source="produtos + restaurante_operation_profiles",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_menu_published_avg_hours",
            label="Tempo médio até cardápio publicado",
            value=None,
            unit="hours",
            data_quality="unavailable",
            formula=menu_time_formula,
            source="produtos (sem coluna created_at)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="tenants_with_first_order",
            label="Restaurantes com primeiro pedido",
            value=tenants_with_first_order,
            unit="count",
            data_quality="real",
            formula="COUNT(DISTINCT restaurante_id com primeiro Lancamento no período/coorte)",
            source="lancamentos",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_order_avg_hours",
            label="Tempo médio até primeiro pedido",
            value=order_avg,
            unit="hours",
            data_quality="real" if order_avg is not None else "unavailable",
            formula="AVG(MIN(lancamentos.timestamp) - anchor_at) em horas",
            source="lancamentos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_order_median_hours",
            label="Tempo mediano até primeiro pedido",
            value=order_med,
            unit="hours",
            data_quality="real" if order_med is not None else "unavailable",
            formula="MEDIAN(MIN(lancamentos.timestamp) - anchor_at) em horas",
            source="lancamentos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="tenants_with_first_sale",
            label="Restaurantes com primeira venda aprovada",
            value=tenants_with_first_sale,
            unit="count",
            data_quality="real",
            formula="COUNT(DISTINCT restaurante_id com Pagamento aprovado não-teste no período/coorte)",
            source="pagamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_sale_avg_hours",
            label="Tempo médio até primeira venda",
            value=sale_avg,
            unit="hours",
            data_quality="real" if sale_avg is not None else "unavailable",
            formula="AVG(MIN(pagamentos.criado_em) - anchor_at) em horas",
            source="pagamentos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_sale_median_hours",
            label="Tempo mediano até primeira venda",
            value=sale_med,
            unit="hours",
            data_quality="real" if sale_med is not None else "unavailable",
            formula="MEDIAN(MIN(pagamentos.criado_em) - anchor_at) em horas",
            source="pagamentos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="tenants_with_first_cash_close",
            label="Restaurantes com primeiro fechamento de caixa",
            value=tenants_with_first_cash_close,
            unit="count",
            data_quality="real",
            formula="COUNT(DISTINCT restaurante_id com CaixaTurno fechado no período/coorte)",
            source="caixa_turnos",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_cash_close_avg_hours",
            label="Tempo médio até primeiro fechamento de caixa",
            value=close_avg,
            unit="hours",
            data_quality="real" if close_avg is not None else "unavailable",
            formula="AVG(MIN(caixa_turnos.fechado_em) - anchor_at) em horas",
            source="caixa_turnos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="time_to_first_cash_close_median_hours",
            label="Tempo mediano até primeiro fechamento de caixa",
            value=close_med,
            unit="hours",
            data_quality="real" if close_med is not None else "unavailable",
            formula="MEDIAN(MIN(caixa_turnos.fechado_em) - anchor_at) em horas",
            source="caixa_turnos + saas_subscriptions/usuarios",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
    ]

    return {
        "domain": "activation",
        "period": {"start": start_utc.isoformat(), "end": end_utc.isoformat()},
        "tenantId": tenant_id,
        "updatedAt": updated_at,
        "metrics": metrics,
        "metricsByKey": {m["key"]: m for m in metrics},
        "breakdown": {
            "sampleSizes": {
                "firstAccess": len(first_access_hours),
                "firstOrder": len(first_order_hours),
                "firstSale": len(first_sale_hours),
                "firstCashClose": len(first_cash_close_hours),
            },
            "schemaCapabilities": {
                "usuarioHasLastLoginAt": has_last_login_col,
                "produtoHasCreatedAt": has_produto_created_col,
            },
        },
        "rows": tenant_rows,
    }


# ---------------------------------------------------------------------------
# 3. OPERATION REPORT
# ---------------------------------------------------------------------------
def build_operation_report(
    db: Session,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    start_utc, end_utc = _normalize_period(start_dt, end_dt)
    now_utc = dt.datetime.now(dt.timezone.utc)
    ref_time = min(now_utc, end_utc)
    updated_at = now_utc.isoformat()
    tenant_ids = _resolve_target_tenants(db, tenant_id)

    has_capabilities_table = _table_exists(db, "restaurante_capabilities")
    has_smartpos_table = _table_exists(db, "smartpos_payment_intents")
    has_fidelity_hist = _table_exists(db, "historico_fidelidade")
    has_fidelity_cfg = _table_exists(db, "config_fidelizacao")
    has_saas_sub = _table_exists(db, "saas_subscriptions")

    total_orders = 0
    canceled_orders = 0
    restaurant_gmv_gross = Decimal("0.00")
    paid_comandas_set: set[tuple[int, str]] = set()
    modalities_total = {"mesa": 0, "balcao": 0, "delivery": 0, "retirada": 0}
    feature_adoption = {
        "printing": 0,
        "smartpos": 0,
        "kds": 0,
        "loyalty": 0,
        "online_payments": 0,
        "delivery": 0,
        "waiter_app": 0,
    }
    inactive_active_tenants_14d = 0
    tenant_rows: list[dict[str, Any]] = []

    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue
            sub = (
                db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).one_or_none()
                if has_saas_sub
                else None
            )
            is_active_tenant = (rest.saas_status == "active") and (
                sub is None or sub.status not in ("canceled", "suspended", "onboarding")
            )

            lanc_rows = (
                db.query(Lancamento.id, Lancamento.status, Lancamento.origem, Comanda.tipo, Comanda.mesa_id, Comanda.onboarding_test)
                .join(Comanda, Comanda.id == Lancamento.comanda_id)
                .filter(
                    Lancamento.restaurante_id == tid,
                    Lancamento.timestamp >= start_utc,
                    Lancamento.timestamp < end_utc,
                )
                .all()
            )
            t_orders = 0
            t_modalities = {"mesa": 0, "balcao": 0, "delivery": 0, "retirada": 0}
            used_waiter_app = False
            for _lid, l_status, l_origem, c_tipo, c_mesa_id, is_test in lanc_rows:
                if is_test:
                    continue
                if l_status in ("cancelado", "recusado"):
                    canceled_orders += 1
                    continue
                t_orders += 1
                if l_origem == "garcom":
                    used_waiter_app = True
                if c_tipo in ("Entrega", "Delivery"):
                    t_modalities["delivery"] += 1
                elif c_tipo == "Retirada":
                    t_modalities["retirada"] += 1
                elif c_mesa_id is not None:
                    t_modalities["mesa"] += 1
                else:
                    t_modalities["balcao"] += 1

            total_orders += t_orders
            for mod_key, mod_val in t_modalities.items():
                modalities_total[mod_key] += mod_val

            pay_rows = (
                db.query(Pagamento.valor, Pagamento.comanda_id)
                .join(Comanda, Comanda.id == Pagamento.comanda_id)
                .filter(
                    Pagamento.restaurante_id == tid,
                    Pagamento.status == "aprovado",
                    Comanda.onboarding_test.is_(False),
                    Pagamento.criado_em >= start_utc,
                    Pagamento.criado_em < end_utc,
                )
                .all()
            )
            t_gmv = Decimal("0.00")
            for p_val, p_comanda in pay_rows:
                t_gmv += Decimal(str(p_val or 0))
                paid_comandas_set.add((tid, str(p_comanda)))
            restaurant_gmv_gross += t_gmv

            caps: set[str] = set()
            if has_capabilities_table:
                cap_rows = (
                    db.query(RestauranteCapability.capability)
                    .filter(
                        RestauranteCapability.restaurante_id == tid,
                        RestauranteCapability.enabled.is_(True),
                    )
                    .all()
                )
                caps = {str(c[0]) for c in cap_rows}

            has_printing = (
                "printing" in caps
                or db.query(PrintJob.id).filter(PrintJob.restaurante_id == tid, PrintJob.created_at >= start_utc, PrintJob.created_at < end_utc).first() is not None
                or db.query(PrintAgentToken.id).filter(PrintAgentToken.restaurante_id == tid, PrintAgentToken.ativo.is_(True)).first() is not None
            )
            has_smartpos = (
                "smartpos" in caps
                or (
                    has_smartpos_table
                    and db.query(SmartPosPaymentIntent.id).filter(
                        SmartPosPaymentIntent.restaurante_id == tid,
                        SmartPosPaymentIntent.criado_em >= start_utc,
                        SmartPosPaymentIntent.criado_em < end_utc,
                    ).first() is not None
                )
            )
            has_kds = "kds" in caps
            has_loyalty = (
                "loyalty" in caps
                or (
                    has_fidelity_cfg
                    and db.query(ConfigFidelizacao.id).filter(
                        ConfigFidelizacao.restaurante_id == tid,
                        ConfigFidelizacao.ativo.is_(True),
                    ).first() is not None
                )
                or (
                    has_fidelity_hist
                    and db.query(HistoricoFidelidade.id).filter(
                        HistoricoFidelidade.restaurante_id == tid,
                        HistoricoFidelidade.criado_em >= start_utc,
                        HistoricoFidelidade.criado_em < end_utc,
                    ).first() is not None
                )
            )
            has_online_pay = (
                db.query(RestaurantPaymentAccount.id).filter(
                    RestaurantPaymentAccount.restaurante_id == tid,
                    RestaurantPaymentAccount.status == "active",
                ).first() is not None
                or db.query(OnlinePaymentIntent.id).filter(
                    OnlinePaymentIntent.restaurante_id == tid,
                    OnlinePaymentIntent.created_at >= start_utc,
                    OnlinePaymentIntent.created_at < end_utc,
                ).first() is not None
            )
            cfg = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == tid).first()
            has_delivery = bool((cfg and cfg.delivery_ativo) or t_modalities["delivery"] > 0)
            has_waiter = bool("waiter_app" in caps or used_waiter_app)

            adopted_list: list[str] = []
            for fname, flag in (
                ("printing", has_printing),
                ("smartpos", has_smartpos),
                ("kds", has_kds),
                ("loyalty", has_loyalty),
                ("online_payments", has_online_pay),
                ("delivery", has_delivery),
                ("waiter_app", has_waiter),
            ):
                if flag:
                    feature_adoption[fname] += 1
                    adopted_list.append(fname)

            last_order_at = _as_utc(
                db.query(func.max(Lancamento.timestamp))
                .filter(Lancamento.restaurante_id == tid, Lancamento.timestamp <= end_utc)
                .scalar()
            )
            anchor_at = _as_utc(getattr(sub, "created_at", None))
            days_since_last: float | None = None
            inactivity_risk = False
            if last_order_at is not None:
                days_since_last = round(max(0.0, (ref_time - last_order_at).total_seconds() / 86400.0), 1)
                if is_active_tenant and days_since_last >= _INACTIVITY_DAYS:
                    inactivity_risk = True
            elif is_active_tenant and anchor_at is not None:
                days_since_anchor = (ref_time - anchor_at).total_seconds() / 86400.0
                if days_since_anchor >= _INACTIVITY_DAYS:
                    inactivity_risk = True

            if inactivity_risk:
                inactive_active_tenants_14d += 1

            tenant_rows.append(
                {
                    "tenantId": str(tid),
                    "tenantName": rest.nome,
                    "isActiveTenant": is_active_tenant,
                    "ordersCount": t_orders,
                    "gmvGross": float(t_gmv.quantize(Decimal("0.01"))),
                    "modalities": t_modalities,
                    "adoptedFeatures": adopted_list,
                    "lastOrderAt": last_order_at.isoformat() if last_order_at else None,
                    "daysSinceLastOrder": days_since_last,
                    "inactivityRisk": inactivity_risk,
                }
            )

    avg_ticket: float | None = None
    avg_ticket_quality: Literal["real", "unavailable"] = "unavailable"
    if len(paid_comandas_set) > 0:
        avg_ticket = float((restaurant_gmv_gross / Decimal(len(paid_comandas_set))).quantize(Decimal("0.01")))
        avg_ticket_quality = "real"

    metrics = [
        _metric(
            key="orders_volume",
            label="Volume de pedidos nos restaurantes",
            value=total_orders,
            unit="count",
            data_quality="real",
            formula="COUNT(lancamentos não cancelados/recusados e não onboarding_test no período)",
            source="lancamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="restaurant_gmv_gross",
            label="GMV bruto dos restaurantes (não é receita KÔMA)",
            value=float(restaurant_gmv_gross.quantize(Decimal("0.01"))),
            unit="BRL",
            data_quality="real",
            formula="SUM(pagamentos.valor WHERE status = 'aprovado' e comanda não onboarding_test); pertence aos lojistas",
            source="pagamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="restaurant_average_ticket_gmv",
            label="Ticket médio dos restaurantes (GMV)",
            value=avg_ticket,
            unit="BRL",
            data_quality=avg_ticket_quality,
            formula="restaurant_gmv_gross / COUNT(DISTINCT comandas pagas); null se 0 comandas pagas",
            source="pagamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="orders_mesa",
            label="Pedidos em mesa",
            value=modalities_total["mesa"],
            unit="count",
            data_quality="real",
            formula="COUNT(lancamentos WHERE comanda.tipo = 'Consumo no Local' AND comanda.mesa_id IS NOT NULL)",
            source="lancamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="orders_balcao",
            label="Pedidos no balcão",
            value=modalities_total["balcao"],
            unit="count",
            data_quality="real",
            formula="COUNT(lancamentos WHERE comanda.tipo = 'Consumo no Local' AND comanda.mesa_id IS NULL)",
            source="lancamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="orders_delivery",
            label="Pedidos em delivery",
            value=modalities_total["delivery"],
            unit="count",
            data_quality="real",
            formula="COUNT(lancamentos WHERE comanda.tipo IN ('Entrega', 'Delivery'))",
            source="lancamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="orders_retirada",
            label="Pedidos para retirada",
            value=modalities_total["retirada"],
            unit="count",
            data_quality="real",
            formula="COUNT(lancamentos WHERE comanda.tipo = 'Retirada')",
            source="lancamentos + comandas",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="inactive_active_tenants_14d",
            label="Restaurantes ativos sem pedidos há >= 14 dias",
            value=inactive_active_tenants_14d,
            unit="count",
            data_quality="real",
            formula="COUNT(tenants ativos onde ref_time - MAX(lancamentos.timestamp) >= 14 dias)",
            source="restaurantes + saas_subscriptions + lancamentos",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
    ]

    return {
        "domain": "operation",
        "period": {"start": start_utc.isoformat(), "end": end_utc.isoformat()},
        "tenantId": tenant_id,
        "updatedAt": updated_at,
        "metrics": metrics,
        "metricsByKey": {m["key"]: m for m in metrics},
        "breakdown": {
            "modalities": modalities_total,
            "canceledOrders": canceled_orders,
            "featureAdoption": feature_adoption,
            "tenantsEvaluated": len(tenant_rows),
        },
        "domainSeparation": {
            "belongsTo": "restaurants",
            "excludedFromKomaRevenue": True,
            "note": "GMV bruto dos restaurantes reflete vendas dos lojistas aos consumidores e nunca compõe a receita KÔMA.",
        },
        "rows": tenant_rows,
    }


# ---------------------------------------------------------------------------
# 4. RELIABILITY REPORT
# ---------------------------------------------------------------------------
def build_reliability_report(
    db: Session,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    start_utc, end_utc = _normalize_period(start_dt, end_dt)
    now_utc = dt.datetime.now(dt.timezone.utc)
    ref_time = min(now_utc, end_utc)
    updated_at = now_utc.isoformat()
    tenant_ids = _resolve_target_tenants(db, tenant_id)

    has_managed_devices = _table_exists(db, "managed_devices")
    has_app_releases = _table_exists(db, "device_app_releases")
    has_incident_states = _table_exists(db, "super_admin_incident_states")
    has_smartpos = _table_exists(db, "smartpos_payment_intents")

    print_jobs_total = 0
    print_jobs_failed = 0
    print_jobs_stale = 0
    mp_webhook_failures = 0
    online_intent_failures = 0
    smartpos_failures = 0
    outbox_failed = 0
    outbox_dead_letter = 0
    devices_offline = 0
    devices_outdated_count = 0
    devices_outdated_evaluable = False
    incidents_acknowledged = 0
    incidents_resolved = 0
    recurring_groups: dict[str, int] = {}
    tenant_rows: list[dict[str, Any]] = []

    stale_cutoff = ref_time - dt.timedelta(minutes=15)
    online_cutoff = now_utc - dt.timedelta(seconds=_ONLINE_DEVICE_SECONDS)

    latest_stable_versions: dict[tuple[str, str], tuple[str, int]] = {}
    if has_app_releases:
        rel_rows = db.execute(
            text(
                "SELECT app_name, platform, version, min_protocol_version "
                "FROM device_app_releases WHERE active = true AND channel = 'stable'"
            )
        ).mappings().all()
        for r in rel_rows:
            latest_stable_versions[(str(r["app_name"]), str(r["platform"]))] = (
                str(r["version"]),
                int(r["min_protocol_version"] or 1),
            )

    all_incidents = diagnose_all_incidents(db, tenant_ids=tenant_ids)
    stale_non_primary_ids = _stale_non_primary_agent_token_ids(db, tenant_ids, now_utc)
    active_non_phantom_incidents = [
        inc for inc in all_incidents if not _is_phantom_stale_agent(inc, stale_non_primary_ids)
    ]
    incidents_by_tenant: dict[int, list[Any]] = {}
    for inc in active_non_phantom_incidents:
        incidents_by_tenant.setdefault(int(inc.tenant_id), []).append(inc)
        grp = str(inc.action_type or inc.source.value)
        recurring_groups[grp] = recurring_groups.get(grp, 0) + 1

    incidents_open = 0

    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue

            t_pj_total = int(
                db.query(func.count(PrintJob.id))
                .filter(
                    PrintJob.restaurante_id == tid,
                    PrintJob.created_at >= start_utc,
                    PrintJob.created_at < end_utc,
                )
                .scalar()
                or 0
            )
            t_pj_failed = int(
                db.query(func.count(PrintJob.id))
                .filter(
                    PrintJob.restaurante_id == tid,
                    PrintJob.status == "failed",
                    PrintJob.created_at >= start_utc,
                    PrintJob.created_at < end_utc,
                )
                .scalar()
                or 0
            )
            t_pj_stale = int(
                db.query(func.count(PrintJob.id))
                .filter(
                    PrintJob.restaurante_id == tid,
                    PrintJob.status.in_(["pending", "claimed"]),
                    PrintJob.created_at >= start_utc,
                    PrintJob.created_at < end_utc,
                    PrintJob.created_at <= stale_cutoff,
                )
                .scalar()
                or 0
            )
            print_jobs_total += t_pj_total
            print_jobs_failed += t_pj_failed
            print_jobs_stale += t_pj_stale

            t_wh_fail = int(
                db.query(func.count(OnlinePaymentWebhookEvent.id))
                .filter(
                    OnlinePaymentWebhookEvent.restaurante_id == tid,
                    OnlinePaymentWebhookEvent.status == "failed",
                    OnlinePaymentWebhookEvent.received_at >= start_utc,
                    OnlinePaymentWebhookEvent.received_at < end_utc,
                )
                .scalar()
                or 0
            )
            t_intent_fail = int(
                db.query(func.count(OnlinePaymentIntent.id))
                .filter(
                    OnlinePaymentIntent.restaurante_id == tid,
                    OnlinePaymentIntent.status.in_(["rejected", "expired", "error"]),
                    OnlinePaymentIntent.created_at >= start_utc,
                    OnlinePaymentIntent.created_at < end_utc,
                )
                .scalar()
                or 0
            )
            t_smartpos_fail = int(
                db.query(func.count(SmartPosPaymentIntent.id))
                .filter(
                    SmartPosPaymentIntent.restaurante_id == tid,
                    SmartPosPaymentIntent.status.in_(["recusada", "expirada"]),
                    SmartPosPaymentIntent.criado_em >= start_utc,
                    SmartPosPaymentIntent.criado_em < end_utc,
                )
                .scalar()
                or 0
            ) if has_smartpos else 0

            mp_webhook_failures += t_wh_fail
            online_intent_failures += t_intent_fail
            smartpos_failures += t_smartpos_fail

            t_outbox_failed = int(
                db.query(func.count(IntegrationOutbox.id))
                .filter(
                    IntegrationOutbox.restaurante_id == tid,
                    IntegrationOutbox.status == "failed",
                    IntegrationOutbox.created_at >= start_utc,
                    IntegrationOutbox.created_at < end_utc,
                )
                .scalar()
                or 0
            )
            t_outbox_dlq = int(
                db.query(func.count(IntegrationOutbox.id))
                .filter(
                    IntegrationOutbox.restaurante_id == tid,
                    IntegrationOutbox.status == "dead_letter",
                    IntegrationOutbox.created_at >= start_utc,
                    IntegrationOutbox.created_at < end_utc,
                )
                .scalar()
                or 0
            )
            outbox_failed += t_outbox_failed
            outbox_dead_letter += t_outbox_dlq

            # Devices offline / outdated (managed_devices with fallback to print_agent_tokens)
            t_dev_offline = 0
            t_dev_outdated = 0
            if has_managed_devices:
                dev_rows = db.execute(
                    text(
                        "SELECT id, app_name, os_family, app_version, protocol_version, "
                        "link_state, observed_state, last_seen_at "
                        "FROM managed_devices WHERE restaurante_id = :tid AND link_state = 'active'"
                    ),
                    {"tid": tid},
                ).mappings().all()
                for dev in dev_rows:
                    devices_outdated_evaluable = True
                    seen = _as_utc(dev["last_seen_at"])
                    if dev["observed_state"] == "offline" or seen is None or seen < online_cutoff:
                        t_dev_offline += 1
                    plat = str(dev["os_family"] or "unknown")
                    app_name = str(dev["app_name"] or "")
                    ref_rel = latest_stable_versions.get((app_name, plat))
                    if ref_rel is not None:
                        target_ver, min_proto = ref_rel
                        if (dev["app_version"] and str(dev["app_version"]) != target_ver) or int(dev["protocol_version"] or 1) < min_proto:
                            t_dev_outdated += 1
                    elif int(dev["protocol_version"] or 1) < 2 and app_name in ("print-agent", "koma-print-agent"):
                        t_dev_outdated += 1
            else:
                agent_rows = (
                    db.query(PrintAgentToken)
                    .filter(PrintAgentToken.restaurante_id == tid, PrintAgentToken.ativo.is_(True))
                    .all()
                )
                for ag in agent_rows:
                    seen = _as_utc(ag.last_seen_at)
                    if seen is None or seen < online_cutoff:
                        t_dev_offline += 1

            devices_offline += t_dev_offline
            devices_outdated_count += t_dev_outdated

            t_inc_list = incidents_by_tenant.get(tid, [])
            t_open = len(t_inc_list)
            t_ack = 0
            t_res = 0
            if has_incident_states:
                state_rows = db.execute(
                    text(
                        "SELECT incident_key, group_key, state, updated_at "
                        "FROM super_admin_incident_states WHERE restaurante_id = :tid"
                    ),
                    {"tid": tid},
                ).mappings().all()
                state_map = {str(r["incident_key"]): str(r["state"]) for r in state_rows}
                t_open = 0
                for inc in t_inc_list:
                    st = state_map.get(inc.id, "open")
                    if st == "acknowledged":
                        t_ack += 1
                    elif st == "resolved":
                        t_res += 1
                    else:
                        t_open += 1
                # Count resolved states in period even if no longer actively firing
                for sr in state_rows:
                    if sr["state"] == "resolved" and _in_period(sr["updated_at"], start_utc, end_utc):
                        if not any(inc.id == sr["incident_key"] for inc in t_inc_list):
                            t_res += 1
                    elif sr["state"] == "acknowledged":
                        if not any(inc.id == sr["incident_key"] for inc in t_inc_list):
                            t_ack += 1
                    if sr["group_key"]:
                        gk = str(sr["group_key"])
                        recurring_groups[gk] = max(recurring_groups.get(gk, 0), 1)

            incidents_open += t_open
            incidents_acknowledged += t_ack
            incidents_resolved += t_res

            tenant_rows.append(
                {
                    "tenantId": str(tid),
                    "tenantName": rest.nome,
                    "printJobsFailed": t_pj_failed,
                    "printJobsStale": t_pj_stale,
                    "paymentFailures": t_wh_fail + t_intent_fail + t_smartpos_fail,
                    "outboxFailures": t_outbox_failed + t_outbox_dlq,
                    "devicesOffline": t_dev_offline,
                    "incidentsOpen": t_open,
                }
            )

    print_failure_rate: float | None = None
    if print_jobs_total > 0:
        print_failure_rate = round((print_jobs_failed / print_jobs_total) * 100.0, 2)

    recurring_incident_groups_count = sum(1 for count in recurring_groups.values() if count >= 2)
    payment_failures_total = mp_webhook_failures + online_intent_failures + smartpos_failures
    outbox_failures_total = outbox_failed + outbox_dead_letter

    metrics = [
        _metric(
            key="print_jobs_failed",
            label="Trabalhos de impressão com falha",
            value=print_jobs_failed,
            unit="count",
            data_quality="real",
            formula="COUNT(print_jobs WHERE status = 'failed' no período)",
            source="print_jobs",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="print_jobs_stale",
            label="Trabalhos de impressão retidos (>15 min)",
            value=print_jobs_stale,
            unit="count",
            data_quality="real",
            formula="COUNT(print_jobs WHERE status IN ('pending', 'claimed') e idade >= 15 min)",
            source="print_jobs",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="print_failure_rate_percent",
            label="Taxa de falha de impressão",
            value=print_failure_rate,
            unit="percent",
            data_quality="real" if print_failure_rate is not None else "unavailable",
            formula="(print_jobs_failed / print_jobs_total) * 100; null se 0 trabalhos no período",
            source="print_jobs",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="payment_failures_total",
            label="Falhas em pagamentos online e SmartPOS",
            value=payment_failures_total,
            unit="count",
            data_quality="real",
            formula="OnlinePaymentWebhookEvent(failed) + OnlinePaymentIntent(rejected|expired|error) + SmartPosPaymentIntent(recusada|expirada)",
            source="online_payment_webhook_events + online_payment_intents + smartpos_payment_intents",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="outbox_failed_dead_letter",
            label="Eventos Outbox falhos ou em dead-letter",
            value=outbox_failures_total,
            unit="count",
            data_quality="real",
            formula="COUNT(integration_outbox WHERE status IN ('failed', 'dead_letter') no período)",
            source="integration_outbox",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="incidents_open",
            label="Incidentes abertos (sem agentes fantasmas antigos)",
            value=incidents_open,
            unit="count",
            data_quality="real",
            formula="COUNT(incidentes diagnosticados ativos excluindo agentes secundários offline > 7d)",
            source="incident_service" + (" + super_admin_incident_states" if has_incident_states else ""),
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="incidents_acknowledged",
            label="Incidentes reconhecidos",
            value=incidents_acknowledged if has_incident_states else None,
            unit="count",
            data_quality="real" if has_incident_states else "unavailable",
            formula="COUNT(super_admin_incident_states WHERE state = 'acknowledged')",
            source="super_admin_incident_states" if has_incident_states else "super_admin_incident_states (tabela ausente)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="incidents_resolved",
            label="Incidentes resolvidos",
            value=incidents_resolved if has_incident_states else None,
            unit="count",
            data_quality="real" if has_incident_states else "unavailable",
            formula="COUNT(super_admin_incident_states WHERE state = 'resolved')",
            source="super_admin_incident_states" if has_incident_states else "super_admin_incident_states (tabela ausente)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="recurring_incident_groups",
            label="Grupos de incidentes reincidentes",
            value=recurring_incident_groups_count,
            unit="count",
            data_quality="real",
            formula="COUNT(grupos de causa com >= 2 ocorrências)",
            source="incident_service",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="devices_offline",
            label="Equipamentos ativos offline (>90s)",
            value=devices_offline,
            unit="count",
            data_quality="real",
            formula="COUNT(dispositivos ativos com observed_state = 'offline' ou last_seen_at < now - 90s)",
            source="managed_devices" if has_managed_devices else "print_agent_tokens (fallback)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="devices_outdated",
            label="Equipamentos desatualizados",
            value=devices_outdated_count if (has_managed_devices and devices_outdated_evaluable) else None,
            unit="count",
            data_quality="real" if (has_managed_devices and devices_outdated_evaluable) else "unavailable",
            formula="COUNT(managed_devices ativos abaixo da release stable ou protocol_version < 2); indisponível sem managed_devices",
            source="managed_devices + device_app_releases" if has_managed_devices else "print_agent_tokens (sem versão de app)",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
    ]

    return {
        "domain": "reliability",
        "period": {"start": start_utc.isoformat(), "end": end_utc.isoformat()},
        "tenantId": tenant_id,
        "updatedAt": updated_at,
        "metrics": metrics,
        "metricsByKey": {m["key"]: m for m in metrics},
        "breakdown": {
            "printJobs": {
                "total": print_jobs_total,
                "failed": print_jobs_failed,
                "stale": print_jobs_stale,
            },
            "payments": {
                "webhookFailures": mp_webhook_failures,
                "onlineIntentFailures": online_intent_failures,
                "smartposFailures": smartpos_failures,
            },
            "outbox": {
                "failed": outbox_failed,
                "deadLetter": outbox_dead_letter,
            },
            "recurringGroups": recurring_groups,
            "deviceSource": "managed_devices" if has_managed_devices else "print_agent_tokens_fallback",
        },
        "rows": tenant_rows,
    }


# ---------------------------------------------------------------------------
# 5. SUPPORT REPORT
# ---------------------------------------------------------------------------
def build_support_report(
    db: Session,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    start_utc, end_utc = _normalize_period(start_dt, end_dt)
    now_utc = dt.datetime.now(dt.timezone.utc)
    updated_at = now_utc.isoformat()
    tenant_ids = _resolve_target_tenants(db, tenant_id)

    has_investigations = _table_exists(db, "support_investigations")
    has_sessions = _table_exists(db, "support_sessions")
    has_feedback = _table_exists(db, "customer_support_feedback")
    has_audit = _table_exists(db, "super_admin_audit_logs")
    has_incident_states = _table_exists(db, "super_admin_incident_states")

    diagnosed_count = 0
    resolved_with_evidence_count = 0
    causes_counter: dict[str, int] = {}
    playbook_actions_count = 0
    manual_interventions_count = 0
    feedback_total = 0
    feedback_by_status = {"new": 0, "read": 0, "resolved": 0}
    feedback_by_kind = {"question": 0, "suggestion": 0, "complaint": 0, "problem": 0}
    tenant_rows: list[dict[str, Any]] = []

    if has_investigations and tenant_id is None:
        global_invs = (
            db.query(SupportInvestigation)
            .filter(
                SupportInvestigation.restaurante_id.is_(None),
                SupportInvestigation.created_at >= start_utc,
                SupportInvestigation.created_at < end_utc,
            )
            .all()
        )
        for inv in global_invs:
            diagnosed_count += 1
            if inv.status == "completed" and isinstance(inv.agent_result, dict) and inv.agent_result:
                resolved_with_evidence_count += 1
            cause_key = f"{inv.domain}:{inv.evidence_status or 'unclassified'}"
            causes_counter[cause_key] = causes_counter.get(cause_key, 0) + int(inv.occurrence_count or 1)

    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue

            t_diag = 0
            t_resolved_ev = 0
            t_playbooks = 0
            t_manual = 0
            t_feedbacks = 0

            if has_investigations:
                invs = (
                    db.query(SupportInvestigation)
                    .filter(
                        SupportInvestigation.restaurante_id == tid,
                        SupportInvestigation.created_at >= start_utc,
                        SupportInvestigation.created_at < end_utc,
                    )
                    .all()
                )
                for inv in invs:
                    t_diag += 1
                    if inv.status == "completed" and isinstance(inv.agent_result, dict) and inv.agent_result:
                        t_resolved_ev += 1
                    cause_key = f"{inv.domain}:{inv.evidence_status or 'unclassified'}"
                    causes_counter[cause_key] = causes_counter.get(cause_key, 0) + int(inv.occurrence_count or 1)

            if has_incident_states:
                inc_rows = db.execute(
                    text(
                        "SELECT group_key, state, resolution_evidence, resolved_at "
                        "FROM super_admin_incident_states WHERE restaurante_id = :tid"
                    ),
                    {"tid": tid},
                ).mappings().all()
                for ir in inc_rows:
                    if ir["group_key"]:
                        gk = f"incident:{ir['group_key']}"
                        causes_counter[gk] = causes_counter.get(gk, 0) + 1
                    if (
                        ir["state"] == "resolved"
                        and str(ir["resolution_evidence"] or "").strip()
                        and _in_period(ir["resolved_at"], start_utc, end_utc)
                    ):
                        t_resolved_ev += 1

            if has_sessions:
                sessions_count = int(
                    db.query(func.count(SupportSession.id))
                    .filter(
                        SupportSession.restaurante_id == tid,
                        SupportSession.started_at >= start_utc,
                        SupportSession.started_at < end_utc,
                    )
                    .scalar()
                    or 0
                )
                t_manual += sessions_count

            if has_audit:
                audits = (
                    db.query(SuperAdminAuditLog.action)
                    .filter(
                        SuperAdminAuditLog.restaurante_id == tid,
                        SuperAdminAuditLog.created_at >= start_utc,
                        SuperAdminAuditLog.created_at < end_utc,
                    )
                    .all()
                )
                for (act,) in audits:
                    act_upper = str(act or "").upper()
                    if act_upper.startswith("SUPERADMIN_PLAYBOOK") or act_upper in (
                        "SUPERADMIN_INCIDENT_ACTION",
                        "REMOTE_COMMAND_ISSUED",
                        "REMOTE_COMMAND_AUTO",
                    ):
                        t_playbooks += 1
                    elif act_upper != "SUPERADMIN_SUPPORT_SESSION_START":
                        # Session start is already counted via SupportSession
                        t_manual += 1

            if has_feedback:
                fb_rows = (
                    db.query(CustomerSupportFeedback.kind, CustomerSupportFeedback.status)
                    .filter(
                        CustomerSupportFeedback.restaurante_id == tid,
                        CustomerSupportFeedback.created_at >= start_utc,
                        CustomerSupportFeedback.created_at < end_utc,
                    )
                    .all()
                )
                for fb_kind, fb_status in fb_rows:
                    t_feedbacks += 1
                    feedback_total += 1
                    k = str(fb_kind or "")
                    s = str(fb_status or "")
                    if k in feedback_by_kind:
                        feedback_by_kind[k] += 1
                    if s in feedback_by_status:
                        feedback_by_status[s] += 1

            diagnosed_count += t_diag
            resolved_with_evidence_count += t_resolved_ev
            playbook_actions_count += t_playbooks
            manual_interventions_count += t_manual

            tenant_rows.append(
                {
                    "tenantId": str(tid),
                    "tenantName": rest.nome,
                    "diagnosedCount": t_diag,
                    "resolvedWithEvidenceCount": t_resolved_ev,
                    "playbookActionsCount": t_playbooks,
                    "manualInterventionsCount": t_manual,
                    "customerFeedbacksCount": t_feedbacks,
                }
            )

    resolution_rate: float | None = None
    if diagnosed_count > 0:
        resolution_rate = round((resolved_with_evidence_count / diagnosed_count) * 100.0, 2)

    feedback_resolution_rate: float | None = None
    if feedback_total > 0:
        feedback_resolution_rate = round((feedback_by_status["resolved"] / feedback_total) * 100.0, 2)

    sorted_causes = [
        {"cause": cause, "occurrences": count}
        for cause, count in sorted(causes_counter.items(), key=lambda item: (-item[1], item[0]))
    ]
    recurring_causes_count = sum(1 for item in sorted_causes if item["occurrences"] >= 2)

    metrics = [
        _metric(
            key="problems_diagnosed",
            label="Problemas diagnosticados",
            value=diagnosed_count if has_investigations else None,
            unit="count",
            data_quality="real" if has_investigations else "unavailable",
            formula="COUNT(support_investigations criadas no período)",
            source="support_investigations",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="problems_resolved_with_evidence",
            label="Problemas resolvidos com evidência",
            value=resolved_with_evidence_count,
            unit="count",
            data_quality="real",
            formula="COUNT(support_investigations completed com agent_result + incidentes resolvidos com resolution_evidence)",
            source="support_investigations" + (" + super_admin_incident_states" if has_incident_states else ""),
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="evidence_resolution_rate_percent",
            label="Taxa de resolução com evidência",
            value=resolution_rate,
            unit="percent",
            data_quality="real" if resolution_rate is not None else "unavailable",
            formula="(problems_resolved_with_evidence / problems_diagnosed) * 100; null se 0 diagnosticados",
            source="support_investigations + super_admin_incident_states",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="recurring_causes_count",
            label="Causas recorrentes agrupadas (>= 2 ocorrências)",
            value=recurring_causes_count,
            unit="count",
            data_quality="real",
            formula="COUNT(grupos de causa com soma de ocorrências >= 2)",
            source="support_investigations" + (" + super_admin_incident_states" if has_incident_states else ""),
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="playbook_actions_count",
            label="Ações de playbooks e automáticas",
            value=playbook_actions_count if has_audit else None,
            unit="count",
            data_quality="real" if has_audit else "unavailable",
            formula="COUNT(super_admin_audit_logs de playbooks e ações corretivas automáticas no período)",
            source="super_admin_audit_logs",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="manual_interventions_count",
            label="Intervenções manuais e sessões de suporte",
            value=manual_interventions_count if (has_sessions or has_audit) else None,
            unit="count",
            data_quality="real" if (has_sessions or has_audit) else "unavailable",
            formula="COUNT(support_sessions iniciadas + super_admin_audit_logs manuais no período)",
            source="support_sessions + super_admin_audit_logs",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="customer_feedbacks_total",
            label="Feedbacks e chamados de clientes",
            value=feedback_total if has_feedback else None,
            unit="count",
            data_quality="real" if has_feedback else "unavailable",
            formula="COUNT(customer_support_feedback no período)",
            source="customer_support_feedback",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
        _metric(
            key="customer_feedback_resolution_rate_percent",
            label="Taxa de resolução de feedbacks de clientes",
            value=feedback_resolution_rate,
            unit="percent",
            data_quality="real" if feedback_resolution_rate is not None else "unavailable",
            formula="(feedbacks resolved / customer_feedbacks_total) * 100; null se 0 feedbacks",
            source="customer_support_feedback",
            start_dt=start_utc,
            end_dt=end_utc,
            updated_at=updated_at,
        ),
    ]

    return {
        "domain": "support",
        "period": {"start": start_utc.isoformat(), "end": end_utc.isoformat()},
        "tenantId": tenant_id,
        "updatedAt": updated_at,
        "metrics": metrics,
        "metricsByKey": {m["key"]: m for m in metrics},
        "breakdown": {
            "recurringCauses": sorted_causes,
            "interventions": {
                "playbooksAndAutomated": playbook_actions_count,
                "manualAndSessions": manual_interventions_count,
            },
            "customerFeedback": {
                "total": feedback_total,
                "byStatus": feedback_by_status,
                "byKind": feedback_by_kind,
            },
        },
        "rows": tenant_rows,
    }


def build_report(
    db: Session,
    domain: str,
    start_dt: dt.datetime | None = None,
    end_dt: dt.datetime | None = None,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    builders = {
        "business": build_business_report,
        "activation": build_activation_report,
        "operation": build_operation_report,
        "reliability": build_reliability_report,
        "support": build_support_report,
    }
    builder = builders.get(domain)
    if builder is None:
        raise ReportValidationError(f"Domínio de relatório inválido: '{domain}'.")
    return builder(db, start_dt=start_dt, end_dt=end_dt, tenant_id=tenant_id)


# ---------------------------------------------------------------------------
# CSV EXPORT (UTF-8 BOM + anti-CSV-injection)
# ---------------------------------------------------------------------------
def _sanitize_csv_cell(value: Any) -> str:
    if value is None:
        return ""
    text_val = str(value)
    stripped = text_val.lstrip(" ")
    if text_val.startswith(_FORMULA_PREFIXES) or stripped.startswith(("=", "+", "-", "@")):
        return f"'{text_val}"
    return text_val


def export_report_csv(domain: str, report_payload: dict[str, Any]) -> str:
    """Gera CSV UTF-8 com BOM seguro contra CSV injection."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")

    header = [
        "section",
        "key",
        "label",
        "value",
        "unit",
        "data_quality",
        "formula",
        "source",
        "period_start",
        "period_end",
        "updated_at",
    ]
    writer.writerow([_sanitize_csv_cell(col) for col in header])

    for metric in report_payload.get("metrics") or []:
        period = metric.get("period") or {}
        val = metric.get("value")
        display_val = "Indisponível" if val is None else val
        row = [
            f"{domain}:metric",
            metric.get("key"),
            metric.get("label"),
            display_val,
            metric.get("unit"),
            metric.get("dataQuality"),
            metric.get("formula"),
            metric.get("source"),
            period.get("start"),
            period.get("end"),
            metric.get("updatedAt"),
        ]
        writer.writerow([_sanitize_csv_cell(cell) for cell in row])

    rows = report_payload.get("rows") or []
    if rows:
        row_keys = list(rows[0].keys())
        writer.writerow([])
        writer.writerow([_sanitize_csv_cell("detail_section"), *[_sanitize_csv_cell(k) for k in row_keys]])
        for item in rows:
            writer.writerow([
                _sanitize_csv_cell(f"{domain}:row"),
                *[_sanitize_csv_cell(item.get(k)) for k in row_keys],
            ])

    return "\ufeff" + buf.getvalue()


# ---------------------------------------------------------------------------
# OVERVIEW ACTION QUEUE ("O que exige ação hoje")
# ---------------------------------------------------------------------------
def _format_ptbr_date(raw_value: Any) -> str:
    if not raw_value:
        return "não definido"
    parsed = _as_utc(raw_value)
    if parsed is not None:
        return parsed.astimezone(REPORT_TIMEZONE).strftime("%d/%m/%Y")
    return str(raw_value)


def _humanize_overview_incident(inc: Any) -> tuple[str, str]:
    tenant_prefix = f"#{inc.tenant_id} {inc.tenant_name}"
    src = str(getattr(getattr(inc, "source", None), "value", getattr(inc, "source", "")) or "").lower()
    raw_title = str(getattr(inc, "title", "") or "")
    raw_detail = str(getattr(inc, "detail", "") or "")
    evidence = getattr(inc, "evidence", None) or {}

    if src == "print":
        destino = evidence.get("destino") or evidence.get("destination") or "produção"
        if "sem heartbeat" in raw_title.lower() or "offline" in raw_title.lower():
            return (
                f"{tenant_prefix}: impressora sem resposta",
                f"O agente de impressão de {inc.tenant_name} não envia sinal há mais de 10 minutos.",
            )
        return (
            f"{tenant_prefix}: falha ao imprimir ({destino})",
            f"Um pedido não conseguiu ser impresso em {inc.tenant_name}. Verifique o agente ou reimprima.",
        )

    if src == "outbox":
        return (
            f"{tenant_prefix}: falha de integração",
            "Uma notificação externa não foi entregue. Abra o diagnóstico se o restaurante relatar atraso.",
        )

    if src in ("billing", "saas_billing"):
        return f"{tenant_prefix}: pendência financeira", raw_detail

    return f"{tenant_prefix}: {raw_title}", raw_detail


def _is_overview_actionable_incident(inc: Any, *, active_tenant_ids: set[int], now_utc: dt.datetime) -> bool:
    if int(inc.tenant_id) not in active_tenant_ids:
        return False

    src = str(getattr(getattr(inc, "source", None), "value", getattr(inc, "source", "")) or "").lower()
    evidence = getattr(inc, "evidence", None) or {}
    raw_title = str(getattr(inc, "title", "") or "").lower()

    # Ignora dead_letter de aviso ao cliente com 0 tentativas (expirado/revogado intencionalmente)
    if src == "outbox":
        ev_status = str(evidence.get("status") or "").lower()
        ev_name = str(evidence.get("event_name") or "").lower()
        attempts = int(evidence.get("attempts") or 0)
        if ev_status == "dead_letter" and (attempts == 0 or "whatsapp.customer_status" in ev_name):
            return False

    # Ignora incidentes antigos (> 7 dias) para não poluir a fila "O que exige ação hoje"
    detected_dt = _as_utc(getattr(inc, "detected_at", None))
    if detected_dt is not None and (now_utc - detected_dt) > dt.timedelta(days=7):
        return False

    # Evita duplicar falha de agente sem heartbeat não-primário/antigo:
    # dispositivos/agentes primários offline já são reportados na seção dedicada abaixo.
    if src == "print" and "sem heartbeat" in raw_title:
        return False

    return True


def build_overview_action_queue(db: Session, *, include_test: bool = False) -> dict[str, Any]:
    now_utc = dt.datetime.now(dt.timezone.utc)
    tenant_ids = _discover_restaurant_ids(db)
    items: list[dict[str, Any]] = []

    has_direct_pix = _table_exists(db, "direct_pix_fee_invoices")
    has_saas_sub = _table_exists(db, "saas_subscriptions")
    has_managed_devices = _table_exists(db, "managed_devices")
    has_owner_finance = _table_exists(db, "super_admin_finance_months", schema=FINANCE_SCHEMA)
    has_signups = _table_exists(db, "restaurant_signups")

    online_cutoff = now_utc - dt.timedelta(seconds=_ONLINE_DEVICE_SECONDS)

    active_tenant_ids: set[int] = set()
    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue
            acct_type = str(getattr(rest, "account_type", "real") or "real").lower()
            if not include_test and acct_type != "real":
                continue
            if str(getattr(rest, "saas_status", "active") or "active").lower() not in {"cancelled", "canceled", "archived", "deleted"}:
                active_tenant_ids.add(int(tid))

    # 1. Active incidents (excluding phantom stale agents, noisy outbox dead-letters and already-resolved incidents)
    all_incidents = diagnose_all_incidents(db, tenant_ids=tenant_ids)
    stale_non_primary_ids = _stale_non_primary_agent_token_ids(db, tenant_ids, now_utc)
    resolved_by_tenant: dict[int, set[str]] = {}
    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            resolved_by_tenant[tid] = _resolved_incident_keys_for_tenant(db, tid)

    for inc in all_incidents:
        if _is_phantom_stale_agent(inc, stale_non_primary_ids):
            continue
        if inc.id in resolved_by_tenant.get(int(inc.tenant_id), set()):
            continue
        if not _is_overview_actionable_incident(inc, active_tenant_ids=active_tenant_ids, now_utc=now_utc):
            continue
        if inc.severity in (IncidentSeverity.CRITICAL, IncidentSeverity.HIGH):
            human_title, human_detail = _humanize_overview_incident(inc)
            items.append(
                {
                    "id": f"incident:{inc.id}",
                    "category": "critical_incident",
                    "severity": inc.severity.value,
                    "tenantId": str(inc.tenant_id),
                    "tenantName": inc.tenant_name,
                    "title": human_title,
                    "detail": human_detail,
                    "actionLabel": "Ver operação",
                    "targetArea": "support",
                }
            )

    # 2. Per-tenant SaaS billing overdue/due soon, primary offline devices, onboarding awaiting release
    for tid in tenant_ids:
        with tenant_session_scope(db, tid):
            rest = db.query(Restaurante).filter(Restaurante.id == tid).one_or_none()
            if rest is None:
                continue
            if not include_test and str(getattr(rest, "account_type", "real") or "real").lower() != "real":
                continue
            sub = (
                db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).one_or_none()
                if has_saas_sub
                else None
            )

            if has_saas_sub and has_direct_pix:
                summary = billing_summary(
                    db,
                    tid,
                    now=now_utc,
                    subscription_row=(sub, rest.billing_mode) if sub is not None else None,
                )
                b_status = summary.get("status")
                if b_status in ("restricted", "overdue", "due_soon"):
                    sev = "critical" if b_status == "restricted" else ("high" if b_status == "overdue" else "medium")
                    pt_status = {
                        "restricted": "Acesso restrito",
                        "overdue": "Mensalidade vencida",
                        "due_soon": "Vencimento próximo",
                    }.get(b_status, b_status)
                    total_open_val = float(summary.get("total_open") or 0)
                    due_text = _format_ptbr_date(summary.get("due_at"))
                    detail_text = (
                        f"Operação restrita (vencimento em {due_text}). Verifique o plano ou libere dias."
                        if total_open_val <= 0 and b_status == "restricted"
                        else f"Saldo em aberto: R$ {summary.get('total_open', '0.00')} · Vencimento: {due_text}."
                    )
                    items.append(
                        {
                            "id": f"billing:{tid}:{b_status}",
                            "category": "saas_billing",
                            "severity": sev,
                            "tenantId": str(tid),
                            "tenantName": rest.nome,
                            "title": f"#{tid} {rest.nome}: {pt_status}",
                            "detail": detail_text,
                            "actionLabel": "Gerenciar cobrança",
                            "targetArea": "finance",
                        }
                    )

            if sub is not None and sub.status == "onboarding" and rest.saas_status == "active":
                items.append(
                    {
                        "id": f"onboarding_review:{tid}",
                        "category": "signup_review",
                        "severity": "medium",
                        "tenantId": str(tid),
                        "tenantName": rest.nome,
                        "title": f"Implantação aguardando revisão/trial: {rest.nome}",
                        "detail": f"Restaurante #{tid} está em preparação (status=onboarding) aguardando conclusão ou liberação.",
                        "actionLabel": "Revisar implantação",
                        "targetArea": "commercial",
                    }
                )

            if has_managed_devices and tid in active_tenant_ids:
                prim_rows = db.execute(
                    text(
                        "SELECT id, friendly_name, device_type, observed_state, last_seen_at "
                        "FROM managed_devices "
                        "WHERE restaurante_id = :tid AND link_state = 'active' AND is_primary = true"
                    ),
                    {"tid": tid},
                ).mappings().all()
                for dev in prim_rows:
                    seen = _as_utc(dev["last_seen_at"])
                    if dev["observed_state"] == "offline" or seen is None or seen < online_cutoff:
                        items.append(
                            {
                                "id": f"primary_device_offline:{tid}:{dev['id']}",
                                "category": "primary_device_offline",
                                "severity": "high",
                                "tenantId": str(tid),
                                "tenantName": rest.nome,
                                "title": f"#{tid} {rest.nome}: dispositivo principal offline ({dev['friendly_name']})",
                                "detail": f"Equipamento principal ({dev['device_type']}) sem sinal recente.",
                                "actionLabel": "Ver dispositivo",
                                "targetArea": "devices",
                            }
                        )
            elif tid in active_tenant_ids:
                prim_agents = (
                    db.query(PrintAgentToken)
                    .filter(
                        PrintAgentToken.restaurante_id == tid,
                        PrintAgentToken.ativo.is_(True),
                        PrintAgentToken.is_primary.is_(True),
                    )
                    .all()
                )
                for ag in prim_agents:
                    seen = _as_utc(ag.last_seen_at)
                    if seen is None or seen < online_cutoff:
                        items.append(
                            {
                                "id": f"primary_agent_offline:{tid}:{ag.id}",
                                "category": "primary_device_offline",
                                "severity": "high",
                                "tenantId": str(tid),
                                "tenantName": rest.nome,
                                "title": f"#{tid} {rest.nome}: impressora principal offline",
                                "detail": f"Agente principal de impressão ({ag.agent_id}) sem sinal recente.",
                                "actionLabel": "Ver impressão",
                                "targetArea": "devices",
                            }
                        )

    # 3. Pre-tenant signups awaiting review (no PII)
    if has_signups and _table_exists(db, "contract_acceptances") and _table_exists(db, "saas_billing_setups") and _table_exists(db, "restaurant_contract_acceptances"):
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            try:
                signup_rows = db.execute(text("SELECT * FROM koma_internal.list_signups_for_admin()")).mappings().all()
            except Exception:
                signup_rows = []
        else:
            signup_rows = db.execute(
                text(
                    "SELECT s.id, c.protocol, b.status AS billing_status, l.restaurante_id "
                    "FROM restaurant_signups s "
                    "LEFT JOIN contract_acceptances c ON c.request_id = s.id "
                    "LEFT JOIN saas_billing_setups b ON b.protocol = c.protocol "
                    "LEFT JOIN restaurant_contract_acceptances l ON l.acceptance_id = c.id "
                    "WHERE s.expires_at > CURRENT_TIMESTAMP"
                )
            ).mappings().all()
        for row in signup_rows:
            if row.get("restaurante_id") is not None:
                continue
            b_status = row.get("billing_status")
            if b_status in ("ready", "failed"):
                proto = row.get("protocol") or str(row.get("id"))[:8]
                items.append(
                    {
                        "id": f"signup_pending:{row.get('id')}",
                        "category": "signup_review",
                        "severity": "high" if b_status == "failed" else "medium",
                        "tenantId": None,
                        "tenantName": None,
                        "title": f"Cadastro {proto} aguardando revisão ({b_status})",
                        "detail": "Inscrição concluída sem tenant ativado ou com falha na etapa de cobrança.",
                        "actionLabel": "Abrir cadastros",
                        "targetArea": "commercial",
                    }
                )

    # 4. Pending company costs for current month
    if has_owner_finance:
        current_period = now_utc.astimezone(REPORT_TIMEZONE).strftime("%Y-%m")
        month_row = db.get(OwnerFinanceMonth, current_period)
        unknown_cats = (
            list(COST_CATEGORIES)
            if month_row is None or not isinstance(month_row.costs, dict)
            else [cat for cat in COST_CATEGORIES if month_row.costs.get(cat) is None]
        )
        if unknown_cats:
            items.append(
                {
                    "id": f"company_costs:{current_period}",
                    "category": "pending_company_costs",
                    "severity": "medium",
                    "tenantId": None,
                    "tenantName": "KÔMA Empresa",
                    "title": f"Custos da empresa pendentes ({current_period})",
                    "detail": f"Categorias sem lançamento: {', '.join(unknown_cats)}. Margem real permanece indisponível até preenchimento.",
                    "actionLabel": "Lançar custos do mês",
                    "targetArea": "finance",
                }
            )

    severity_rank = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    items.sort(key=lambda item: (severity_rank.get(item["severity"], 99), item["category"], item["id"]))

    by_category: dict[str, int] = {}
    for item in items:
        cat = item["category"]
        by_category[cat] = by_category.get(cat, 0) + 1

    return {
        "generatedAt": now_utc.isoformat(),
        "total": len(items),
        "byCategory": by_category,
        "items": items,
    }
