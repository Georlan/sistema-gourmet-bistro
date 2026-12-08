"""Rotas públicas de pedidos sobre o ciclo de vida canônico.

``orders_core`` mantém rotas e callbacks compartilhados durante a migração. As
rotas de delivery/retirada deste módulo não escrevem estado de pedido
 diretamente: elas traduzem o contrato HTTP legado para o Core de Aplicação.
"""

from __future__ import annotations

from fastapi import BackgroundTasks, Body, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..application.orders.lifecycle import (
    LEGACY_ORDER_STATUS_INPUTS,
    OrderLifecycleCoordinator,
)
from ..application.printing import (
    PrintAction,
    PrintIntent,
    PrintSourceType,
    PrintTrigger,
    PrintingApplicationService,
    UniversalPrintingError,
)
from ..config import settings
from ..database import current_restaurante_id, get_db, require_tenant_id, tenant_session_scope
from ..domain.orders.errors import InvalidOrderTransitionError, OrderValidationError
from ..domain.orders.types import (
    FulfillmentType,
    OrderStatus,
    normalize_to_fulfillment,
    normalize_to_order_status,
    to_legacy_order_status,
)
from ..models import Comanda, DeliveryCourierReassignmentAudit, Lancamento, Motoboy, Restaurante, Usuario
from ..schemas import ComandaResponse, ExternalOrderSource
from ..security import motoboy_rate_limiter, require_permission, verify_motoboy_token
from ..services.courier_order_projection import load_external_order_sources
from ..services.inventory import alertas_estoque_dos_itens
from ..services.plan_entitlements import (
    ENTITLEMENT_COURIER_APP,
    has_plan_entitlement,
    require_plan_entitlement,
)
from ..services.shifts import require_open_cash_shift
from ..websocket_manager import manager
from ..services.courier_realtime import queue_courier_refresh
from . import orders_core as _orders_core

# Compatibilidade Python explícita para os adapters e callbacks ainda em migração.
from .orders_core import (
    _agendar_notificacao_whatsapp_status,
    _criar_acesso_motoboy as _legacy_criar_acesso_motoboy,
    criar_venda_direta,
    gerar_novo_numero_pedido,
    lancar_itens,
    logger,
    router,
)


def _criar_acesso_motoboy(db: Session, motoboy: Motoboy, rest_id: int, *, reuse_active: bool = False) -> dict:
    """Mantém a emissão legada, mas nunca devolve segredo em query string."""
    acesso = _legacy_criar_acesso_motoboy(db, motoboy, rest_id, reuse_active=reuse_active)
    token = str(acesso["token"])
    acesso["link"] = f"/entregador#token={token}"
    acesso["link_publico"] = f"{settings.KOMA_PUBLIC_APP_URL}/entregador#token={token}"
    return acesso


# O endpoint do Core antigo declarava `token` como query param. Enquanto o Core
# é decomposto, substituímos somente a rota HTTP registrada por uma versão que
# aceita o segredo em header. Chamadas Python internas continuam reutilizando a
# validação canônica existente.
_orders_core._criar_acesso_motoboy = _criar_acesso_motoboy
router.routes[:] = [
    route
    for route in router.routes
    if not (
        getattr(route, "path", None) == "/comandas/motoboys/painel-entregador"
        and "GET" in (getattr(route, "methods", None) or set())
    )
]


@router.get("/motoboys/painel-entregador")
def painel_entregador_header(
    request: Request,
    token: str = Header(..., alias="X-Koma-Delivery-Token"),
    db: Session = Depends(get_db),
):
    return _orders_core.painel_entregador(token=token, request=request, db=db)


def _canonical_target_or_422(raw_status: str) -> str:
    target = (raw_status or "").strip().casefold()
    if target not in LEGACY_ORDER_STATUS_INPUTS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "Status inválido. Use um de: "
                + ", ".join(sorted(LEGACY_ORDER_STATUS_INPUTS))
            ),
        )
    return target


def _transition_via_application_or_http(
    db: Session,
    *,
    restaurant_id: int,
    comanda_id: str,
    target_status: str,
    operator_user_id: str | int | None,
    courier_id: str | int | None = None,
    reason: str | None = None,
    locked_comanda: Comanda | None = None,
):
    try:
        return OrderLifecycleCoordinator.transition_check_status(
            db,
            restaurant_id=restaurant_id,
            comanda_id=comanda_id,
            target_status=target_status,
            operator_user_id=operator_user_id,
            courier_id=courier_id,
            reason=reason,
            commit=False,
            locked_comanda=locked_comanda,
        )
    except InvalidOrderTransitionError as exc:
        db.rollback()
        current = to_legacy_order_status(normalize_to_order_status(exc.current_status))
        target = to_legacy_order_status(normalize_to_order_status(exc.target_status))
        allowed = sorted(
            {
                to_legacy_order_status(normalize_to_order_status(candidate))
                for candidate in exc.allowed_targets
            }
        )
        allowed_text = ", ".join(allowed) if allowed else "nenhum"
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Transição de status inválida: {current} → {target}. "
                f"Próximos status permitidos: {allowed_text}."
            ),
        ) from exc
    except OrderValidationError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


def _is_delivery(comanda: Comanda) -> bool:
    return (comanda.tipo or "").strip().casefold() in {"delivery", "entrega"}


def _has_digital_order_lifecycle(comanda: Comanda) -> bool:
    """Diz se a comanda usa o ciclo operacional digital legado.

    DELIVERY/PICKUP sempre usam esse ciclo. DINE_IN usa quando veio do
    Cardápio Online ou quando o Caixa o criou sem mesa com ciclo operacional
    explícito, preservando o salão tradicional.
    """
    fulfillment = normalize_to_fulfillment(comanda.tipo)
    if fulfillment in {FulfillmentType.DELIVERY, FulfillmentType.PICKUP}:
        return True
    if fulfillment != FulfillmentType.DINE_IN:
        return False

    origins = {
        str(lancamento.origem or "").strip().casefold()
        for lancamento in (comanda.lancamentos or [])
    }
    if "cardapio" in origins:
        return True

    # Consumo local criado pelo Caixa sem mesa recebe explicitamente um ciclo
    # operacional (producao -> pronto -> concluido). Se uma mesa for associada
    # depois, o status permanece e o pedido continua nessa mesma fila.
    return "caixa" in origins and bool(str(comanda.delivery_status or "").strip())


def _normalize_legacy_progress_target(comanda: Comanda, target: str) -> str:
    """Traduz a CTA antiga de produção para o próximo estado canônico.

    O Caixa legado ainda envia ``transito`` ao clicar na ação visual que significa
    "pedido pronto". A tradução acontece somente quando o pedido já está em
    produção; assim o Core continua proibindo saltos reais. Em pedidos já
    prontos, ``transito`` continua significando despacho de delivery.
    """
    current = normalize_to_order_status(comanda.delivery_status)
    if current == OrderStatus.PREPARING and target == "transito":
        return "pronto"
    return target


class OrderStatusReasonPayload(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


class DigitalOrderStatusResponse(ComandaResponse):
    # O pedido pode ter avançado mesmo se o Core não enfileirou a via.
    impressao_primeira_via_falhou: bool = False
    source: ExternalOrderSource | None = None
    delivered_by: str | None = None
    prepaid_platform_fee: float | None = None


def _try_first_accept_print(db: Session, intent: PrintIntent) -> bool:
    """Tenta a via canônica, sem misturar falha da impressão com o aceite."""
    for attempt in range(2):
        try:
            # Se falhar depois de uma via parcial, reverta todos os jobs desta
            # tentativa. A transição do pedido pertence à transação externa.
            with db.begin_nested():
                PrintingApplicationService.request_print(db, intent)
            return True
        except UniversalPrintingError as exc:
            if attempt == 0 and 500 <= exc.status_code < 600:
                continue
            logger.warning(
                "Falha no Core Universal de Impressão ao aceitar pedido %s: %s",
                intent.source_id,
                exc,
            )
            return False
    return False


@router.put("/{comanda_id}/delivery/status", response_model=DigitalOrderStatusResponse)
def atualizar_status_delivery(
    comanda_id: str,
    status_novo: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:operar_logistica")),
    payload: OrderStatusReasonPayload | None = None,
):
    """Adapta o status legado para os comandos canônicos do ciclo de vida."""
    target = _canonical_target_or_422(status_novo)
    rid = require_tenant_id()
    comanda = (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        )
        .with_for_update()
        .first()
    )
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if not _has_digital_order_lifecycle(comanda):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A comanda informada não possui ciclo operacional digital.",
        )

    target = _normalize_legacy_progress_target(comanda, target)
    current_status = normalize_to_order_status(comanda.delivery_status)
    target_status = normalize_to_order_status(target)
    ext_sources = load_external_order_sources(db, rid, [comanda.id])
    ext_info = ext_sources.get(comanda.id)
    if target_status in {OrderStatus.REJECTED, OrderStatus.CANCELLED} and ext_info and ext_info.get("channel") == "ifood":
        raise HTTPException(409, "Solicite o cancelamento com um motivo autorizado pelo iFood.")
    is_marketplace_delivery = bool(ext_info and ext_info.get("delivered_by") == "marketplace")

    # Trânsito de delivery deve sempre possuir entregador próprio, exceto quando
    # a entrega é operada pelo próprio marketplace parceiro.
    if target_status == OrderStatus.DISPATCHED and _is_delivery(comanda) and not comanda.motoboy_id and not is_marketplace_delivery:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Vincule um motoboy usando a ação de despacho antes de iniciar a entrega.",
        )

    if current_status == OrderStatus.PENDING and target_status in {OrderStatus.ACCEPTED, OrderStatus.PREPARING}:
        require_open_cash_shift(db, rid)

    status_anterior = to_legacy_order_status(current_status)
    transition = _transition_via_application_or_http(
        db,
        restaurant_id=rid,
        comanda_id=comanda.id,
        locked_comanda=comanda,
        target_status=target,
        operator_user_id=getattr(current_user, "id", None),
        courier_id=(
            comanda.motoboy_id
            if target_status == OrderStatus.DISPATCHED
            else None
        ),
        reason=(
            (payload.reason.strip() if payload else "Recusado/cancelado pela operação via ciclo de delivery")
            if target_status in {OrderStatus.REJECTED, OrderStatus.CANCELLED}
            else None
        ),
    )
    if not transition.changed:
        return transition.comanda

    estoque_alertas = (
        alertas_estoque_dos_itens(db, comanda.itens or [])
        if target_status in {OrderStatus.ACCEPTED, OrderStatus.PREPARING}
        else []
    )

    scheduled_ifood = bool(ext_info and ext_info.get("ifood_schedule"))
    print_now = target_status == OrderStatus.PREPARING if scheduled_ifood else transition.first_accept
    printing_failed = print_now and not _try_first_accept_print(
        db,
        PrintIntent(
            restaurant_id=rid,
            source_type=PrintSourceType.ORDER,
            source_id=comanda.id,
            action=PrintAction.PRINT,
            trigger=PrintTrigger.AUTOMATIC,
            requested_by=current_user.nome,
            idempotency_key=f"aceite:pedido:{comanda.id}:producao",
        ),
    )

    db.commit()
    db.refresh(comanda)
    target_legacy = to_legacy_order_status(transition.target_status)
    _agendar_notificacao_whatsapp_status(
        background_tasks,
        db,
        comanda,
        status_anterior,
        target_legacy,
    )
    background_tasks.add_task(
        manager.broadcast,
        {"event": "tables_updated"},
        rid,
    )
    response_payload = ComandaResponse.model_validate(comanda).model_dump()
    response_payload["estoque_alertas"] = estoque_alertas
    response_payload["impressao_primeira_via_falhou"] = printing_failed
    if ext_info:
        response_payload["source"] = {"channel": ext_info["channel"]}
        response_payload["delivered_by"] = ext_info.get("delivered_by")
        response_payload["prepaid_platform_fee"] = ext_info.get("prepaid_platform_fee")
    return response_payload


@router.put("/{comanda_id}/delivery/entregador", response_model=ComandaResponse)
def atribuir_entregador_delivery(
    comanda_id: str,
    payload: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:operar_logistica")),
):
    """Persiste a atribuição logística sem alterar a etapa do pedido.

    Atribuir um entregador não equivale a despachar. O vínculo pode ser definido
    durante preparo/pronto e é a mesma fonte de verdade lida pelo Kanban e pela
    tela de Entregas. Em trânsito, a troca fica bloqueada para não reatribuir uma
    corrida já iniciada silenciosamente.
    """
    rid = require_tenant_id()
    comanda = (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        )
        .with_for_update()
        .first()
    )
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if not _is_delivery(comanda):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente pedidos de delivery aceitam atribuição de entregador.",
        )

    current_status = normalize_to_order_status(comanda.delivery_status)
    if current_status in {OrderStatus.COMPLETED, OrderStatus.REJECTED, OrderStatus.CANCELLED}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Pedido encerrado não pode ter o entregador alterado.",
        )

    raw_motoboy_id = payload.get("motoboy_id")
    if raw_motoboy_id in {None, "", 0, "0"}:
        motoboy_id = None
    else:
        ext_info = load_external_order_sources(db, rid, [comanda.id]).get(comanda.id)
        if ext_info and ext_info.get("delivered_by") == "marketplace":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Entrega operada pelo parceiro externo não aceita atribuição de entregador local.",
            )
        try:
            motoboy_id = int(raw_motoboy_id)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="motoboy_id inválido") from exc
        if motoboy_id <= 0:
            raise HTTPException(status_code=400, detail="motoboy_id inválido")

    if current_status == OrderStatus.DISPATCHED and motoboy_id != comanda.motoboy_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Entrega em rota não pode trocar de entregador por esta ação.",
        )

    if motoboy_id is not None:
        motoboy = db.query(Motoboy).filter(
            Motoboy.restaurante_id == rid,
            Motoboy.id == motoboy_id,
            Motoboy.ativo.is_(True),
        ).first()
        if not motoboy:
            raise HTTPException(status_code=404, detail="Entregador ativo não encontrado")

    if comanda.motoboy_id == motoboy_id:
        return comanda

    comanda.motoboy_id = motoboy_id
    db.commit()
    db.refresh(comanda)
    background_tasks.add_task(
        manager.broadcast,
        {"event": "tables_updated"},
        rid,
    )
    return comanda


@router.post("/{comanda_id}/delivery/entregador/reassign", response_model=ComandaResponse)
def reatribuir_entregador_em_rota(
    comanda_id: str,
    payload: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:operar_logistica")),
):
    """Troca excepcional do entregador sem alterar o estado da corrida.

    A operação é permitida somente quando a entrega já está em trânsito, exige
    motivo explícito e grava evidência append-only. Não reaplica transição,
    impressão, estoque nem notificação customer-facing de despacho.
    """
    rid = require_tenant_id()
    comanda = (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        )
        .with_for_update()
        .first()
    )
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if not _is_delivery(comanda):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente pedidos de delivery aceitam troca de entregador.",
        )

    current_status = normalize_to_order_status(comanda.delivery_status)
    if current_status != OrderStatus.DISPATCHED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A troca excepcional de entregador só é permitida para entrega em rota.",
        )
    if not comanda.motoboy_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Entrega em rota sem entregador atual deve ser corrigida pelo fluxo de despacho.",
        )

    reason = str(payload.get("motivo") or payload.get("reason") or "").strip()
    if len(reason) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Informe um motivo com pelo menos 3 caracteres.",
        )
    if len(reason) > 500:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="O motivo deve ter no máximo 500 caracteres.",
        )

    raw_motoboy_id = payload.get("motoboy_id")
    try:
        new_motoboy_id = int(raw_motoboy_id)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="motoboy_id inválido") from exc
    if new_motoboy_id <= 0:
        raise HTTPException(status_code=400, detail="motoboy_id inválido")
    if new_motoboy_id == comanda.motoboy_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Selecione um entregador diferente do atual.",
        )

    previous_motoboy = db.query(Motoboy).filter(
        Motoboy.restaurante_id == rid,
        Motoboy.id == comanda.motoboy_id,
    ).first()
    new_motoboy = db.query(Motoboy).filter(
        Motoboy.restaurante_id == rid,
        Motoboy.id == new_motoboy_id,
        Motoboy.ativo.is_(True),
    ).first()
    if not new_motoboy:
        raise HTTPException(status_code=404, detail="Entregador ativo não encontrado")
    if new_motoboy.usuario_id:
        linked_user = db.query(Usuario).filter(
            Usuario.restaurante_id == rid,
            Usuario.id == new_motoboy.usuario_id,
        ).first()
        if linked_user and str(linked_user.status or "").lower().strip() == "inativo":
            raise HTTPException(status_code=404, detail="Entregador ativo não encontrado")

    audit = DeliveryCourierReassignmentAudit(
        restaurante_id=rid,
        comanda_id=comanda.id,
        previous_motoboy_id=comanda.motoboy_id,
        new_motoboy_id=new_motoboy.id,
        previous_motoboy_name=(
            previous_motoboy.nome if previous_motoboy else f"#{comanda.motoboy_id}"
        ),
        new_motoboy_name=new_motoboy.nome,
        actor_user_id=getattr(current_user, "id", None),
        actor_name=str(getattr(current_user, "nome", None) or "Operador"),
        reason=reason,
    )
    db.add(audit)
    previous_courier_id = comanda.motoboy_id
    comanda.motoboy_id = new_motoboy.id
    queue_courier_refresh(db, rid, previous_courier_id, new_motoboy.id)
    db.commit()
    db.refresh(comanda)

    background_tasks.add_task(
        manager.broadcast,
        {"event": "tables_updated"},
        rid,
    )
    return comanda


@router.post("/{comanda_id}/delivery/despachar", response_model=ComandaResponse)
def despachar_delivery(
    comanda_id: str,
    payload: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("pedidos:operar_logistica")),
):
    """Vincula motoboy e delega a transição pronto -> trânsito ao Core."""
    rid = require_tenant_id()
    motoboy_id = payload.get("motoboy_id")
    if not motoboy_id:
        raise HTTPException(status_code=400, detail="motoboy_id obrigatório")

    motoboy_row = (
        db.query(Motoboy, Usuario.status)
        .outerjoin(
            Usuario,
            (Motoboy.usuario_id == Usuario.id) & (Usuario.restaurante_id == rid),
        )
        .filter(
            Motoboy.restaurante_id == rid,
            Motoboy.id == motoboy_id,
            Motoboy.ativo.is_(True),
        )
        .first()
    )
    if not motoboy_row:
        raise HTTPException(status_code=404, detail="Motoboy ativo não encontrado")
    motoboy, linked_user_status = motoboy_row
    if motoboy.usuario_id and linked_user_status is not None and str(linked_user_status or "").lower().strip() == "inativo":
        raise HTTPException(status_code=404, detail="Motoboy ativo não encontrado")

    comanda = (
        db.query(Comanda)
        .filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        )
        .with_for_update()
        .first()
    )
    if not comanda:
        raise HTTPException(status_code=404, detail="Comanda não encontrada")
    if not _is_delivery(comanda):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Somente pedidos de delivery podem ser despachados para motoboy.",
        )

    current_status = normalize_to_order_status(comanda.delivery_status)
    if current_status == OrderStatus.DISPATCHED:
        if comanda.motoboy_id not in {None, motoboy_id}:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este pedido já está em trânsito com outro motoboy.",
            )
        if comanda.motoboy_id is None:
            # Reparação logística compatível para registros legados. Não altera
            # o estado do pedido; somente restaura o vínculo com o entregador.
            comanda.motoboy_id = motoboy_id
            queue_courier_refresh(db, rid, motoboy_id)
            db.commit()
            db.refresh(comanda)
        return comanda

    status_anterior = to_legacy_order_status(current_status)
    has_courier_app = has_plan_entitlement(db, rid, ENTITLEMENT_COURIER_APP)
    acesso_motoboy = _criar_acesso_motoboy(db, motoboy, rid, reuse_active=True) if has_courier_app else None

    _transition_via_application_or_http(
        db,
        restaurant_id=rid,
        comanda_id=comanda.id,
        target_status="transito",
        operator_user_id=getattr(current_user, "id", None),
        courier_id=motoboy_id,
        locked_comanda=comanda,
    )

    try:
        PrintingApplicationService.request_print(
            db,
            PrintIntent(
                restaurant_id=rid,
                source_type=PrintSourceType.ORDER,
                source_id=comanda.id,
                action=PrintAction.DISPATCH,
                trigger=PrintTrigger.AUTOMATIC,
                requested_by=current_user.nome,
                courier_name=motoboy.nome,
                idempotency_key=f"despacho:pedido:{comanda.id}",
            ),
        )
    except UniversalPrintingError as print_err:
        logger.warning(
            "Falha no Core Universal de Impressão ao despachar pedido %s: %s",
            comanda.id,
            print_err,
        )

    db.commit()
    db.refresh(comanda)

    _agendar_notificacao_whatsapp_status(
        background_tasks,
        db,
        comanda,
        status_anterior,
        "transito",
    )
    background_tasks.add_task(
        manager.broadcast,
        {"event": "tables_updated"},
        rid,
    )
    return comanda


class DeliveryReceiptConfirmation(BaseModel):
    code: str | None = Field(default=None, max_length=4)


@router.post("/motoboys/pedidos/{comanda_id}/confirmar-entrega")
def confirmar_entrega_motoboy(
    comanda_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    receipt: DeliveryReceiptConfirmation | None = Body(default=None),
    token: str = Header(..., alias="X-Koma-Delivery-Token"),
    db: Session = Depends(get_db),
):
    """Confirma a entrega usando token somente em header dedicado."""
    motoboy_rate_limiter.check(request)
    token_data = verify_motoboy_token(token, db)
    motoboy_id = token_data["motoboy_id"]
    rest_id = token_data["restaurante_id"]
    with tenant_session_scope(db, rest_id):
        require_plan_entitlement(
            db,
            rest_id,
            ENTITLEMENT_COURIER_APP,
            detail="App do Entregador disponível apenas no plano Premium ou com add-on ativo.",
        )
        comanda = (
            db.query(Comanda)
            .filter(
                Comanda.id == comanda_id,
                Comanda.restaurante_id == rest_id,
            )
            .with_for_update()
            .first()
        )
        if not comanda:
            raise HTTPException(status_code=404, detail="Pedido não encontrado")
        if not _is_delivery(comanda):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="O pedido informado não é uma entrega por motoboy.",
            )
        if comanda.motoboy_id != motoboy_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este pedido não está atribuído a este motoboy.",
            )

        current_status = normalize_to_order_status(comanda.delivery_status)
        if current_status == OrderStatus.COMPLETED:
            return {"status": "sucesso", "mensagem": "Entrega já estava confirmada."}

        if current_status != OrderStatus.DISPATCHED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A entrega ainda não saiu pelo Caixa.",
            )

        from ..services.courier_order_projection import load_courier_references, courier_confirmation
        references = load_courier_references(db, rest_id, [comanda.id]).get(comanda.id, [])
        confirmation = courier_confirmation(comanda, references)
        if not confirmation['enabled']:
            raise HTTPException(status_code=409, detail=confirmation['reason'])

        from ..services.delivery_receipts import verify_delivery_receipt
        verify_delivery_receipt(db, comanda, receipt.code if receipt else None)

        status_anterior = to_legacy_order_status(current_status)
        _transition_via_application_or_http(
            db,
            restaurant_id=rest_id,
            comanda_id=comanda.id,
            target_status="finalizado",
            operator_user_id=None,
            courier_id=motoboy_id,
        )
        db.commit()
        db.refresh(comanda)

        _agendar_notificacao_whatsapp_status(
            background_tasks,
            db,
            comanda,
            status_anterior,
            "entregue",
        )
        background_tasks.add_task(
            manager.broadcast,
            {"event": "tables_updated"},
            rest_id,
        )
        return {"status": "sucesso", "mensagem": "Entrega confirmada com sucesso!"}
