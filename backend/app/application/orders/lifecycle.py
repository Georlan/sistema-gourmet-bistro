"""Coordenação canônica do ciclo de vida de pedidos na borda legada.

Este módulo não define uma segunda máquina de estados. Ele traduz o contrato
HTTP legado de ``delivery_status`` para os comandos já pertencentes ao
``OrderApplicationService`` e deixa a validação de transição com
``OrderStateMachine``.

A intenção é manter rotas, KDS e telas de entrega como consumidores do Core, e
não como writers independentes de ``Comanda.delivery_status``/``Lancamento.status``.
"""

from __future__ import annotations

import datetime
import logging
from dataclasses import dataclass

from sqlalchemy.orm import Session

from ...domain.orders.errors import OrderValidationError
from ...domain.orders.state_machine import OrderStateMachine
from ...domain.orders.types import (
    FulfillmentType,
    OrderStatus,
    normalize_to_fulfillment,
    normalize_to_order_status,
    to_legacy_order_status,
)
from ...models import Comanda
from .commands import (
    AcceptOrderCommand,
    CancelOrderCommand,
    CompleteOrderCommand,
    DispatchOrderCommand,
    MarkOrderReadyCommand,
    RejectOrderCommand,
)
from .service import OrderApplicationService

logger = logging.getLogger("koma.orders.lifecycle")

LEGACY_ORDER_STATUS_INPUTS = frozenset(
    to_legacy_order_status(status) for status in OrderStatus
)

_TERMINAL_ORDER_STATUSES = {
    OrderStatus.COMPLETED,
    OrderStatus.REJECTED,
    OrderStatus.CANCELLED,
}


@dataclass(frozen=True)
class OrderLifecycleResult:
    """Resultado agregado de uma transição no nível da Comanda."""

    comanda: Comanda
    current_status: OrderStatus
    target_status: OrderStatus
    changed: bool
    first_accept: bool


class OrderLifecycleCoordinator:
    """Adapta transições da Comanda para comandos canônicos por pedido/lote."""

    @classmethod
    def transition_check_status(
        cls,
        db: Session,
        *,
        restaurant_id: int,
        comanda_id: str,
        target_status: str | OrderStatus,
        operator_user_id: str | int | None = None,
        courier_id: str | int | None = None,
        reason: str | None = None,
        commit: bool = True,
        locked_comanda: Comanda | None = None,
    ) -> OrderLifecycleResult:
        if (
            locked_comanda is not None
            and locked_comanda.restaurante_id == restaurant_id
            and str(locked_comanda.id) == str(comanda_id)
        ):
            comanda = locked_comanda
        else:
            comanda = (
                db.query(Comanda)
                .filter(
                    Comanda.restaurante_id == restaurant_id,
                    Comanda.id == str(comanda_id),
                )
                .with_for_update()
                .first()
            )
        if comanda is None:
            raise OrderValidationError(f"Pedido/Comanda {comanda_id} não encontrado.")

        current = normalize_to_order_status(comanda.delivery_status)
        target = normalize_to_order_status(target_status)
        fulfillment = normalize_to_fulfillment(comanda.tipo)
        transition = OrderStateMachine.validate_transition(
            current_status=current,
            target_status=target,
            fulfillment=fulfillment,
        )

        if (
            target == OrderStatus.DISPATCHED
            and fulfillment == FulfillmentType.DELIVERY
            and courier_id is None
        ):
            from ...services.courier_order_projection import load_external_order_sources
            ext_info = load_external_order_sources(db, restaurant_id, [comanda.id]).get(comanda.id)
            if not (ext_info and ext_info.get("delivered_by") == "marketplace"):
                raise OrderValidationError(
                    "Pedido de delivery precisa de motoboy antes da transição para trânsito."
                )

        active_orders = cls._active_orders(comanda)
        if not active_orders:
            if comanda.lancamentos:
                if not transition.changed:
                    return OrderLifecycleResult(
                        comanda=comanda,
                        current_status=current,
                        target_status=target,
                        changed=False,
                        first_accept=False,
                    )
                raise OrderValidationError(
                    "A Comanda possui apenas pedidos terminais e não pode avançar de status."
                )
            # Compatibilidade com comandas legadas sem Lancamento persistido.
            active_orders = [(comanda.id, current)]

        # Uma Comanda pode conter mais de um Lancamento e o KDS pode deixá-los em
        # estágios diferentes. Validar cada lançamento evita dois problemas do
        # antigo writer agregado: saltos silenciosos e eventos duplicados para um
        # lançamento que já atingiu o estado solicitado.
        pending_transitions = cls._pending_order_transitions(
            active_orders,
            target_status=target,
            fulfillment=fulfillment,
            aggregate_status=current,
        )
        if not pending_transitions and not transition.changed:
            return OrderLifecycleResult(
                comanda=comanda,
                current_status=current,
                target_status=target,
                changed=False,
                first_accept=False,
            )

        for order_id, order_current in pending_transitions:
            cls._apply_single_transition(
                db,
                restaurant_id=restaurant_id,
                order_id=order_id,
                current_status=order_current,
                target_status=target,
                operator_user_id=operator_user_id,
                courier_id=courier_id,
                reason=reason,
            )

        # A Comanda é a projeção agregada do contrato legado. Os serviços por
        # Lancamento atualizam esse estado quando possuem itens suficientes para
        # inferi-lo; o coordenador confirma o alvo após todos os comandos, cobrindo
        # também comandas antigas sem itens ou com lotes em estágios diferentes.
        comanda.delivery_status = to_legacy_order_status(target)
        if comanda.motoboy_id and str(comanda.tipo or '').casefold() in {'delivery', 'entrega'}:
            from ...services.courier_realtime import queue_courier_refresh
            queue_courier_refresh(db, restaurant_id, comanda.motoboy_id)
        from ...services.order_financials import open_balance
        awaiting_cashier_receipt = (
            courier_id is not None and target == OrderStatus.COMPLETED
            and comanda.online_payment_status != 'approved'
            and open_balance(comanda) > 0
        )
        if target in _TERMINAL_ORDER_STATUSES and not awaiting_cashier_receipt:
            comanda.fechada = True
            if comanda.fechado_em is None:
                comanda.fechado_em = datetime.datetime.now(datetime.timezone.utc)

        from ...services.order_chat_service import post_system_order_event
        post_system_order_event(
            db,
            restaurante_id=restaurant_id,
            pedido_id=comanda.id,
            new_status=comanda.delivery_status,
        )

        try:
            from ...services.web_push import enqueue_order_push_event
            enqueue_order_push_event(
                db,
                restaurante_id=restaurant_id,
                pedido_id=comanda.id,
                kind="status",
                order_status=comanda.delivery_status,
            )
        except Exception:
            # Push é uma projeção assíncrona e nunca pode invalidar a transição
            # canônica do pedido. A outbox mantém retries quando a intenção entra.
            logger.debug("Push event not enqueued for comanda %s", comanda.id, exc_info=True)

        if commit:
            db.commit()
            db.refresh(comanda)

        has_first_accept = transition.first_accept or any(
            order_current == OrderStatus.PENDING
            and target in {OrderStatus.ACCEPTED, OrderStatus.PREPARING, OrderStatus.READY, OrderStatus.DISPATCHED}
            for _, order_current in pending_transitions
        )

        return OrderLifecycleResult(
            comanda=comanda,
            current_status=current,
            target_status=target,
            changed=True,
            first_accept=has_first_accept,
        )


    @staticmethod
    def _active_orders(comanda: Comanda) -> list[tuple[str, OrderStatus]]:
        """Retorna lançamentos não terminais preservando o status individual."""

        launches = sorted(
            list(comanda.lancamentos or []),
            key=lambda launch: (str(launch.timestamp or ""), str(launch.id)),
        )
        active: list[tuple[str, OrderStatus]] = []
        for launch in launches:
            launch_status = normalize_to_order_status(launch.status)
            if launch_status in _TERMINAL_ORDER_STATUSES:
                continue
            active.append((str(launch.id), launch_status))
        return active

    @staticmethod
    def _pending_order_transitions(
        active_orders: list[tuple[str, OrderStatus]],
        *,
        target_status: OrderStatus,
        fulfillment: FulfillmentType,
        aggregate_status: OrderStatus | None = None,
    ) -> list[tuple[str, OrderStatus]]:
        """Valida cada lançamento e elimina apenas transições já aplicadas.

        Os serviços de aplicação emitem eventos de domínio quando chamados; por
        isso não devemos chamá-los novamente para um lançamento que já está no
        alvo. Lançamentos atrasados em relação a um agregado já em produção são
        reconciliados respeitando a sequência canônica da máquina de estados (ex:
        pendente -> producao -> pronto), garantindo consumo de estoque e eventos.
        """

        pending: list[tuple[str, OrderStatus]] = []
        for order_id, current_status in active_orders:
            effective_current = current_status
            if (
                aggregate_status == OrderStatus.DISPATCHED
                and current_status not in _TERMINAL_ORDER_STATUSES
            ):
                # Lancamento não possui o estado persistido ``transito``. Em
                # delivery, esse estágio pertence à Comanda agregada; registros
                # modernos mantêm o lote em ``pronto`` e legados podem mantê-lo
                # até em ``pendente``. A confirmação do agregado é a evidência
                # autoritativa de que houve despacho.
                effective_current = OrderStatus.DISPATCHED

            if effective_current == target_status:
                continue

            # Reconciliação canônica de lançamentos atrasados em comandas já aceitas
            if (
                effective_current == OrderStatus.PENDING
                and aggregate_status == OrderStatus.PREPARING
                and target_status == OrderStatus.READY
            ):
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.PENDING,
                    target_status=OrderStatus.PREPARING,
                    fulfillment=fulfillment,
                )
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.PREPARING,
                    target_status=OrderStatus.READY,
                    fulfillment=fulfillment,
                )
                pending.append((order_id, effective_current))
                continue

            if (
                effective_current == OrderStatus.PENDING
                and aggregate_status in {OrderStatus.PREPARING, OrderStatus.READY}
                and target_status == OrderStatus.DISPATCHED
            ):
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.PENDING,
                    target_status=OrderStatus.PREPARING,
                    fulfillment=fulfillment,
                )
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.PREPARING,
                    target_status=OrderStatus.READY,
                    fulfillment=fulfillment,
                )
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.READY,
                    target_status=OrderStatus.DISPATCHED,
                    fulfillment=fulfillment,
                )
                pending.append((order_id, effective_current))
                continue

            if (
                effective_current == OrderStatus.PREPARING
                and aggregate_status == OrderStatus.READY
                and target_status == OrderStatus.DISPATCHED
            ):
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.PREPARING,
                    target_status=OrderStatus.READY,
                    fulfillment=fulfillment,
                )
                OrderStateMachine.validate_transition(
                    current_status=OrderStatus.READY,
                    target_status=OrderStatus.DISPATCHED,
                    fulfillment=fulfillment,
                )
                pending.append((order_id, effective_current))
                continue

            transition = OrderStateMachine.validate_transition(
                current_status=effective_current,
                target_status=target_status,
                fulfillment=fulfillment,
            )
            if transition.changed:
                pending.append((order_id, effective_current))

        return pending

    @staticmethod
    def _apply_single_transition(
        db: Session,
        *,
        restaurant_id: int,
        order_id: str,
        current_status: OrderStatus,
        target_status: OrderStatus,
        operator_user_id: str | int | None,
        courier_id: str | int | None,
        reason: str | None,
    ) -> None:
        common = {
            "restaurant_id": restaurant_id,
            "order_id": order_id,
            "operator_user_id": operator_user_id,
        }

        if target_status in {OrderStatus.ACCEPTED, OrderStatus.PREPARING}:
            OrderApplicationService.accept_order(
                db,
                AcceptOrderCommand(**common, start_preparation=target_status == OrderStatus.PREPARING),
                commit=False,
            )
            return

        if target_status == OrderStatus.READY:
            if current_status == OrderStatus.PENDING:
                OrderApplicationService.accept_order(
                    db,
                    AcceptOrderCommand(**common),
                    commit=False,
                )
            OrderApplicationService.mark_order_ready(
                db,
                MarkOrderReadyCommand(**common),
                commit=False,
            )
            return

        if target_status == OrderStatus.DISPATCHED:
            if current_status == OrderStatus.PENDING:
                OrderApplicationService.accept_order(
                    db,
                    AcceptOrderCommand(**common),
                    commit=False,
                )
                OrderApplicationService.mark_order_ready(
                    db,
                    MarkOrderReadyCommand(**common),
                    commit=False,
                )
            elif current_status == OrderStatus.PREPARING:
                OrderApplicationService.mark_order_ready(
                    db,
                    MarkOrderReadyCommand(**common),
                    commit=False,
                )
            OrderApplicationService.dispatch_order(
                db,
                DispatchOrderCommand(
                    **common,
                    courier_id=courier_id,
                ),
                commit=False,
            )
            return

        if target_status == OrderStatus.COMPLETED:
            OrderApplicationService.complete_order(
                db,
                CompleteOrderCommand(**common),
                commit=False,
            )
            return

        if target_status in {OrderStatus.REJECTED, OrderStatus.CANCELLED}:
            if current_status == OrderStatus.PENDING:
                OrderApplicationService.reject_order(
                    db,
                    RejectOrderCommand(
                        **common,
                        reason=reason or "Recusado pelo restaurante",
                    ),
                    commit=False,
                )
            else:
                OrderApplicationService.cancel_order(
                    db,
                    CancelOrderCommand(
                        **common,
                        reason=reason or "Cancelado pela operação",
                        refund_stock=True,
                    ),
                    commit=False,
                )
            return

        raise OrderValidationError(
            f"A transição para {target_status.value} não possui comando de aplicação."
        )
