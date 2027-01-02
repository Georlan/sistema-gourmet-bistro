"""Self-service subscription management, including the free-trial window."""
import datetime as dt

from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from ..database import get_db
from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSPlanChange, SaaSSubscription
from ..security import get_current_user
from ..services.billing_service import (
    FounderPriceConflictError,
    resolve_tenant_subscription_price,
)
from ..services.saas_asaas import SaasAsaasError, default_saas_asaas_service
from ..services.saas_asaas_billing import derive_invoice_operator_state
from ..services.saas_cycle_competence import invoice_commercial_reference
from ..services.saas_billing_policy import (
    is_recurring_trial_payment_method,
    is_trial_eligible_payment_method,
)
from ..services.saas_pricing_catalog import build_checkout_payment_options
from ..services.plan_change_service import apply_plan_change, create_plan_change
from ..services.saas_mercadopago import SaasMercadoPagoError, default_saas_mp_service
from .contracts import ContractAcceptanceRequest

router = APIRouter(prefix='/api/subscription', tags=['Assinatura'])


def administrator(user=Depends(get_current_user)):
    if str(user.cargo or '').lower() not in {'admin', 'superadmin'}:
        raise HTTPException(403, 'Somente o administrador pode gerenciar a assinatura.')
    return user


def _build_pending_contract_offer(db, user, sub: SaaSSubscription | None):
    from ..saas_billing_models import SaaSCommercialGrant
    from ..subscription import subscription_annual_total, subscription_monthly_price

    tenant_id = int(user.restaurante_id)
    rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
    if rest is None:
        return None
    if sub is None and str(rest.billing_mode or "").lower() != "subscription":
        return None

    plan_slug = str(rest.plano or "pocket").strip().lower() or "pocket"
    raw_cycle = str(getattr(sub, "billing_cycle", None) or "mensal").strip().lower()
    cycle_pt = "anual" if raw_cycle in {"annual", "anual"} else "mensal"

    grant = (
        db.query(SaaSCommercialGrant)
        .filter(SaaSCommercialGrant.restaurante_id == tenant_id, SaaSCommercialGrant.active.is_(True))
        .order_by(SaaSCommercialGrant.id.desc())
        .first()
    )
    is_founder = grant is not None
    if grant is not None and grant.fixed_monthly_price is not None:
        monthly_val = float(grant.fixed_monthly_price)
        expected_amount = f"{monthly_val * 12:.2f}" if cycle_pt == "anual" else f"{monthly_val:.2f}"
        plan_label = "KÔMA Founders"
    else:
        expected_amount = (
            f"{subscription_annual_total(plan_slug):.2f}"
            if cycle_pt == "anual"
            else f"{subscription_monthly_price(plan_slug):.2f}"
        )
        plan_label = f"Kôma {plan_slug.title()}"

    is_admin = str(getattr(user, "cargo", "") or "").strip().lower() == "admin"
    is_qa = getattr(user, "qa_access_expires_at", None) is not None
    is_support = bool(getattr(user, "is_support_mode", False))
    can_accept = is_admin and not is_qa and not is_support
    blocked_reason = (
        "Modo Suporte não pode aceitar termos contratuais."
        if is_support
        else "Usuário QA provisório não pode aceitar contrato comercial."
        if is_qa
        else "Somente o administrador do restaurante pode aceitar o contrato."
        if not is_admin
        else None
    )

    raw_email = (getattr(sub, "payer_email", None) or getattr(user, "email", None) or "").strip()
    safe_email = "" if raw_email.lower().endswith("@koma.invalid") else raw_email
    raw_socials = getattr(rest, "socials", None) or {}
    if isinstance(raw_socials, str):
        import json as _json
        try:
            raw_socials = _json.loads(raw_socials)
        except Exception:
            raw_socials = {}
    whatsapp = str(raw_socials.get("whatsapp") or "").strip() if isinstance(raw_socials, dict) else ""
    phone = whatsapp or str(getattr(user, "telefone", None) or "").strip()

    now_utc = dt.datetime.now(dt.timezone.utc)
    trial_end_dt = getattr(sub, "trial_ends_at", None) if sub is not None else None
    if trial_end_dt is not None and trial_end_dt.tzinfo is None:
        trial_end_dt = trial_end_dt.replace(tzinfo=dt.timezone.utc)
    trial_ended = bool(
        sub is not None
        and (
            str(getattr(sub, "status", "") or "").lower() == "past_due"
            or (trial_end_dt is not None and trial_end_dt < now_utc)
        )
    )

    return {
        "required": True,
        "plan": plan_slug,
        "planLabel": plan_label,
        "billingCycle": cycle_pt,
        "expectedAmount": expected_amount,
        "isFounder": is_founder,
        "trialEnded": trial_ended,
        "trialDays": 7,
        "paymentMethodType": str(getattr(sub, "payment_method_type", None) or "pix") if sub is not None else "pix",
        "billingDueDay": getattr(sub, "billing_due_day", None) if sub is not None else None,
        "nextDueAt": (sub.current_period_end or sub.trial_ends_at) if sub is not None else None,
        "canAccept": can_accept,
        "blockedReason": blocked_reason,
        "prefill": {
            "restaurantName": str(rest.nome or "").strip(),
            "contractingPartyName": str(getattr(sub, "payer_name", None) or getattr(user, "nome", None) or "").strip(),
            "representativeName": str(getattr(user, "nome", None) or getattr(sub, "payer_name", None) or "").strip(),
            "email": safe_email,
            "phone": phone,
        },
    }


@router.get('')
def current_subscription(user=Depends(administrator), db=Depends(get_db)):
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == user.restaurante_id).one_or_none()
    from ..contract_models import RestaurantContractAcceptance

    contract_accepted = (
        db.query(RestaurantContractAcceptance.id)
        .filter(RestaurantContractAcceptance.restaurante_id == user.restaurante_id)
        .first()
        is not None
    )
    pending_offer = None if contract_accepted else _build_pending_contract_offer(db, user, sub)
    if sub is None:
        return {'subscription': None, 'pendingContractOffer': pending_offer, 'contractAccepted': contract_accepted}
    normalized_status = str(sub.status or '').strip().lower()
    trial_starts_after_setup = (
        sub.trial_started_at is None
        and normalized_status in {'onboarding', 'suspended'}
    )
    resolved_price = None
    price_conflict = None
    try:
        resolved_price = resolve_tenant_subscription_price(db, int(user.restaurante_id), subscription=sub)
    except FounderPriceConflictError as exc:
        price_conflict = str(exc)
    except Exception:
        resolved_price = None

    latest_invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.restaurante_id == user.restaurante_id)
        .order_by(DirectPixFeeInvoice.created_at.desc(), DirectPixFeeInvoice.period.desc())
        .first()
    )
    fortaleza_tz = ZoneInfo('America/Fortaleza')
    trial_end_utc = (
        sub.trial_ends_at.replace(tzinfo=dt.timezone.utc)
        if sub.trial_ends_at is not None and sub.trial_ends_at.tzinfo is None
        else sub.trial_ends_at
    )
    last_free_day = (
        (trial_end_utc - dt.timedelta(microseconds=1)).astimezone(fortaleza_tz).date().isoformat()
        if trial_end_utc is not None
        else None
    )
    next_due_at = sub.current_period_end or sub.trial_ends_at
    from ..services.saas_cycle_competence import first_cycle_view
    cycle_view = first_cycle_view(db, int(user.restaurante_id), sub)
    from ..services.acceptance_trial_policy import pending_acceptance_trial_preview
    anchored_pending = pending_acceptance_trial_preview(db,sub)
    return {
        'pendingContractOffer': pending_offer,
        'contractAccepted': contract_accepted,
        'subscription': {
            'status': 'onboarding' if trial_starts_after_setup else sub.status,
            'provider': sub.provider,
            'billingCycle': sub.billing_cycle,
            'paymentMethodType': sub.payment_method_type,
            'paidUntil': sub.current_period_end,
            'trialStartedAt': sub.trial_started_at,
            'trialEndsAt': sub.trial_ends_at,
            'lastFreeDay': last_free_day,
            'onboardingCompletedAt': getattr(sub, 'onboarding_completed_at', None),
            'firstChargeEligibleAt': getattr(sub, 'first_charge_eligible_at', None),
            'billingDueDay': getattr(sub, 'billing_due_day', None),
            'paymentTermDays': int(getattr(sub, 'payment_term_days', 0) or 0),
            'nextEmissionAt': getattr(sub, 'next_emission_at', None),
            'graceDays': int(getattr(sub, 'grace_days', 5) if getattr(sub, 'grace_days', None) is not None else 5),
            'nextDueAt': next_due_at,
            'nextCycleStartAt': sub.current_period_start or sub.trial_ends_at,
            'graceUntil': sub.grace_until,
            'cycleRealignment': cycle_view,
            'trialStartsAfterSetup': trial_starts_after_setup,
            **(anchored_pending or {}),
            'canCancel': (
                is_trial_eligible_payment_method(sub.payment_method_type)
                or str(sub.payment_method_type or '').lower() in {'boleto', 'hosted_invoice'}
            ) and normalized_status != 'canceled',
            'planLabel': resolved_price.plan_label if resolved_price else None,
            'expectedAmount': str(resolved_price.amount) if resolved_price else None,
            'isFounder': bool(resolved_price.is_founder) if resolved_price else False,
            'hasPayerTaxId': bool(getattr(sub, 'payer_tax_id_encrypted', None) or getattr(sub, 'provider_customer_id', None)),
            'priceConflict': price_conflict,
            'currentInvoice': (
                {
                    'id': latest_invoice.id,
                    'period': latest_invoice.period,
                    **invoice_commercial_reference(db, int(user.restaurante_id), latest_invoice),
                    'status': latest_invoice.status,
                    'provider': latest_invoice.provider,
                    'providerStatus': latest_invoice.provider_status,
                    'hostedInvoiceUrl': latest_invoice.hosted_invoice_url,
                    'externalReference': latest_invoice.external_reference,
                    'paymentMethodType': (
                        latest_invoice.payment_payload.get('paymentMethodType')
                        if isinstance(latest_invoice.payment_payload, dict)
                        else None
                    ) or sub.payment_method_type,
                    'fees': str(latest_invoice.fees or 0),
                    'subscriptionAmount': str(latest_invoice.subscription_amount or 0),
                    'amount': str(latest_invoice.fees + latest_invoice.subscription_amount),
                    'grossAmount': str(latest_invoice.gross_amount) if latest_invoice.gross_amount is not None else None,
                    'providerFeeAmount': (
                        str(latest_invoice.provider_fee_amount)
                        if latest_invoice.provider_fee_amount is not None
                        else None
                    ),
                    'netAmount': str(latest_invoice.net_amount) if latest_invoice.net_amount is not None else None,
                    'dueAt': latest_invoice.due_at,
                    'paidAt': latest_invoice.paid_at,
                    **derive_invoice_operator_state(latest_invoice, price_conflict=price_conflict),
                }
                if latest_invoice is not None
                else None
            ),
        }
    }


@router.get('/access-policy')
def current_access_policy(user=Depends(administrator), db=Depends(get_db)):
    from ..services.delinquency_policy import evaluate_tenant_access_policy

    return evaluate_tenant_access_policy(db, int(user.restaurante_id))


@router.get('/plan-change/current')
def current_plan_change(user=Depends(administrator), db=Depends(get_db)):
    change = (
        db.query(SaaSPlanChange)
        .filter(SaaSPlanChange.restaurante_id == user.restaurante_id)
        .order_by(SaaSPlanChange.created_at.desc(), SaaSPlanChange.id.desc())
        .first()
    )
    if change is None:
        return {'planChange': None}
    return {
        'planChange': {
            'id': change.id,
            'status': change.status,
            'sourceProtocol': change.source_protocol,
            'sourcePlan': change.source_plan,
            'targetPlan': change.target_plan,
            'billingCycle': change.billing_cycle,
            'billingAmount': str(change.target_billing_amount),
            'marketplaceRate': str(change.target_marketplace_rate),
            'pricingVersion': change.pricing_version,
            'providerAction': change.provider_action,
            'billingSetupRequired': change.provider_action == 'billing_setup_required',
            'lastErrorCode': change.last_error_code,
            'providerSyncedAt': change.provider_synced_at,
            'appliedAt': change.applied_at,
            'createdAt': change.created_at,
        }
    }


@router.post('/plan-change/accept', status_code=status.HTTP_201_CREATED)
def accept_plan_change(
    payload: ContractAcceptanceRequest,
    request: Request,
    user=Depends(administrator),
    db=Depends(get_db),
):
    return create_plan_change(
        db,
        tenant_id=int(user.restaurante_id),
        user_id=str(user.id),
        payload=payload,
        request=request,
    )


@router.post('/plan-change/{change_id}/apply')
def apply_accepted_plan_change(
    change_id: str,
    user=Depends(administrator),
    db=Depends(get_db),
):
    return apply_plan_change(
        db,
        tenant_id=int(user.restaurante_id),
        user_id=str(user.id),
        change_id=change_id,
    )


@router.post('/cancel')
def cancel_subscription(user=Depends(administrator), db=Depends(get_db)):
    from ..models import DirectPixFeeInvoice
    from ..services.saas_asaas_billing import (
        _tenant_charge_lock,
        notify_saas_billing_realtime,
        reconcile_asaas_invoice_status,
    )
    from ..services.signup_notifications import cancel_pending_subscription_reminders

    now = dt.datetime.now(dt.timezone.utc)
    with _tenant_charge_lock(user.restaurante_id):
        sub = (
            db.query(SaaSSubscription)
            .filter(SaaSSubscription.restaurante_id == user.restaurante_id)
            .with_for_update()
            .one_or_none()
        )
        if sub is None:
            raise HTTPException(404, 'Assinatura não encontrada.')
        if not is_trial_eligible_payment_method(sub.payment_method_type) and str(sub.payment_method_type or '').lower() not in {'boleto', 'hosted_invoice'}:
            raise HTTPException(409, 'Esta contratação não possui um meio cancelável pelo autoatendimento.')

        if sub.status != 'canceled':
            recurring = is_recurring_trial_payment_method(sub.payment_method_type)
            provider_name = str(sub.provider or 'mercado_pago').strip().lower()
            if provider_name == 'asaas':
                if sub.provider_subscription_id:
                    try:
                        default_saas_asaas_service.cancel_subscription(sub.provider_subscription_id)
                    except SaasAsaasError as exc:
                        if exc.status_code not in {404, 410}:
                            raise HTTPException(502, 'Não foi possível confirmar o cancelamento no Asaas. Tente novamente.') from exc
                open_invoices = (
                    db.query(DirectPixFeeInvoice)
                    .filter(
                        DirectPixFeeInvoice.restaurante_id == user.restaurante_id,
                        DirectPixFeeInvoice.provider == 'asaas',
                        DirectPixFeeInvoice.status == 'open',
                        DirectPixFeeInvoice.provider_payment_id.isnot(None),
                    )
                    .with_for_update()
                    .all()
                )
                for open_inv in open_invoices:
                    try:
                        remote_pmt = default_saas_asaas_service.get_payment(str(open_inv.provider_payment_id))
                    except SaasAsaasError as exc:
                        if exc.status_code in {404, 410}:
                            open_inv.status = 'canceled'
                            open_inv.provider_status = 'DELETED'
                            continue
                        raise HTTPException(
                            502,
                            'Não foi possível consultar a cobrança em aberto no Asaas para cancelamento. Tente novamente.',
                        ) from exc
                    remote_status = str((remote_pmt or {}).get('status') or '').upper()
                    if remote_status in {'CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'}:
                        reconcile_asaas_invoice_status(
                            db,
                            restaurant_id=int(user.restaurante_id),
                            invoice_id=str(open_inv.id),
                        )
                    elif remote_status == 'PENDING':
                        try:
                            default_saas_asaas_service.cancel_payment(str(open_inv.provider_payment_id))
                            open_inv.status = 'canceled'
                            open_inv.provider_status = 'DELETED'
                        except SaasAsaasError as exc:
                            if exc.status_code in {404, 410}:
                                open_inv.status = 'canceled'
                                open_inv.provider_status = 'DELETED'
                            else:
                                raise HTTPException(
                                    502,
                                    'Não foi possível cancelar a cobrança em aberto no Asaas. Tente novamente.',
                                ) from exc
            elif recurring:
                if not sub.provider_subscription_id:
                    raise HTTPException(409, 'Assinatura sem vínculo com o provedor.')
                try:
                    result = default_saas_mp_service.cancel_preapproval(sub.provider_subscription_id)
                except SaasMercadoPagoError as exc:
                    raise HTTPException(502, 'Não foi possível confirmar o cancelamento. Tente novamente.') from exc
                if result.get('status') not in {'cancelled', 'canceled'}:
                    raise HTTPException(502, 'O provedor ainda não confirmou o cancelamento.')

            previous = sub.status
            sub.status = 'canceled'
            sub.updated_at = now
            cancel_pending_subscription_reminders(db, user.restaurante_id)
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=user.restaurante_id,
                    actor=f'usuario:{user.id}',
                    action='SUBSCRIPTION_CANCEL',
                    reason='Cancelamento solicitado pelo administrador do restaurante',
                    before_data={'status': previous, 'payment_method_type': sub.payment_method_type},
                    after_data={
                        'status': 'canceled',
                        'payment_method_type': sub.payment_method_type,
                        'provider_authorization_canceled': recurring,
                    },
                )
            )
            notify_saas_billing_realtime(
                int(user.restaurante_id),
                event_type='subscription_canceled',
                status='canceled',
                db=db,
            )
            db.commit()

    is_pix = str(sub.payment_method_type or '').strip().lower() == 'pix'
    return {
        'status': 'canceled',
        'paidUntil': sub.current_period_end,
        'message': (
            'Assinatura cancelada. Nenhum novo Pix será gerado; um QR já emitido pode permanecer válido somente até expirar.'
            if is_pix
            else (
                'Cobranças automáticas canceladas. Como o período grátis ainda não havia começado, nenhuma parte dos 7 dias foi consumida.'
                if sub.trial_started_at is None
                else 'Cobranças automáticas canceladas. O acesso permanece até o fim do período vigente, inclusive do trial quando aplicável.'
            )
        ),
    }


@router.get('/payment-options')
def subscription_payment_options(
    plan: str | None = Query(default=None),
    billing_cycle: str | None = Query(default=None),
    as_of: dt.date | None = Query(default=None),
    user=Depends(administrator),
    db=Depends(get_db),
):
    """Retorna cotações autoritativas considerando grant Founder ou contrato preservado do restaurante."""
    sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == user.restaurante_id).one_or_none()
    rest = db.query(Restaurante).filter(Restaurante.id == user.restaurante_id).one_or_none()
    target_plan = (plan or getattr(rest, 'plano', None) or 'pocket').strip().lower()
    target_cycle = (billing_cycle or getattr(sub, 'billing_cycle', None) or 'mensal').strip().lower()
    is_founder = False
    net_override = None
    force_absorb = False
    try:
        resolved = resolve_tenant_subscription_price(db, int(user.restaurante_id), subscription=sub)
        is_founder = bool(resolved.is_founder)
        if plan is None and billing_cycle is None:
            net_override = resolved.amount
            force_absorb = is_founder or resolved.source in {'contract', 'founder_grant'}
    except FounderPriceConflictError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception:
        pass

    try:
        return build_checkout_payment_options(
            plan_id=target_plan,
            billing_cycle=target_cycle,
            as_of=as_of,
            net_override=net_override,
            is_founder=is_founder,
            force_absorb=force_absorb,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# Tenant admin may retrieve a publication and report its actual presentation.
# No tenant id is accepted from the client; authenticated session owns scope.
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal


class CycleRealignDisplayedPayload(BaseModel):
    model_config=ConfigDict(extra="forbid")
    revision: str=Field(pattern=r"^[0-9a-f]{64}$")
    displayed: Literal[True]


def _realign_notice_admin(user=Depends(get_current_user)):
    if (str(getattr(user,"cargo","") or "").lower()!="admin"
            or getattr(user,"qa_access_expires_at",None) is not None
            or getattr(user,"is_support_mode",False)):
        raise HTTPException(403,"Aviso restrito ao administrador do restaurante.")
    return user


@router.get("/cycle-realignment/notice")
def current_realign_notice(user=Depends(_realign_notice_admin)):
    from ..services.saas_cycle_realign_activation import pending_publication
    return {"notice":pending_publication(int(user.restaurante_id), user_id=user.id)}


@router.get("/cycle-realignment/notices/read")
def read_realign_notice_history(user=Depends(_realign_notice_admin)):
    from ..services.saas_cycle_realign_activation import read_notice_history
    return {"notices": read_notice_history(int(user.restaurante_id), user_id=user.id)}


@router.post("/cycle-realignment/notice/{publication_id}/displayed")
def report_realign_notice_displayed(publication_id:str,payload:CycleRealignDisplayedPayload,
                                    user=Depends(_realign_notice_admin)):
    from ..services.saas_cycle_realign_activation import pending_publication, acknowledge_notice
    from ..services.saas_cycle_realign import CycleRealignmentConflict
    rid=int(user.restaurante_id)
    publication=pending_publication(rid)
    if not publication or publication["publication_id"]!=publication_id:
        raise HTTPException(404,"Aviso não encontrado.")
    try:
        from ..services.saas_cycle_grace_correction import report_display
        if publication.get("correction"):
            return report_display(rid,publication_id,user_id=user.id,revision=payload.revision,confirm_seen=payload.displayed)
        return acknowledge_notice(rid,publication["approval_id"],user_id=user.id,
            revision=payload.revision,confirm_seen=payload.displayed,publication_id=publication_id,
            evidence_type="displayed")
    except CycleRealignmentConflict as exc:
        raise HTTPException(409,str(exc)) from None


class CycleRealignAckPayload(BaseModel):
    model_config=ConfigDict(extra="forbid")
    revision: str=Field(pattern=r"^[0-9a-f]{64}$")
    acknowledged: Literal[True]


@router.post("/cycle-realignment/notice/{publication_id}/acknowledged")
def acknowledge_realign_notice(publication_id:str,payload:CycleRealignAckPayload,
                                user=Depends(_realign_notice_admin)):
    from ..services.saas_cycle_realign_activation import acknowledge_published_notice
    from ..services.saas_cycle_realign import CycleRealignmentConflict
    try:
        return acknowledge_published_notice(int(user.restaurante_id),publication_id,user_id=user.id,
            revision=payload.revision,confirm_ack=payload.acknowledged)
    except CycleRealignmentConflict as exc:
        raise HTTPException(409,str(exc)) from None
