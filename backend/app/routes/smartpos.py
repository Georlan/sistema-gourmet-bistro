import datetime
from collections.abc import Mapping
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..central_control_models import ManagedDevice, RemoteDeviceCommand

from ..database import get_db, require_tenant_id
from ..models import (
    CaixaTurno,
    Comanda,
    Item,
    Lancamento,
    Mesa,
    Pagamento,
    Restaurante,
    Usuario,
)
from ..security import get_current_user, require_permission
from ..services.atendimentos import (
    AtendimentoError,
    materialize_table_accounts_for_write,
)
from ..services.capabilities import has_capability
from ..services.payment_providers.registry import (
    integrated_provider_available,
    terminal_mode,
)
from ..services.smartpos_expiration import (
    expire_abandoned_intents,
    expire_intent_if_safely_abandoned,
    new_smartpos_expiration,
)
from ..services.smartpos_payment_state import (
    InvalidSmartPosTransition,
    initial_status_for_capture,
    transition_intent,
)
from ..services.smartpos_settlement import (
    SmartPosSettlementError,
    settle_approved_smartpos_intent,
)
from ..smartpos_models import SmartPosPaymentIntent
from .websocket import manager


router = APIRouter(prefix="/smartpos", tags=["SmartPOS"])
device_router = APIRouter(prefix="/api/smartpos", tags=["SmartPOS"])
_SMARTPOS_SAFE_REMOTE_COMMANDS = (
    "request_diagnostics",
    "collect_sanitized_logs",
    "sync_config",
    "recover_communication",
    "disable_koma_feature",
)
_SMARTPOS_HEARTBEAT_COALESCE_SECONDS = 20.0
_ALLOWED_ROLES = {"garcom", "caixa", "gerente"}
_CENTAVO = Decimal("0.01")
_CAPTURE_OPTIONS_BY_METHOD = {
    "dinheiro": {"dinheiro_pendente"},
    "pix": {"provider_integrado", "registro_externo"},
    "debito": {"provider_integrado", "registro_externo"},
    "credito": {"provider_integrado", "registro_externo"},
    "voucher": {"provider_integrado", "registro_externo"},
}
_MANUAL_CAPTURES = {"dinheiro_pendente", "registro_externo"}
_RESERVING_STATUSES = ("criada", "pendente", "processando", "aprovada")


class SmartPosPaymentIntentCreate(BaseModel):
    mesa_id: int = Field(gt=0)
    valor: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    metodo: Literal["dinheiro", "pix", "debito", "credito", "voucher"]
    captura: Optional[Literal["provider_integrado", "registro_externo"]] = None
    escopo: Literal["valor", "itens"] = "valor"
    item_ids: Optional[list[str]] = None
    idempotency_key: str = Field(min_length=8, max_length=128)


class SmartPosPaymentIntentResponse(BaseModel):
    id: str
    mesa_id: int
    atendimento_id: Optional[str] = None
    turno_id: int
    operador_id: str
    valor: Decimal
    metodo: str
    captura: str
    escopo: str
    item_ids: Optional[list[str]] = None
    idempotency_key: str
    status: str
    origem: str
    expira_em: Optional[datetime.datetime] = None


class SmartPosManualConfirmation(BaseModel):
    idempotency_key: str = Field(min_length=8, max_length=128)
    motivo: Optional[str] = Field(default=None, max_length=255)
    valor_recebido: Optional[Decimal] = Field(
        default=None, gt=0, max_digits=14, decimal_places=2
    )


class SmartPosManualConfirmationResponse(SmartPosPaymentIntentResponse):
    transition_replayed: bool = False
    payment_id: Optional[str] = None
    settled: bool = False
    financial_effect: bool = False
    troco: Decimal = Decimal("0.00")
    mesa_liberada: bool = False


class SmartPosIntentCancellation(BaseModel):
    idempotency_key: str = Field(min_length=8, max_length=128)
    motivo: Optional[str] = Field(default=None, max_length=255)


class SmartPosIntentCancellationResponse(SmartPosPaymentIntentResponse):
    transition_replayed: bool = False
    financial_effect: bool = False


class SmartPosMaintenanceResponse(BaseModel):
    expiradas: int
    processando_reconciliacao: int
    aprovadas_reconciliacao: int


class SmartPosRecentIntentResponse(BaseModel):
    intent_id: str
    mesa_id: Optional[int] = None
    mesa_nome: str
    operador_id: str
    operador_nome: str
    amount: str
    method: str
    capture: str
    status: str
    created_at: str
    status_at: str
    settled_at: Optional[str] = None
    provider: Optional[str] = None
    terminal_id: Optional[str] = None
    provider_reference: Optional[str] = None
    provider_last_error: Optional[str] = None
    payment_id: Optional[str] = None


def _money(value: object) -> Decimal:
    return Decimal(str(value or 0)).quantize(_CENTAVO, rounding=ROUND_HALF_UP)


def _timeline_value(value: datetime.datetime) -> datetime.datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _capture_for_method(method: str, requested: Optional[str]) -> str:
    allowed = _CAPTURE_OPTIONS_BY_METHOD.get(method)
    if allowed is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Forma de pagamento não suportada pelo SmartPOS.",
        )

    if method == "dinheiro":
        if requested is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Dinheiro usa conferência manual e não aceita outro modo de captura.",
            )
        return "dinheiro_pendente"

    if method == "voucher":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Voucher ainda não possui liquidação financeira na maquininha.",
        )

    capture = requested or "provider_integrado"
    if capture not in allowed:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Modo de captura incompatível com a forma de pagamento.",
        )
    return capture


def _intent_payload(intent: SmartPosPaymentIntent) -> dict:
    return {
        "id": intent.id,
        "mesa_id": intent.mesa_id,
        "atendimento_id": intent.atendimento_id,
        "turno_id": intent.turno_id,
        "operador_id": intent.operador_id,
        "valor": _money(intent.valor),
        "metodo": intent.metodo,
        "captura": intent.captura,
        "escopo": intent.escopo,
        "item_ids": list(intent.item_ids or []) or None,
        "idempotency_key": intent.idempotency_key,
        "status": intent.status,
        "origem": intent.origem,
        "expira_em": (
            _timeline_value(intent.expira_em) if intent.expira_em is not None else None
        ),
    }


def _same_intent_request(
    intent: SmartPosPaymentIntent,
    payload: SmartPosPaymentIntentCreate,
    *,
    valor: Decimal,
    normalized_items: list[str],
    captura: str,
) -> bool:
    return (
        intent.mesa_id == payload.mesa_id
        and _money(intent.valor) == valor
        and intent.metodo == payload.metodo
        and intent.captura == captura
        and intent.escopo == payload.escopo
        and sorted(intent.item_ids or []) == normalized_items
    )


@router.get("/contexto")
def obter_contexto_smartpos(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Contexto mínimo para navegação do SmartPOS, sem dados de caixa."""
    role = (current_user.role or current_user.cargo or "").strip().lower()
    if role not in _ALLOWED_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Este perfil não possui acesso operacional ao SmartPOS.",
        )

    restaurante_id = require_tenant_id()
    restaurante = db.query(Restaurante).filter(
        Restaurante.id == restaurante_id,
    ).first()
    if restaurante is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Restaurante não encontrado.",
        )

    smartpos_enabled = has_capability(db, restaurante_id, "smartpos")
    turno = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == restaurante_id,
        CaixaTurno.status == "aberto",
    ).first()
    turno_aberto = turno is not None
    provider_available = smartpos_enabled and integrated_provider_available()

    return {
        "smartpos_enabled": smartpos_enabled,
        "turno_aberto": turno_aberto,
        "turno_id": turno.id if turno else None,
        "mesas_disponiveis": smartpos_enabled and turno_aberto,
        "pedidos_disponiveis": smartpos_enabled and turno_aberto,
        "venda_rapida_disponivel": smartpos_enabled and turno_aberto,
        "provider_integrado_disponivel": provider_available,
        "terminal_mode": terminal_mode() if smartpos_enabled else "disabled",
        "restaurante": {
            "id": restaurante.id,
            "nome": restaurante.nome,
        },
        "operador": {
            "id": current_user.id,
            "nome": current_user.nome,
            "role": role,
            "restaurante_id": restaurante_id,
        },
    }


@router.get(
    "/payment-intents/recentes",
    response_model=list[SmartPosRecentIntentResponse],
)
def listar_payment_intents_recentes(
    limit: int = Query(default=5, ge=1, le=20),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("smartpos:receber")),
):
    """Últimas operações do tenant para suporte, histórico e comprovante digital."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    intents = (
        db.query(SmartPosPaymentIntent)
        .filter(SmartPosPaymentIntent.restaurante_id == restaurante_id)
        .order_by(
            SmartPosPaymentIntent.criado_em.desc(),
            SmartPosPaymentIntent.id.desc(),
        )
        .limit(limit)
        .all()
    )
    linked_payment_ids = db.query(SmartPosPaymentIntent.pagamento_id).filter(
        SmartPosPaymentIntent.restaurante_id == restaurante_id,
        SmartPosPaymentIntent.pagamento_id.isnot(None),
    )
    smartpos_launch_exists = db.query(Lancamento.id).filter(
        Lancamento.restaurante_id == restaurante_id,
        Lancamento.comanda_id == Comanda.id,
        Lancamento.origem == "smartpos",
    ).exists()
    quick_payments = (
        db.query(Pagamento, Comanda)
        .join(
            Comanda,
            (Comanda.restaurante_id == Pagamento.restaurante_id)
            & (Comanda.id == Pagamento.comanda_id),
        )
        .filter(
            Pagamento.restaurante_id == restaurante_id,
            smartpos_launch_exists,
            ~Pagamento.id.in_(linked_payment_ids),
        )
        .order_by(Pagamento.criado_em.desc(), Pagamento.id.desc())
        .limit(limit)
        .all()
    )
    mesa_ids = {intent.mesa_id for intent in intents} | {
        comanda.mesa_id
        for _, comanda in quick_payments
        if comanda.mesa_id is not None
    }
    operador_ids = {intent.operador_id for intent in intents} | {
        comanda.garcom_id for _, comanda in quick_payments
    }
    mesas = {
        mesa.id: mesa.nome or f"Mesa {mesa.id}"
        for mesa in db.query(Mesa).filter(
            Mesa.restaurante_id == restaurante_id,
            Mesa.id.in_(mesa_ids),
        ).all()
    } if mesa_ids else {}
    operadores = {
        operador.id: operador.nome
        for operador in db.query(Usuario).filter(
            Usuario.restaurante_id == restaurante_id,
            Usuario.id.in_(operador_ids),
        ).all()
    } if operador_ids else {}

    recent_entries = [
        {
            "intent_id": intent.id,
            "mesa_id": intent.mesa_id,
            "mesa_nome": mesas.get(intent.mesa_id, f"Mesa {intent.mesa_id}"),
            "operador_id": intent.operador_id,
            "operador_nome": operadores.get(intent.operador_id, "Operador"),
            "amount": str(_money(intent.valor)),
            "method": intent.metodo,
            "capture": intent.captura,
            "status": intent.status,
            "created_at": intent.criado_em.isoformat(),
            "status_at": intent.status_em.isoformat(),
            "settled_at": intent.liquidado_em.isoformat() if intent.liquidado_em else None,
            "provider": intent.provider_name,
            "terminal_id": intent.provider_terminal_id,
            "provider_reference": intent.provider_reference,
            "provider_last_error": intent.provider_last_error,
            "payment_id": intent.pagamento_id,
        }
        for intent in intents
    ]
    method_names = {
        "cartao": "credito",
        "cartao_debito": "debito",
        "cartao_credito": "credito",
    }
    status_names = {
        "aprovado": "aprovada",
        "pendente": "pendente",
        "cancelado": "cancelada",
    }
    recent_entries.extend(
        {
            "intent_id": f"quick:{payment.id}",
            "mesa_id": comanda.mesa_id,
            "mesa_nome": (
                mesas.get(comanda.mesa_id, f"Mesa {comanda.mesa_id}")
                if comanda.mesa_id is not None
                else f"Venda rápida #{comanda.numero_pedido}"
            ),
            "operador_id": comanda.garcom_id,
            "operador_nome": operadores.get(comanda.garcom_id, "Operador"),
            "amount": str(_money(payment.valor)),
            "method": method_names.get(payment.metodo, payment.metodo),
            "capture": (
                "dinheiro_pendente"
                if payment.metodo == "dinheiro"
                else "registro_externo"
            ),
            "status": status_names.get(payment.status, "pendente"),
            "created_at": payment.criado_em.isoformat(),
            "status_at": payment.criado_em.isoformat(),
            "settled_at": (
                payment.criado_em.isoformat()
                if payment.status == "aprovado"
                else None
            ),
            "provider": None,
            "terminal_id": None,
            "provider_reference": None,
            "provider_last_error": None,
            "payment_id": payment.id,
        }
        for payment, comanda in quick_payments
    )
    return sorted(
        recent_entries,
        key=lambda entry: (entry["created_at"], entry["intent_id"]),
        reverse=True,
    )[:limit]


@router.post(
    "/payment-intents",
    response_model=SmartPosPaymentIntentResponse,
    status_code=status.HTTP_201_CREATED,
)
def criar_payment_intent(
    payload: SmartPosPaymentIntentCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("smartpos:receber")),
):
    """Prepara um recebimento sem criar Pagamento nem alterar a mesa."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    normalized_key = payload.idempotency_key.strip()
    if len(normalized_key) < 8:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A chave idempotente deve possuir ao menos 8 caracteres úteis.",
        )
    normalized_items = sorted(set(payload.item_ids or []))
    valor = _money(payload.valor)
    captura = _capture_for_method(payload.metodo, payload.captura)
    if captura == "provider_integrado" and not integrated_provider_available():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "A integração desta maquininha não está habilitada neste ambiente. "
                "Use outra maquininha e confirme o registro externo."
            ),
        )

    existing = db.query(SmartPosPaymentIntent).filter(
        SmartPosPaymentIntent.restaurante_id == restaurante_id,
        SmartPosPaymentIntent.idempotency_key == normalized_key,
    ).first()
    if existing:
        if not _same_intent_request(
            existing,
            payload,
            valor=valor,
            normalized_items=normalized_items,
            captura=captura,
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chave idempotente já foi usada com outro recebimento.",
            )
        return _intent_payload(existing)

    turno = db.query(CaixaTurno).filter(
        CaixaTurno.restaurante_id == restaurante_id,
        CaixaTurno.status == "aberto",
    ).first()
    if turno is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Abra o caixa do salão antes de preparar um recebimento de mesa.",
        )

    mesa = (
        db.query(Mesa)
        .filter(
            Mesa.restaurante_id == restaurante_id,
            Mesa.id == payload.mesa_id,
        )
        .with_for_update()
        .first()
    )
    if mesa is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Mesa não encontrada.",
        )

    comandas = db.query(Comanda).filter(
        Comanda.restaurante_id == restaurante_id,
        Comanda.mesa_id == payload.mesa_id,
        Comanda.tipo == "Consumo no Local",
        Comanda.fechada == False,
    ).all()
    if not comandas:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A mesa não possui consumo em aberto.",
        )

    try:
        accounts = materialize_table_accounts_for_write(
            db,
            restaurante_id,
            payload.mesa_id,
            actor_id=current_user.id,
        )
    except AtendimentoError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    atendimento_ids = {account.principal_id or account.id for account in accounts}
    if len(atendimento_ids) != 1:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Não foi possível identificar uma única ocupação ativa para esta mesa. "
                "Revise as contas abertas antes de iniciar o recebimento."
            ),
        )
    atendimento_id = atendimento_ids.pop()

    comanda_ids = [comanda.id for comanda in comandas]
    current_table_cycle_started_at = min(
        _timeline_value(comanda.criado_em) for comanda in comandas
    )
    itens = db.query(Item).filter(
        Item.restaurante_id == restaurante_id,
        Item.comanda_id.in_(comanda_ids),
        Item.status != "cancelado",
    ).all()
    total_consumo = sum((_money(item.preco_unit) for item in itens), Decimal("0.00"))
    total_pago = sum((_money(comanda.valor_pago) for comanda in comandas), Decimal("0.00"))
    saldo = max(Decimal("0.00"), total_consumo - total_pago)
    if saldo <= 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A mesa não possui saldo pendente.",
        )

    # Primeiro valida o conteúdo intrínseco da parcela contra o consumo real.
    # Conflitos de formato/valor continuam 422; concorrência entre parcelas é 409.
    if valor > saldo:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="O valor informado excede o saldo da mesa.",
        )

    if payload.escopo == "itens":
        if not normalized_items:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Selecione ao menos um item para receber por itens.",
            )
        by_id = {item.id: item for item in itens if not item.pago}
        if any(item_id not in by_id for item_id in normalized_items):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Há item inválido, pago ou fora desta mesa.",
            )
        selected_total = sum(
            (_money(by_id[item_id].preco_unit) for item_id in normalized_items),
            Decimal("0.00"),
        )
        if selected_total != valor:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O valor deve corresponder exatamente aos itens selecionados.",
            )
    elif normalized_items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="item_ids só pode ser informado quando o escopo for por itens.",
        )

    expire_abandoned_intents(
        db,
        restaurante_id=restaurante_id,
        atendimento_id=atendimento_id,
        actor_id=current_user.id,
    )

    # Parcelas ainda não liquidadas reservam saldo. O lock da Mesa acima faz
    # duas criações concorrentes enxergarem uma ordem total no PostgreSQL.
    reserving_intents = (
        db.query(SmartPosPaymentIntent)
        .filter(
            SmartPosPaymentIntent.restaurante_id == restaurante_id,
            SmartPosPaymentIntent.turno_id == turno.id,
            SmartPosPaymentIntent.mesa_id == payload.mesa_id,
            SmartPosPaymentIntent.status.in_(_RESERVING_STATUSES),
            SmartPosPaymentIntent.pagamento_id.is_(None),
        )
        .with_for_update()
        .all()
    )
    reserving_intents = [
        intent
        for intent in reserving_intents
        if intent.atendimento_id == atendimento_id
        or (
            intent.atendimento_id is None
            and _timeline_value(intent.criado_em) >= current_table_cycle_started_at
        )
    ]

    reserved_item_ids = {
        item_id
        for active_intent in reserving_intents
        if active_intent.escopo == "itens"
        for item_id in (active_intent.item_ids or [])
    }
    if payload.escopo == "itens" and any(
        item_id in reserved_item_ids for item_id in normalized_items
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Um ou mais itens já estão reservados por outro pagamento em andamento.",
        )

    reservado = sum(
        (_money(active_intent.valor) for active_intent in reserving_intents),
        Decimal("0.00"),
    )
    disponivel = max(Decimal("0.00"), saldo - reservado)
    if disponivel <= 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="O saldo da mesa já está reservado por pagamento em andamento.",
        )
    if valor > disponivel:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "O valor excede o saldo disponível após considerar pagamentos em andamento. "
                f"Disponível: {disponivel}."
            ),
        )

    intent = SmartPosPaymentIntent(
        restaurante_id=restaurante_id,
        turno_id=turno.id,
        mesa_id=payload.mesa_id,
        atendimento_id=atendimento_id,
        operador_id=current_user.id,
        valor=valor,
        metodo=payload.metodo,
        captura=captura,
        escopo=payload.escopo,
        item_ids=normalized_items or None,
        idempotency_key=normalized_key,
        status="criada",
        expira_em=new_smartpos_expiration(),
        origem="smartpos",
    )
    db.add(intent)
    try:
        db.flush()
        initial_status = initial_status_for_capture(captura)
        if initial_status != "criada":
            transition_intent(
                db,
                intent=intent,
                target_status=initial_status,
                transition_key=f"init:{normalized_key}",
                actor_id=current_user.id,
                motivo="Aguardando confirmação manual do recebimento.",
            )
        db.commit()
    except IntegrityError:
        db.rollback()
        concurrent = db.query(SmartPosPaymentIntent).filter(
            SmartPosPaymentIntent.restaurante_id == restaurante_id,
            SmartPosPaymentIntent.idempotency_key == normalized_key,
        ).first()
        if concurrent:
            if not _same_intent_request(
                concurrent,
                payload,
                valor=valor,
                normalized_items=normalized_items,
                captura=captura,
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A chave idempotente já foi usada com outro recebimento.",
                )
            return _intent_payload(concurrent)
        raise
    db.refresh(intent)
    return _intent_payload(intent)


@router.post(
    "/payment-intents/expirar-abandonados",
    response_model=SmartPosMaintenanceResponse,
)
def expirar_payment_intents_abandonados(
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("caixa:operar")),
):
    """Expira só intenções sem cobrança e informa o que exige reconciliação."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    expired = expire_abandoned_intents(
        db,
        restaurante_id=restaurante_id,
        actor_id=current_user.id,
    )
    processing_attention = db.query(SmartPosPaymentIntent).filter(
        SmartPosPaymentIntent.restaurante_id == restaurante_id,
        SmartPosPaymentIntent.status == "processando",
        SmartPosPaymentIntent.pagamento_id.is_(None),
    ).count()
    approved_attention = db.query(SmartPosPaymentIntent).filter(
        SmartPosPaymentIntent.restaurante_id == restaurante_id,
        SmartPosPaymentIntent.status == "aprovada",
        SmartPosPaymentIntent.pagamento_id.is_(None),
    ).count()
    db.commit()

    if expired:
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "payment_intent_updated",
                "detail": {
                    "type": "smartpos_abandoned_intents_expired",
                    "count": len(expired),
                },
            },
            restaurante_id,
        )
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "tables_updated",
                "detail": {
                    "type": "smartpos_abandoned_intents_expired",
                    "count": len(expired),
                },
            },
            restaurante_id,
        )

    return {
        "expiradas": len(expired),
        "processando_reconciliacao": processing_attention,
        "aprovadas_reconciliacao": approved_attention,
    }


@router.post(
    "/payment-intents/{intent_id}/confirmar-manual",
    response_model=SmartPosManualConfirmationResponse,
)
def confirmar_payment_intent_manual(
    intent_id: str,
    payload: SmartPosManualConfirmation,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("smartpos:receber")),
):
    """Confirma captura manual e liquida no mesmo financeiro canônico do Caixa."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    intent = (
        db.query(SmartPosPaymentIntent)
        .filter(
            SmartPosPaymentIntent.restaurante_id == restaurante_id,
            SmartPosPaymentIntent.id == intent_id,
        )
        .with_for_update()
        .first()
    )
    if intent is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Intenção de pagamento não encontrada.",
        )
    if intent.captura not in _MANUAL_CAPTURES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Pagamentos integrados só podem ser aprovados pelo fluxo do provider.",
        )
    if expire_intent_if_safely_abandoned(
        db,
        intent=intent,
        actor_id=current_user.id,
    ):
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Esta intenção foi abandonada e expirou. Inicie um novo recebimento.",
        )

    troco = Decimal("0.00")
    motivo = payload.motivo or "Recebimento confirmado manualmente pelo operador."
    if intent.captura == "dinheiro_pendente":
        valor_recebido = _money(payload.valor_recebido if payload.valor_recebido is not None else intent.valor)
        valor_intent = _money(intent.valor)
        if valor_recebido < valor_intent:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O valor recebido em dinheiro não pode ser menor que o valor a pagar.",
            )
        troco = _money(valor_recebido - valor_intent)
        motivo = (
            payload.motivo
            or f"Dinheiro confirmado: recebido {valor_recebido}; troco {troco}."
        )
    elif payload.valor_recebido is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="valor_recebido só se aplica a pagamentos em dinheiro.",
        )

    try:
        result = transition_intent(
            db,
            intent=intent,
            target_status="aprovada",
            transition_key=payload.idempotency_key,
            actor_id=current_user.id,
            motivo=motivo,
        )
        db.commit()
    except InvalidSmartPosTransition as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except IntegrityError:
        db.rollback()
        intent = db.query(SmartPosPaymentIntent).filter(
            SmartPosPaymentIntent.restaurante_id == restaurante_id,
            SmartPosPaymentIntent.id == intent_id,
        ).one()
        try:
            result = transition_intent(
                db,
                intent=intent,
                target_status="aprovada",
                transition_key=payload.idempotency_key,
                actor_id=current_user.id,
                motivo=motivo,
            )
            db.commit()
        except InvalidSmartPosTransition as exc:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc

    try:
        settlement = settle_approved_smartpos_intent(
            db,
            restaurante_id=restaurante_id,
            intent_id=intent_id,
        )
    except SmartPosSettlementError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Recebimento confirmado, mas ainda não liquidado no Caixa: {exc}",
        ) from exc

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "payment_intent_updated",
            "detail": {
                "intent_id": intent_id,
                "mesa_id": settlement.intent.mesa_id,
                "status": settlement.intent.status,
                "payment_id": settlement.pagamento.id,
            },
        },
        restaurante_id,
    )
    for event_name in ("payment_updated", "cash_updated", "tables_updated"):
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": event_name,
                "detail": {
                    "type": "smartpos_manual_settlement",
                    "intent_id": intent_id,
                    "payment_id": settlement.pagamento.id,
                    "mesa_id": settlement.intent.mesa_id,
                    "metodo": settlement.pagamento.metodo,
                    "valor": float(settlement.pagamento.valor),
                    "mesa_liberada": settlement.mesa_liberada,
                },
            },
            restaurante_id,
        )
    if settlement.mesa_liberada:
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "MESA_ATUALIZADA",
                "data": {
                    "mesa_id": settlement.intent.mesa_id,
                    "status": "livre",
                    "comanda_id": None,
                },
            },
            restaurante_id,
        )

    db.refresh(settlement.intent)
    return {
        **_intent_payload(settlement.intent),
        "transition_replayed": result.replayed,
        "payment_id": settlement.pagamento.id,
        "settled": True,
        "financial_effect": True,
        "troco": troco,
        "mesa_liberada": settlement.mesa_liberada,
    }


@router.post("/payment-intents/{intent_id}/reconciliar-liquidacao")
def reconciliar_liquidacao_payment_intent(
    intent_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("caixa:operar")),
):
    """Retoma no Caixa a liquidação idempotente de uma cobrança já aprovada."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    intent = db.query(SmartPosPaymentIntent).filter(
        SmartPosPaymentIntent.restaurante_id == restaurante_id,
        SmartPosPaymentIntent.id == intent_id,
    ).first()
    if intent is None:
        raise HTTPException(status_code=404, detail="Intenção de pagamento não encontrada.")
    if intent.status != "aprovada" and intent.pagamento_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente uma cobrança já aprovada pode retomar a liquidação no Caixa.",
        )

    try:
        settlement = settle_approved_smartpos_intent(
            db,
            restaurante_id=restaurante_id,
            intent_id=intent_id,
        )
    except SmartPosSettlementError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Não foi possível concluir a liquidação aprovada: {exc}",
        ) from exc

    for event_name in ("payment_intent_updated", "payment_updated", "cash_updated", "tables_updated"):
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": event_name,
                "detail": {
                    "type": "smartpos_cashier_reconciliation",
                    "intent_id": settlement.intent.id,
                    "payment_id": settlement.pagamento.id,
                    "mesa_id": settlement.intent.mesa_id,
                    "metodo": settlement.pagamento.metodo,
                    "valor": float(settlement.pagamento.valor),
                    "mesa_liberada": settlement.mesa_liberada,
                    "operador_id": current_user.id,
                },
            },
            restaurante_id,
        )
    if settlement.mesa_liberada:
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "MESA_ATUALIZADA",
                "data": {
                    "mesa_id": settlement.intent.mesa_id,
                    "status": "livre",
                    "comanda_id": None,
                },
            },
            restaurante_id,
        )

    return {
        "intent_id": settlement.intent.id,
        "status": settlement.intent.status,
        "payment_id": settlement.pagamento.id,
        "settled": True,
        "replayed": settlement.replayed,
        "mesa_liberada": settlement.mesa_liberada,
    }


@router.post(
    "/payment-intents/{intent_id}/cancelar",
    response_model=SmartPosIntentCancellationResponse,
)
def cancelar_payment_intent(
    intent_id: str,
    payload: SmartPosIntentCancellation,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("smartpos:receber")),
):
    """Cancela somente antes de existir cobrança/efeito financeiro."""
    restaurante_id = require_tenant_id()
    if not has_capability(db, restaurante_id, "smartpos"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SmartPOS não habilitado para este restaurante.",
        )

    intent = (
        db.query(SmartPosPaymentIntent)
        .filter(
            SmartPosPaymentIntent.restaurante_id == restaurante_id,
            SmartPosPaymentIntent.id == intent_id,
        )
        .with_for_update()
        .first()
    )
    if intent is None:
        raise HTTPException(status_code=404, detail="Intenção de pagamento não encontrada.")
    if intent.pagamento_id is not None:
        raise HTTPException(
            status_code=409,
            detail="Este recebimento já foi liquidado. Use o estorno financeiro do Caixa.",
        )
    if intent.status == "processando":
        raise HTTPException(
            status_code=409,
            detail=(
                "A cobrança já está em processamento no terminal. "
                "Não é seguro cancelar; reconcilie o resultado da mesma operação."
            ),
        )
    if intent.status == "aprovada":
        raise HTTPException(
            status_code=409,
            detail=(
                "A cobrança já foi aprovada e aguarda liquidação. "
                "Não cancele: conclua a reconciliação financeira."
            ),
        )

    try:
        result = transition_intent(
            db,
            intent=intent,
            target_status="cancelada",
            transition_key=payload.idempotency_key,
            actor_id=current_user.id,
            motivo=payload.motivo or "Recebimento cancelado pelo operador antes da cobrança.",
        )
        db.commit()
    except InvalidSmartPosTransition as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    db.refresh(intent)
    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "payment_intent_updated",
            "detail": {
                "intent_id": intent.id,
                "mesa_id": intent.mesa_id,
                "status": intent.status,
                "type": "smartpos_intent_cancelled",
            },
        },
        restaurante_id,
    )
    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "tables_updated",
            "detail": {
                "type": "smartpos_intent_cancelled",
                "mesa_id": intent.mesa_id,
                "intent_id": intent.id,
            },
        },
        restaurante_id,
    )
    return {
        **_intent_payload(intent),
        "transition_replayed": result.replayed,
        "financial_effect": False,
    }


class SmartPosDeviceHeartbeatRequest(BaseModel):
    device_uid: str = Field(min_length=2, max_length=128)
    device_type: Optional[Literal["smartpos_terminal", "waiter_mobile"]] = None
    app_name: Optional[str] = Field(default=None, max_length=64)
    app_version: str = Field(min_length=1, max_length=64)
    os_family: Literal["android"] = "android"
    os_version: Optional[str] = Field(default=None, max_length=64)
    manufacturer: Optional[str] = Field(default=None, max_length=80)
    model: Optional[str] = Field(default=None, max_length=80)
    sdk_version: Optional[int] = Field(default=None, ge=1, le=99)
    has_plugpag: bool = False
    protocol_version: int = Field(default=2, ge=1, le=20)
    applied_config_rev: int = Field(default=0, ge=0)
    capabilities: list[str] = Field(default_factory=list, max_length=32)


def _has_central_table(db: Session, table_name: str) -> bool:
    try:
        bind = db.get_bind()
        return bool(bind is not None and sa_inspect(bind).has_table(table_name))
    except Exception:
        return False


def _smartpos_age_seconds(
    value: Optional[datetime.datetime],
    now: datetime.datetime,
) -> Optional[float]:
    if value is None:
        return None
    normalized = _timeline_value(value)
    return max(0.0, (now - normalized).total_seconds())


@router.post("/device/heartbeat", summary="Heartbeat leve de dispositivo SmartPOS / Garçom Mobile")
@device_router.post("/device/heartbeat", summary="Heartbeat leve de dispositivo SmartPOS / Garçom Mobile")
def smartpos_device_heartbeat(
    payload: SmartPosDeviceHeartbeatRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Registra presença/versão de terminal SmartPOS ou app Garçom com coalescing de 20s."""
    restaurante_id = require_tenant_id()
    now = datetime.datetime.now(datetime.timezone.utc)

    resolved_type = payload.device_type or (
        "smartpos_terminal" if payload.has_plugpag else "waiter_mobile"
    )
    resolved_app_name = (
        payload.app_name.strip()[:64]
        if payload.app_name and payload.app_name.strip()
        else ("koma-smartpos-android" if resolved_type == "smartpos_terminal" else "koma-garcom-android")
    )
    clean_caps = [
        str(item).strip()[:64]
        for item in payload.capabilities
        if str(item).strip()
    ][:32]
    friendly = " ".join(
        part
        for part in (
            (payload.manufacturer or "").strip(),
            (payload.model or "").strip(),
            payload.device_uid.strip(),
        )
        if part
    )[:160] or payload.device_uid.strip()[:160]
    os_ver = (
        payload.os_version.strip()[:64]
        if payload.os_version and payload.os_version.strip()
        else (f"SDK {payload.sdk_version}" if payload.sdk_version else None)
    )
    diagnostics_snapshot = {
        "manufacturer": (payload.manufacturer or "").strip()[:80] or None,
        "model": (payload.model or "").strip()[:80] or None,
        "sdk_version": payload.sdk_version,
        "has_plugpag": bool(payload.has_plugpag),
        "operator_id": current_user.id,
    }

    if not _has_central_table(db, "managed_devices"):
        return {
            "status": "ok",
            "device_id": None,
            "restaurante_id": restaurante_id,
            "link_state": "active",
            "observed_state": "working",
            "desired_config_rev": 0,
            "desired_config": None,
            "config_sync_needed": False,
            "remote_commands": [],
        }

    device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.device_uid == payload.device_uid.strip(),
        )
        .first()
    )

    if device is not None and device.link_state == "revoked":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Dispositivo revogado pelo administrador.",
        )

    previous_age = _smartpos_age_seconds(device.last_seen_at if device else None, now)
    metadata_changed = device is None or (
        device.app_version != payload.app_version.strip()[:64]
        or device.device_type != resolved_type
        or device.os_version != os_ver
        or int(device.protocol_version or 1) != int(payload.protocol_version)
        or int(device.applied_config_rev or 0) < int(payload.applied_config_rev)
        or (list(device.capabilities_json or []) != clean_caps and bool(clean_caps))
        or device.observed_state != "working"
    )
    should_persist = (
        device is None
        or previous_age is None
        or previous_age >= _SMARTPOS_HEARTBEAT_COALESCE_SECONDS
        or metadata_changed
    )

    if should_persist:
        if device is None:
            device = ManagedDevice(
                restaurante_id=restaurante_id,
                device_uid=payload.device_uid.strip()[:128],
                friendly_name=friendly,
                device_type=resolved_type,
                os_family="android",
                os_version=os_ver,
                app_name=resolved_app_name,
                app_version=payload.app_version.strip()[:64],
                protocol_version=int(payload.protocol_version),
                capabilities_json=clean_caps,
                link_state="active",
                observed_state="working",
                is_primary=False,
                last_seen_at=now,
                last_working_at=now,
                desired_config_json={},
                desired_config_rev=0,
                applied_config_json={},
                applied_config_rev=int(payload.applied_config_rev),
                diagnostics_json=diagnostics_snapshot,
            )
            db.add(device)
            db.flush()
        else:
            device.friendly_name = friendly
            device.device_type = resolved_type
            device.os_family = "android"
            if os_ver is not None:
                device.os_version = os_ver
            device.app_name = resolved_app_name
            device.app_version = payload.app_version.strip()[:64]
            device.protocol_version = int(payload.protocol_version)
            if clean_caps:
                device.capabilities_json = clean_caps
            device.observed_state = "working"
            device.last_seen_at = now
            device.last_working_at = now
            device.applied_config_rev = max(
                int(device.applied_config_rev or 0),
                int(payload.applied_config_rev),
            )
            device.diagnostics_json = diagnostics_snapshot
        db.commit()

    remote_commands: list[dict[str, Any]] = []
    if _has_central_table(db, "remote_device_commands"):
        dirty_cmds = False
        stale_cmds = (
            db.query(RemoteDeviceCommand)
            .filter(
                RemoteDeviceCommand.restaurante_id == restaurante_id,
                RemoteDeviceCommand.device_id == device.id,
                RemoteDeviceCommand.status.in_(("requested", "pending", "delivered")),
                RemoteDeviceCommand.expires_at <= now,
            )
            .all()
        )
        for stale in stale_cmds:
            stale.status = "expired"
            stale.result_code = stale.result_code or "expired"
            stale.updated_at = now
            dirty_cmds = True

        safe_cmds = (
            db.query(RemoteDeviceCommand)
            .filter(
                RemoteDeviceCommand.restaurante_id == restaurante_id,
                RemoteDeviceCommand.device_id == device.id,
                RemoteDeviceCommand.status.in_(("pending", "delivered")),
                RemoteDeviceCommand.expires_at > now,
                RemoteDeviceCommand.min_protocol_version <= payload.protocol_version,
                RemoteDeviceCommand.command_type.in_(_SMARTPOS_SAFE_REMOTE_COMMANDS),
            )
            .order_by(RemoteDeviceCommand.priority.asc(), RemoteDeviceCommand.created_at.asc())
            .limit(10)
            .all()
        )
        for cmd in safe_cmds:
            if cmd.status == "pending":
                cmd.status = "delivered"
                cmd.attempts = int(cmd.attempts or 0) + 1
                cmd.updated_at = now
                dirty_cmds = True
            expires = _timeline_value(cmd.expires_at)
            remote_commands.append(
                {
                    "id": cmd.id,
                    "command_id": cmd.id,
                    "restaurante_id": cmd.restaurante_id,
                    "device_id": cmd.device_id,
                    "command_type": cmd.command_type,
                    "params": dict(cmd.params_json) if isinstance(cmd.params_json, Mapping) else {},
                    "nonce": cmd.nonce,
                    "signature_hmac": cmd.signature_hmac,
                    "min_protocol_version": int(cmd.min_protocol_version or 1),
                    "priority": int(cmd.priority or 50),
                    "expires_at": expires.replace(microsecond=0).isoformat(),
                    "correlation_id": cmd.correlation_id,
                    "status": cmd.status,
                }
            )
        if dirty_cmds:
            db.commit()

    desired_rev = int(device.desired_config_rev or 0)
    applied_rev = int(device.applied_config_rev or 0)
    sync_needed = desired_rev > applied_rev
    desired_cfg = (
        dict(device.desired_config_json)
        if sync_needed and isinstance(device.desired_config_json, Mapping)
        else None
    )

    return {
        "status": "ok",
        "device_id": device.id,
        "restaurante_id": restaurante_id,
        "link_state": device.link_state,
        "observed_state": device.observed_state,
        "desired_config_rev": desired_rev,
        "applied_config_rev": applied_rev,
        "config_sync_needed": sync_needed,
        "desired_config": desired_cfg,
        "remote_commands": remote_commands,
    }
