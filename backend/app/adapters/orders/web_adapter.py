"""Adaptador HTTP do Cardápio Digital (WebAdapter) para o núcleo canônico de Pedidos.

Recebe o payload público da borda HTTP, avalia políticas e limites de borda,
mapeia para CreateOrderCommand, delega ao OrderApplicationService e traduz
OrderDTO / erros de domínio de volta para a resposta HTTP pública padronizada.
"""

from __future__ import annotations

import datetime
import hashlib
from decimal import Decimal
import logging
import json
import random
import time
import unicodedata
from types import SimpleNamespace
from typing import Any, Optional
from fastapi import BackgroundTasks, HTTPException, Request, status
from sqlalchemy import event, inspect as sa_inspect, or_
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, selectinload

from ...application.orders.addressing import delivery_address_from_payload
from ...application.orders.checkout_review import CheckoutReviewChanged
from ...application.orders.commands import (
    CreateOrderCommand,
    CustomerInput,
    DeliveryInput,
    OrderItemInput,
)
from ...application.orders.idempotency import compute_fingerprint_for_public_payload
from ...application.orders.service import OrderApplicationService
from ...config import settings
from ...database import current_restaurante_id
from ...domain.orders.errors import (
    CheckoutTotalChangedError,
    EmptyOrderItemsError,
    IdempotencyConflictError,
    InvalidFulfillmentDetailsError,
    InvalidItemQuantityError,
    InvalidOrderTransitionError,
    MinimumOrderAmountNotMetError,
    ModifierGroupMismatchError,
    ModifierInactiveError,
    ModifierNotFoundError,
    ModifierSelectionLimitError,
    OrderDomainError,
    OrderValidationError,
    ProductInactiveError,
    ProductNotFoundError,
    ProductMenuInactiveError,
    ProductPriceInvalidError,
    ProductTenantMismatchError,
)
from ...domain.orders.types import FulfillmentType, OrderChannel
from ...models import (
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    OnlinePaymentIntent,
    Restaurante,
    Usuario,
)
from ...schemas import CardapioPedidoCreate
from ...services.clientes import normalizar_telefone_cliente
from ...services.customer_status_whatsapp import checkout_status_consent
from ...services.order_financials import payable_total
from ...services.online_order_policy import evaluate_online_order_policy
from ...services.operational_modes import mode_is_allowed
from ...services.online_payments import (
    OnlinePaymentConfigurationError,
    OnlinePaymentService,
    OnlinePaymentValidationError,
)
from ...services.online_payments.mercado_pago import MercadoPagoError
from ...services.public_orders import (
    MAX_PUBLIC_ORDERS_PER_IP,
    MAX_PUBLIC_ORDERS_PER_PHONE,
    PUBLIC_ORDER_RATE_WINDOW_SECONDS,
    authenticated_customer,
    client_ip,
    consume_rate_limit,
    enforce_public_order_rate_limits,
    resolve_restaurant_id,
)
from ...services.scheduled_orders import (
    schedule_order_in_session,
    scheduled_for_order,
    validate_schedule_request,
)
from ...timezone_utils import get_operational_now
from ...websocket_manager import manager

logger = logging.getLogger("koma.adapters.web")


def _is_sqlite_lock_error(db: Session, exc: OperationalError) -> bool:
    """Detecta contenção transitória de lock/snapshot no SQLite para retry seguro."""
    bind = getattr(db, "bind", None)
    dialect_name = getattr(getattr(bind, "dialect", None), "name", "")
    if dialect_name != "sqlite":
        return False
    msg = str(exc).lower()
    return "database is locked" in msg or "database table is locked" in msg

MAX_PUBLIC_ORDER_UNITS = 200
ELIGIBLE_ONLINE_ORDER_ROLES = ["admin", "gerente", "caixa", "garcom", "atendente"]
PHYSICAL_CARD_METHODS = {"cartao_credito", "cartao_debito"}
PAYMENT_METHOD_ALIASES = {
    "pix": "pix",
    "dinheiro": "dinheiro",
    "credito": "cartao_credito",
    "cartao credito": "cartao_credito",
    "cartao de credito": "cartao_credito",
    "debito": "cartao_debito",
    "cartao debito": "cartao_debito",
    "cartao de debito": "cartao_debito",
}


def _order_total(comanda: Comanda) -> float:
    return float(payable_total(comanda))


def _existing_order_response(db: Session, comanda: Comanda, tracking_token: str | None = None) -> dict[str, Any]:
    intent = db.query(OnlinePaymentIntent).filter(
        OnlinePaymentIntent.restaurante_id == comanda.restaurante_id,
        OnlinePaymentIntent.comanda_id == comanda.id,
    ).first()
    schedule = scheduled_for_order(
        db,
        restaurante_id=comanda.restaurante_id,
        comanda_id=comanda.id,
    )
    return {
        "status": "success",
        "comanda_id": comanda.id,
        "numero_pedido": comanda.numero_pedido,
        "delivery_status": (
            "agendado"
            if schedule is not None and schedule.released_at is None
            else (comanda.delivery_status or "pendente")
        ),
        "scheduled_for": schedule.scheduled_for.isoformat() if schedule is not None else None,
        "tipo": comanda.tipo,
        "cliente_id": comanda.cliente_id,
        "total": _order_total(comanda),
        "mensagem": "Pedido já cadastrado com sucesso!",
        "tracking_token": tracking_token,
        "tracking_url": f"/acompanhar/{tracking_token}" if tracking_token else None,
        "pagamento": (
            OnlinePaymentService.public_payload(intent)
            if intent else {"status": "pendente_no_atendimento", "cobranca_online": False}
        ),
    }


def _load_existing_idempotent_order(db: Session, rest_id: int, key: str) -> Comanda | None:
    if not key:
        return None
    return (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rest_id,
            Comanda.idempotency_key == key,
        )
        .first()
    )


def _payload_items_signature(payload: CardapioPedidoCreate) -> list[str]:
    return sorted(
        f"{item.produto_id}:{item.observacao}"
        for item in payload.itens
        for _ in range(item.quantidade)
    )


def _stored_items_signature(comanda: Comanda) -> list[str]:
    return sorted(
        f"{item.produto_id}:{item.observacao}"
        for item in comanda.itens
        if item.status != "cancelado"
    )


def _ensure_idempotent_replay_matches(
    comanda: Comanda,
    payload: CardapioPedidoCreate,
    *,
    tipo_comanda: str,
    fingerprint: Optional[str] = None,
    fingerprint_version: Optional[int] = None,
) -> None:
    """Não permite que a mesma chave idempotente represente pedidos diferentes."""
    if comanda.idempotency_fingerprint is not None:
        if (
            fingerprint is None
            or comanda.idempotency_fingerprint_version != fingerprint_version
            or comanda.idempotency_fingerprint != fingerprint
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada com outro conteúdo de pedido.",
            )
        return

    # Fallback legado: comanda no banco não possui fingerprint persistido
    if comanda.tipo != tipo_comanda or _stored_items_signature(comanda) != _payload_items_signature(payload):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A chave idempotente já foi usada com outro conteúdo de pedido.",
        )


def _enforce_public_order_rate_limits(
    db: Session,
    *,
    request: Request,
    restaurante_id: int,
    telefone: str,
) -> Any:
    """Persiste limites antes da transação do pedido para resistir a payloads inválidos.

    Ownership transacional delegada ao serviço — não fazer commit aqui.
    """
    return enforce_public_order_rate_limits(
        db,
        request=request,
        restaurante_id=restaurante_id,
        telefone=telefone,
    )


def _find_comanda_in_session(
    db: Session,
    *,
    rest_id: int,
    comanda_id: str,
    captured: dict[str, Comanda] | None = None,
) -> Comanda | None:
    """Recupera a Comanda recém-criada da sessão sem disparar SELECT redundante."""
    cached = captured.get(str(comanda_id)) if captured else None
    if cached is None:
        identity_map = getattr(db, "identity_map", None)
        if identity_map is not None:
            cached = identity_map.get((Comanda, (comanda_id,), None))
    if cached is not None:
        state = sa_inspect(cached)
        if (
            not state.expired
            and not state.deleted
            and int(cached.restaurante_id) == rest_id
        ):
            return cached
    comanda = db.get(Comanda, comanda_id)
    if comanda is None or int(comanda.restaurante_id) != rest_id:
        comanda = (
            db.query(Comanda)
            .filter(
                Comanda.restaurante_id == rest_id,
                Comanda.id == comanda_id,
            )
            .first()
        )
    return comanda


def _configured_payment_methods(raw_methods: Any) -> set[str]:
    if not isinstance(raw_methods, list):
        return set()
    configured: set[str] = set()
    for raw_method in raw_methods:
        if not isinstance(raw_method, str):
            continue
        normalized = unicodedata.normalize("NFD", raw_method)
        normalized = "".join(char for char in normalized if unicodedata.category(char) != "Mn")
        normalized = " ".join(normalized.lower().replace("_", " ").replace("-", " ").split())
        method = PAYMENT_METHOD_ALIASES.get(normalized)
        if method:
            configured.add(method)
    return configured


def _log_validation_rejection(
    request: Request, restaurante_id: int, modalidade: str, error: Exception, *, status_code: int = 400,
) -> None:
    # Never log raw item IDs, payload, exception text or customer PII. Hashes
    # can be matched against tenant-scoped catalog IDs during support triage.
    diagnostic = {
        "event": "public_order_validation_rejected",
        "restaurante_id": restaurante_id,
        "request_id": getattr(request.state, "request_id", None),
        "status_code": status_code,
        "validation_type": type(error).__name__,
        "fulfillment": modalidade,
    }
    if isinstance(error, (ModifierNotFoundError, ModifierInactiveError, ModifierGroupMismatchError)):
        diagnostic["modifier_id_hash"] = hashlib.sha256(str(error.modifier_id).encode()).hexdigest()[:16]
        if isinstance(error, ModifierGroupMismatchError):
            diagnostic["product_id_hash"] = hashlib.sha256(str(error.product_id).encode()).hexdigest()[:16]
    logger.info(json.dumps(diagnostic, separators=(",", ":")))


def _checkout_customer(db: Session, token: str, rest_id: int):
    _claims, customer = authenticated_customer(db, raw_token=token, expected_restaurante_id=rest_id)
    if settings.CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS and customer.email_verificado_em is None:
        raise HTTPException(403, "Confirme seu e-mail antes de fazer o pedido.")
    return customer


def validate_pix_payer_email(provider: str, email: str | None) -> str:
    normalized = (email or "").strip().lower()
    if provider == "direct_pix":
        return normalized
    if not normalized:
        raise HTTPException(status_code=422, detail="Informe o e-mail para gerar o pagamento Pix.")
    from ...services.online_payments.pagbank.provider import valid_order_payer_email
    if not valid_order_payer_email(normalized):
        raise HTTPException(status_code=422, detail="Informe um e-mail válido para gerar o Pix.")
    return normalized


class CardapioWebAdapter:
    """Adaptador HTTP do Cardápio Digital para criação canônica de pedidos."""

    @classmethod
    def handle_create_public_order(
        cls,
        payload: CardapioPedidoCreate,
        request: Request,
        background_tasks: BackgroundTasks,
        db: Session,
        customer_token: str | None = None,
        request_idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Processa a requisição pública HTTP de criação de pedido pelo Cardápio Web."""
        modalidade = payload.tipo_pedido.strip().lower()
        if modalidade not in {"delivery", "retirada", "consumo_local"}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="tipo_pedido deve ser 'delivery', 'retirada' ou 'consumo_local'.",
            )

        address_snapshot = (
            delivery_address_from_payload(payload.address_snapshot)
            if modalidade == "delivery"
            else None
        )
        endereco_entrega = (payload.endereco_entrega or "").strip()
        if address_snapshot is not None:
            endereco_entrega = address_snapshot.to_legacy_address()
        if modalidade == "delivery" and not endereco_entrega:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O endereço de entrega é obrigatório para pedidos de delivery.",
            )

        total_units = sum(item.quantidade for item in payload.itens)
        if total_units > MAX_PUBLIC_ORDER_UNITS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Um pedido online pode conter no máximo {MAX_PUBLIC_ORDER_UNITS} unidades.",
            )

        payload_key = (payload.idempotency_key or "").strip()
        header_key = (request_idempotency_key or "").strip()
        if payload_key and header_key and payload_key != header_key:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A chave idempotente do pedido é inconsistente.",
            )
        idempotency_key = header_key or payload_key
        if idempotency_key and (len(idempotency_key) < 8 or len(idempotency_key) > 128):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A chave idempotente deve possuir entre 8 e 128 caracteres.",
            )

        scheduled_for = getattr(payload, "scheduled_for", None)
        is_scheduled = scheduled_for is not None
        online_payment = payload.forma_pagamento == "online"
        payment_method = (payload.forma_pagamento_detalhe or "").strip().lower()
        if is_scheduled and online_payment:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Pedidos agendados usam pagamento no atendimento nesta versão.",
            )
        if online_payment:
            if payment_method != "pix":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Neste momento o pagamento online disponível é Pix.",
                )
            if not idempotency_key:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="A chave idempotente é obrigatória no pagamento online.",
                )
        elif payment_method not in {"dinheiro", "cartao_credito", "cartao_debito"}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Pagamento no atendimento aceita dinheiro, cartão de crédito ou cartão de débito.",
            )

        review = payload.revisao_checkout
        if review is not None:
            if not idempotency_key:
                raise HTTPException(422, "A revisão da sacola exige uma chave idempotente.")
            if (
                payload.total_esperado_centavos is not None
                and payload.total_esperado_centavos != review.total_centavos
            ):
                raise HTTPException(422, "O total informado não corresponde ao total da revisão.")

        tipo_comanda = {
            "delivery": "Delivery",
            "retirada": "Retirada",
            "consumo_local": "Consumo no Local",
        }[modalidade]
        endereco_comanda = endereco_entrega if modalidade == "delivery" else None

        rest_id = resolve_restaurant_id(str(payload.restaurante_id), None, db)
        if review is not None and (
            review.restaurante_id != rest_id
            or review.modalidade != modalidade
            or review.promocao_indices != payload.promocao_item_indices
            or review.cupom_codigo != (str(payload.cupom_codigo or "").strip().upper() or None)
            or review.usar_cashback != payload.usar_cashback
        ):
            raise HTTPException(409, CheckoutReviewChanged("composicao").detail())
        token_context = current_restaurante_id.set(rest_id)
        cliente = None
        cliente_nome = payload.cliente_nome
        telefone_clean = normalizar_telefone_cliente(payload.cliente_telefone)
        normalized_schedule = None

        try:
            for _sqlite_attempt in range(4):
                try:
                    restaurante = db.query(Restaurante).filter(Restaurante.id == rest_id).first()
                    if restaurante is None:
                        raise HTTPException(
                            status_code=status.HTTP_404_NOT_FOUND,
                            detail="Restaurante não encontrado.",
                        )

                    if getattr(restaurante, "saas_status", "active") == "suspended":
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail="Restaurante temporariamente suspenso para novos pedidos.",
                        )

                    qa_token = (
                        request.headers.get("X-Koma-QA-Token")
                        or request.query_params.get("qa_token")
                        or ""
                    ).strip() or None
                    from ...services.restaurant_provisioning import (
                        is_provisional_preparation,
                        is_superadmin_operational_qa_active,
                        validate_operational_qa_token,
                    )
                    qa_access = bool(qa_token and validate_operational_qa_token(db, rest_id, qa_token))
                    if qa_token and not qa_access:
                        raise HTTPException(403, "Link de teste inválido ou expirado.")
                    if not qa_access and is_provisional_preparation(db, rest_id, allow_qa=False):
                        raise HTTPException(
                            status_code=status.HTTP_403_FORBIDDEN,
                            detail="Restaurante em fase de preparação. Operação comercial não liberada.",
                        )
                    qa_window_active = is_superadmin_operational_qa_active(db, rest_id)
                    if qa_window_active and online_payment:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Pagamentos online reais ficam bloqueados no Modo Homologação (QA). Use pagamento na entrega ou retirada para testar.",
                        )
                    if isinstance(getattr(db, "info", None), dict):
                        db.info.setdefault("_koma_provisional_by_rid", {})[rest_id] = False

                    if settings.CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS and not customer_token and not qa_window_active:
                        raise HTTPException(
                            status_code=status.HTTP_401_UNAUTHORIZED,
                            detail="Entre ou crie sua conta e confirme o e-mail antes de fazer o pedido.",
                        )

                    if is_scheduled and review is None:
                        normalized_schedule = validate_schedule_request(
                            db,
                            restaurante_id=rest_id,
                            scheduled_for=scheduled_for,
                        )

                    if review is not None and customer_token and not qa_window_active:
                        cliente = _checkout_customer(db, customer_token, rest_id)

                    fingerprint_intent = compute_fingerprint_for_public_payload(
                        payload,
                        scheduled_for=normalized_schedule or scheduled_for,
                        checkout_customer_id=str(cliente.id) if review is not None and cliente is not None else None,
                    )

                    existing_comanda = _load_existing_idempotent_order(db, rest_id, idempotency_key)
                    if existing_comanda:
                        if bool(existing_comanda.onboarding_test) != qa_window_active:
                            raise HTTPException(409, "Este pedido pertence a outro ambiente de operação.")
                        _ensure_idempotent_replay_matches(
                            existing_comanda,
                            payload,
                            tipo_comanda=tipo_comanda,
                            fingerprint=fingerprint_intent.fingerprint if idempotency_key else None,
                            fingerprint_version=fingerprint_intent.version if idempotency_key else None,
                        )
                        logger.info("Pedido retornado via idempotency_key existente: %s", idempotency_key)
                        existing_intent = db.query(OnlinePaymentIntent).filter(
                            OnlinePaymentIntent.restaurante_id == rest_id,
                            OnlinePaymentIntent.comanda_id == existing_comanda.id,
                        ).first()
                        if online_payment and existing_intent and not existing_intent.external_payment_id:
                            payer_email = validate_pix_payer_email(existing_intent.provider, payload.cliente_email)
                            OnlinePaymentService.ensure_pix_created(
                                db,
                                intent=existing_intent,
                                payer_email=payer_email,
                                payer_name=payload.cliente_nome,
                                payer_tax_id=payload.cliente_documento,
                            )
                        return _existing_order_response(db, existing_comanda)

                    if (
                        # Cadastros legados sem lista conservam o comportamento de dinheiro.
                        # Uma lista explícita governa também dinheiro e Pix online.
                        (isinstance(restaurante.formas_pagamento_aceitas, list)
                         or payment_method in PHYSICAL_CARD_METHODS)
                        and payment_method not in _configured_payment_methods(
                            restaurante.formas_pagamento_aceitas
                        )
                    ):
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail="A forma de pagamento escolhida não está habilitada pelo restaurante.",
                        )

                    if is_scheduled and review is not None:
                        normalized_schedule = validate_schedule_request(
                            db, restaurante_id=rest_id, scheduled_for=scheduled_for,
                        )

                    if customer_token and not qa_window_active:
                        if review is None:
                            cliente = _checkout_customer(db, customer_token, rest_id)
                        telefone_clean = cliente.telefone
                        cliente_nome = cliente.nome

                    configuracao = db.query(ConfiguracaoRestaurante).filter(
                        ConfiguracaoRestaurante.restaurante_id == rest_id,
                    ).first()
                    if isinstance(getattr(db, "info", None), dict):
                        # Snapshot plain imune ao expire_on_commit do rate limiter, evitando
                        # lazy-reload completo de configuracoes_restaurante no ValidationDataLoader.
                        db.info.setdefault("_koma_config_by_rid", {})[rest_id] = (
                            SimpleNamespace(
                                pedido_minimo=configuracao.pedido_minimo,
                                pedido_minimo_retirada=bool(getattr(configuracao, "pedido_minimo_retirada", False)),
                                cardapio_ativo_id=configuracao.cardapio_ativo_id,
                                cardapios_adicionais_ids=tuple(configuracao.cardapios_adicionais_ids or ()),
                                tipo_taxa_entrega=getattr(configuracao, "tipo_taxa_entrega", None),
                                taxa_entrega_fixa=getattr(configuracao, "taxa_entrega_fixa", None),
                                tabela_taxas_bairros=list(configuracao.tabela_taxas_bairros or []),
                                tabela_taxas_km=list(configuracao.tabela_taxas_km or []),
                                frete_gratis_valor=getattr(configuracao, "frete_gratis_valor", None),
                                promocoes=list(configuracao.promocoes or []),
                            )
                            if configuracao is not None
                            else None
                        )
                    if not mode_is_allowed(configuracao, modalidade):
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Esta modalidade de pedido está desativada para o restaurante.",
                        )
                    policy_now = None
                    if normalized_schedule is not None:
                        operational_tz = get_operational_now().tzinfo
                        policy_now = normalized_schedule.astimezone(operational_tz) if operational_tz else normalized_schedule
                    policy = evaluate_online_order_policy(
                        restaurante,
                        configuracao,
                        modalidade=modalidade,
                        now=policy_now,
                        is_provisional=False,
                        qa_token=qa_token,
                    )
                    if not policy.accepting_orders:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail=policy.reason or "O restaurante não está aceitando pedidos online no momento.",
                        )

                    capacity_gate = _enforce_public_order_rate_limits(
                        db,
                        request=request,
                        restaurante_id=rest_id,
                        telefone=telefone_clean,
                    )

                    recentes = []
                    # Só clientes legados sem identidade de tentativa usam a
                    # janela temporal. Duas chaves explícitas são duas compras.
                    if not idempotency_key and payload.revisao_checkout is None and not is_scheduled and cliente is not None:
                        cinco_minutos_atras = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)
                        recentes = (
                            db.query(Comanda)
                            .options(selectinload(Comanda.itens))
                            .filter(
                                Comanda.restaurante_id == rest_id,
                                Comanda.cliente_id == cliente.id,
                                Comanda.tipo == tipo_comanda,
                                Comanda.criado_em >= cinco_minutos_atras,
                            )
                            .order_by(Comanda.criado_em.desc())
                            .all()
                        )

                    payload_items_sig = _payload_items_signature(payload)
                    for rec in recentes:
                        rec_items_sig = _stored_items_signature(rec)
                        if payload_items_sig == rec_items_sig:
                            logger.info("Pedido duplicado evitado por janela temporal. Retornando pedido id %s", rec.id)
                            return _existing_order_response(db, rec)

                    garcom = db.query(Usuario).filter(
                        Usuario.restaurante_id == rest_id,
                        Usuario.status == "ativo",
                        or_(
                            Usuario.role.in_(ELIGIBLE_ONLINE_ORDER_ROLES),
                            Usuario.cargo.in_(ELIGIBLE_ONLINE_ORDER_ROLES),
                        ),
                    ).first()
                    if not garcom:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Restaurante ainda não está pronto para receber pedidos online.",
                        )

                    payment_account = None
                    payment_shift = None
                    normalized_payer_email = ""
                    if online_payment:
                        payment_account = OnlinePaymentService.active_account(db, rest_id)
                        normalized_payer_email = validate_pix_payer_email(payment_account.provider, payload.cliente_email)
                        if payment_account.provider == "pagbank":
                            from ...tax_ids import is_valid_cpf, is_valid_cnpj
                            if not (is_valid_cpf(payload.cliente_documento) or is_valid_cnpj(payload.cliente_documento)):
                                raise HTTPException(422, "Informe um CPF/CNPJ válido do comprador para gerar o Pix PagBank.")
                        payment_shift = OnlinePaymentService.open_shift(db, rest_id)

                    fulfillment = {
                        "delivery": FulfillmentType.DELIVERY,
                        "retirada": FulfillmentType.PICKUP,
                        "consumo_local": FulfillmentType.DINE_IN,
                    }[modalidade]
                    items_input = tuple(
                        OrderItemInput(
                            product_id=item.produto_id,
                            quantity=Decimal(str(item.quantidade)),
                            modifier_ids=tuple(item.modificador_ids or ()),
                            notes=item.observacao or "",
                        )
                        for item in payload.itens
                    )

                    delivery_input = None
                    if modalidade == "delivery":
                        delivery_input = DeliveryInput(
                            address=endereco_comanda,
                            neighborhood=(
                                address_snapshot.neighborhood
                                if address_snapshot is not None
                                else payload.bairro
                            ),
                            fee=None,
                            address_snapshot=address_snapshot,
                        )

                    cmd = CreateOrderCommand(
                        restaurant_id=rest_id,
                        channel=OrderChannel.WEB_CARDAPIO,
                        fulfillment=fulfillment,
                        items=items_input,
                        customer=CustomerInput(
                            name=cliente_nome,
                            phone=telefone_clean,
                            customer_id=cliente.id if cliente else None,
                        ),
                        delivery=delivery_input,
                        coupon_code=payload.cupom_codigo,
                        promotion_id=payload.promocao_id,
                        promotion_item_indices=tuple(payload.promocao_item_indices) if payload.promocao_item_indices is not None else None,
                        expected_promotion_price=payload.promocao_preco_esperado,
                        expected_total_cents=payload.total_esperado_centavos,
                        checkout_review=payload.revisao_checkout,
                        usar_cashback=bool(payload.usar_cashback),
                        payment_method=payload.forma_pagamento_detalhe,
                        change_for=str(payload.troco_para) if payload.troco_para is not None else None,
                        idempotency_key=idempotency_key or None,
                        idempotency_fingerprint=fingerprint_intent.fingerprint if idempotency_key else None,
                        idempotency_fingerprint_version=fingerprint_intent.version if idempotency_key else None,
                        operator_user_id=garcom.id,
                        onboarding_test=bool(qa_window_active),
                        defer_operational_publish=online_payment or is_scheduled,
                        whatsapp_status_opt_in=checkout_status_consent(
                            requested=payload.whatsapp_status_opt_in,
                            phone=telefone_clean,
                            fulfillment=payload.tipo_pedido,
                        ),
                    )

                    created_comandas: dict[str, Comanda] = {}

                    def _capture_new_comandas(session, _flush_context, _instances):
                        for obj in session.new:
                            if (
                                isinstance(obj, Comanda)
                                and obj.id
                                and int(getattr(obj, "restaurante_id", 0) or 0) == rest_id
                            ):
                                created_comandas[str(obj.id)] = obj

                    listener_attached = False
                    try:
                        event.listen(db, "before_flush", _capture_new_comandas)
                        listener_attached = True
                    except Exception:
                        listener_attached = False
                    try:
                        order_dto = OrderApplicationService.create_order(
                            db,
                            cmd,
                            commit=False,
                        )
                    finally:
                        if listener_attached:
                            event.remove(db, "before_flush", _capture_new_comandas)

                    is_newly_created_comanda = str(order_dto.comanda_id) in created_comandas
                    comanda = _find_comanda_in_session(
                        db,
                        rest_id=rest_id,
                        comanda_id=order_dto.comanda_id,
                        captured=created_comandas,
                    )
                    if review is not None and listener_attached and not is_newly_created_comanda and comanda is not None:
                        # A concurrent request won the same key. The service
                        # already checked its persisted fingerprint.
                        return _existing_order_response(db, comanda)

                    numero_pedido = comanda.numero_pedido if comanda else int(order_dto.sequence)
                    cliente_id = comanda.cliente_id if comanda else (order_dto.customer.customer_id if order_dto.customer else None)
                    payment_intent = None
                    tracking_token = None

                    try:
                        from ...services.order_chat_service import create_conversation_for_order
                        _conv, tracking_token = create_conversation_for_order(
                            db,
                            restaurante_id=rest_id,
                            pedido_id=order_dto.comanda_id,
                            assume_new_order=is_newly_created_comanda,
                        )
                    except Exception:
                        logger.exception("Falha ao criar conversa para o pedido %s", order_dto.comanda_id)

                    if not online_payment and not is_scheduled and comanda is not None:
                        from ...services.online_order_control import auto_accept_online_order_if_enabled

                        auto_accept_kwargs: dict[str, Any] = {
                            "restaurante_id": rest_id,
                            "comanda": comanda,
                            "operator_user_id": garcom.id,
                        }
                        if getattr(capacity_gate, "control_loaded", False):
                            loaded_control = getattr(capacity_gate, "control", None)
                            if loaded_control is None or not sa_inspect(loaded_control).expired:
                                auto_accept_kwargs["control"] = loaded_control

                        auto_accept_online_order_if_enabled(db, **auto_accept_kwargs)

                    def _queue_public_broadcasts(*, is_direct_pix: bool = False) -> None:
                        if not online_payment or is_direct_pix:
                            manager.queue_committed_broadcast(db, {"event": "tables_updated"}, rest_id)
                        if not online_payment:
                            manager.queue_committed_broadcast(
                                db,
                                {"event": "new_delivery_order", "message": f"Novo pedido online de {cliente_nome} recebido!"},
                                rest_id,
                            )
                        if cliente is not None and not qa_window_active:
                            manager.queue_committed_broadcast(
                                db,
                                {
                                    "event": "customers_updated",
                                    "detail": {
                                        "action": "order_linked",
                                        "cliente_id": cliente.id,
                                    },
                                },
                                rest_id,
                                target_audience="internal",
                            )

                    if not (online_payment or is_scheduled):
                        _queue_public_broadcasts()
                        db.commit()

                    if is_scheduled:
                        if comanda is None or normalized_schedule is None:
                            raise HTTPException(
                                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                                detail="Não foi possível preparar o pedido agendado.",
                            )
                        schedule_order_in_session(
                            db,
                            restaurante_id=rest_id,
                            comanda_id=comanda.id,
                            scheduled_for=normalized_schedule,
                        )
                        _queue_public_broadcasts()
                        db.commit()
                    elif online_payment:
                        if comanda is None or payment_shift is None or payment_account is None:
                            raise OnlinePaymentConfigurationError("Não foi possível preparar o pagamento do pedido.")
                        payment_intent = OnlinePaymentService.create_intent_in_session(
                            db,
                            comanda=comanda,
                            turno=payment_shift,
                            amount=order_dto.total,
                            idempotency_key=idempotency_key,
                            provider=payment_account.provider,
                        )
                        _queue_public_broadcasts(is_direct_pix=payment_intent.provider == "direct_pix")
                        db.commit()
                        db.refresh(payment_intent)
                        payment_intent = OnlinePaymentService.ensure_pix_created(
                            db,
                            intent=payment_intent,
                            payer_email=normalized_payer_email,
                            payer_name=payload.cliente_nome,
                            payer_tax_id=payload.cliente_documento,
                            account=payment_account,
                        )

                except HTTPException:
                    db.rollback()
                    raise
                except (ProductNotFoundError, ProductInactiveError, ProductTenantMismatchError) as err:
                    db.rollback()
                    if payload.revisao_checkout is not None:
                        lines = [
                            {"indice": index, "produto_id": item.produto_id}
                            for index, item in enumerate(payload.itens)
                            if item.produto_id == str(err.product_id)
                        ]
                        raise HTTPException(409, CheckoutReviewChanged("disponibilidade", lines=lines).detail())
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail=f"Produto '{err.product_id}' não encontrado ou inativo para este estabelecimento.",
                    )
                except (ModifierNotFoundError, ModifierInactiveError, ModifierGroupMismatchError) as err:
                    db.rollback()
                    if payload.revisao_checkout is not None:
                        _log_validation_rejection(request, rest_id, modalidade, err, status_code=409)
                        raise HTTPException(409, CheckoutReviewChanged("opcoes").detail())
                    _log_validation_rejection(request, rest_id, modalidade, err, status_code=404)
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Um complemento escolhido não está mais disponível para este produto. Volte à sacola, confira as opções e tente novamente.",
                    )
                except MinimumOrderAmountNotMetError as err:
                    db.rollback()
                    if review is not None:
                        _log_validation_rejection(request, rest_id, modalidade, err, status_code=409)
                        raise HTTPException(409, CheckoutReviewChanged("minimo").detail())
                    _log_validation_rejection(request, rest_id, modalidade, err)
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=str(err),
                    )
                except IdempotencyConflictError as err:
                    db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=str(err),
                    )
                except CheckoutReviewChanged as err:
                    db.rollback()
                    _log_validation_rejection(request, rest_id, modalidade, err, status_code=409)
                    raise HTTPException(409, err.detail())
                except CheckoutTotalChangedError as err:
                    db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail={
                            "codigo": "checkout_total_alterado",
                            "total_esperado_centavos": err.expected_cents,
                            "total_atual_centavos": err.current_cents,
                        },
                    )
                except (InvalidFulfillmentDetailsError, OrderValidationError) as err:
                    db.rollback()
                    if payload.revisao_checkout is not None and isinstance(err, (ModifierSelectionLimitError, ProductPriceInvalidError, ProductMenuInactiveError)):
                        _log_validation_rejection(request, rest_id, modalidade, err, status_code=409)
                        raise HTTPException(409, CheckoutReviewChanged("itens").detail())
                    _log_validation_rejection(request, rest_id, modalidade, err)
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=str(err),
                    )
                except OnlinePaymentConfigurationError as err:
                    db.rollback()
                    raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(err))
                except (MercadoPagoError, OnlinePaymentValidationError) as exc:
                    db.rollback()
                    from ...services.online_payments.pagbank.provider import PagBankError
                    if isinstance(exc, PagBankError) and exc.reason == 'customer_email_rejected':
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail=(
                                "O PagBank rejeitou este e-mail para o Pix. Use outro e-mail válido "
                                "do comprador, diferente do cadastrado na conta PagBank do restaurante."
                            ),
                        ) from exc
                    if isinstance(exc, PagBankError) and 'e-mail' in str(exc).lower():
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail="Informe um e-mail válido para gerar o Pix PagBank.",
                        ) from exc
                    if isinstance(exc, PagBankError) and exc.status_code == 403:
                        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="O PagBank não autorizou a emissão deste Pix. O restaurante precisa verificar a liberação de pagamentos online com o PagBank. Não houve confirmação de pagamento.") from exc
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail="Não foi possível gerar o Pix agora. Tente novamente sem alterar a sacola.",
                    )
                except EmptyOrderItemsError:
                    db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="O pedido deve conter pelo menos um item.",
                    )
                except InvalidItemQuantityError as err:
                    db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=str(err),
                    )
                except InvalidOrderTransitionError as err:
                    db.rollback()
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=str(err),
                    )
                except IntegrityError:
                    db.rollback()
                    concurrent_order = _load_existing_idempotent_order(db, rest_id, idempotency_key)
                    if concurrent_order is not None:
                        if bool(concurrent_order.onboarding_test) != qa_window_active:
                            raise HTTPException(409, "Este pedido pertence a outro ambiente de operação.")
                        _ensure_idempotent_replay_matches(
                            concurrent_order,
                            payload,
                            tipo_comanda=tipo_comanda,
                            fingerprint=fingerprint_intent.fingerprint if idempotency_key else None,
                            fingerprint_version=fingerprint_intent.version if idempotency_key else None,
                        )
                        logger.info(
                            "Corrida idempotente resolvida para pedido público: %s",
                            idempotency_key,
                        )
                        return _existing_order_response(db, concurrent_order)
                    logger.exception(
                        "Conflito de integridade ao processar pedido público do restaurante %s.",
                        rest_id,
                    )
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="O pedido entrou em conflito com outra operação. Tente novamente.",
                    )
                except OperationalError as op_err:
                    db.rollback()
                    db_info = getattr(db, "info", None)
                    if isinstance(db_info, dict):
                        cached_configs = db_info.get("_koma_config_by_rid")
                        if isinstance(cached_configs, dict):
                            cached_configs.pop(rest_id, None)
                        cached_provisional = db_info.get("_koma_provisional_by_rid")
                        if isinstance(cached_provisional, dict):
                            cached_provisional.pop(rest_id, None)
                    if _is_sqlite_lock_error(db, op_err) and _sqlite_attempt < 3:
                        time.sleep(0.015 * (_sqlite_attempt + 1) + random.uniform(0.005, 0.025))
                        continue
                    logger.exception(
                        "Falha de banco ao processar pedido público do restaurante %s.",
                        rest_id,
                    )
                    raise HTTPException(
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="Não foi possível processar o pedido. Tente novamente.",
                    )
                except Exception:
                    db.rollback()
                    logger.exception(
                        "Falha inesperada ao processar pedido público do restaurante %s.",
                        rest_id,
                    )
                    raise HTTPException(
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="Não foi possível processar o pedido. Tente novamente.",
                    )
                break
        finally:
            db_info = getattr(db, "info", None)
            if isinstance(db_info, dict):
                cached_configs = db_info.get("_koma_config_by_rid")
                if isinstance(cached_configs, dict):
                    cached_configs.pop(rest_id, None)
                cached_provisional = db_info.get("_koma_provisional_by_rid")
                if isinstance(cached_provisional, dict):
                    cached_provisional.pop(rest_id, None)
            current_restaurante_id.reset(token_context)

        return {
            "status": "success",
            "message": (
                "Pedido agendado enviado ao restaurante com o horário escolhido."
                if is_scheduled
                else (
                    "Pix gerado. O pedido será enviado ao restaurante após a confirmação do pagamento."
                    if online_payment else "Pedido enviado e integrado ao caixa com sucesso!"
                )
            ),
            "id": order_dto.comanda_id,
            "comanda_id": order_dto.comanda_id,
            "numero_pedido": numero_pedido,
            "cliente_id": cliente_id,
            "scheduled_for": normalized_schedule.isoformat() if normalized_schedule is not None else None,
            "delivery_status": "agendado" if is_scheduled else None,
            "total": float(order_dto.total),
            "tracking_token": tracking_token,
            "tracking_url": f"/acompanhar/{tracking_token}" if tracking_token else None,
            "pagamento": (
                OnlinePaymentService.public_payload(payment_intent)
                if online_payment and payment_intent is not None
                else {"status": "pendente_no_atendimento", "cobranca_online": False}
            ),
        }
