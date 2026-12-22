from __future__ import annotations
import datetime as dt
import logging
import re
from decimal import Decimal
from typing import Annotated
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from ..config import settings
from ..database import get_db, require_tenant_id
from ..models import Comanda, CaixaTurno, DirectPixReceipt, DirectPixFeeInvoice, OnlinePaymentIntent, RestaurantDirectPixConfig, Usuario
from ..security import require_permission
from ..security import get_current_user
from ..services.online_payments.direct_pix import normalize_key, merchant_text
from ..services.online_payments.base import ProviderPayment
from ..services.online_payments.account_connection import (
    enable_menu_pix,
    guard_receiver_change,
    MercadoPagoAccountConnectionError,
)
from ..services.online_payments.service import OnlinePaymentService, OnlinePaymentConfigurationError, OnlinePaymentValidationError
from ..services.direct_pix_billing import close_month
from ..services.direct_pix_test_release import TEST_TERMS_VERSION, test_registration_allowed
from ..websocket_manager import manager
from ..online_order_control_models import OnlineOrderOperationalAudit
from ..services.order_chat_service import queue_order_tracking_refresh

router = APIRouter(prefix='/payments/direct-pix', tags=['Pix direto'])
logger = logging.getLogger('koma.direct_pix')
TERMS_VERSION = 'direct-pix-v2-zero-commission'


def _advance_explicit_unpaid_release_in_session(
    db: Session,
    *,
    restaurant_id: int,
    intent: OnlinePaymentIntent,
    operator_user_id: str,
) -> bool:
    """Avança apenas quando o operador escolheu explicitamente preparar sem pagamento."""
    order = db.query(Comanda).filter(
        Comanda.restaurante_id == restaurant_id,
        Comanda.id == intent.comanda_id,
    ).with_for_update().one_or_none()
    if order is None or order.fechada:
        return False
    current_status = str(order.delivery_status or '').strip().lower()
    if current_status not in {'pendente', 'analise'}:
        return False

    from ..application.orders.lifecycle import OrderLifecycleCoordinator
    from ..application.printing import (
        PrintAction,
        PrintIntent,
        PrintSourceType,
        PrintTrigger,
        PrintingApplicationService,
        UniversalPrintingError,
    )

    target_status = (
        'aceito'
        if str(order.tipo or '').strip().lower() in {'entrega', 'delivery', 'retirada', 'viagem'}
        else 'producao'
    )
    transition = OrderLifecycleCoordinator.transition_check_status(
        db,
        restaurant_id=restaurant_id,
        comanda_id=order.id,
        target_status=target_status,
        operator_user_id=operator_user_id,
        commit=False,
        locked_comanda=order,
    )
    if not transition.changed:
        return False

    if transition.first_accept:
        try:
            PrintingApplicationService.request_print(
                db,
                PrintIntent(
                    restaurant_id=restaurant_id,
                    source_type=PrintSourceType.ORDER,
                    source_id=order.id,
                    action=PrintAction.PRINT,
                    trigger=PrintTrigger.AUTOMATIC,
                    requested_by='Liberação manual sem Pix confirmado',
                    idempotency_key=f'aceite:pedido:{order.id}:producao',
                ),
            )
        except UniversalPrintingError as exc:
            logger.warning(
                'Impressão automática falhou após liberação manual sem Pix confirmado do pedido %s: %s',
                order.id,
                exc,
            )

    return True


class PixConfiguration(BaseModel):
    enabled: bool
    key_type: str = Field(max_length=16)
    pix_key: str = Field(min_length=1, max_length=77)
    holder_name: str = Field(min_length=1,max_length=25)
    city: str = Field(min_length=1,max_length=15)
    accept_manual_confirmation_and_monthly_fees: bool = False


class PendingCancellation(BaseModel):
    checked_no_receipt: bool


class UnpaidRelease(BaseModel):
    acknowledge_payment_pending: bool


class ReceiptConfirmation(BaseModel):
    received_amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    bank_reference: str | None = Field(default=None, pattern=r'^[A-Za-z0-9][A-Za-z0-9._/-]{5,31}$')
    checked_bank_statement: bool

    @field_validator('bank_reference', mode='before')
    @classmethod
    def extract_bank_reference(cls, value: object) -> object:
        if value is None:
            return None
        if not isinstance(value, str):
            return value
        cleaned = value.strip()
        if not cleaned:
            return None
        if re.fullmatch(r'E[A-Za-z0-9]{31}', cleaned):
            return cleaned
        if any(ch.isspace() for ch in cleaned) or len(cleaned) > 32:
            matches = re.findall(r'(?<![A-Za-z0-9])E[A-Za-z0-9]{31}(?![A-Za-z0-9])', cleaned)
            unique = list(dict.fromkeys(matches))
            if len(unique) == 1:
                return unique[0]
        return cleaned


def available():
    if not settings.DIRECT_PIX_ENABLED:
        raise HTTPException(503, 'Pix direto ainda não está disponível.')


def config_payload(config):
    return {'available': settings.DIRECT_PIX_ENABLED, 'enabled': bool(config and config.enabled),
        'key_type': config.key_type if config else 'random', 'pix_key': config.pix_key if config else '',
        'holder_name': config.holder_name if config else '', 'city': config.city if config else '',
        'terms_version': TERMS_VERSION}


@router.get('/settings')
def read_settings(db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    config = db.query(RestaurantDirectPixConfig).filter(RestaurantDirectPixConfig.restaurante_id == require_tenant_id()).one_or_none()
    from ..services.billing_service import tenant_commercial_terms
    payload = config_payload(config)
    invalid_terms = False
    try:
        terms = tenant_commercial_terms(db, require_tenant_id())
    except RuntimeError:
        terms = None
        invalid_terms = True
    payload['commercial'] = ({'plan': terms.plan, 'billing_cycle': terms.billing_cycle,
        'billing_amount': str(terms.billing_amount), 'marketplace_rate': str(terms.marketplace_rate),
        'legal_version': terms.legal_version} if terms else None)
    payload['test_mode'] = bool(not invalid_terms and terms is None
        and test_registration_allowed(db, require_tenant_id()))
    return payload


@router.put('/settings')
def save_settings(payload: PixConfiguration, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    available()
    if payload.enabled and not payload.accept_manual_confirmation_and_monthly_fees:
        raise HTTPException(422, 'Confirme a conferência manual dos recebimentos.')
    try:
        key = normalize_key(payload.key_type,payload.pix_key)
        name = merchant_text(payload.holder_name,25)
        city = merchant_text(payload.city,15)
    except ValueError as exc:
        raise HTTPException(422,str(exc)) from exc
    rest_id = require_tenant_id()
    from ..models import Restaurante
    restaurant = db.query(Restaurante).filter(Restaurante.id == rest_id).with_for_update().one()
    test_mode = False
    if payload.enabled:
        if str(getattr(restaurant, 'saas_status', 'active') or 'active').strip().lower() != 'active':
            raise HTTPException(409, 'Restaurante inativo não pode ativar Pix próprio.')
        from ..services.billing_service import tenant_commercial_terms
        try:
            terms = tenant_commercial_terms(db, rest_id)
        except RuntimeError as exc:
            raise HTTPException(409,"Termos comerciais da assinatura indisponíveis.") from exc
        test_mode = terms is None and test_registration_allowed(db, rest_id)
    config = db.query(RestaurantDirectPixConfig).filter(RestaurantDirectPixConfig.restaurante_id == rest_id).one_or_none()
    changing = bool(config and (config.enabled and not payload.enabled or
        (config.key_type, config.pix_key, config.holder_name, config.city) != (payload.key_type, key, name, city)))
    try:
        if payload.enabled or changing:
            guard_receiver_change(db, restaurant_id=rest_id, provider='direct_pix',
                                  force_change=changing)
        if payload.enabled:
            enable_menu_pix(db, restaurant_id=rest_id)
    except MercadoPagoAccountConnectionError as exc:
        raise HTTPException(409, detail=exc.blocking_detail or str(exc)) from exc
    if payload.enabled:
        from ..models import RestaurantPaymentAccount
        db.query(RestaurantPaymentAccount).filter(RestaurantPaymentAccount.restaurante_id == rest_id,
            RestaurantPaymentAccount.status == 'active').update({'status': 'disconnected'})
    if config is None:
        config = RestaurantDirectPixConfig(restaurante_id=rest_id)
        db.add(config)
    config.enabled = payload.enabled
    config.key_type = payload.key_type
    config.pix_key = key
    config.holder_name = name
    config.city = city
    config.accepted_by = user.id
    config.accepted_at = dt.datetime.now(dt.timezone.utc)
    config.terms_version = TEST_TERMS_VERSION if test_mode else TERMS_VERSION
    if test_mode:
        from ..models import SuperAdminAuditLog
        db.add(SuperAdminAuditLog(restaurante_id=rest_id, actor=str(user.id),
            action='DIRECT_PIX_TEST_ACTIVATED',
            reason='Loja autorizada explicitamente na allowlist de teste; sem contrato ou assinatura.',
            after_data={'enabled': True, 'mode': 'test', 'terms_version': TEST_TERMS_VERSION}))
    manager.queue_committed_broadcast(db, {'event': 'config_updated'}, rest_id)
    db.commit()
    return config_payload(config)


@router.get('/pending')
def pending_receipts(db: Session = Depends(get_db), user: Usuario = Depends(require_permission('caixa:operar'))):
    rows = db.query(OnlinePaymentIntent,Comanda).join(Comanda,Comanda.id == OnlinePaymentIntent.comanda_id).filter(
        OnlinePaymentIntent.restaurante_id == require_tenant_id(), Comanda.restaurante_id == require_tenant_id(),
        OnlinePaymentIntent.provider == 'direct_pix', OnlinePaymentIntent.status.in_(['created','pending']),
    ).order_by(
        OnlinePaymentIntent.reconciliation_attempted_at.asc().nullslast(),
        OnlinePaymentIntent.created_at.asc(),
    ).limit(100).all()
    return [{
        'id': intent.id,
        'order_number': order.numero_pedido,
        'customer': order.identificador,
        'customer_phone': order.delivery_telefone,
        'amount': str(intent.amount),
        'status': 'aguardando_aprovacao_pix',
        'txid': intent.id.replace('-', '')[:25],
        'created_at': intent.created_at.isoformat() if intent.created_at else None,
        'released_unpaid': order.online_payment_status == 'pending_released',
        'customer_reported': intent.reconciliation_attempted_at is not None,
        'customer_reported_at': intent.reconciliation_attempted_at.isoformat() if intent.reconciliation_attempted_at else None,
    } for intent, order in rows]


@router.post('/{intent_id}/confirm')
def confirm_receipt(intent_id: str, payload: ReceiptConfirmation, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('caixa:operar'))):
    # Resolving existing intents remains possible even when the rollout flag is disabled.
    rest_id = require_tenant_id()
    intent = db.query(OnlinePaymentIntent).filter(OnlinePaymentIntent.restaurante_id == rest_id,
        OnlinePaymentIntent.id == intent_id, OnlinePaymentIntent.provider == 'direct_pix').with_for_update().one_or_none()
    if intent is None:
        raise HTTPException(404,'Cobrança não encontrada.')
    if not payload.checked_bank_statement or payload.received_amount != Decimal(str(intent.amount)):
        raise HTTPException(422,'Confira o recebimento do valor integral no extrato bancário.')
    if payload.bank_reference and payload.bank_reference.lower() == intent.id.replace('-', '')[:25].lower():
        raise HTTPException(422,'Informe o identificador da transferência no extrato bancário, não o TXID do QR Pix.')
    receipt = db.query(DirectPixReceipt).filter(DirectPixReceipt.restaurante_id == rest_id, DirectPixReceipt.intent_id == intent.id).one_or_none()
    if receipt and payload.bank_reference and receipt.bank_reference != payload.bank_reference:
        raise HTTPException(409,'Confirmação anterior tem outra referência bancária.')
    if intent.status not in {'created','pending','approved','cancelled','expired','rejected'}:
        raise HTTPException(409,'Cobrança encerrada não pode ser confirmada.')
    already_confirmed = receipt is not None
    if receipt is None:
        db.add(DirectPixReceipt(intent_id=intent.id,restaurante_id=rest_id,bank_reference=payload.bank_reference,
            confirmed_by=user.id,confirmed_at=dt.datetime.now(dt.timezone.utc),fee=Decimal(str(intent.marketplace_fee))))
    try:
        db.flush()
        _, became_approved = OnlinePaymentService.apply_provider_snapshot_in_session(db,
            account=OnlinePaymentService.account_for_intent(db,intent),intent=intent,
            payment=ProviderPayment(external_id=intent.external_payment_id or f'direct:{intent.id}',status='approved',
                amount=payload.received_amount,external_reference=intent.id))
        if became_approved:
            queue_order_tracking_refresh(db, rest_id, str(intent.comanda_id))
            manager.queue_committed_broadcast(db, {'event':'tables_updated'},rest_id)
        db.commit()
    except (IntegrityError,OnlinePaymentConfigurationError,OnlinePaymentValidationError) as exc:
        db.rollback()
        raise HTTPException(409,'Recebimento já usado ou pedido indisponível para confirmação.') from exc
    from ..services.online_payments.late_receipts import LATE_RECEIPT_MARKER
    if LATE_RECEIPT_MARKER in (intent.last_error or ''):
        return {'status':'approved','already_confirmed':already_confirmed,
                'late_receipt':True,'requires_manual_review':True}
    return {'status':'approved','already_confirmed':not became_approved}


@router.post('/{intent_id}/release-unpaid')
def release_unpaid(
    intent_id: str,
    payload: UnpaidRelease,
    db: Session = Depends(get_db),
    user: Usuario = Depends(require_permission('caixa:operar')),
):
    """Explicit operator override: publish to Kanban, NEVER approve the Pix."""
    if not payload.acknowledge_payment_pending:
        raise HTTPException(422, 'Confirme que o pedido será preparado sem pagamento confirmado.')
    tenant = require_tenant_id()
    intent = db.query(OnlinePaymentIntent).filter(
        OnlinePaymentIntent.restaurante_id == tenant,
        OnlinePaymentIntent.id == intent_id,
        OnlinePaymentIntent.provider == 'direct_pix',
    ).with_for_update().one_or_none()
    if intent is None:
        raise HTTPException(404, 'Cobrança Pix não encontrada.')
    if intent.status not in {'created', 'pending'}:
        raise HTTPException(409, 'Este Pix não está mais pendente.')
    order = db.query(Comanda).filter(
        Comanda.restaurante_id == tenant,
        Comanda.id == intent.comanda_id,
    ).with_for_update().one_or_none()
    if order is None or order.fechada:
        raise HTTPException(409, 'Pedido indisponível para liberação.')
    if order.online_payment_status == 'pending_released':
        return {'status': 'pending', 'released_unpaid': True, 'already_released': True}
    if order.online_payment_status != 'pending' or str(order.delivery_status or '').lower() not in {'pendente', 'analise'}:
        raise HTTPException(409, 'O pedido não está aguardando liberação.')
    shift = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == tenant, CaixaTurno.id == intent.turno_id,
    ).one_or_none()
    if shift is None or shift.status != 'aberto':
        raise HTTPException(409, 'Abra ou regularize o caixa antes de liberar o pedido.')
    order.online_payment_status = 'pending_released'
    try:
        if not OnlinePaymentService.publish_order_in_session(db, intent=intent, comanda=order):
            raise OnlinePaymentValidationError('Pedido sem lançamento não pode entrar no Kanban.')
        _advance_explicit_unpaid_release_in_session(
            db,
            restaurant_id=tenant,
            intent=intent,
            operator_user_id=user.id,
        )
        db.add(OnlineOrderOperationalAudit(
            restaurante_id=tenant,
            actor_user_id=user.id,
            action='direct_pix_unpaid_released',
            reason='Operador autorizou preparo com Pix ainda não confirmado.',
            before_data={'order_id': str(order.id), 'payment_status': 'pending'},
            after_data={'order_id': str(order.id), 'payment_status': 'pending_released',
                        'intent_id': str(intent.id), 'amount': str(intent.amount)},
        ))
        queue_order_tracking_refresh(db, tenant, str(order.id))
        manager.queue_committed_broadcast(db, {'event': 'tables_updated'}, tenant)
        db.commit()
    except (OnlinePaymentConfigurationError, OnlinePaymentValidationError, IntegrityError) as exc:
        db.rollback()
        raise HTTPException(409, 'Não foi possível liberar o pedido sem pagamento.') from exc
    return {'status': 'pending', 'released_unpaid': True, 'already_released': False}


@router.post('/{intent_id}/cancel')
def cancel_pending(intent_id: str, payload: PendingCancellation, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('caixa:operar'))):
    if not payload.checked_no_receipt:
        raise HTTPException(422,'Confira no extrato que o pagamento não foi recebido antes de cancelar.')
    rest_id = require_tenant_id()
    intent = db.query(OnlinePaymentIntent).filter(OnlinePaymentIntent.restaurante_id == rest_id,
        OnlinePaymentIntent.id == intent_id,OnlinePaymentIntent.provider == 'direct_pix').with_for_update().one_or_none()
    if intent is None:
        raise HTTPException(404,'Cobrança não encontrada.')
    if intent.status == 'approved':
        raise HTTPException(409,'Pix confirmado exige devolução bancária, não cancelamento de cobrança.')
    if db.query(DirectPixReceipt.intent_id).filter(
        DirectPixReceipt.restaurante_id == rest_id, DirectPixReceipt.intent_id == intent.id,
    ).first():
        raise HTTPException(409,'Recebimento tardio confirmado exige revisão ou devolução bancária.')
    order = db.query(Comanda).filter(Comanda.restaurante_id == rest_id,Comanda.id == intent.comanda_id).with_for_update().one()
    if order.online_payment_status == 'pending_released' and str(order.delivery_status or '').lower() not in {'pendente', 'analise'}:
        raise HTTPException(409, 'Pedido já em produção: regularize pela operação antes de cancelar o Pix.')
    previous_intent_status = intent.status
    previous_payment_status = order.online_payment_status
    intent.status = 'cancelled'
    order.online_payment_status = 'cancelled'
    OnlinePaymentService._finalize_unpaid_order_in_session(
        db,
        intent=intent,
        comanda=order,
        usuario_id=str(user.id),
    )
    db.add(OnlineOrderOperationalAudit(
        restaurante_id=rest_id,
        actor_user_id=str(user.id),
        action='direct_pix_cancelled_after_review',
        reason='Cancelamento manual de Pix próprio após conferência sem recebimento no extrato.',
        before_data={
            'intent_id': str(intent.id),
            'comanda_id': str(order.id),
            'order_number': order.numero_pedido,
            'intent_status': previous_intent_status,
            'online_payment_status': previous_payment_status,
        },
        after_data={
            'intent_id': str(intent.id),
            'comanda_id': str(order.id),
            'order_number': order.numero_pedido,
            'intent_status': intent.status,
            'online_payment_status': order.online_payment_status,
            'evidence_code': 'direct_pix_statement_checked_no_receipt',
        },
    ))
    queue_order_tracking_refresh(db, rest_id, str(order.id))
    manager.queue_committed_broadcast(db,{'event':'tables_updated'},rest_id)
    db.commit()
    return {'status':'cancelled','message':'Cancelamento no KÔMA não invalida o QR no banco. Confira eventuais recebimentos tardios.'}


@router.post('/invoices/close/{period}')
def close_invoice(period: str, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    if not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])',period):
        raise HTTPException(422,'Competência inválida.')
    try:
        row = close_month(db,restaurant_id=require_tenant_id(),period=period)
        db.commit()
    except ValueError as exc:
        db.rollback()
        raise HTTPException(409,str(exc)) from exc
    return {'id':row.id,'period':row.period,'fees':str(row.fees),'subscription_amount':str(row.subscription_amount),
        'total':str(row.fees+row.subscription_amount),'status':row.status}


@router.get('/invoices')
def list_invoices(db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    rows = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == require_tenant_id()).order_by(DirectPixFeeInvoice.period.desc()).limit(24).all()
    return [{'id':r.id,'period':r.period,'fees':str(r.fees),'subscription_amount':str(r.subscription_amount),
        'total':str(r.fees+r.subscription_amount),'status':r.status,
        'paid_at': r.paid_at.isoformat() if r.paid_at else None,
        'due_at': r.due_at.isoformat() if r.due_at else None,
        'subscription_due_at': r.subscription_due_at.isoformat() if r.subscription_due_at else None} for r in rows]


@router.post('/invoices/{invoice_id}/pix')
def invoice_pix(invoice_id: str, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    from ..services.direct_pix_billing import create_invoice_pix
    from ..services.saas_mercadopago import SaasMercadoPagoError
    try:
        return create_invoice_pix(db,restaurant_id=require_tenant_id(),invoice_id=invoice_id,payer_email=user.email)
    except (ValueError,SaasMercadoPagoError) as exc:
        db.rollback()
        raise HTTPException(409,str(exc)) from exc


@router.get('/invoices/{invoice_id}')
def invoice_statement(invoice_id: str, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar')),
    offset: Annotated[int, Query(ge=0, le=1000000)] = 0):
    tenant = require_tenant_id()
    invoice = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.id == invoice_id,
        DirectPixFeeInvoice.restaurante_id == tenant).one_or_none()
    if invoice is None:
        raise HTTPException(404, 'Fatura não encontrada.')
    rows = db.query(DirectPixReceipt, OnlinePaymentIntent, Comanda).join(
        OnlinePaymentIntent, OnlinePaymentIntent.id == DirectPixReceipt.intent_id).join(
        Comanda, Comanda.id == OnlinePaymentIntent.comanda_id).filter(
        DirectPixReceipt.invoice_id == invoice.id, DirectPixReceipt.restaurante_id == tenant,
        OnlinePaymentIntent.restaurante_id == tenant, Comanda.restaurante_id == tenant).order_by(
        DirectPixReceipt.confirmed_at, DirectPixReceipt.intent_id).offset(offset).limit(201).all()
    return {'id': invoice.id, 'period': invoice.period, 'fees': str(invoice.fees),
        'subscription_amount': str(invoice.subscription_amount),
        'total': str(invoice.fees + invoice.subscription_amount), 'status': invoice.status,
        'due_at': invoice.due_at.isoformat() if invoice.due_at else None,
        'items': [{'order_number': str(order.numero_pedido), 'amount': str(intent.amount),
            'fee': str(receipt.fee), 'method': intent.method,
            'confirmed_at': receipt.confirmed_at.isoformat()} for receipt, intent, order in rows[:200]],
        'has_more': len(rows) > 200}


@router.get('/billing-status')
def read_billing_status(db: Session = Depends(get_db), user: Usuario = Depends(get_current_user)):
    from ..models import DirectPixFeeInvoice
    from ..security import ensure_permission
    from ..services.billing_service import FounderPriceConflictError, resolve_tenant_subscription_price
    from ..services.direct_pix_billing import billing_summary

    tenant = require_tenant_id()
    summary = billing_summary(db, tenant)
    role = str(getattr(user, 'cargo', None) or getattr(user, 'role', '') or '').strip().lower()
    can_manage_billing = role in {'admin', 'superadmin'}
    if not can_manage_billing:
        try:
            ensure_permission(user, 'configuracoes:administrar')
            can_manage_billing = True
        except HTTPException:
            can_manage_billing = False

    if not can_manage_billing:
        return {
            'status': 'restricted' if not summary.get('new_sales_allowed', True) else 'current',
            'new_sales_allowed': bool(summary.get('new_sales_allowed', True)),
            'can_manage_billing': False,
            'open_total': None,
            'open_count': 0,
            'invoice_id': None,
            'due_at': None,
            'grace_until': None,
            'due_today': False,
            'last_trial_day': False,
        }

    plan_label = None
    expected_amount = None
    is_founder = False
    price_conflict = None
    try:
        resolved = resolve_tenant_subscription_price(db, tenant)
        plan_label = resolved.plan_label
        expected_amount = str(resolved.amount)
        is_founder = resolved.is_founder
    except FounderPriceConflictError as exc:
        price_conflict = str(exc)
        plan_label = 'KÔMA Founders'
        is_founder = True
    except Exception:
        pass

    latest_invoice = (
        db.query(DirectPixFeeInvoice)
        .filter(DirectPixFeeInvoice.restaurante_id == tenant)
        .order_by(DirectPixFeeInvoice.created_at.desc(), DirectPixFeeInvoice.period.desc())
        .first()
    )
    payment_state = 'none'
    hosted_invoice_url = None
    recently_confirmed = False
    payment_provider = None
    if latest_invoice is not None:
        payment_provider = latest_invoice.provider
        hosted_invoice_url = latest_invoice.hosted_invoice_url
        prov_status = str(latest_invoice.provider_status or '').upper()
        if latest_invoice.status == 'paid':
            payment_state = 'confirmed'
            if latest_invoice.paid_at is not None:
                import datetime as dt
                paid_at = latest_invoice.paid_at
                if paid_at.tzinfo is None:
                    paid_at = paid_at.replace(tzinfo=dt.timezone.utc)
                recently_confirmed = (dt.datetime.now(dt.timezone.utc) - paid_at) <= dt.timedelta(hours=48)
        elif latest_invoice.status == 'refunded':
            payment_state = 'refunded'
            hosted_invoice_url = None  # A refunded payment is not payable again.
        elif prov_status in {'AWAITING_RISK_ANALYSIS', 'CONFIRMED'}:
            payment_state = 'processing'
        elif prov_status == 'OVERDUE' or summary.get('status') in {'overdue', 'restricted'}:
            payment_state = 'overdue'
        elif latest_invoice.provider_payment_id:
            payment_state = 'pending'

    from ..contract_models import RestaurantContractAcceptance
    has_contract = (
        db.query(RestaurantContractAcceptance.id)
        .filter(RestaurantContractAcceptance.restaurante_id == tenant)
        .first()
        is not None
    )
    is_legitimate_owner = (
        role == 'admin'
        and getattr(user, 'qa_access_expires_at', None) is None
        and not bool(getattr(user, 'is_support_mode', False))
    )
    from ..models import Restaurante

    billing_mode = (
        db.query(Restaurante.billing_mode)
        .filter(Restaurante.id == tenant)
        .scalar()
    )
    is_subscription_eligible = (
        summary.get('subscription_status') != 'unconfigured'
        or str(billing_mode or '').strip().lower() == 'subscription'
    )
    contract_acceptance_pending = bool(
        is_legitimate_owner
        and not has_contract
        and is_subscription_eligible
    )

    return {
        **summary,
        'can_manage_billing': True,
        'contract_acceptance_pending': contract_acceptance_pending,
        'plan_label': plan_label,
        'expected_amount': expected_amount,
        'is_founder': is_founder,
        'price_conflict': price_conflict,
        'payment_provider': payment_provider,
        'payment_state': payment_state,
        'hosted_invoice_url': hosted_invoice_url,
        'recently_confirmed': recently_confirmed,
    }


@router.get('/invoices/{invoice_id}/payment-status')
def invoice_payment_status(invoice_id: str, db: Session = Depends(get_db), user: Usuario = Depends(require_permission('configuracoes:administrar'))):
    from ..services.direct_pix_billing import reconcile_invoice_payment
    from ..services.saas_mercadopago import default_saas_mp_service as provider, SaasMercadoPagoError
    tenant = require_tenant_id()
    row = db.query(DirectPixFeeInvoice.status, DirectPixFeeInvoice.provider_payment_id, DirectPixFeeInvoice.provider).filter(
        DirectPixFeeInvoice.restaurante_id == tenant, DirectPixFeeInvoice.id == invoice_id).one_or_none()
    if row is None:
        raise HTTPException(404, 'Fatura não encontrada.')
    if row.status == 'paid':
        return {'status': 'approved'}
    if not row.provider_payment_id:
        return {'status': 'not_generated'}
    if row.provider == 'asaas':
        from ..services.saas_asaas_billing import reconcile_asaas_invoice_status
        return reconcile_asaas_invoice_status(db, restaurant_id=tenant, invoice_id=invoice_id)
    if row.provider == 'manual_pix' or str(row.provider_payment_id).startswith('manual-'):
        return {'status': 'pending', 'provider': 'manual_pix'}
    payment_id = row.provider_payment_id
    # Release the read transaction before waiting for the provider.
    db.commit()
    try:
        payment = provider.get_payment(payment_id)
        paid = reconcile_invoice_payment(db, restaurant_id=tenant, invoice_id=invoice_id, payment=payment)
        db.commit()
        return {'status': 'approved' if paid else str(payment.get('status') or 'pending')}
    except (ValueError, SaasMercadoPagoError) as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
