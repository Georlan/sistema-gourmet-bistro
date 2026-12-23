"""Adaptador de Pedidos para PDV, Balcão e Venda Direta (PosAdapter).

Recebe requisições de criação de pedidos presenciais e balcão, executa validações
de turno e permissões de operador, mapeia para CreateOrderCommand (channel=POS),
delega ao OrderApplicationService canônico, declara a intenção de impressão ao
Core Universal e emite broadcasts via WebSocket.
"""

from __future__ import annotations

from decimal import Decimal
import logging

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy.orm.attributes import set_committed_value

from ...application.orders.addressing import delivery_address_from_payload
from ...application.orders.commands import (
    CreateOrderCommand,
    CustomerInput,
    DeliveryInput,
    OrderItemInput,
)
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
    InvalidFulfillmentDetailsError,
    InvalidItemQuantityError,
    ModifierGroupMismatchError,
    ModifierInactiveError,
    ModifierNotFoundError,
    ModifierSelectionLimitError,
    OrderDomainError,
    OrderValidationError,
    ProductInactiveError,
    ProductNotFoundError,
    ProductTenantMismatchError,
)
from ...domain.orders.types import FulfillmentType, OrderChannel, requires_manual_pix_order_acceptance
from ...models import (
    CaixaTurno,
    Cliente,
    Comanda,
    ConfiguracaoRestaurante,
    Item,
    Lancamento,
    Mesa,
    Produto,
    Restaurante,
    Usuario,
)
from ...schemas import ComandaDetail, VendaDiretaCreate
from ...security import ensure_permission
from ...services.atendimentos import (
    ensure_atendimento_for_comanda,
    ensure_launch_identity,
)
from ...services.capabilities import has_capability
from ...services.operational_modes import mode_is_allowed
from ...services.clientes import (
    buscar_cliente_por_id,
    cadastrar_ou_atualizar_cliente,
    normalizar_telefone_cliente,
)
from ...services.shifts import require_open_cash_shift
from ...waiter_permissions import (
    require_waiter_permission,
    waiter_permission_enabled,
)
from ...websocket_manager import manager

logger = logging.getLogger("koma.adapters.pos")


class PosAdapter:
    """Adaptador de Pedidos para PDV, Balcão e Venda Direta."""

    @classmethod
    def handle_create_pos_order(
        cls,
        venda_in: VendaDiretaCreate,
        background_tasks: BackgroundTasks,
        db: Session,
        current_user: Usuario,
    ) -> Comanda:
        """Processa a criação de um pedido presencial / balcão via OrderApplicationService."""
        rid = require_tenant_id()
        raw_order_type = (venda_in.tipo or "").strip().lower()
        is_smartpos = venda_in.origem == "smartpos"
        is_counter_sale = raw_order_type in {"balcao", "balcão"}

        if is_smartpos:
            ensure_permission(current_user, "smartpos:receber")
            if not has_capability(db, rid, "smartpos"):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="SmartPOS não habilitado para este restaurante.",
                )

        tipo_pedido = {
            "consumo no local": "Consumo no Local",
            "mesa": "Consumo no Local",
            "local": "Consumo no Local",
            "delivery": "Entrega",
            "entrega": "Entrega",
            "retirada": "Retirada",
            "viagem": "Retirada",
            "balcao": "Retirada",
            "balcão": "Retirada",
        }.get(raw_order_type)

        if tipo_pedido is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Tipo de pedido inválido. Use Consumo no Local, Delivery ou Retirada.",
            )

        config = (
            db.query(ConfiguracaoRestaurante)
            .filter(ConfiguracaoRestaurante.restaurante_id == rid)
            .one_or_none()
        )
        canonical_mode = {
            "Consumo no Local": "consumo_local",
            "Retirada": "retirada",
            "Entrega": "delivery",
        }[tipo_pedido]
        if not mode_is_allowed(config, canonical_mode):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Esta modalidade de pedido está desativada para o restaurante.",
            )

        address_snapshot = (
            delivery_address_from_payload(venda_in.address_snapshot)
            if tipo_pedido == "Entrega"
            else None
        )
        delivery_address = (
            address_snapshot.to_legacy_address()
            if address_snapshot is not None
            else (venda_in.delivery_endereco or "").strip()
        )

        if tipo_pedido in {"Entrega", "Retirada"} and not (is_smartpos and is_counter_sale):
            require_waiter_permission(
                db,
                current_user,
                "perm_garcom_delivery",
            )

        require_open_cash_shift(db, rid)

        # Modalidade e associação a mesa são dimensões independentes:
        # consumo no local e retirada podem existir com ou sem mesa. Delivery
        # continua sem mesa porque seu destino canônico é o endereço de entrega.
        if tipo_pedido == "Entrega" and venda_in.mesa_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Pedidos de delivery não podem ser vinculados a uma mesa.",
            )

        if tipo_pedido == "Entrega":
            if not (venda_in.identificador or "").strip():
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe o nome do cliente para o delivery.",
                )
            if not (venda_in.delivery_telefone or "").strip():
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe o telefone do cliente para o delivery.",
                )
            if not delivery_address:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe o endereço de entrega.",
                )

        if tipo_pedido == "Retirada" and not is_counter_sale:
            if not (venda_in.identificador or "").strip():
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe o nome do cliente para a retirada.",
                )
            if not (venda_in.delivery_telefone or "").strip():
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Informe o telefone do cliente para a retirada.",
                )

        if (
            tipo_pedido in {"Entrega", "Retirada"}
            and not (is_smartpos and is_counter_sale)
            and venda_in.delivery_troco_para is not None
            and venda_in.delivery_forma_pagamento != "dinheiro"
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Troco só pode ser informado para pagamento em dinheiro.",
            )

        effective_identifier = "Balcão" if is_counter_sale else venda_in.identificador
        telefone_cliente = None
        if venda_in.delivery_telefone:
            try:
                telefone_cliente = normalizar_telefone_cliente(venda_in.delivery_telefone)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=str(exc),
                ) from exc

        normalized_idempotency_key = (
            venda_in.idempotency_key.strip() if venda_in.idempotency_key else None
        )

        # 1. Replay rápido de idempotência
        def _ensure_sale_replay_matches(existing_sale: Comanda) -> Comanda:
            existing_items = sorted(
                (
                    item.produto_id,
                    (item.observacao or "").strip(),
                )
                for item in existing_sale.itens
                if item.status != "cancelado"
            )
            requested_items = sorted(
                (
                    item.produto_id,
                    (item.observacao or "").strip(),
                )
                for item in venda_in.itens
            )
            existing_address = (existing_sale.delivery_endereco or "").strip()
            requested_address = delivery_address if tipo_pedido == "Entrega" else ""
            if (
                existing_sale.mesa_id != venda_in.mesa_id
                or existing_sale.tipo != tipo_pedido
                or existing_items != requested_items
                or (tipo_pedido == "Entrega" and existing_address != requested_address)
                or (
                    tipo_pedido in {"Entrega", "Retirada"}
                    and not (is_smartpos and is_counter_sale)
                    and existing_sale.delivery_forma_pagamento
                    != venda_in.delivery_forma_pagamento
                )
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A chave idempotente já foi usada em outro pedido.",
                )
            return existing_sale

        db_info = getattr(db, "info", None)
        if normalized_idempotency_key:
            existing_sale = (
                db.query(Comanda)
                .options(
                    joinedload(Comanda.itens).joinedload(Item.produto),
                    joinedload(Comanda.criada_por),
                )
                .filter(
                    Comanda.restaurante_id == rid,
                    Comanda.idempotency_key == normalized_idempotency_key,
                )
                .first()
            )
            if existing_sale is not None:
                return _ensure_sale_replay_matches(existing_sale)
            if isinstance(db_info, dict):
                db_info["_koma_checked_comanda_idem"] = (rid, normalized_idempotency_key)

        # 2. Resolução de operador / garçom
        garcom_id = venda_in.garcom_id or current_user.id
        if garcom_id == current_user.id:
            garcom = current_user
        else:
            garcom = (
                db.query(Usuario)
                .filter(
                    Usuario.restaurante_id == rid,
                    Usuario.id == garcom_id,
                )
                .first()
            )
            if not garcom:
                garcom_id = current_user.id
                garcom = current_user

        # 3. Mapeamento para CreateOrderCommand
        if tipo_pedido == "Entrega":
            fulfillment = FulfillmentType.DELIVERY
        elif tipo_pedido == "Retirada":
            fulfillment = FulfillmentType.PICKUP
        else:
            fulfillment = FulfillmentType.DINE_IN

        items_input = tuple(
            OrderItemInput(
                product_id=item.produto_id,
                quantity=Decimal("1"),
                modifier_ids=tuple(getattr(item, "modificador_ids", ()) or ()),
                notes=item.observacao or "",
            )
            for item in venda_in.itens
        )

        delivery_input = None
        if fulfillment == FulfillmentType.DELIVERY:
            delivery_input = DeliveryInput(
                address=delivery_address,
                neighborhood=(
                    address_snapshot.neighborhood
                    if address_snapshot is not None
                    else None
                ),
                fee=Decimal(str(venda_in.delivery_taxa or 0.0)),
                address_snapshot=address_snapshot,
            )

        requested_payment_method = (
            venda_in.delivery_forma_pagamento
            if tipo_pedido in {"Entrega", "Retirada"} and not (is_smartpos and is_counter_sale)
            else None
        )
        await_manual_acceptance = not is_smartpos and requires_manual_pix_order_acceptance(requested_payment_method)
        cmd = CreateOrderCommand(
            restaurant_id=rid,
            channel=OrderChannel.POS,
            fulfillment=fulfillment,
            items=items_input,
            customer=CustomerInput(
                name=effective_identifier,
                phone=telefone_cliente,
                customer_id=venda_in.cliente_id,
            ),
            delivery=delivery_input,
            promotion_id=venda_in.promocao_id,
            promotion_item_indices=(
                tuple(venda_in.promocao_item_indices)
                if venda_in.promocao_item_indices is not None
                else None
            ),
            expected_promotion_price=venda_in.promocao_preco_esperado,
            payment_method=requested_payment_method,
            await_manual_acceptance=await_manual_acceptance,
            change_for=(
                str(venda_in.delivery_troco_para)
                if venda_in.delivery_troco_para is not None
                else None
            ),
            idempotency_key=normalized_idempotency_key,
            operator_user_id=garcom_id,
            onboarding_test=bool(venda_in.onboarding_test),
            table_id=str(venda_in.mesa_id) if venda_in.mesa_id is not None else None,
        )

        # 4. Delegação ao OrderApplicationService + intenção universal de impressão
        if isinstance(db_info, dict) and config is not None:
            db_info.setdefault("_koma_config_by_rid", {})[rid] = config
        try:
            order_dto = OrderApplicationService.create_order(db, cmd, commit=False)

            fresh_comanda_ids = db_info.get("_koma_fresh_comanda_ids") if isinstance(db_info, dict) else None
            created_ctx = db_info.get("_koma_created_order_ctx") if isinstance(db_info, dict) else None
            if (
                isinstance(fresh_comanda_ids, set)
                and str(order_dto.comanda_id) in fresh_comanda_ids
                and isinstance(created_ctx, dict)
                and str(order_dto.order_id) in created_ctx
            ):
                lanc_rec, comanda, itens_criados = created_ctx[str(order_dto.order_id)]
                loaded_prods = db_info.get("_koma_loaded_products_by_id") or {}
                for it in itens_criados:
                    prod_obj = loaded_prods.get(str(it.produto_id))
                    if prod_obj is not None:
                        set_committed_value(it, "produto", prod_obj)
                    set_committed_value(it, "comanda", comanda)
                set_committed_value(comanda, "itens", list(itens_criados))
                set_committed_value(comanda, "lancamentos", [lanc_rec])
                set_committed_value(lanc_rec, "itens", list(itens_criados))
                set_committed_value(comanda, "criada_por", garcom)
                set_committed_value(lanc_rec, "garcom", garcom)
                db_info.setdefault("_koma_fresh_unscheduled_comanda_ids", set()).add(str(comanda.id))
            else:
                # Carregar a Comanda completa com relacionamentos (selectinload evita produto cartesiano)
                comanda = (
                    db.query(Comanda)
                    .options(
                        selectinload(Comanda.itens).joinedload(Item.produto),
                        selectinload(Comanda.lancamentos).selectinload(Lancamento.itens).joinedload(Item.produto),
                        joinedload(Comanda.criada_por),
                    )
                    .filter(
                        Comanda.restaurante_id == rid,
                        Comanda.id == order_dto.comanda_id,
                    )
                    .first()
                )
                lanc_rec = next(
                    (lanc for lanc in comanda.lancamentos if lanc.id == order_dto.order_id),
                    None,
                )

            # Ajuste de origem caso SmartPOS
            if is_smartpos:
                for lanc in comanda.lancamentos:
                    if lanc.id == order_dto.order_id:
                        lanc.origem = "smartpos"

            # Identificador em consumo local
            if tipo_pedido == "Consumo no Local" and venda_in.mesa_id is not None:
                ensure_atendimento_for_comanda(db, comanda, actor_id=current_user.id)
                if lanc_rec:
                    ensure_launch_identity(db, lanc_rec)

            # A borda não filtra NENHUM, não escolhe formatter e não cria PrintJob.
            # O motor universal preserva silêncio automático local, mas garante via
            # operacional para retirada/delivery, inclusive somente bebidas.
            if lanc_rec is not None:
                lanc_rec.dispensado_impressao = True
            if not await_manual_acceptance and waiter_permission_enabled(
                db,
                current_user,
                "perm_garcom_print",
            ):
                try:
                    jobs = PrintingApplicationService.request_print(
                        db,
                        PrintIntent(
                            restaurant_id=rid,
                            source_type=PrintSourceType.ORDER,
                            source_id=order_dto.order_id,
                            action=PrintAction.PRINT,
                            trigger=PrintTrigger.AUTOMATIC,
                            table_id=venda_in.mesa_id,
                            requested_by=garcom.nome if garcom else current_user.nome,
                            idempotency_key=f"universal:auto:lancamento:{order_dto.order_id}",
                        ),
                    )
                    if lanc_rec is not None:
                        lanc_rec.dispensado_impressao = not bool(jobs)
                except UniversalPrintingError as print_err:
                    if lanc_rec is not None:
                        lanc_rec.dispensado_impressao = True
                    logger.warning(
                        "Falha no Core Universal de Impressão do PDV %s: %s",
                        order_dto.order_id,
                        print_err,
                    )

            # Serializa antes do commit para eliminar db.refresh() + lazy-loads pós-commit
            # e enfileira broadcasts na mesma transação (evita 2ª conexão simultânea do pool).
            if venda_in.mesa_id is not None:
                manager.queue_committed_broadcast(
                    db,
                    {
                        "type": "MESA_UPDATED",
                        "mesa_id": venda_in.mesa_id,
                        "status": "OCUPADA",
                    },
                    rid,
                )
            manager.queue_committed_broadcast(
                db,
                {
                    "event": "tables_updated",
                    "detail": {"type": "lancamento_criado", "comanda_id": comanda.id},
                },
                rid,
            )
            if comanda.cliente_id is not None:
                manager.queue_committed_broadcast(
                    db,
                    {
                        "event": "customers_updated",
                        "detail": {
                            "action": "order_linked",
                            "cliente_id": comanda.cliente_id,
                        },
                    },
                    rid,
                    target_audience="internal",
                )

            response_comanda = ComandaDetail.model_validate(comanda)

            # Pedido, PrintJob e notificações realtime são persistidos atomicamente.
            db.commit()

        except HTTPException:
            db.rollback()
            raise
        except (ProductNotFoundError, ProductInactiveError, ProductTenantMismatchError):
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Um produto do pedido não está mais disponível.",
            )
        except (ModifierNotFoundError, ModifierInactiveError, ModifierGroupMismatchError):
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Modificador não encontrado ou inativo.",
            )
        except ModifierSelectionLimitError as err:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(err),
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
        except OrderValidationError as err:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(err),
            )
        except IntegrityError:
            db.rollback()
            if normalized_idempotency_key:
                concurrent_sale = (
                    db.query(Comanda)
                    .options(
                        joinedload(Comanda.itens).joinedload(Item.produto),
                        joinedload(Comanda.criada_por),
                    )
                    .filter(
                        Comanda.restaurante_id == rid,
                        Comanda.idempotency_key == normalized_idempotency_key,
                    )
                    .first()
                )
                if concurrent_sale is not None:
                    return _ensure_sale_replay_matches(concurrent_sale)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Conflito de integridade ao processar a venda direta.",
            )
        except Exception as exc:
            db.rollback()
            logger.exception("Falha inesperada ao processar venda direta no PDV: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Não foi possível processar a venda direta.",
            )
        finally:
            if isinstance(db_info, dict):
                cached_configs = db_info.get("_koma_config_by_rid")
                if isinstance(cached_configs, dict):
                    cached_configs.pop(rid, None)

        return response_comanda