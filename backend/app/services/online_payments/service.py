from __future__ import annotations

import datetime
import logging
import uuid
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import case, or_, func
from sqlalchemy.orm import Session

from ...config import settings
from ...database import SessionLocal
from ...domain.orders.events import OrderCreated
from ...domain.orders.types import FulfillmentType, OrderChannel, normalize_to_fulfillment
from ...models import (
    CaixaTurno,
    Comanda,
    Lancamento,
    OnlinePaymentIntent,
    Pagamento,
    Restaurante,
    RestaurantPaymentAccount,
    RestaurantDirectPixConfig,
)
from ..outbox import enqueue_outbox_event_in_session
from .base import ProviderPayment
from .provider_evidence import record_provider_evidence
from .late_receipts import closed_comanda_has_late_receipt, has_late_receipt, record_late_receipt
from .mercado_pago import MercadoPagoError, MercadoPagoProvider
from .provider_registry import UnsupportedPaymentProviderError, close_provider, provider_for_account
from .oauth import MercadoPagoOAuthError, refresh_access_token
from .account_connection import is_marketplace_owner_account
from .pagbank.oauth import PagBankOAuthError, refresh_access_token as refresh_pagbank, environment_for_restaurant as pagbank_environment, is_application_owner, credential as pagbank_credential, owner_receiver_blocked, owner_receiver_pilot_enabled


MONEY = Decimal("0.01")
TOKEN_REFRESH_SKEW = datetime.timedelta(minutes=5)
UNPAID_TERMINAL_STATUSES = frozenset({"rejected", "cancelled", "expired"})
UNRESOLVED_ONLINE_PAYMENT_STATUSES = frozenset({"created", "pending", "error"})
logger = logging.getLogger("koma.online_payments")


class OnlinePaymentConfigurationError(RuntimeError):
    pass


class OnlinePaymentValidationError(RuntimeError):
    pass


class OnlinePaymentOriginalShiftError(OnlinePaymentConfigurationError):
    pass


def _money(value: object) -> Decimal:
    return Decimal(str(value)).quantize(MONEY, rounding=ROUND_HALF_UP)


def _as_utc(value: datetime.datetime) -> datetime.datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _mapped_status(provider_status: str) -> str:
    return {
        "approved": "approved",
        "pending": "pending",
        "in_process": "pending",
        "authorized": "pending",
        "rejected": "rejected",
        "cancelled": "cancelled",
        "expired": "expired",
    }.get((provider_status or "").lower(), "pending")


def _token_needs_refresh(expires_at: datetime.datetime | None) -> bool:
    if expires_at is None:
        return False
    normalized = expires_at
    if normalized.tzinfo is None:
        normalized = normalized.replace(tzinfo=datetime.timezone.utc)
    return normalized <= datetime.datetime.now(datetime.timezone.utc) + TOKEN_REFRESH_SKEW


def _token_expiry(expires_in: int | None) -> datetime.datetime | None:
    if expires_in is None or expires_in <= 0:
        return None
    return datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=expires_in)


def _provider_adapter(account: RestaurantPaymentAccount):
    return provider_for_account(
        account,
        mercado_pago_factory=MercadoPagoProvider,
    )


class OnlinePaymentService:
    @classmethod
    def _refresh_account_credentials(
        cls,
        db: Session,
        account: RestaurantPaymentAccount,
        *,
        force: bool = False,
        known_access_token: str | None = None,
    ) -> RestaurantPaymentAccount:
        """Renova credenciais OAuth numa transação independente da transação do pedido.

        O refresh token do Mercado Pago pode rotacionar. Por isso a renovação precisa
        ser commitada antes de continuar o pedido; um rollback posterior do pedido não
        pode restaurar um refresh token que o provedor já invalidou.
        """
        refresh_db = SessionLocal(restaurante_id=account.restaurante_id)
        try:
            locked = (
                refresh_db.query(RestaurantPaymentAccount)
                .filter(
                    RestaurantPaymentAccount.restaurante_id == account.restaurante_id,
                    RestaurantPaymentAccount.id == account.id,
                    RestaurantPaymentAccount.provider == account.provider,
                    RestaurantPaymentAccount.status == account.status,
                )
                .with_for_update()
                .first()
            )
            if locked is None:
                raise OnlinePaymentConfigurationError(
                    "A conta de pagamento precisa ser reconectada."
                )

            locked_access_token = locked.access_token
            if force and known_access_token and locked_access_token != known_access_token:
                # Outra requisição já renovou as credenciais enquanto esperávamos o lock.
                refresh_db.rollback()
            elif not force and not _token_needs_refresh(locked.token_expires_at):
                refresh_db.rollback()
            else:
                current_refresh_token = locked.refresh_token
                if not current_refresh_token:
                    raise OnlinePaymentConfigurationError(
                        "A conta de pagamento precisa ser reconectada."
                    )
                try:
                    tokens = (refresh_pagbank(current_refresh_token, environment=locked.provider_environment)
                              if locked.provider == "pagbank" else refresh_access_token(current_refresh_token))
                except (MercadoPagoOAuthError, PagBankOAuthError) as exc:
                    logger.warning(
                        "Falha ao renovar OAuth provider=%s tenant=%s",
                        locked.provider, account.restaurante_id,
                    )
                    raise OnlinePaymentConfigurationError(
                        "Não foi possível renovar a conexão de pagamento. Reconecte a conta e tente novamente."
                    ) from exc

                if (
                    locked.provider_user_id
                    and tokens.provider_user_id != locked.provider_user_id
                ):
                    raise OnlinePaymentConfigurationError(
                        "A renovação retornou uma conta diferente. Reconecte a conta."
                    )

                if locked.provider == "pagbank":
                    locked.webhook_secret = locked.access_token
                locked.access_token = tokens.access_token
                if tokens.refresh_token:
                    locked.refresh_token = tokens.refresh_token
                if tokens.public_key:
                    locked.public_key = tokens.public_key
                locked.provider_user_id = tokens.provider_user_id
                locked.token_expires_at = _token_expiry(tokens.expires_in)
                locked.updated_at = datetime.datetime.now(datetime.timezone.utc)
                refresh_db.commit()
                logger.info(
                    "Credenciais OAuth renovadas provider=%s tenant=%s",
                    locked.provider, account.restaurante_id,
                )
        except OnlinePaymentConfigurationError:
            refresh_db.rollback()
            raise
        finally:
            refresh_db.close()

        # A sessão do pedido pode ter carregado a linha antes da renovação. Recarrega
        # os campos criptografados sem interferir nos demais writes/locks da transação.
        db.refresh(account)
        return account

    @staticmethod
    def public_payment_capabilities(db: Session, restaurant_id: int, *, include_direct: bool = False):
        from ..direct_pix_test_release import TEST_TERMS_VERSION, test_tenant_allowed
        # One roundtrip: keep the public catalog's existing read budget.
        direct = db.query(RestaurantDirectPixConfig.restaurante_id).filter(
            RestaurantDirectPixConfig.restaurante_id == restaurant_id,
            RestaurantDirectPixConfig.enabled.is_(True),
            or_(RestaurantDirectPixConfig.terms_version.is_(None), RestaurantDirectPixConfig.terms_version != TEST_TERMS_VERSION) if not test_tenant_allowed(restaurant_id) else True,
        ).exists()
        environment = pagbank_environment(restaurant_id)
        application_owner = pagbank_credential('APPLICATION_OWNER_ACCOUNT_ID', environment)
        owner_allowed = owner_receiver_pilot_enabled(restaurant_id, environment=environment)
        pagbank = db.query(RestaurantPaymentAccount.id).filter(
            RestaurantPaymentAccount.restaurante_id == restaurant_id,
            RestaurantPaymentAccount.provider == "pagbank",
            RestaurantPaymentAccount.provider_environment == environment,
            RestaurantPaymentAccount.status == "active",
            RestaurantPaymentAccount._access_token.isnot(None),
            RestaurantPaymentAccount._access_token != '',
            RestaurantPaymentAccount.provider_user_id != application_owner if (application_owner and not owner_allowed) else True,
        ).exists()
        mercado_pago = db.query(RestaurantPaymentAccount.id).filter(
            RestaurantPaymentAccount.restaurante_id == restaurant_id,
            RestaurantPaymentAccount.provider == "mercado_pago",
            RestaurantPaymentAccount.status == "active",
            RestaurantPaymentAccount._access_token.isnot(None),
            RestaurantPaymentAccount._access_token != '',
            RestaurantPaymentAccount._webhook_secret.isnot(None),
            RestaurantPaymentAccount._webhook_secret != '',
            RestaurantPaymentAccount.provider_user_id != settings.MERCADO_PAGO_MARKETPLACE_USER_ID.strip()
                if settings.MERCADO_PAGO_MARKETPLACE_USER_ID.strip() else True,
        ).exists()
        automatic_count = db.query(func.count(RestaurantPaymentAccount.id)).filter(
            RestaurantPaymentAccount.restaurante_id == restaurant_id,
            RestaurantPaymentAccount.status == "active",
        ).scalar_subquery()
        any_direct = db.query(RestaurantDirectPixConfig.restaurante_id).filter(
            RestaurantDirectPixConfig.restaurante_id == restaurant_id,
            RestaurantDirectPixConfig.enabled.is_(True),
        ).exists()
        receiver_count = case((any_direct, 1), else_=0) + automatic_count
        enabled, document, direct_enabled = db.query(
            (receiver_count == 1) & case((direct, bool(settings.DIRECT_PIX_ENABLED)), else_=(mercado_pago | pagbank)),
            (receiver_count == 1) & pagbank,
            (receiver_count == 1) & direct & bool(settings.DIRECT_PIX_ENABLED),
        ).one()
        result = (bool(enabled), bool(document))
        return (*result, bool(direct_enabled)) if include_direct else result

    @classmethod
    def has_active_account(cls, db: Session, restaurant_id: int) -> bool:
        return cls.public_payment_capabilities(db, restaurant_id)[0]

    @classmethod
    def requires_payer_document(cls, db: Session, restaurant_id: int) -> bool:
        return cls.public_payment_capabilities(db, restaurant_id)[1]

    @classmethod
    def active_account(cls, db: Session, restaurant_id: int) -> RestaurantPaymentAccount:
        db.query(Restaurante).filter(Restaurante.id == restaurant_id).with_for_update().one()
        config = db.query(RestaurantDirectPixConfig).filter(
            RestaurantDirectPixConfig.restaurante_id == restaurant_id,
            RestaurantDirectPixConfig.enabled.is_(True),
        ).first()
        if config is not None:
            from ..direct_pix_test_release import TEST_TERMS_VERSION, test_tenant_allowed
            if (not settings.DIRECT_PIX_ENABLED or
                config.terms_version == TEST_TERMS_VERSION and not test_tenant_allowed(restaurant_id)):
                raise OnlinePaymentConfigurationError("Pix direto temporariamente indisponível. Escolha pagamento na entrega.")
            if db.query(RestaurantPaymentAccount.id).filter(
                RestaurantPaymentAccount.restaurante_id == restaurant_id,
                RestaurantPaymentAccount.status == 'active').first():
                raise OnlinePaymentConfigurationError('Há mais de um provedor de recebimento ativo. Resolva a configuração antes de receber Pix.')
            return RestaurantPaymentAccount(restaurante_id=restaurant_id, provider="direct_pix", status="active")
        accounts = (
            db.query(RestaurantPaymentAccount)
            .filter(
                RestaurantPaymentAccount.restaurante_id == restaurant_id,
                RestaurantPaymentAccount.status == "active",
            )
            .order_by(RestaurantPaymentAccount.updated_at.desc(), RestaurantPaymentAccount.id.desc())
            .all()
        )
        if not accounts:
            raise OnlinePaymentConfigurationError(
                "O pagamento online ainda não foi ativado por este restaurante. Escolha dinheiro ou fale com o estabelecimento."
            )
        if len(accounts) > 1:
            raise OnlinePaymentConfigurationError(
                "Há mais de um provedor de recebimento ativo. O KÔMA Pagamentos permite somente um provedor conectado por vez."
            )

        account = accounts[0]
        if account.provider == "mercado_pago":
            if is_marketplace_owner_account(account.provider_user_id):
                raise OnlinePaymentConfigurationError(
                    "A conta Mercado Pago conectada é a proprietária da aplicação KÔMA. "
                    "O restaurante precisa conectar uma conta Mercado Pago própria."
                )
            if not account.access_token or not account.webhook_secret:
                raise OnlinePaymentConfigurationError("A conta de pagamento precisa ser reconectada.")
            if _token_needs_refresh(account.token_expires_at):
                account = cls._refresh_account_credentials(db, account)
        elif account.provider == "pagbank":
            if owner_receiver_blocked(restaurant_id, account.provider_user_id, environment=account.provider_environment):
                raise OnlinePaymentConfigurationError('A conta proprietária da aplicação KÔMA não pode receber vendas como restaurante.')
            if account.provider_environment != pagbank_environment(restaurant_id):
                raise OnlinePaymentConfigurationError("Reconecte o PagBank no ambiente atual antes de receber Pix.")
            if not account.access_token:
                raise OnlinePaymentConfigurationError("Reconecte a conta PagBank.")
            if _token_needs_refresh(account.token_expires_at):
                account = cls._refresh_account_credentials(db, account)
        else:
            try:
                close_provider(_provider_adapter(account))
            except UnsupportedPaymentProviderError as exc:
                raise OnlinePaymentConfigurationError(str(exc)) from exc

        if not settings.KOMA_PUBLIC_API_URL:
            raise OnlinePaymentConfigurationError("A URL pública de pagamentos ainda não foi configurada.")
        return account

    @classmethod
    def account_for_intent(cls, db: Session, intent: OnlinePaymentIntent) -> RestaurantPaymentAccount:
        if intent.provider == "direct_pix":
            return RestaurantPaymentAccount(restaurante_id=intent.restaurante_id, provider="direct_pix", status="active")
        account = db.query(RestaurantPaymentAccount).filter(
            RestaurantPaymentAccount.restaurante_id == intent.restaurante_id,
            RestaurantPaymentAccount.provider == intent.provider,
            RestaurantPaymentAccount.status.in_(("active", "disconnected")),
        ).one_or_none()
        if account is None or not account.access_token:
            raise OnlinePaymentConfigurationError("A conta original do pagamento precisa ser reconectada.")
        if account.provider == "pagbank" and account.provider_environment not in {"sandbox", "production"}:
            raise OnlinePaymentConfigurationError("O Pix pertence a outro ambiente PagBank e não pode ser consultado aqui.")
        if _token_needs_refresh(account.token_expires_at):
            account = cls._refresh_account_credentials(db, account)
        return account

    @staticmethod
    def open_shift(db: Session, restaurant_id: int) -> CaixaTurno:
        shift = db.query(CaixaTurno).filter(
            CaixaTurno.restaurante_id == restaurant_id,
            CaixaTurno.status == "aberto",
        ).order_by(CaixaTurno.id.desc()).with_for_update().first()
        if shift is None:
            raise OnlinePaymentConfigurationError(
                "O caixa precisa estar aberto para receber pagamentos online."
            )
        return shift

    @staticmethod
    def marketplace_fee(amount: Decimal, stored_plan: str | None) -> Decimal:
        return Decimal("0.00")

    @classmethod
    def marketplace_fee_for_tenant(cls, db: Session, amount: Decimal, restaurant: Restaurante) -> Decimal:
        # No platform transaction fee on new payments; historical intents stay intact.
        return Decimal("0.00")

    @classmethod
    def create_intent_in_session(
        cls,
        db: Session,
        *,
        comanda: Comanda,
        turno: CaixaTurno,
        amount: Decimal,
        idempotency_key: str,
        provider: str = "mercado_pago",
    ) -> OnlinePaymentIntent:
        restaurant = db.query(Restaurante).filter(
            Restaurante.id == comanda.restaurante_id,
        ).first()
        if restaurant is None:
            raise OnlinePaymentConfigurationError("Restaurante não encontrado para calcular o pagamento online.")

        normalized_amount = _money(amount)
        settlement = "none" if provider == "pagbank" else "invoiced" if provider == "direct_pix" else "split"
        if provider == "direct_pix":
            from ..direct_pix_test_release import TEST_TERMS_VERSION, test_registration_allowed
            direct_config = db.query(RestaurantDirectPixConfig).filter(
                RestaurantDirectPixConfig.restaurante_id == comanda.restaurante_id).one_or_none()
            if direct_config and direct_config.terms_version == TEST_TERMS_VERSION:
                if not direct_config.enabled or not test_registration_allowed(db, int(restaurant.id)):
                    raise OnlinePaymentConfigurationError("O teste do Pix Direto não está autorizado para este restaurante.")
                from ..billing_service import tenant_commercial_terms
                if tenant_commercial_terms(db, int(restaurant.id)) is not None:
                    raise OnlinePaymentConfigurationError("Restaurante contratado precisa reconfigurar o Pix Direto comercial.")
                settlement = "test"
        fee = Decimal("0.00") if settlement == "test" else cls.marketplace_fee_for_tenant(
            db, normalized_amount, restaurant,
        )
        if fee == 0 and settlement != "test":
            settlement = "none"
        intent = OnlinePaymentIntent(
            restaurante_id=comanda.restaurante_id,
            comanda_id=comanda.id,
            turno_id=turno.id,
            provider=provider,
            method="pix",
            status="created",
            amount=float(normalized_amount),
            marketplace_fee=float(fee),
            fee_settlement=settlement,
            idempotency_key=idempotency_key,
        )
        comanda.online_payment_status = "pending"
        db.add(intent)
        db.flush()
        return intent

    @staticmethod
    def _finalize_unpaid_order_in_session(
        db: Session,
        *,
        intent: OnlinePaymentIntent,
        comanda: Comanda,
        usuario_id: str | None = None,
    ) -> None:
        """Encerra pedido nunca publicado após estado terminal sem recebimento."""
        if intent.status not in UNPAID_TERMINAL_STATUSES or comanda.fechada:
            return

        from ..inventory import estornar_estoque_dos_itens

        estornar_estoque_dos_itens(db, comanda.itens, usuario_id=usuario_id)

        lancamentos = db.query(Lancamento).filter(
            Lancamento.restaurante_id == intent.restaurante_id,
            Lancamento.comanda_id == comanda.id,
        ).with_for_update().all()
        for lancamento in lancamentos:
            if lancamento.status not in {"finalizado", "recusado", "cancelado"}:
                lancamento.status = "recusado"

        for item in comanda.itens:
            if item.status != "cancelado":
                item.status = "cancelado"
            item.pago = False

        comanda.delivery_status = "recusado"
        comanda.status_comanda = None
        comanda.fechada = True
        if comanda.fechado_em is None:
            comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)

    @staticmethod
    def publish_order_in_session(
        db: Session, *, intent: OnlinePaymentIntent, comanda: Comanda
    ) -> bool:
        """Publish a public order once it is operationally released.

        Financial approval and explicit unpaid release both use this owner.
        The caller must hold the intent and order locks and choose idempotently
        whether publication has already happened.
        """
        lancamento = db.query(Lancamento).filter(
            Lancamento.restaurante_id == intent.restaurante_id,
            Lancamento.comanda_id == comanda.id,
        ).order_by(Lancamento.timestamp.asc(), Lancamento.id.asc()).first()
        if lancamento is None:
            # Provider webhooks can settle historical/synthetic financial-only
            # checks without a kitchen launch. Preserve their approval flow.
            return False
        event = OrderCreated(
            restaurant_id=intent.restaurante_id,
            order_id=lancamento.id,
            check_id=comanda.id,
            display_number=str(comanda.numero_pedido),
            check_number=comanda.numero_pedido,
            channel=OrderChannel.WEB_CARDAPIO,
            fulfillment=normalize_to_fulfillment(comanda.tipo),
            total=_money(intent.amount),
            items_count=len([item for item in comanda.itens if item.status != "cancelado"]),
            customer_name=comanda.identificador,
            customer_phone=comanda.delivery_telefone,
            idempotency_key=comanda.idempotency_key,
        )
        enqueue_outbox_event_in_session(
            db, event, aggregate_type="order", aggregate_id=str(lancamento.id)
        )
        from ..staff_push import enqueue_staff_order_alert
        enqueue_staff_order_alert(db, event)
        from ..central_whatsapp import enqueue_operator_alert
        enqueue_operator_alert(db, event)
        return True

    @classmethod
    def apply_provider_snapshot_in_session(
        cls,
        db: Session,
        *,
        account: RestaurantPaymentAccount,
        intent: OnlinePaymentIntent,
        payment: ProviderPayment,
    ) -> tuple[OnlinePaymentIntent, bool]:
        """Aplica a verdade do provedor de forma transacional e idempotente.

        Todos os caminhos que observam um status do provedor (criação do Pix,
        webhook, reconciliação ou retry) devem passar por este método. O retorno
        booleano indica se os efeitos de aprovação foram materializados agora.
        """
        locked_intent = db.query(OnlinePaymentIntent).filter(
            OnlinePaymentIntent.restaurante_id == account.restaurante_id,
            OnlinePaymentIntent.id == intent.id,
            OnlinePaymentIntent.provider == account.provider,
        ).populate_existing().with_for_update().one()

        if not (payment.external_id or "").strip():
            raise OnlinePaymentValidationError("Resposta inválida do provedor de pagamento.")
        if payment.external_reference != locked_intent.id:
            raise OnlinePaymentValidationError("Pagamento não corresponde ao pedido registrado.")
        if _money(payment.amount) != _money(locked_intent.amount):
            raise OnlinePaymentValidationError("Pagamento não corresponde ao pedido registrado.")
        if (
            locked_intent.external_payment_id
            and locked_intent.external_payment_id != payment.external_id
        ):
            raise OnlinePaymentValidationError("Pagamento externo divergente da intenção registrada.")

        # Persisted bank evidence wins over subsequent provider snapshots and
        # over the transient diagnostic stored in last_error.
        if locked_intent.status != "approved" and has_late_receipt(db, locked_intent):
            return locked_intent, False
        locked_intent.external_payment_id = payment.external_id
        mapped = _mapped_status(payment.status)

        # Aprovação financeira é monotônica contra snapshots pendentes ou rejeitados transitórios.
        # No entanto, se o provedor informar que o pagamento foi estornado/reembolsado ou cancelado,
        # o ciclo operacional deve ser imediatamente baixado.
        if locked_intent.status == "approved":
            if mapped != "approved":
                provider_status = (payment.status or "").strip().lower()
                if provider_status in {"refunded", "cancelled", "charged_back"}:
                    # Reembolso/cancelamento vindo diretamente do Mercado Pago deve
                    # usar exatamente o mesmo fechamento transacional do fluxo de
                    # reembolso manual: cancelar itens, estornar estoque e notificar
                    # o Caixa, sem duplicar a política em dois lugares.
                    from .refunds import _close_refunded_order_in_session

                    _close_refunded_order_in_session(
                        db,
                        restaurante_id=account.restaurante_id,
                        comanda_id=locked_intent.comanda_id,
                        intent=locked_intent,
                    )
                return locked_intent, False
            if locked_intent.pagamento_id:
                existing_payment = db.query(Pagamento).filter(
                    Pagamento.restaurante_id == account.restaurante_id,
                    Pagamento.id == locked_intent.pagamento_id,
                ).first()
                if (
                    existing_payment is None
                    or existing_payment.status != "aprovado"
                    or _money(existing_payment.valor) != _money(locked_intent.amount)
                ):
                    raise OnlinePaymentValidationError(
                        "Pagamento já registrado diverge da aprovação recebida do provedor."
                    )
                record_provider_evidence(
                    db, intent=locked_intent, account=account, payment=payment, replay=True,
                )
                # Replay idempotente de uma aprovação já conciliada nunca pode
                # sobrescrever o estado posterior da comanda (ex: pedido já estornado).
                return locked_intent, False
        if locked_intent.status in UNPAID_TERMINAL_STATUSES:
            if mapped != "approved":
                return locked_intent, False

        comanda = db.query(Comanda).filter(
            Comanda.restaurante_id == account.restaurante_id,
            Comanda.id == locked_intent.comanda_id,
        ).populate_existing().with_for_update().one()
        if mapped == "approved":
            shift = db.query(CaixaTurno).filter(
                CaixaTurno.restaurante_id == account.restaurante_id,
                CaixaTurno.id == locked_intent.turno_id,
            ).with_for_update().first()
            if shift is None:
                raise OnlinePaymentOriginalShiftError(
                    "Pagamento aprovado sem o turno de caixa original para conciliação."
                )
            # A local QR deadline does not prove bank expiry or when money moved.
            # Preserve tracking/recovery of an otherwise active, valid payment.
            if locked_intent.status in UNPAID_TERMINAL_STATUSES or comanda.fechada or shift.status != "aberto":
                record_late_receipt(
                    db, intent=locked_intent,
                    reason="closed_shift" if shift.status != "aberto" else (
                        "closed_order" if comanda.fechada else "expired_or_cancelled_charge"
                    ),
                )
                return locked_intent, False
        was_released_unpaid = comanda.online_payment_status == "pending_released"
        locked_intent.status = mapped
        locked_intent.last_error = None
        comanda.online_payment_status = mapped

        if mapped != "approved":
            if mapped in UNPAID_TERMINAL_STATUSES:
                cls._finalize_unpaid_order_in_session(
                    db,
                    intent=locked_intent,
                    comanda=comanda,
                )
            return locked_intent, False

        payment_idempotency_key = f"online:{locked_intent.provider}:{payment.external_id}"
        pagamento = None
        if locked_intent.pagamento_id:
            pagamento = db.query(Pagamento).filter(
                Pagamento.restaurante_id == account.restaurante_id,
                Pagamento.id == locked_intent.pagamento_id,
            ).with_for_update().first()
        if pagamento is None:
            pagamento = db.query(Pagamento).filter(
                Pagamento.restaurante_id == account.restaurante_id,
                Pagamento.idempotency_key == payment_idempotency_key,
            ).with_for_update().first()

        approval_effects_applied = pagamento is None
        if pagamento is None:
            pagamento = Pagamento(
                id=str(uuid.uuid4()),
                restaurante_id=account.restaurante_id,
                comanda_id=comanda.id,
                turno_id=locked_intent.turno_id,
                valor=float(_money(locked_intent.amount)),
                metodo="pix",
                status="aprovado",
                idempotency_key=payment_idempotency_key,
                cliente_id=comanda.cliente_id,
                nome_cliente=comanda.identificador,
            )
            # Atualiza valor_pago antes do flush para que o listener de ledger
            # materialize PagamentoAlocacao na mesma unidade de trabalho e preserve
            # eventual pagamento parcial anterior em pedidos liberados sem confirmação.
            comanda.valor_pago = float(
                _money(_money(comanda.valor_pago or 0) + _money(locked_intent.amount))
            )
            db.add(pagamento)
            db.flush()
        else:
            if pagamento.status != "aprovado" or _money(pagamento.valor) != _money(locked_intent.amount):
                raise OnlinePaymentValidationError(
                    "Pagamento já registrado diverge da aprovação recebida do provedor."
                )
            if _money(comanda.valor_pago or 0) < _money(locked_intent.amount):
                comanda.valor_pago = float(_money(locked_intent.amount))

        locked_intent.pagamento_id = pagamento.id
        record_provider_evidence(db, intent=locked_intent, account=account, payment=payment)
        if locked_intent.approved_at is None:
            locked_intent.approved_at = datetime.datetime.now(datetime.timezone.utc)
        for item in comanda.itens:
            if item.status != "cancelado":
                item.pago = True

        if approval_effects_applied and not was_released_unpaid:
            cls.publish_order_in_session(db, intent=locked_intent, comanda=comanda)
            # A quitação não muda o estado por conta própria: reutiliza a
            # política operacional do restaurante, só na primeira aprovação.
            from ..online_order_control import auto_accept_online_order_if_enabled

            auto_accept_online_order_if_enabled(
                db, restaurante_id=account.restaurante_id, comanda=comanda,
                operator_user_id=getattr(comanda, "garcom_id", None),
            )

        return locked_intent, approval_effects_applied

    @classmethod
    def ensure_pix_created(
        cls,
        db: Session,
        *,
        intent: OnlinePaymentIntent,
        payer_email: str,
        payer_name: str | None = None,
        payer_tax_id: str | None = None,
        account: RestaurantPaymentAccount | None = None,
    ) -> OnlinePaymentIntent:
        if intent.external_payment_id:
            return intent
        if intent.provider == "direct_pix":
            from .direct_pix import brcode
            config = db.query(RestaurantDirectPixConfig).filter(
                RestaurantDirectPixConfig.restaurante_id == intent.restaurante_id,
                RestaurantDirectPixConfig.enabled.is_(True),
            ).one_or_none()
            from ..direct_pix_test_release import TEST_TERMS_VERSION, test_tenant_allowed
            if (not settings.DIRECT_PIX_ENABLED or config is None or
                config.terms_version == TEST_TERMS_VERSION and not test_tenant_allowed(intent.restaurante_id)):
                raise OnlinePaymentConfigurationError("Pix direto indisponível.")
            locked = db.query(OnlinePaymentIntent).filter(
                OnlinePaymentIntent.restaurante_id == intent.restaurante_id,
                OnlinePaymentIntent.id == intent.id,
            ).with_for_update().one()
            if locked.qr_code is None:
                locked.qr_code = brcode(key=config.pix_key, name=config.holder_name, city=config.city,
                    amount=_money(locked.amount), txid=locked.id.replace("-", "")[:25])
                locked.external_payment_id = f"direct:{locked.id}"
                locked.status = "pending"
                # Static QR has no bank-enforced expiry. It must be resolved by an operator.
                locked.expires_at = None
            db.commit()
            db.refresh(locked)
            return locked
        account = account or cls.account_for_intent(db, intent)
        expires_at = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(
            minutes=settings.ONLINE_PAYMENT_PIX_EXPIRATION_MINUTES
        )

        def create_with_current_token() -> ProviderPayment:
            try:
                provider_adapter = _provider_adapter(account)
            except UnsupportedPaymentProviderError as exc:
                raise OnlinePaymentConfigurationError(str(exc)) from exc
            try:
                buyer = {"payer_name": payer_name, "payer_tax_id": payer_tax_id} if account.provider == "pagbank" else {}
                return provider_adapter.create_pix(
                    amount=_money(intent.amount),
                    marketplace_fee=_money(intent.marketplace_fee),
                    payer_email=payer_email,
                    external_reference=intent.id,
                    idempotency_key=f"koma-online-{intent.id}",
                    notification_url=(
                        f"{settings.KOMA_PUBLIC_API_URL}/payments/webhooks/"
                        f"{account.provider.replace('_', '-')}/{account.id}"
                    ),
                    expires_at=expires_at,
                    **buyer,
                )
            finally:
                close_provider(provider_adapter)

        try:
            try:
                payment = create_with_current_token()
            except MercadoPagoError as exc:
                if exc.status_code != 401:
                    raise
                stale_access_token = account.access_token
                logger.info(
                    "Mercado Pago rejeitou access token do restaurante %s; tentando refresh OAuth uma vez.",
                    account.restaurante_id,
                )
                account = cls._refresh_account_credentials(
                    db,
                    account,
                    force=True,
                    known_access_token=stale_access_token,
                )
                payment = create_with_current_token()

            settled_intent, _ = cls.apply_provider_snapshot_in_session(
                db,
                account=account,
                intent=intent,
                payment=payment,
            )
            settled_intent.qr_code = payment.qr_code
            settled_intent.qr_code_base64 = payment.qr_code_base64
            settled_intent.ticket_url = payment.ticket_url
            settled_intent.expires_at = payment.expires_at or expires_at
            settled_intent.last_error = None
            db.commit()
            db.refresh(settled_intent)
            return settled_intent
        except Exception as exc:
            db.rollback()
            from ...online_order_control_models import OnlineOrderOperationalAudit
            from .pagbank.provider import PagBankError
            from .pending_review import format_intent_error, log_payment_event

            # O webhook pode ter confirmado a cobrança enquanto o POST expirava.
            # Só a intenção ainda em criação pertence ao tratamento desta falha.
            persisted = db.query(OnlinePaymentIntent).filter(
                OnlinePaymentIntent.restaurante_id == intent.restaurante_id,
                OnlinePaymentIntent.id == intent.id,
                OnlinePaymentIntent.status == "created",
                OnlinePaymentIntent.external_payment_id.is_(None),
            ).with_for_update().first()
            if persisted is not None:
                persisted.last_error = format_intent_error(exc)
                error_stage = getattr(exc, "error_stage", None)
                auto_close_refusal = (
                    getattr(persisted, "external_payment_id", None) is None
                    and getattr(persisted, "qr_code", None) is None
                    and getattr(persisted, "comanda_id", None) is not None
                    and (
                        error_stage == "create_preflight"
                        or (
                            isinstance(exc, PagBankError)
                            and exc.reason == "customer_email_rejected"
                            and exc.status_code == 400
                        )
                    )
                )
                if auto_close_refusal:
                    locked_comanda = db.query(Comanda).filter(
                        Comanda.restaurante_id == persisted.restaurante_id,
                        Comanda.id == persisted.comanda_id,
                    ).with_for_update().first()
                    previous_status = persisted.status
                    persisted.status = "cancelled"
                    if locked_comanda is not None and not locked_comanda.fechada:
                        locked_comanda.online_payment_status = "cancelled"
                        cls._finalize_unpaid_order_in_session(
                            db,
                            intent=persisted,
                            comanda=locked_comanda,
                        )
                    db.add(
                        OnlineOrderOperationalAudit(
                            restaurante_id=persisted.restaurante_id,
                            actor_user_id=None,
                            action="online_payment_creation_refused_auto_closed",
                            reason="Criação recusada de forma definitiva antes da emissão da cobrança.",
                            before_data={
                                "intent_id": persisted.id,
                                "comanda_id": persisted.comanda_id,
                                "provider": persisted.provider,
                                "intent_status": previous_status,
                                "error_stage": error_stage,
                            },
                            after_data={
                                "intent_id": persisted.id,
                                "comanda_id": persisted.comanda_id,
                                "provider": persisted.provider,
                                "intent_status": persisted.status,
                                "evidence_code": (
                                    "pagbank_customer_email_rejected"
                                    if isinstance(exc, PagBankError)
                                    and exc.reason == "customer_email_rejected"
                                    else "preflight_validation_rejected"
                                ),
                            },
                        )
                    )
                else:
                    persisted.status = "error"

                log_payment_event(
                    "online_payment_creation_failed",
                    level=logging.WARNING,
                    tenant_id=persisted.restaurante_id,
                    intent_id=persisted.id,
                    comanda_id=getattr(persisted, "comanda_id", None),
                    provider=persisted.provider,
                    error_stage=error_stage,
                    http_status=getattr(exc, "status_code", None),
                    provider_code=getattr(exc, "provider_code", None),
                    provider_parameter=getattr(exc, "provider_parameter", None),
                    provider_request_id=getattr(exc, "provider_request_id", None),
                    outcome="auto_closed" if auto_close_refusal else "marked_error",
                )
                db.commit()
            raise

    @classmethod
    def cancel_provider_payment(
        cls,
        db: Session,
        *,
        account: RestaurantPaymentAccount,
        intent: OnlinePaymentIntent,
    ) -> OnlinePaymentIntent:
        """Cancela no provedor e reaplica a resposta autoritativa no mesmo turno."""
        if intent.status == "approved" or intent.status in UNPAID_TERMINAL_STATUSES:
            return intent
        if not intent.external_payment_id:
            raise OnlinePaymentConfigurationError(
                "Pix sem identificador externo não pode ser cancelado com segurança."
            )

        try:
            provider = _provider_adapter(account)
        except UnsupportedPaymentProviderError as exc:
            raise OnlinePaymentConfigurationError(str(exc)) from exc
        try:
            try:
                payment = provider.cancel_payment(intent.external_payment_id)
            except MercadoPagoError as exc:
                if exc.status_code == 401:
                    stale_access_token = account.access_token
                    account = cls._refresh_account_credentials(
                        db,
                        account,
                        force=True,
                        known_access_token=stale_access_token,
                    )
                    close_provider(provider)
                    try:
                        provider = _provider_adapter(account)
                    except UnsupportedPaymentProviderError as provider_exc:
                        raise OnlinePaymentConfigurationError(str(provider_exc)) from provider_exc
                    try:
                        payment = provider.cancel_payment(intent.external_payment_id)
                    except MercadoPagoError:
                        payment = provider.get_payment(intent.external_payment_id)
                else:
                    # A aprovação pode vencer a corrida entre o GET e o cancelamento.
                    # Nessa situação consultamos novamente a fonte de verdade e deixamos
                    # a resposta autoritativa decidir entre approved e ainda-pendente.
                    payment = provider.get_payment(intent.external_payment_id)
        finally:
            close_provider(provider)

        settled_intent, _ = cls.apply_provider_snapshot_in_session(
            db,
            account=account,
            intent=intent,
            payment=payment,
        )
        if (
            settled_intent.status != "approved"
            and settled_intent.status not in UNPAID_TERMINAL_STATUSES
        ):
            raise OnlinePaymentConfigurationError(
                "O provedor não confirmou o cancelamento do Pix pendente."
            )
        db.commit()
        db.refresh(settled_intent)
        return settled_intent

    @staticmethod
    def public_payload(intent: OnlinePaymentIntent) -> dict:
        is_direct_pix = intent.provider == "direct_pix"
        can_pay = intent.status in {"created", "pending"}
        return {
            "status": intent.status,
            "cobranca_online": True,
            "provedor": intent.provider,
            "metodo": intent.method,
            "confirmacao_manual": is_direct_pix,
            "txid": intent.id.replace("-", "")[:25] if is_direct_pix else None,
            "cliente_informou_pagamento": bool(
                is_direct_pix
                and (intent.reconciliation_attempted_at is not None or intent.status == "approved")
            ),
            "pagamento_informado_em": (
                intent.reconciliation_attempted_at.isoformat()
                if is_direct_pix and intent.reconciliation_attempted_at
                else None
            ),
            "qr_code": intent.qr_code if can_pay else None,
            "qr_code_base64": intent.qr_code_base64 if can_pay else None,
            "ticket_url": intent.ticket_url if can_pay else None,
            "expira_em": intent.expires_at.isoformat() if intent.expires_at else None,
        }

    @classmethod
    def claim_poll_reconciliation(cls, db: Session, intent: OnlinePaymentIntent) -> bool:
        """Atomic cross-worker rate limit, retained on failure; webhooks bypass it."""
        now = datetime.datetime.now(datetime.timezone.utc)
        expired = intent.expires_at is not None and _as_utc(intent.expires_at) <= now
        cutoff = now - datetime.timedelta(seconds=60 if expired else 3)
        claimed = db.query(OnlinePaymentIntent).filter(
            OnlinePaymentIntent.restaurante_id == intent.restaurante_id,
            OnlinePaymentIntent.id == intent.id,
            OnlinePaymentIntent.provider != "direct_pix",
            OnlinePaymentIntent.status.in_(("created", "pending", "error")),
            or_(OnlinePaymentIntent.reconciliation_attempted_at.is_(None),
                OnlinePaymentIntent.reconciliation_attempted_at <= cutoff),
        ).update({OnlinePaymentIntent.reconciliation_attempted_at: now}, synchronize_session=False)
        db.commit()
        db.refresh(intent)
        return bool(claimed)

    @classmethod
    def reconcile_provider_payment(
        cls,
        db: Session,
        *,
        account: RestaurantPaymentAccount,
        external_payment_id: str,
    ) -> tuple[OnlinePaymentIntent | None, bool]:
        account_id = getattr(account, "id", None)
        account_rid = getattr(account, "restaurante_id", None)
        account_provider = getattr(account, "provider", None)
        queried_access_token = getattr(account, "access_token", None)
        try:
            provider = _provider_adapter(account)
        except UnsupportedPaymentProviderError as provider_exc:
            raise OnlinePaymentConfigurationError(str(provider_exc)) from provider_exc

        # Return QueuePool PostgreSQL connections before external HTTP I/O when the
        # session has no pending ORM mutations.
        bind = db.get_bind()
        if (
            bind is not None
            and bind.dialect.name == "postgresql"
            and not db.new
            and not db.dirty
            and not db.deleted
            and db.in_transaction()
        ):
            db.rollback()

        try:
            try:
                payment = provider.get_payment(external_payment_id)
            except MercadoPagoError as exc:
                if exc.status_code != 401:
                    raise
                account_for_refresh = account
                if account_id is not None and account_rid is not None:
                    account_for_refresh = (
                        db.query(RestaurantPaymentAccount)
                        .filter(
                            RestaurantPaymentAccount.restaurante_id == account_rid,
                            RestaurantPaymentAccount.id == account_id,
                        )
                        .first()
                        or account
                    )
                account = cls._refresh_account_credentials(
                    db,
                    account_for_refresh,
                    force=True,
                    known_access_token=queried_access_token,
                )
                close_provider(provider)
                try:
                    provider = _provider_adapter(account)
                except UnsupportedPaymentProviderError as provider_exc:
                    raise OnlinePaymentConfigurationError(str(provider_exc)) from provider_exc
                if (
                    bind is not None
                    and bind.dialect.name == "postgresql"
                    and not db.new
                    and not db.dirty
                    and not db.deleted
                    and db.in_transaction()
                ):
                    db.rollback()
                payment = provider.get_payment(external_payment_id)
        finally:
            close_provider(provider)

        if account_provider == "pagbank" and payment.external_id != external_payment_id:
            raise OnlinePaymentValidationError("PagBank retornou outro pedido em resposta à consulta.")

        if account_id is not None and account_rid is not None:
            account = (
                db.query(RestaurantPaymentAccount)
                .filter(
                    RestaurantPaymentAccount.restaurante_id == account_rid,
                    RestaurantPaymentAccount.id == account_id,
                )
                .first()
                or account
            )

        intent = db.query(OnlinePaymentIntent).filter(
            OnlinePaymentIntent.restaurante_id == account_rid,
            OnlinePaymentIntent.provider == account_provider,
            OnlinePaymentIntent.external_payment_id == payment.external_id,
        ).first()
        if intent is None:
            return None, False

        settled_intent, approval_effects_applied = cls.apply_provider_snapshot_in_session(
            db,
            account=account,
            intent=intent,
            payment=payment,
        )
        db.commit()
        return settled_intent, approval_effects_applied

    @classmethod
    def prepare_shift_for_close(
        cls,
        db: Session,
        *,
        restaurant_id: int,
        shift_id: int,
        now: datetime.datetime | None = None,
    ) -> None:
        """Resolve Pix do turno antes de adquirir o lock final de fechamento.

        Comandas encerradas com recebimento tardio já comprovado não exigem
        nova consulta ao provedor nem alteram o turno ou o histórico do pedido.
        As demais intents com payment_id externo são verificadas no provedor.
        Intents ainda pendentes só podem ser canceladas após a janela operacional
        de fechamento. A validade do QR no provedor permanece independente e
        respeita o mínimo aceito pelo Mercado Pago. Nenhuma intenção é movida
        para outro turno.
        """
        current_time = _as_utc(now or datetime.datetime.now(datetime.timezone.utc))
        intents = db.query(OnlinePaymentIntent).filter(
            OnlinePaymentIntent.restaurante_id == restaurant_id,
            OnlinePaymentIntent.turno_id == shift_id,
        ).order_by(OnlinePaymentIntent.created_at.asc(), OnlinePaymentIntent.id.asc()).all()
        account: RestaurantPaymentAccount | None = None

        for snapshot in intents:
            row = db.query(OnlinePaymentIntent, closed_comanda_has_late_receipt()).filter(
                OnlinePaymentIntent.restaurante_id == restaurant_id,
                OnlinePaymentIntent.id == snapshot.id,
            ).first()
            if row is None:
                continue
            intent, late_receipt_on_closed_comanda = row

            if intent.status == "approved":
                pagamento = None
                if intent.pagamento_id:
                    pagamento = db.query(Pagamento).filter(
                        Pagamento.restaurante_id == restaurant_id,
                        Pagamento.id == intent.pagamento_id,
                    ).first()
                if (
                    pagamento is None
                    or pagamento.status != "aprovado"
                    or pagamento.turno_id != shift_id
                    or _money(pagamento.valor) != _money(intent.amount)
                ):
                    raise OnlinePaymentConfigurationError(
                        "Pix aprovado sem recebimento íntegro no turno de origem."
                    )
                continue

            if late_receipt_on_closed_comanda:
                continue

            if intent.status in UNPAID_TERMINAL_STATUSES:
                comanda = db.query(Comanda).filter(
                    Comanda.restaurante_id == restaurant_id,
                    Comanda.id == intent.comanda_id,
                ).with_for_update().one()
                cls._finalize_unpaid_order_in_session(
                    db,
                    intent=intent,
                    comanda=comanda,
                )
                db.commit()
                continue

            if intent.provider == "direct_pix":
                raise OnlinePaymentConfigurationError(
                    "Confira os Pix diretos pendentes no extrato e confirme ou cancele os pedidos antes de fechar o caixa."
                )
            if intent.external_payment_id:
                account = cls.account_for_intent(db, intent)
                intent, _ = cls.reconcile_provider_payment(
                    db,
                    account=account,
                    external_payment_id=intent.external_payment_id,
                )
                if intent is None:
                    raise OnlinePaymentConfigurationError(
                        "Pix do turno não foi localizado durante a conciliação."
                    )
                if intent.status == "approved" or intent.status in UNPAID_TERMINAL_STATUSES:
                    continue
                # The provider may have just persisted the late receipt. Do not
                # fall through to cancellation when the original order is closed.
                if db.query(closed_comanda_has_late_receipt()).select_from(OnlinePaymentIntent).filter(
                    OnlinePaymentIntent.restaurante_id == restaurant_id,
                    OnlinePaymentIntent.id == intent.id,
                ).scalar():
                    continue

            created_at = _as_utc(intent.created_at)
            close_grace_at = created_at + datetime.timedelta(
                minutes=settings.ONLINE_PAYMENT_PIX_CLOSE_GRACE_MINUTES
            )
            if current_time < close_grace_at:
                continue

            if intent.provider == "direct_pix":
                raise OnlinePaymentConfigurationError(
                    "Confira os Pix diretos pendentes no extrato e confirme ou cancele os pedidos antes de fechar o caixa."
                )
            if intent.external_payment_id and intent.provider == "mercado_pago":
                account = cls.account_for_intent(db, intent)
                cls.cancel_provider_payment(
                    db,
                    account=account,
                    intent=intent,
                )
                continue

            # Never simulate cancellation or expiry by elapsed time when an
            # intent lacks external confirmation; leave unresolved so shift close
            # returns HTTP 409 directing the operator to the Financial Pending Center.
            continue
