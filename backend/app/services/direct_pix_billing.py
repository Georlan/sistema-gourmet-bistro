"""Freeze accrued fees once per tenant/month. No implicit external charge."""
from __future__ import annotations
import datetime as dt
import calendar
from decimal import Decimal
from zoneinfo import ZoneInfo
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy import or_
from ..models import SuperAdminAuditLog, DirectPixFeeInvoice, DirectPixReceipt, OnlinePaymentIntent, Restaurante
from ..saas_billing_models import SaaSSubscription
from .billing_service import (
    FounderPriceConflictError,
    asaas_refund_access_is_enforced,
    asaas_refund_restricts_sales,
    asaas_refund_sales_restriction_filter,
    resolve_tenant_subscription_price,
    tenant_commercial_terms,
)

# Condições comerciais vigentes: cinco dias de tolerância da mensalidade.
# Faturas legadas compostas exclusivamente de taxas preservam a regra anterior.
SUBSCRIPTION_GRACE_DAYS = 5
LEGACY_FEE_GRACE_DAYS = 3
NOTICE_LEAD_DAYS = 3
BILLING_TIMEZONE = ZoneInfo("America/Fortaleza")


def _invoice_grace_days(invoice):
    return SUBSCRIPTION_GRACE_DAYS if invoice.subscription_amount > 0 else LEGACY_FEE_GRACE_DAYS


def utc(value):
    return value.replace(tzinfo=dt.timezone.utc) if value is not None and value.tzinfo is None else value


def invoice_due(sub, next_month):
    # The trial's original anniversary (or explicit billing_due_day) avoids drifting after a short February.
    anchor = utc(sub.trial_ends_at) or utc(sub.current_period_end)
    if anchor is None:
        return None  # No fabricated due date before the trial has actually started.
    local = anchor.astimezone(ZoneInfo("America/Fortaleza"))
    target_day = int(getattr(sub, "billing_due_day", None) or local.day)
    target_day = max(1, min(target_day, 31))
    return next_month.replace(
        day=min(target_day, calendar.monthrange(next_month.year, next_month.month)[1]),
        hour=local.hour,
        minute=local.minute,
        second=local.second,
    ).astimezone(dt.timezone.utc)


def _delinquency_block_active(sub, now: dt.datetime) -> bool:
    """Retorna se o bloqueio automático por inadimplência pode restringir este restaurante em `now`."""
    if sub is None:
        return True
    if getattr(sub, "delinquency_block_enabled", True) is False:
        return False
    block_after = utc(getattr(sub, "delinquency_block_after_at", None))
    if block_after is not None and utc(now) < block_after:
        return False
    return True


def billing_summary(db: Session, restaurant_id: int, *, now=None, subscription_row=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    if subscription_row is None:
        subscription_row = db.query(SaaSSubscription, Restaurante.billing_mode).join(
            Restaurante, Restaurante.id == SaaSSubscription.restaurante_id).filter(
            SaaSSubscription.restaurante_id == restaurant_id).one_or_none()
    sub = subscription_row[0] if subscription_row else None
    rows = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id,
        DirectPixFeeInvoice.status == 'open').order_by(
        DirectPixFeeInvoice.due_at, DirectPixFeeInvoice.id).all()
    total = sum((row.fees + row.subscription_amount for row in rows), Decimal('0.00'))
    oldest = next((row for row in rows if row.due_at is not None), rows[0] if rows else None)
    sub_due = (utc(sub.current_period_end) or utc(sub.trial_ends_at)) if sub else None
    subscription_owed = bool(sub and subscription_row[1] == 'subscription' and sub.trial_started_at
        and sub.status in {'active','trialing','past_due'} and sub_due)
    # The obligation that reaches restriction first controls the notice. The
    # earliest due date alone is insufficient when grace periods differ.
    from .acceptance_trial_policy import has_acceptance_anchored_calendar, has_acceptance_setup_completed
    strict_grace=has_acceptance_anchored_calendar(db,sub)
    sub_grace_days = (
        5 if strict_grace else max(0, int(sub.grace_days))
        if sub is not None and getattr(sub, "grace_days", None) is not None
        else SUBSCRIPTION_GRACE_DAYS
    )
    explicit_grace = (
        utc(sub.grace_until)
        if (not strict_grace and sub is not None and sub.status == 'past_due' and sub.grace_until is not None)
        else None
    )
    obligations = [
        (
            max(
                utc(row.due_at) + dt.timedelta(days=sub_grace_days if row.subscription_amount > 0 else LEGACY_FEE_GRACE_DAYS),
                explicit_grace,
            )
            if (row.subscription_amount > 0 and explicit_grace is not None)
            else utc(row.due_at) + dt.timedelta(days=sub_grace_days if row.subscription_amount > 0 else LEGACY_FEE_GRACE_DAYS),
            utc(row.due_at),
            row,
        )
        for row in rows if row.due_at is not None
    ]
    if strict_grace:
        # Provider Pix due dates may move to the present on delayed creation;
        # the accepted commercial due remains authoritative for access.
        obligations=[(
            (utc(row.subscription_due_at) or utc(row.due_at))+dt.timedelta(days=5)
            if row.subscription_amount>0 else utc(row.due_at)+dt.timedelta(days=LEGACY_FEE_GRACE_DAYS),
            (utc(row.subscription_due_at) or utc(row.due_at)) if row.subscription_amount>0 else utc(row.due_at),
            row,
        ) for row in rows if row.due_at is not None]
    if subscription_owed:
        sub_grace_deadline = explicit_grace or (sub_due + dt.timedelta(days=sub_grace_days))
        obligations.append((sub_grace_deadline, sub_due, None))
    if obligations:
        grace, due, payable_invoice = min(obligations, key=lambda item: (item[0], item[1], item[2] is None))
    else:
        grace, due, payable_invoice = None, None, oldest
    refunded_paid_cycle = bool(
        sub and subscription_row[1] == 'subscription' and asaas_refund_restricts_sales(sub, now)
    )
    would_restrict = bool(grace and now > grace)
    block_active = _delinquency_block_active(sub, now)
    delinquency_block_suppressed = bool(would_restrict and not block_active)
    state = (
        'restricted'
        if refunded_paid_cycle or (would_restrict and block_active)
        else 'overdue'
        if due and now > due
        else 'due_soon'
        if due and now >= due - dt.timedelta(days=NOTICE_LEAD_DAYS)
        else 'open'
        if oldest
        else 'current'
    )
    local_today = utc(now).astimezone(BILLING_TIMEZONE).date()
    trial_end = utc(sub.trial_ends_at) if sub else None
    # At a midnight boundary the preceding calendar day is the final free day.
    last_trial_day = bool(subscription_owed and sub.status == 'trialing' and sub.trial_started_at
        and trial_end and now < trial_end
        and local_today == (trial_end - dt.timedelta(microseconds=1)).astimezone(BILLING_TIMEZONE).date())
    return {'status': state, 'new_sales_allowed': state != 'restricted' and not (strict_grace and not has_acceptance_setup_completed(db,sub)),
        'restriction_reason': 'asaas_paid_period_refunded' if refunded_paid_cycle else None,
        'open_total': str(total), 'open_count': len(rows), 'invoice_id': payable_invoice.id if payable_invoice else None,
        'due_at': due.isoformat() if due else None, 'grace_until': grace.isoformat() if grace else None,
        'due_today': bool(due and due.astimezone(BILLING_TIMEZONE).date() == local_today),
        'last_trial_day': last_trial_day,
        'subscription_status': sub.status if sub else 'unconfigured',
        'subscription_owed': subscription_owed,
        'subscription_due_at': sub_due.isoformat() if sub_due else None,
        'delinquency_block_enabled': bool(getattr(sub, 'delinquency_block_enabled', True)) if sub is not None else True,
        'delinquency_block_after_at': (
            utc(getattr(sub, 'delinquency_block_after_at', None)).isoformat()
            if sub is not None and getattr(sub, 'delinquency_block_after_at', None) is not None
            else None
        ),
        'delinquency_block_suppressed': delinquency_block_suppressed}


def new_sales_allowed(db: Session, restaurant_id: int, *, now=None):
    from sqlalchemy import func

    now = now or dt.datetime.now(dt.timezone.utc)
    fee_cutoff = now - dt.timedelta(days=LEGACY_FEE_GRACE_DAYS)
    legacy_fee_overdue_sq = (
        db.query(DirectPixFeeInvoice.id)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.status == "open",
            DirectPixFeeInvoice.subscription_amount <= 0,
            DirectPixFeeInvoice.due_at < fee_cutoff,
        )
        .exists()
    )
    min_open_sub_due_sq = (
        db.query(func.min(DirectPixFeeInvoice.due_at))
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.status == "open",
            DirectPixFeeInvoice.subscription_amount > 0,
        )
        .scalar_subquery()
    )
    from .acceptance_trial_policy import ACCEPTANCE_TRIAL_ACTION, ACCEPTANCE_SETUP_COMPLETED_ACTION
    setup_proof_sq=db.query(SuperAdminAuditLog.id).filter_by(
        restaurante_id=restaurant_id,action=ACCEPTANCE_SETUP_COMPLETED_ACTION
    ).exists()
    strict_policy_sq=db.query(SuperAdminAuditLog.id).filter(
        SuperAdminAuditLog.restaurante_id==restaurant_id,
        SuperAdminAuditLog.action==ACCEPTANCE_TRIAL_ACTION,
    ).exists()
    min_contractual_due_sq=db.query(func.min(func.coalesce(DirectPixFeeInvoice.subscription_due_at,DirectPixFeeInvoice.due_at))).filter(
        DirectPixFeeInvoice.restaurante_id==restaurant_id,DirectPixFeeInvoice.status=="open",
        DirectPixFeeInvoice.subscription_amount>0,
    ).scalar_subquery()
    row = (
        db.query(
            SaaSSubscription.grace_days,
            SaaSSubscription.grace_until,
            SaaSSubscription.status,
            Restaurante.billing_mode,
            SaaSSubscription.delinquency_block_enabled,
            SaaSSubscription.delinquency_block_after_at,
            Restaurante.plano,
            Restaurante.nome,
            Restaurante.print_destination_routing,
            SaaSSubscription.id,
            legacy_fee_overdue_sq,
            min_open_sub_due_sq,
            SaaSSubscription.trial_started_at,
            SaaSSubscription.current_period_end,
            SaaSSubscription.trial_ends_at,
            asaas_refund_sales_restriction_filter(restaurant_id, now).label("refund_restricted"),
            strict_policy_sq,
            min_contractual_due_sq,
            SaaSSubscription.onboarding_completed_at,
            setup_proof_sq,
        )
        .select_from(Restaurante)
        .outerjoin(SaaSSubscription, SaaSSubscription.restaurante_id == Restaurante.id)
        .filter(Restaurante.id == restaurant_id)
        .one_or_none()
    )
    sub_exists = row is not None and row[9] is not None
    sub_grace_info = row[:9] if sub_exists else None
    db_info = getattr(db, "info", None)
    if isinstance(db_info, dict):
        db_info.setdefault("_koma_sub_exists_by_rid", {})[restaurant_id] = sub_exists
        db_info.setdefault("_koma_acceptance_setup_pending_by_rid", {})[restaurant_id] = bool(
            row is not None and row[16] and (row[18] is None or not row[19])
        )
        if row is not None:
            db_info.setdefault("_koma_restaurant_snapshot_by_rid", {})[restaurant_id] = {
                "plano": row[6],
                "nome": row[7],
                "print_destination_routing": row[8],
            }
    if row is not None and row[16] and (row[18] is None or not row[19]):
        return False
    if sub_grace_info is not None and str(sub_grace_info[2] or "").lower() == "onboarding":
        from .restaurant_provisioning import is_prepared_tenant_awaiting_commercial_release

        if is_prepared_tenant_awaiting_commercial_release(db, restaurant_id):
            return False

    block_suppressed = False
    if sub_grace_info is not None:
        if sub_grace_info[4] is False:
            block_suppressed = True
        elif sub_grace_info[5] is not None and utc(now) < utc(sub_grace_info[5]):
            block_suppressed = True

    if block_suppressed:
        if not asaas_refund_access_is_enforced(restaurant_id):
            return True
        refund_restricted = db.query(
            db.query(SaaSSubscription.restaurante_id)
            .join(Restaurante, Restaurante.id == SaaSSubscription.restaurante_id)
            .filter(
                SaaSSubscription.restaurante_id == restaurant_id,
                Restaurante.billing_mode == "subscription",
                asaas_refund_sales_restriction_filter(restaurant_id, now),
            )
            .exists()
        ).scalar()
        return not refund_restricted

    strict_grace=bool(row and row[16])
    effective_grace_days = (
        5 if strict_grace else max(0, int(sub_grace_info[0]))
        if sub_grace_info is not None and sub_grace_info[0] is not None
        else SUBSCRIPTION_GRACE_DAYS
    )
    explicit_release_active = bool(
        not strict_grace and sub_grace_info is not None
        and str(sub_grace_info[3] or "").lower() == "subscription"
        and str(sub_grace_info[2] or "").lower() == "past_due"
        and sub_grace_info[1] is not None
        and utc(now) <= utc(sub_grace_info[1])
    )
    subscription_cutoff = now - dt.timedelta(days=effective_grace_days)
    legacy_fee_overdue = bool(row[10]) if row is not None else False
    min_open_sub_due_at = (row[17] if strict_grace else row[11]) if row is not None else None
    sub_fee_overdue = (
        not explicit_release_active
        and min_open_sub_due_at is not None
        and utc(min_open_sub_due_at) < utc(subscription_cutoff)
    )
    if legacy_fee_overdue or sub_fee_overdue:
        return False
    if (
        not strict_grace and sub_grace_info is not None
        and str(sub_grace_info[3] or "").lower() == "subscription"
        and str(sub_grace_info[2] or "").lower() == "past_due"
        and sub_grace_info[1] is not None
    ):
        if utc(now) > utc(sub_grace_info[1]):
            return False
    if sub_grace_info is None or str(sub_grace_info[3] or "").lower() != "subscription":
        return True
    refund_restricted = bool(row[15])
    if refund_restricted:
        return False
    if not explicit_release_active:
        trial_started_at = row[12]
        period_end = row[13] if row[13] is not None else row[14]
        if (
            trial_started_at is not None
            and str(sub_grace_info[2] or "") in ("active", "trialing", "past_due")
            and period_end is not None
            and utc(period_end) < utc(subscription_cutoff)
        ):
            return False
    return True


def close_month(db: Session, *, restaurant_id: int, period: str) -> DirectPixFeeInvoice:
    from .saas_cycle_competence import active_cycle_mapping
    if active_cycle_mapping(db, restaurant_id):
        raise ValueError("Consolidação legada indisponível para calendário realinhado; use faturamento SaaS.")
    start_local = dt.datetime.strptime(period, '%Y-%m').replace(tzinfo=BILLING_TIMEZONE)
    end_local = (start_local.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    if end_local > dt.datetime.now(dt.timezone.utc):
        raise ValueError('O mês ainda não foi encerrado.')
    # Tenant-level serialization makes retries/concurrent closings return the same snapshot.
    db.query(Restaurante).filter(Restaurante.id == restaurant_id).with_for_update().one()
    existing = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id,
        DirectPixFeeInvoice.period == period).one_or_none()
    if existing:
        return existing
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == restaurant_id).one_or_none()
    if sub is None:
        raise ValueError('Assinatura e termos comerciais são obrigatórios para faturar.')
    try:
        resolved_price = resolve_tenant_subscription_price(
            db,
            restaurant_id,
            subscription=sub,
            terms_loader=tenant_commercial_terms,
        )
    except FounderPriceConflictError as exc:
        raise ValueError(str(exc)) from exc
    except ValueError as exc:
        raise ValueError('Assinatura e termos comerciais são obrigatórios para faturar.') from exc
    # Do not duplicate an existing recurring card/account-money charge.
    if sub.billing_cycle in {'monthly','mensal'} and sub.payment_method_type != 'pix':
        raise ValueError('Mensalidade recorrente existente: consolidação requer migração explícita do billing para Pix.')
    receipts = db.query(DirectPixReceipt).join(OnlinePaymentIntent, OnlinePaymentIntent.id == DirectPixReceipt.intent_id).filter(
        DirectPixReceipt.restaurante_id == restaurant_id,
        OnlinePaymentIntent.restaurante_id == restaurant_id,
        OnlinePaymentIntent.status == 'approved',
        or_(OnlinePaymentIntent.fee_settlement.is_(None), OnlinePaymentIntent.fee_settlement != 'test'),
        DirectPixReceipt.confirmed_at >= start_local.astimezone(dt.timezone.utc),
        DirectPixReceipt.confirmed_at < end_local.astimezone(dt.timezone.utc),
        DirectPixReceipt.invoice_id.is_(None),
    ).with_for_update().all()
    # Sum stored, rounded fees: never recalculate from current catalog or order total.
    fees = sum((Decimal(str(r.fee)) for r in receipts), Decimal('0.00'))
    next_month_end = (end_local.replace(day=28)+dt.timedelta(days=4)).replace(day=1)
    due = sub.current_period_end or sub.trial_ends_at
    if due and due.tzinfo is None:
        due = due.replace(tzinfo=dt.timezone.utc)
    # Include a monthly installment only in the invoice whose following month contains its due date,
    # and never bill subscription fees for canceled/suspended/onboarding subscriptions.
    sub_billable = str(sub.status or '').strip().lower() in {'trialing', 'active', 'past_due'}
    fixed = (resolved_price.amount if sub_billable and sub.billing_cycle in {'monthly','mensal'} and due
             and end_local <= due < next_month_end else Decimal('0.00'))
    if fixed > 0 and sub.provider_subscription_id and str(sub.provider or 'mercado_pago') == 'mercado_pago':
        from .saas_mercadopago import default_saas_mp_service
        old_payment = default_saas_mp_service.get_payment(str(sub.provider_subscription_id))
        old_reference = f"KOMA-SAAS-PIX-{restaurant_id}-{due:%Y%m%d}"
        if (old_payment.get('external_reference') == old_reference
            and old_payment.get('status') in {'pending','in_process','approved'}):
            # An already-issued fixed invoice keeps ownership of its installment.
            fixed = Decimal('0.00')
    invoice = DirectPixFeeInvoice(restaurante_id=restaurant_id, period=period, fees=fees,
        subscription_amount=fixed, subscription_due_at=due if fixed else None,
        due_at=due if fixed else invoice_due(sub, end_local), status='open' if fees+fixed > 0 else 'paid')
    db.add(invoice)
    db.flush()
    for receipt in receipts:
        receipt.invoice_id = invoice.id
    if fees + fixed > 0:
        from .signup_notifications import enqueue_billing_owner
        enqueue_billing_owner(db, tenant_id=restaurant_id, invoice_id=invoice.id,
            period=period, event='issued', amount=fees + fixed)
    return invoice


def reconcile_invoice_payment(db: Session, *, restaurant_id: int, invoice_id: str, payment: dict) -> bool:
    row = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id,
        DirectPixFeeInvoice.id == invoice_id).with_for_update().populate_existing().one_or_none()
    if row is None:
        return False
    if str(row.provider or "").lower() not in {"", "mercado_pago"}:
        raise ValueError("Fatura pertence a outro provedor.")
    expected_reference = f"KOMA-FEE-{restaurant_id}-{row.id}"
    if (str(payment.get('external_reference') or '') != expected_reference
        or str(payment.get('id') or '') != row.provider_payment_id
        or payment.get('currency_id') != 'BRL'
        or payment.get('payment_method_id') != 'pix'):
        raise ValueError('Pagamento não corresponde à fatura.')
    try:
        amount = Decimal(str(payment.get('transaction_amount')))
    except Exception as exc:
        raise ValueError('Valor de pagamento inválido.') from exc
    if not amount.is_finite() or amount != row.fees+row.subscription_amount:
        raise ValueError('Valor de pagamento diverge da fatura.')
    if row.status == 'paid' or payment.get('status') != 'approved':
        return row.status == 'paid'
    if row.subscription_amount > 0:
        from ..routes.saas_pix import _advance_paid_period
        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == restaurant_id).with_for_update().one()
        # Do not extend another year when an annual subscriber pays only usage fees.
        if sub.provider != 'mercado_pago' or sub.billing_cycle not in {'monthly','mensal'} or sub.payment_method_type != 'pix':
            raise ValueError('Assinatura mudou; a fatura exige conciliação antes de renovar.')
        due = row.subscription_due_at
        if due is not None and due.tzinfo is None:
            due = due.replace(tzinfo=dt.timezone.utc)
        _advance_paid_period(sub,due or dt.datetime.now(dt.timezone.utc))
    row.status = 'paid'
    row.paid_at = dt.datetime.now(dt.timezone.utc)
    from .signup_notifications import enqueue_billing_owner
    enqueue_billing_owner(db, tenant_id=restaurant_id, invoice_id=row.id,
        period=row.period, event='paid', amount=row.fees + row.subscription_amount)
    return True


def ensure_subscription_invoice(
    db: Session,
    *,
    restaurant_id: int,
    due_at: dt.datetime,
    amount: Decimal | None = None,
) -> DirectPixFeeInvoice:
    """Garante fatura única para o ciclo/mensalidade SaaS sem depender de gateways externos.

    Idempotente: reutiliza a fatura aberta existente para o período/vencimento.
    """
    if due_at.tzinfo is None:
        due_at = due_at.replace(tzinfo=dt.timezone.utc)
    from .saas_cycle_competence import subscription_competence
    period = subscription_competence(db, restaurant_id, due_at)

    existing = (
        db.query(DirectPixFeeInvoice)
        .filter(
            DirectPixFeeInvoice.restaurante_id == restaurant_id,
            DirectPixFeeInvoice.period == period,
        )
        .with_for_update()
        .one_or_none()
    )
    if existing is not None:
        return existing

    if amount is None:
        try:
            resolved_price = resolve_tenant_subscription_price(
                db,
                restaurant_id,
                terms_loader=tenant_commercial_terms,
            )
        except FounderPriceConflictError as exc:
            raise ValueError(str(exc)) from exc
        except ValueError as exc:
            raise ValueError("Não é possível emitir mensalidade sem termos comerciais vinculados.") from exc
        amount = resolved_price.amount

    invoice = DirectPixFeeInvoice(
        restaurante_id=restaurant_id,
        period=period,
        fees=Decimal("0.00"),
        subscription_amount=amount,
        subscription_due_at=due_at,
        due_at=due_at,
        status="open",
    )
    try:
        with db.begin_nested():
            db.add(invoice)
            db.flush()
    except IntegrityError:
        existing = (
            db.query(DirectPixFeeInvoice)
            .filter(
                DirectPixFeeInvoice.restaurante_id == restaurant_id,
                DirectPixFeeInvoice.period == period,
            )
            .with_for_update()
            .one_or_none()
        )
        if existing is not None:
            return existing
        raise
    if amount > 0:
        from .signup_notifications import enqueue_billing_owner
        enqueue_billing_owner(
            db,
            tenant_id=restaurant_id,
            invoice_id=invoice.id,
            period=period,
            event="issued",
            amount=amount,
        )
    return invoice


def generate_manual_pix_payload(
    *,
    restaurant_id: int,
    invoice: DirectPixFeeInvoice,
    amount: Decimal,
    due_at: dt.datetime | None = None,
) -> dict:
    """Gera payload EMV BR Code padronizado para Pix manual sem requisição externa."""
    import os
    import re
    from .online_payments.direct_pix import brcode, merchant_text, normalize_key
    from ..config import settings

    # Jamais gerar BR Code para uma chave presumida: pode direcionar dinheiro a terceiro.
    raw_key = str(getattr(settings, "KOMA_SAAS_MANUAL_PIX_KEY", None) or os.getenv("KOMA_SAAS_MANUAL_PIX_KEY") or "").strip()
    raw_name = getattr(settings, "KOMA_SAAS_MANUAL_PIX_HOLDER", None) or os.getenv("KOMA_SAAS_MANUAL_PIX_HOLDER") or "KOMA GOURMET BISTRO"
    raw_city = getattr(settings, "KOMA_SAAS_MANUAL_PIX_CITY", None) or os.getenv("KOMA_SAAS_MANUAL_PIX_CITY") or "FORTALEZA"

    qr_payload = None
    if raw_key:
        key_kind = "email" if "@" in raw_key else "cnpj" if len(re.sub(r"\D", "", raw_key)) == 14 else "random"
        clean_key = normalize_key(key_kind, raw_key)
        clean_name = merchant_text(raw_name, 25)
        clean_city = merchant_text(raw_city, 15)

        txid = re.sub(r"[^A-Za-z0-9]", "", f"KOMA{restaurant_id}I{invoice.id}")[:25]
        if len(txid) < 1:
            txid = f"KOMA{restaurant_id}"[:25]

        qr_payload = brcode(
            key=clean_key,
            name=clean_name,
            city=clean_city,
            amount=amount.quantize(Decimal(".01")),
            txid=txid,
        )

    return {
        "invoiceId": invoice.id,
        "status": "pending",
        "paymentId": f"manual-{invoice.id}",
        "amount": str(amount.quantize(Decimal(".01"))),
        "fees": str(invoice.fees),
        "subscriptionAmount": str(invoice.subscription_amount),
        "dueAt": due_at.isoformat() if due_at else None,
        "qrCode": qr_payload,
        "qrCodeBase64": "",
        "ticketUrl": None,
        "expiresAt": (due_at + dt.timedelta(days=7)).isoformat() if due_at else None,
        "paymentMethodType": "pix",
        "provider": "manual_pix",
        "automaticRenewal": False,
        "message": (
            "Cobrança manual pendente. Solicite a chave Pix oficial do KÔMA pelo canal combinado; "
            "não há QR Code automático disponível. A quitação será conferida administrativamente."
            if qr_payload is None else
            "Cobrança Pix manual disponível. Confira o recebedor antes de pagar e envie a referência para confirmação administrativa."
        ),
    }


def create_invoice_pix(db: Session, *, restaurant_id: int, invoice_id: str, payer_email: str, manual: bool = False) -> dict:
    import uuid
    from ..config import settings
    from .saas_mercadopago import default_saas_mp_service as provider, SaasMercadoPagoError
    from .saas_billing_provider import saas_checkout_cutover_enabled
    legacy_checkout = not saas_checkout_cutover_enabled()
    row = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id,
        DirectPixFeeInvoice.id == invoice_id).with_for_update().one_or_none()
    if row is None:
        raise ValueError('Fatura não encontrada.')
    amount = row.fees+row.subscription_amount
    if amount <= 0 or row.status == 'paid':
        return {'invoiceId':row.id,'status':'approved','amount':str(amount),'paymentMethodType':'pix'}
    if row.subscription_amount > 0:
        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == restaurant_id).one_or_none()
        trial_end = utc(sub.trial_ends_at) if sub else None
        if sub and (sub.status == 'onboarding' or trial_end and dt.datetime.now(dt.timezone.utc) < trial_end):
            return {'invoiceId': row.id, 'status': 'not_due', 'amount': str(amount),
                'paymentMethodType': 'pix', 'message': 'O Pix da mensalidade só será gerado depois dos 7 dias grátis.'}

    if row.subscription_amount > 0:
        sub_provider = str(getattr(sub, "provider", "") or "").lower()
        invoice_provider = str(row.provider or "").lower()
        legacy_manual = legacy_checkout and sub_provider == "mercado_pago" and not sub.provider_subscription_id
        if manual and ((sub_provider != "manual_pix" and not legacy_manual) or invoice_provider not in {"", "manual_pix"} or row.external_reference or (row.provider_payment_id and not str(row.provider_payment_id).startswith("manual-"))):
            raise ValueError("Contingência manual exige migração e conciliação da cobrança anterior.")
        if not manual and (invoice_provider == "asaas" or (sub_provider == "asaas" and not row.provider_payment_id and invoice_provider in {"", "asaas"})):
            from .saas_asaas_billing import ensure_asaas_invoice_charge
            canonical_due = (utc(sub.current_period_end) or utc(sub.trial_ends_at)) if sub else None
            if not canonical_due or utc(row.subscription_due_at) != canonical_due:
                raise ValueError("Fatura SaaS não corresponde ao ciclo vigente.")
            return ensure_asaas_invoice_charge(db, restaurant_id=restaurant_id, payer_email=payer_email)
        if not manual and sub_provider == "manual_pix" and invoice_provider in {"", "manual_pix"} and not row.external_reference and (not row.provider_payment_id or str(row.provider_payment_id).startswith("manual-")):
            manual = True
        if not manual and not row.provider_payment_id and not (
            legacy_checkout and sub_provider == "mercado_pago" and invoice_provider in {"", "mercado_pago"}
        ):
            raise ValueError("Mercado Pago descontinuado para novas cobranças SaaS; migre o contrato.")
        if invoice_provider == "asaas":
            raise ValueError("Cobrança Asaas exige reconciliação pelo próprio provedor.")

    if row.provider_payment_id and str(row.provider_payment_id).startswith("manual-"):
        if row.status == "paid":
            return {"invoiceId": row.id, "status": "approved", "amount": str(amount), "paymentMethodType": "pix"}
        if row.payment_payload:
            return row.payment_payload

    reference = f"KOMA-FEE-{restaurant_id}-{row.id}"
    if row.provider_payment_id:
        payment = provider.get_payment(row.provider_payment_id)
        paid = reconcile_invoice_payment(db,restaurant_id=restaurant_id,invoice_id=row.id,payment=payment)
        if paid:
            db.commit()
            return {'invoiceId':row.id,'status':'approved','amount':str(amount),'paymentMethodType':'pix'}
        if payment.get('status') in {'pending','in_process'}:
            # Return the original charge; never create a second charge while an older one can be paid.
            if row.payment_payload:
                return row.payment_payload
            raise ValueError('Cobrança anterior pendente; reconcilie antes de emitir outra.')
        elif payment.get('status') in {'cancelled','rejected','expired'}:
            if row.subscription_amount > 0 and not (legacy_checkout and sub_provider == 'mercado_pago'):
                raise ValueError('Mercado Pago descontinuado para novas cobranças SaaS; migre o contrato.')
            # Only an authoritative terminal state permits another attempt.
            row.previous_payment_ids = [*(row.previous_payment_ids or []),row.provider_payment_id]
            row.payment_attempt = (row.payment_attempt or 0)+1
            row.provider_payment_id = None
            row.payment_payload = None
            db.flush()
        else:
            raise ValueError('O gateway ainda não confirmou o encerramento da cobrança anterior.')
    mp_ready = False
    if not manual:
        try:
            provider._ensure_provider_ready()
            mp_ready = True
        except SaasMercadoPagoError:
            mp_ready = False

    now = dt.datetime.now(dt.timezone.utc)
    if row.subscription_amount > 0 and not manual and not mp_ready:
        raise ValueError("Mercado Pago indisponível; fatura não foi transferida a outro provedor.")
    if manual or not mp_ready:
        manual_payload = generate_manual_pix_payload(
            restaurant_id=restaurant_id,
            invoice=row,
            amount=amount,
            due_at=row.due_at or now,
        )
        row.provider = "manual_pix"
        row.provider_payment_id = f"manual-{row.id}"
        row.payment_payload = manual_payload
        db.flush()
        db.commit()
        return manual_payload

    if not payer_email or '@' not in payer_email:
        raise ValueError('E-mail do administrador inválido para cobrança.')
    expiration = now+dt.timedelta(days=7)
    payload = {'transaction_amount':float(amount),'description':f'KÔMA — fatura {row.period}',
        'payment_method_id':'pix','payer':{'email':payer_email},'external_reference':reference,
        'date_of_expiration':expiration.strftime('%Y-%m-%dT%H:%M:%S.000Z')}
    if settings.KOMA_PUBLIC_API_URL:
        payload['notification_url'] = f"{settings.KOMA_PUBLIC_API_URL}/api/integrations/saas-pix/mercado-pago/webhook"
    if provider.is_mock:
        if not provider.mock_allowed:
            raise ValueError('Cobrança de teste indisponível.')
        payment = {'id':f'mock-fee-{row.id}','status':'pending','external_reference':reference,
            'transaction_amount':float(amount),'payment_method_id':'pix','currency_id':'BRL',
            'point_of_interaction':{'transaction_data':{'qr_code':f'test-only-{row.id}'}},
            'date_of_expiration':expiration.isoformat()}
    else:
        with provider._client() as client:
            response = client.post('/v1/payments',json=payload,headers={'X-Idempotency-Key':str(uuid.uuid5(uuid.NAMESPACE_URL,f'{reference}/attempt/{row.payment_attempt or 0}'))})
            if response.status_code >= 400:
                raise SaasMercadoPagoError('Não foi possível gerar a cobrança da fatura.',status_code=response.status_code)
            payment = response.json()
            provider._validate_merchant_identity(payment)
    if not payment.get('id') or str(payment.get('external_reference')) != reference:
        raise ValueError('Resposta de cobrança inválida.')
    row.provider_payment_id = str(payment['id'])
    qr = (payment.get('point_of_interaction') or {}).get('transaction_data') or {}
    row.payment_payload = {'invoiceId':row.id,'status':payment.get('status'),'paymentId':row.provider_payment_id,
        'amount':str(amount),'fees':str(row.fees),'subscriptionAmount':str(row.subscription_amount),
        'qrCode':qr.get('qr_code'),'qrCodeBase64':qr.get('qr_code_base64'),'ticketUrl':qr.get('ticket_url'),
        'expiresAt':payment.get('date_of_expiration'),'paymentMethodType':'pix','automaticRenewal':False}
    db.flush()
    reconcile_invoice_payment(db,restaurant_id=restaurant_id,invoice_id=row.id,payment=payment)
    db.commit()
    return row.payment_payload
