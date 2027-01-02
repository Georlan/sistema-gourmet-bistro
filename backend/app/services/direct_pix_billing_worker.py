"""Hourly billing maintenance for an explicit deployment tenant allowlist."""
import asyncio
import datetime as dt
import logging
import os
from zoneinfo import ZoneInfo
from sqlalchemy import func, or_

from .saas_billing_provider import saas_checkout_cutover_enabled

logger = logging.getLogger('koma.direct_pix_billing')
_RECONCILIATION_BATCH_SIZE = 5
_commercial_scope_cursor = 0
_LAST_RECONCILIATION = 'last_auto_reconciliation_at'


def maintain_tenant(db, tenant, *, now=None):
    from ..models import DirectPixFeeInvoice, DirectPixReceipt, OnlinePaymentIntent, RestaurantDirectPixConfig
    from ..saas_billing_models import SaaSSubscription
    from .direct_pix_billing import close_month, utc
    from .signup_notifications import enqueue_billing_owner
    now = now or dt.datetime.now(dt.timezone.utc)
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tenant).one_or_none()
    config = db.query(RestaurantDirectPixConfig).filter(RestaurantDirectPixConfig.restaurante_id == tenant).one_or_none()
    # Do not bill an incomplete onboarding or invent a pre-trial due date.
    if sub is None or sub.trial_started_at is None:
        return
    if config is None:
        remind_subscription(db, tenant, sub, now)
        return
    local_now = now.astimezone(ZoneInfo('America/Fortaleza'))
    first = db.query(func.min(DirectPixReceipt.confirmed_at)).join(
        OnlinePaymentIntent, OnlinePaymentIntent.id == DirectPixReceipt.intent_id).filter(
        DirectPixReceipt.restaurante_id == tenant, DirectPixReceipt.invoice_id.is_(None),
        OnlinePaymentIntent.restaurante_id == tenant,
        or_(OnlinePaymentIntent.fee_settlement.is_(None), OnlinePaymentIntent.fee_settlement != 'test')).scalar()
    latest = db.query(func.max(DirectPixFeeInvoice.period)).filter(DirectPixFeeInvoice.restaurante_id == tenant).scalar()
    if str(sub.status or '').strip().lower() == 'canceled' and first is None:
        return
    if first:
        start = utc(first).astimezone(ZoneInfo('America/Fortaleza')).replace(day=1)
    elif latest:
        start = dt.datetime.strptime(latest, '%Y-%m').replace(tzinfo=ZoneInfo('America/Fortaleza'))
        start = (start.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    else:
        start = utc(sub.trial_started_at).astimezone(ZoneInfo('America/Fortaleza')).replace(day=1)
    end = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    start = start.replace(hour=0, minute=0, second=0, microsecond=0)
    count = 0
    while start < end and count < 24:
        close_month(db, restaurant_id=tenant, period=start.strftime('%Y-%m'))
        start = (start.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
        count += 1
    rows = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tenant,
        DirectPixFeeInvoice.status == 'open', DirectPixFeeInvoice.due_at.isnot(None)).all()
    for row in rows:
        due = utc(row.due_at)
        event = 'overdue' if now > due else 'due_soon' if now >= due - dt.timedelta(days=3) else None
        if event:
            enqueue_billing_owner(db, tenant_id=tenant, invoice_id=row.id, period=row.period,
                event=event, amount=row.fees + row.subscription_amount)

    remind_subscription(db, tenant, sub, now)


def remind_subscription(db, tenant, sub, now):
    from ..models import DirectPixFeeInvoice
    from .direct_pix_billing import utc
    from .signup_notifications import enqueue_billing_owner
    due = utc(sub.current_period_end) or utc(sub.trial_ends_at)
    if due and sub.status in {'active','trialing','past_due'}:
        event = 'overdue' if now > due else 'due_soon' if now >= due - dt.timedelta(days=3) else None
        consolidated = db.query(DirectPixFeeInvoice.id).filter(DirectPixFeeInvoice.restaurante_id == tenant,
            DirectPixFeeInvoice.subscription_amount > 0, DirectPixFeeInvoice.subscription_due_at == due).first()
        if event and not consolidated:
            from .billing_service import (
                FounderPriceConflictError,
                resolve_tenant_subscription_price,
                tenant_commercial_terms,
            )
            amount = None
            try:
                amount = resolve_tenant_subscription_price(db, tenant, subscription=sub).amount
            except FounderPriceConflictError:
                logger.warning('Skipping billing reminder due to Founder price conflict tenant=%s', tenant)
                return
            except Exception:
                terms = tenant_commercial_terms(db, tenant)
                amount = terms.billing_amount if terms else None
            if amount is not None and amount > 0:
                enqueue_billing_owner(db, tenant_id=tenant, invoice_id=f'subscription-{due:%Y%m%d}',
                    period=due.strftime('%Y-%m'), event=event, amount=amount)


def _auto_billing_enabled() -> bool:
    return (
        saas_checkout_cutover_enabled()
        and os.getenv('KOMA_SAAS_AUTO_BILLING_ENABLED', 'false').strip().lower() == 'true'
        and os.getenv('KOMA_SAAS_ASAAS_ENABLED', 'false').strip().lower() == 'true'
        and os.getenv('KOMA_SAAS_BILLING_PROVIDER', 'asaas').strip().lower() == 'asaas'
    )


def reconcile_tenant_invoices(db, tenant, *, now):
    from ..models import DirectPixFeeInvoice
    from .saas_asaas_billing import reconcile_asaas_invoice_status, recover_missed_asaas_events

    try:
        recover_missed_asaas_events(db, restaurant_id=tenant, now=now)
    except Exception:
        db.rollback()
        logger.warning('Asaas missed-event recovery deferred tenant=%s', tenant)

    last_checked = DirectPixFeeInvoice.payment_payload[_LAST_RECONCILIATION].as_string()
    invoice_ids = [
        invoice_id for (invoice_id,) in db.query(DirectPixFeeInvoice.id)
        .filter(
            DirectPixFeeInvoice.restaurante_id == tenant,
            DirectPixFeeInvoice.provider == 'asaas',
            DirectPixFeeInvoice.provider_payment_id.isnot(None),
            DirectPixFeeInvoice.subscription_amount > 0,
            or_(
                (DirectPixFeeInvoice.status == 'open')
                & or_(
                    DirectPixFeeInvoice.provider_status.is_(None),
                    DirectPixFeeInvoice.provider_status.not_in(('DELETED', 'REFUNDED', 'CHARGEBACK_REQUESTED')),
                ),
                (DirectPixFeeInvoice.status == 'paid')
                & (DirectPixFeeInvoice.provider_status == 'CONFIRMED'),
            ),
        )
        .order_by(last_checked.asc().nulls_first(), DirectPixFeeInvoice.created_at, DirectPixFeeInvoice.id)
        .limit(_RECONCILIATION_BATCH_SIZE)
        .all()
    ]
    for invoice_id in invoice_ids:
        try:
            reconcile_asaas_invoice_status(db, restaurant_id=tenant, invoice_id=invoice_id)
        except Exception as exc:
            db.rollback()
            logger.warning('Asaas reconciliation deferred tenant=%s invoice=%s', tenant, invoice_id)
            from .sanitized_ops_notifier import notify_ops_channels

            notify_ops_channels(
                event_type="SAAS_RECONCILIATION_DEFERRED",
                severity="warning",
                tenant_id=tenant,
                summary="Conciliação Asaas adiada por falha ao consultar fatura.",
                details={"invoice_id": invoice_id, "error": str(exc)[:180]},
                cooldown_seconds=300.0,
                dedup_key=str(invoice_id),
            )
        # Rotate through unresolved invoices even if a gateway request fails.
        invoice = db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tenant, id=invoice_id).with_for_update().one_or_none()
        if invoice is not None:
            payload = invoice.payment_payload if isinstance(invoice.payment_payload, dict) else {}
            invoice.payment_payload = {**payload, _LAST_RECONCILIATION: now.isoformat()}
        db.commit()


def sweep():
    from ..database import SessionLocal, tenant_session_scope
    from .saas_asaas_billing import get_auto_billing_tenant_allowlist, process_auto_billing_for_tenant

    tenant_ids = {int(v.strip()) for v in os.getenv('DIRECT_PIX_BILLING_TENANT_IDS', '').split(',') if v.strip()}
    for tenant in sorted(tenant_ids):
        if tenant <= 0:
            continue
        try:
            with SessionLocal() as db:
                with tenant_session_scope(db, tenant):
                    maintain_tenant(db, tenant)
                    db.commit()
        except Exception as exc:
            logger.exception('Billing maintenance failed tenant=%s', tenant)
            from .sanitized_ops_notifier import notify_ops_channels

            notify_ops_channels(
                event_type="SAAS_BILLING_WORKER_UNAVAILABLE",
                severity="error",
                tenant_id=tenant,
                summary="Worker financeiro falhou durante manutenção de faturamento.",
                details={"stage": "maintain_tenant", "error": str(exc)[:180]},
                cooldown_seconds=300.0,
                dedup_key="maintain_tenant",
            )

    def _configured_ids(name):
        raw = os.getenv(name, '')
        return {int(v.strip()) for v in raw.split(',') if v.strip().isdigit() and int(v.strip()) > 0}

    from .commercial_auto_billing_scope import enabled as commercial_scope_enabled, discover_ids, maybe_start_ready_trial
    from ..models import Restaurante
    global _commercial_scope_cursor
    general_scope = commercial_scope_enabled()
    commercial_ids = set()
    if general_scope:
        with SessionLocal() as discovery:
            ids = discover_ids(discovery, after_id=_commercial_scope_cursor)
            if not ids and _commercial_scope_cursor:
                _commercial_scope_cursor = 0
                ids = discover_ids(discovery)
            if ids:
                _commercial_scope_cursor = max(ids)
            commercial_ids = set(ids)
        for tenant in sorted(commercial_ids):
            try:
                with SessionLocal() as db:
                    with tenant_session_scope(db, tenant):
                        maybe_start_ready_trial(db, tenant, actor="worker:commercial_trial")
                        db.commit()
            except Exception:
                logger.exception("Commercial trial recovery failed tenant=%s", tenant)
    issuance_list = commercial_ids if general_scope else get_auto_billing_tenant_allowlist()
    reconciliation_list = _configured_ids('KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS')
    can_issue = _auto_billing_enabled()
    if can_issue and not issuance_list and not general_scope:
        logger.warning("SaaS auto billing enabled without explicit tenant allowlist; skipping issuance")
    if os.getenv('KOMA_SAAS_ASAAS_ENABLED', 'false').strip().lower() != 'true':
        return

    # Preserve reconciliation across rollback even after the issuance list is cleared.
    for tenant in sorted(issuance_list | reconciliation_list):
        try:
            with SessionLocal() as db:
                with tenant_session_scope(db, tenant):
                    now = dt.datetime.now(dt.timezone.utc)
                    if general_scope and tenant in commercial_ids and tenant not in reconciliation_list:
                        # No provider calls for QA or non-commercial records during discovery.
                        rest = db.query(Restaurante).filter_by(id=tenant).one_or_none()
                        from ..saas_billing_models import SaaSSubscription
                        from .commercial_auto_billing_scope import commercial_block_reason
                        sub = db.query(SaaSSubscription).filter_by(restaurante_id=tenant).one_or_none()
                        if commercial_block_reason(db, rest, sub):
                            continue
                    reconcile_tenant_invoices(db, tenant, now=now)
                    if can_issue and tenant in issuance_list:
                        res = process_auto_billing_for_tenant(db, tenant, now=now, dry_run=False)
                        logger.info('SaaS auto billing tenant=%s result=%s', tenant, res.get('action'))
        except Exception as exc:
            logger.exception('SaaS billing maintenance failed tenant=%s', tenant)
            from .sanitized_ops_notifier import notify_ops_channels

            notify_ops_channels(
                event_type="SAAS_BILLING_WORKER_UNAVAILABLE",
                severity="error",
                tenant_id=tenant,
                summary="Worker financeiro SaaS falhou durante conciliação/emissão.",
                details={"stage": "saas_billing_maintenance", "error": str(exc)[:180]},
                cooldown_seconds=300.0,
                dedup_key="saas_billing_maintenance",
            )


async def run_worker():
    while True:
        try:
            await asyncio.to_thread(sweep)
        except Exception as exc:
            logger.exception('Billing maintenance allowlist failed')
            from .sanitized_ops_notifier import notify_ops_channels

            notify_ops_channels(
                event_type="SAAS_BILLING_WORKER_UNAVAILABLE",
                severity="error",
                summary="Loop principal do worker financeiro indisponível.",
                details={"stage": "run_worker", "error": str(exc)[:180]},
                cooldown_seconds=300.0,
                dedup_key="run_worker",
            )
        await asyncio.sleep(3600)
