"""Controle operacional do canal público de pedidos.

A API é interna/autenticada. O Cardápio público apenas consome a política resultante
via ``online_order_policy``; não existe endpoint público para pausar/reabrir loja.
"""

from __future__ import annotations

import datetime
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..application.orders.lifecycle import OrderLifecycleCoordinator
from ..database import get_db, require_tenant_id
from ..domain.orders.errors import InvalidOrderTransitionError, OrderValidationError
from ..domain.orders.types import OrderStatus, normalize_to_order_status
from ..models import Comanda, ConfiguracaoRestaurante, Restaurante, Usuario
from ..online_order_control_models import OnlineOrderCustomerBlock, OnlineOrderOperationalAudit
from ..security import require_roles
from ..services.online_order_control import (
    OnlineOrderStateConflictError,
    block_from_order,
    operational_status,
    pause_online_orders,
    release_block,
    resume_online_orders,
    auto_accept_pending_online_orders,
    update_auto_accept,
    update_capacity,
)
from ..services.operational_modes import online_order_types, explicit_order_types
from ..services.order_rejection_notice import append_rejection_reason_notice
from ..websocket_manager import manager

router = APIRouter(prefix="/api/online-orders", tags=["Online Order Operational Control"])


class PauseOrdersPayload(BaseModel):
    reason: str = Field(min_length=3, max_length=160)
    duration_minutes: Literal[15, 30, 60] | None = None
    expected_paused: bool | None = None
    expected_updated_at: str | None = Field(default=None, max_length=64)


class ResumeOrdersPayload(BaseModel):
    reason: str = Field(default="Reabertura manual", min_length=3, max_length=160)
    expected_paused: bool | None = None
    expected_updated_at: str | None = Field(default=None, max_length=64)


class CapacityPayload(BaseModel):
    max_active_orders: int | None = Field(default=None, ge=1, le=500)
    auto_pause: bool = False


class AutoAcceptPayload(BaseModel):
    enabled: bool


class OrderTypesPayload(BaseModel):
    tipos_pedido_ativos: list[Literal["consumo_local", "retirada", "delivery"]] = Field(min_length=1)
    expected_types: list[Literal["consumo_local", "retirada", "delivery"]]


class BlockCustomerPayload(BaseModel):
    reason: str = Field(min_length=3, max_length=240)
    duration_hours: Literal[24, 168, 720] | None = None


class RejectOrderPayload(BaseModel):
    reason: str = Field(min_length=3, max_length=300)
    block_customer: bool = False
    block_duration_hours: Literal[24, 168, 720] | None = None


class ReleaseBlockPayload(BaseModel):
    reason: str = Field(default="Bloqueio removido pela operação", min_length=3, max_length=240)


def _authorized_operator(
    current_user: Usuario = Depends(require_roles("admin", "gerente", "caixa")),
) -> Usuario:
    return current_user


def _notify_public_menu(background_tasks: BackgroundTasks, restaurante_id: int) -> None:
    background_tasks.add_task(
        manager.broadcast,
        {"event": "config_updated", "source": "online_order_control"},
        restaurante_id,
    )


def _notify_orders(background_tasks: BackgroundTasks, restaurante_id: int) -> None:
    background_tasks.add_task(
        manager.broadcast,
        {"event": "tables_updated", "source": "online_order_control"},
        restaurante_id,
    )


@router.get("/control")
def get_online_order_control(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    del current_user
    rid = require_tenant_id()
    result = operational_status(db, rid)
    if db.new or db.dirty or db.deleted:
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            result = operational_status(db, rid)
            if db.new or db.dirty or db.deleted:
                db.commit()
    # The audit transition, not control.updated_at (also changed by configuration),
    # identifies the start and actor. Legacy pauses may lack an audit record.
    result.update(pause_started_at=None, pause_actor=None)
    if result.get("paused"):
        event = db.query(OnlineOrderOperationalAudit).filter(
            OnlineOrderOperationalAudit.restaurante_id == rid,
            OnlineOrderOperationalAudit.action.in_(
                ("online_orders_paused", "online_orders_auto_paused", "online_orders_resumed")
            ),
        ).order_by(OnlineOrderOperationalAudit.created_at.desc(), OnlineOrderOperationalAudit.id.desc()).first()
        if event and event.action != "online_orders_resumed" and event.reason == result.get("pause_reason"):
            stamp = event.created_at
            if stamp and stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=datetime.timezone.utc)
            result["pause_started_at"] = stamp.isoformat() if stamp else None
            if event.action == "online_orders_auto_paused":
                result["pause_actor"] = "Automático"
            elif event.actor_user_id:
                actor = db.query(Usuario.nome).filter(
                    Usuario.restaurante_id == rid, Usuario.id == event.actor_user_id,
                ).first()
                result["pause_actor"] = actor[0] if actor else None
    return result


@router.post("/pause")
def pause_orders(
    payload: PauseOrdersPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    rid = require_tenant_id()
    try:
        pause_online_orders(
            db,
            restaurante_id=rid,
            actor_user_id=str(current_user.id),
            reason=payload.reason,
            duration_minutes=payload.duration_minutes,
            expected_paused=payload.expected_paused,
            expected_updated_at=payload.expected_updated_at,
        )
    except OnlineOrderStateConflictError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    db.commit()
    result = operational_status(db, rid)
    _notify_public_menu(background_tasks, rid)
    return result


@router.post("/resume")
def resume_orders(
    payload: ResumeOrdersPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    rid = require_tenant_id()
    try:
        resume_online_orders(
            db,
            restaurante_id=rid,
            actor_user_id=str(current_user.id),
            reason=payload.reason,
            expected_paused=payload.expected_paused,
            expected_updated_at=payload.expected_updated_at,
        )
    except OnlineOrderStateConflictError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    db.commit()
    result = operational_status(db, rid)
    _notify_public_menu(background_tasks, rid)
    return result


@router.put("/auto-accept")
def configure_auto_accept(
    payload: AutoAcceptPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    rid = require_tenant_id()
    update_auto_accept(
        db,
        restaurante_id=rid,
        actor_user_id=str(current_user.id),
        enabled=payload.enabled,
    )
    if payload.enabled:
        auto_accept_pending_online_orders(
            db,
            restaurante_id=rid,
            operator_user_id=str(current_user.id),
        )
    db.commit()
    result = operational_status(db, rid)
    _notify_orders(background_tasks, rid)
    return result


@router.put("/order-types")
def configure_order_types(
    payload: OrderTypesPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    """Altera apenas as modalidades aceitas pelo cardápio online, sem bloquear o PDV."""
    rid = require_tenant_id()
    normalized: list[str] = []
    for item in payload.tipos_pedido_ativos:
        if item not in normalized:
            normalized.append(item)

    # Serializa operadores, inclusive quando a configuração ainda não existe.
    db.query(Restaurante.id).filter(Restaurante.id == rid).with_for_update().one()
    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == rid)
        # The model eagerly LEFT JOINs Restaurante; lock only the configuration row.
        .with_for_update(of=ConfiguracaoRestaurante)
        .first()
    )
    before = online_order_types(config)
    if set(payload.expected_types) != set(before):
        raise HTTPException(409, "Os canais mudaram. Atualize e tente novamente.")
    global_types = explicit_order_types(config)
    if global_types is not None and not set(normalized).issubset(global_types):
        raise HTTPException(409, "Uma modalidade está desativada na configuração do restaurante.")
    if config is None:
        config = ConfiguracaoRestaurante(restaurante_id=rid)
        db.add(config)
    config.tipos_pedido_online_ativos = normalized

    db.add(
        OnlineOrderOperationalAudit(
            restaurante_id=rid,
            action="order_types_updated",
            actor_user_id=str(current_user.id),
            reason="Modalidades do cardápio online",
            before_data={"tipos_pedido_online_ativos": before},
            after_data={"tipos_pedido_online_ativos": normalized},
        )
    )
    db.flush()
    result = operational_status(db, rid)
    db.commit()
    _notify_public_menu(background_tasks, rid)
    return result


@router.put("/capacity")
def configure_capacity(
    payload: CapacityPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    rid = require_tenant_id()
    update_capacity(
        db,
        restaurante_id=rid,
        actor_user_id=str(current_user.id),
        max_active_orders=payload.max_active_orders,
        auto_pause=payload.auto_pause,
    )
    db.commit()
    result = operational_status(db, rid)
    _notify_public_menu(background_tasks, rid)
    return result


@router.post("/orders/{comanda_id}/reject")
def reject_online_order(
    comanda_id: str,
    payload: RejectOrderPayload,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    """Recusa via lifecycle canônico e persiste o motivo real da operação.

    O bloqueio opcional usa a mesma identidade tenant-local do pedido. Não há
    writer paralelo de ``delivery_status`` e não há dependência de WhatsApp.
    """
    rid = require_tenant_id()
    try:
        # Lock the aggregate before checking the initial-acceptance precondition.
        # The lifecycle coordinator takes the same row lock in this transaction;
        # a concurrent accept/reject must observe the winner's committed status.
        current_order = (
            db.query(Comanda)
            .filter(Comanda.restaurante_id == rid, Comanda.id == comanda_id)
            .with_for_update()
            .first()
        )
        if current_order is None:
            raise HTTPException(status_code=404, detail="Pedido não encontrado.")
        from ..services.ifood_cancellation import order_reference
        if order_reference(db, rid, comanda_id):
            raise HTTPException(409, "Solicite o cancelamento com um motivo autorizado pelo iFood.")
        current_status = normalize_to_order_status(current_order.delivery_status)
        if current_status != OrderStatus.PENDING:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"message": "O pedido já mudou de status.", "current_status": current_status.value},
            )
        transition = OrderLifecycleCoordinator.transition_check_status(
            db,
            restaurant_id=rid,
            comanda_id=comanda_id,
            target_status="recusado",
            operator_user_id=str(current_user.id),
            reason=payload.reason.strip(),
            commit=False,
        )
        block = None
        if payload.block_customer:
            block = block_from_order(
                db,
                restaurante_id=rid,
                comanda=transition.comanda,
                actor_user_id=str(current_user.id),
                reason=payload.reason.strip(),
                duration_hours=payload.block_duration_hours,
            )
        append_rejection_reason_notice(
            db,
            restaurante_id=rid,
            pedido_id=transition.comanda.id,
            reason=payload.reason.strip(),
        )
        db.commit()
    except InvalidOrderTransitionError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except (OrderValidationError, ValueError) as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    _notify_orders(background_tasks, rid)
    return {
        "status": "rejected",
        "comanda_id": transition.comanda.id,
        "reason": payload.reason.strip(),
        "customer_block_id": block.id if block is not None else None,
    }


@router.get("/blocks")
def list_customer_blocks(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    """Lista bloqueios ativos e histórico sem expor telefone/fingerprint."""
    del current_user
    rid = require_tenant_id()
    now = datetime.datetime.now(datetime.timezone.utc)
    blocks = (
        db.query(OnlineOrderCustomerBlock)
        .filter(OnlineOrderCustomerBlock.restaurante_id == rid)
        .order_by(OnlineOrderCustomerBlock.created_at.desc())
        .limit(200)
        .all()
    )

    def serialize(block: OnlineOrderCustomerBlock):
        expires_at = block.expires_at
        if expires_at is not None and expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=datetime.timezone.utc)
        expired = bool(expires_at and expires_at <= now)
        effective_active = bool(block.active) and not expired
        block_status = "active" if effective_active else ("expired" if block.active else "released")
        return {
            "id": block.id,
            "cliente_id": block.cliente_id,
            "reason": block.reason,
            "expires_at": block.expires_at.isoformat() if block.expires_at else None,
            "created_at": block.created_at.isoformat() if block.created_at else None,
            "active": effective_active,
            "status": block_status,
        }

    return [serialize(block) for block in blocks]


@router.post("/blocks/by-order/{comanda_id}", status_code=status.HTTP_201_CREATED)
def block_customer_from_order(
    comanda_id: str,
    payload: BlockCustomerPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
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
    if comanda is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pedido não encontrado.")

    try:
        block = block_from_order(
            db,
            restaurante_id=rid,
            comanda=comanda,
            actor_user_id=str(current_user.id),
            reason=payload.reason,
            duration_hours=payload.duration_hours,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    db.commit()
    return {
        "id": block.id,
        "cliente_id": block.cliente_id,
        "reason": block.reason,
        "expires_at": block.expires_at.isoformat() if block.expires_at else None,
    }


@router.post("/blocks/{block_id}/release")
def unblock_customer(
    block_id: str,
    payload: ReleaseBlockPayload,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(_authorized_operator),
):
    rid = require_tenant_id()
    block = (
        db.query(OnlineOrderCustomerBlock)
        .filter(
            OnlineOrderCustomerBlock.restaurante_id == rid,
            OnlineOrderCustomerBlock.id == block_id,
            OnlineOrderCustomerBlock.active.is_(True),
        )
        .with_for_update()
        .first()
    )
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bloqueio não encontrado.")

    release_block(
        db,
        restaurante_id=rid,
        block=block,
        actor_user_id=str(current_user.id),
        reason=payload.reason,
    )
    db.commit()
    return {"status": "released", "id": block.id}
