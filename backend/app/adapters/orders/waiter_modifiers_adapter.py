"""Borda de lançamento operacional com complementos.

Mantém a mesma autoridade do WaiterAdapter, mas aceita modifier_ids no item e os
encaminha ao Core Universal de Pedidos. O endpoint dedicado permite rollout do
frontend sem alterar o contrato legado de LancamentoCreate.
"""
from __future__ import annotations

import datetime
import logging
import uuid
from decimal import Decimal

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from ...application.orders.commands import CreateOrderCommand, CustomerInput, DeliveryInput, OrderItemInput
from ...application.orders.service import OrderApplicationService
from ...application.printing import (
    PrintAction,
    PrintIntent,
    PrintSourceType,
    PrintTrigger,
    PrintingApplicationService,
    UniversalPrintingError,
)
from ...database import require_tenant_id
from ...domain.orders.errors import (
    EmptyOrderItemsError,
    InvalidItemQuantityError,
    ModifierGroupMismatchError,
    ModifierInactiveError,
    ModifierNotFoundError,
    ModifierSelectionLimitError,
    OrderValidationError,
    ProductInactiveError,
    ProductNotFoundError,
    ProductTenantMismatchError,
)
from ...domain.orders.types import FulfillmentType, OrderChannel, normalize_to_fulfillment
from ...models import Comanda, Item, ItemModificador, Lancamento, Usuario
from ...schemas import LancamentoResponse
from ...services.order_numbers import gerar_novo_numero_pedido_atomico
from ...services.shifts import require_open_cash_shift
from ...services.operational_modes import presential_enabled_for_tenant
from ...waiter_permissions import (
    require_salon_order_operator,
    require_waiter_permission,
    waiter_permission_enabled,
)
from ...websocket_manager import manager

logger = logging.getLogger("koma.adapters.waiter.modifiers")


class WaiterModifiersAdapter:
    @classmethod
    def handle_launch_items(
        cls,
        *,
        comanda_id: str,
        lancamento_in,
        background_tasks: BackgroundTasks,
        db: Session,
        current_user: Usuario,
    ):
        rid = require_tenant_id()
        require_salon_order_operator(current_user, "lançar itens em comandas")
        normalized_idempotency_key = (
            lancamento_in.idempotency_key.strip()
            if lancamento_in.idempotency_key
            else None
        )

        comanda = db.query(Comanda).filter(
            Comanda.restaurante_id == rid,
            Comanda.id == comanda_id,
        ).first()
        if not comanda:
            raise HTTPException(status_code=404, detail="Comanda não encontrada")

        def _signature(item):
            return (
                item.produto_id,
                (item.observacao or "").strip(),
                tuple(sorted(str(mid) for mid in (getattr(item, "modificador_ids", None) or ()))),
            )

        def _ensure_replay_matches(existing_launch: Lancamento) -> Lancamento:
            active_items = [item for item in existing_launch.itens if item.status != "cancelado"]
            modifiers_by_item: dict[str, list[str]] = {}
            if active_items:
                for item_id, option_id in db.query(
                    ItemModificador.item_id, ItemModificador.opcao_modificador_id,
                ).filter(
                    ItemModificador.restaurante_id == rid,
                    ItemModificador.item_id.in_([item.id for item in active_items]),
                ).all():
                    modifiers_by_item.setdefault(item_id, []).append(str(option_id))
            existing_items = sorted(
                (item.produto_id, (item.observacao or "").strip(),
                 tuple(sorted(modifiers_by_item.get(item.id, []))))
                for item in active_items
            )
            requested_items = sorted(_signature(item) for item in lancamento_in.itens)
            expected_garcom_id = lancamento_in.garcom_id or current_user.id
            same_command_scope = existing_launch.comanda_id == comanda_id
            if (
                not same_command_scope
                and comanda.fechada
                and comanda.mesa_id is not None
                and comanda.tipo == "Consumo no Local"
            ):
                replay_comanda = (
                    db.query(Comanda.mesa_id, Comanda.tipo)
                    .filter(
                        Comanda.restaurante_id == rid,
                        Comanda.id == existing_launch.comanda_id,
                    )
                    .first()
                )
                same_command_scope = bool(
                    replay_comanda is not None
                    and replay_comanda.mesa_id == comanda.mesa_id
                    and replay_comanda.tipo == "Consumo no Local"
                )
            if (
                not same_command_scope
                or existing_launch.garcom_id != expected_garcom_id
                or existing_items != requested_items
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A chave idempotente já foi usada em outro lançamento.",
                )
            return existing_launch

        if normalized_idempotency_key:
            existing_launch = db.query(Lancamento).options(
                joinedload(Lancamento.itens)
            ).filter(
                Lancamento.restaurante_id == rid,
                Lancamento.idempotency_key == normalized_idempotency_key,
            ).first()
            if existing_launch is not None:
                return _ensure_replay_matches(existing_launch)

        if normalize_to_fulfillment(comanda.tipo) == FulfillmentType.DINE_IN and not presential_enabled_for_tenant(db, rid):
            raise HTTPException(409, "Atendimento presencial está desativado. Conclua as comandas existentes.")

        if comanda.fechada:
            if comanda.mesa_id and comanda.tipo == "Consumo no Local":
                nova_comanda = Comanda(
                    id=f"c-{uuid.uuid4().hex[:8]}",
                    restaurante_id=rid,
                    mesa_id=comanda.mesa_id,
                    garcom_id=lancamento_in.garcom_id or current_user.id,
                    tipo="Consumo no Local",
                    numero_pedido=gerar_novo_numero_pedido_atomico(db, restaurante_id=rid),
                    fechada=False,
                    criado_em=datetime.datetime.now(datetime.timezone.utc),
                )
                db.add(nova_comanda)
                db.flush()
                comanda = nova_comanda
                comanda_id = nova_comanda.id
            else:
                raise HTTPException(status_code=400, detail="Comanda já fechada. Reabra antes de lançar novos itens.")

        has_existing_items = db.query(Item.id).filter(
            Item.restaurante_id == rid,
            Item.comanda_id == comanda.id,
            Item.status != "cancelado",
        ).first() is not None
        if has_existing_items:
            require_waiter_permission(db, current_user, "perm_garcom_editar")
        require_open_cash_shift(db, rid)

        garcom_id = lancamento_in.garcom_id or current_user.id
        garcom = db.query(Usuario).filter(
            Usuario.restaurante_id == rid,
            Usuario.id == garcom_id,
        ).first()
        if not garcom:
            raise HTTPException(status_code=404, detail=f"Garçom '{lancamento_in.garcom_id}' não encontrado")

        fulfillment = normalize_to_fulfillment(comanda.tipo)

        delivery_input = None
        if fulfillment == FulfillmentType.DELIVERY:
            delivery_addr = (
                comanda.delivery_endereco
                or getattr(comanda, "endereco_entrega", None)
                or "Endereço cadastrado na comanda"
            )
            delivery_input = DeliveryInput(
                address=delivery_addr,
                neighborhood=getattr(comanda, "delivery_bairro", None),
                fee=getattr(comanda, "taxa_entrega", None),
            )

        items_input = tuple(
            OrderItemInput(
                product_id=item.produto_id,
                quantity=Decimal("1"),
                modifier_ids=tuple(str(mid) for mid in (getattr(item, "modificador_ids", None) or ())),
                notes=item.observacao or "",
            )
            for item in lancamento_in.itens
        )
        customer_phone = getattr(comanda, "delivery_telefone", None)
        customer_name = (
            lancamento_in.itens[0].cliente_nome
            if lancamento_in.itens and lancamento_in.itens[0].cliente_nome
            else comanda.identificador
        )
        table_id = (
            str(comanda.mesa_id)
            if comanda.mesa_id is not None and fulfillment != FulfillmentType.DELIVERY
            else None
        )
        cmd = CreateOrderCommand(
            restaurant_id=rid,
            channel=OrderChannel.WAITER,
            fulfillment=fulfillment,
            items=items_input,
            customer=CustomerInput(name=customer_name, phone=customer_phone) if (customer_name or customer_phone) else None,
            delivery=delivery_input,
            check_id=comanda.id,
            table_id=table_id,
            idempotency_key=normalized_idempotency_key,
            operator_user_id=garcom_id,
        )

        try:
            order_dto = OrderApplicationService.create_order(db, cmd, commit=False)
            novo_lancamento = db.query(Lancamento).options(
                joinedload(Lancamento.itens).joinedload(Item.produto)
            ).filter(
                Lancamento.restaurante_id == rid,
                Lancamento.id == order_dto.order_id,
            ).first()
            if not novo_lancamento:
                raise HTTPException(status_code=500, detail="Erro ao recuperar lançamento criado.")

            # Preserve the true SmartPOS origin on the persisted table launch.
            if getattr(lancamento_in, "origem", None) == "smartpos":
                novo_lancamento.origem = "smartpos"

            # The order core already persists the table session and launch identity.
            novo_lancamento.dispensado_impressao = True
            if waiter_permission_enabled(db, current_user, "perm_garcom_print"):
                try:
                    jobs = PrintingApplicationService.request_print(
                        db,
                        PrintIntent(
                            restaurant_id=rid,
                            source_type=PrintSourceType.ORDER,
                            source_id=novo_lancamento.id,
                            action=PrintAction.PRINT,
                            trigger=PrintTrigger.AUTOMATIC,
                            table_id=comanda.mesa_id,
                            requested_by=garcom.nome,
                            idempotency_key=f"universal:auto:lancamento:{novo_lancamento.id}",
                        ),
                    )
                    novo_lancamento.dispensado_impressao = not bool(jobs)
                except UniversalPrintingError as print_err:
                    novo_lancamento.dispensado_impressao = True
                    logger.warning("Falha no Core Universal de Impressão do lançamento %s: %s", novo_lancamento.id, print_err)

            # Materialize the HTTP/event snapshot while eager-loaded attributes are
            # available. Commit still precedes delivery; no expired ORM reads are
            # needed to serialize the successful response or notify the cashier.
            response = LancamentoResponse.model_validate(novo_lancamento)
            mesa_id = comanda.mesa_id
            resource = "salon" if mesa_id is not None and comanda.tipo == "Consumo no Local" else "digital"
            tenant_id = current_user.tenant_id
            db.commit()
        except HTTPException:
            db.rollback()
            raise
        except (ProductNotFoundError, ProductInactiveError, ProductTenantMismatchError):
            db.rollback()
            raise HTTPException(status_code=422, detail="Um produto do pedido não está mais disponível.")
        except (ModifierNotFoundError, ModifierInactiveError, ModifierGroupMismatchError):
            db.rollback()
            raise HTTPException(status_code=422, detail="Modificador não encontrado ou inativo.")
        except ModifierSelectionLimitError as err:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(err))
        except EmptyOrderItemsError:
            db.rollback()
            raise HTTPException(status_code=422, detail="O pedido deve conter pelo menos um item.")
        except InvalidItemQuantityError as err:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(err))
        except OrderValidationError as err:
            db.rollback()
            raise HTTPException(status_code=422, detail=str(err))
        except IntegrityError:
            db.rollback()
            if normalized_idempotency_key:
                concurrent_launch = db.query(Lancamento).options(joinedload(Lancamento.itens)).filter(
                    Lancamento.restaurante_id == rid,
                    Lancamento.idempotency_key == normalized_idempotency_key,
                ).first()
                if concurrent_launch is not None:
                    return _ensure_replay_matches(concurrent_launch)
            raise HTTPException(status_code=409, detail="Conflito de integridade ao processar o lançamento.")
        except Exception as exc:
            db.rollback()
            logger.exception("Falha inesperada ao processar lançamento com complementos: %s", exc)
            raise HTTPException(status_code=500, detail="Erro ao processar lançamento do pedido.")

        if mesa_id is not None:
            background_tasks.add_task(
                manager.broadcast,
                {"type": "MESA_UPDATED", "mesa_id": mesa_id, "status": "OCUPADA"},
                tenant_id=tenant_id,
            )
        background_tasks.add_task(
            manager.broadcast,
            {
                "type": "LANCAMENTO_CRIADO",
                "comanda_id": response.comanda_id,
                "lancamento_id": response.id,
                "itens": [
                    {
                        "id": it.id,
                        "produto_nome": it.produto.nome if it.produto else "",
                        "quantidade": 1,
                        "observacao": it.observacao,
                        "preco_unit": it.preco_unit,
                    }
                    for it in response.itens
                ],
            },
            tenant_id=tenant_id,
        )
        background_tasks.add_task(manager.broadcast, {"event": "tables_updated", "detail": {"type": "lancamento_criado", "comanda_id": response.comanda_id, "resource": resource}}, require_tenant_id())
        return response
