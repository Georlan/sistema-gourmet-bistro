"""Read-only enrichment of check DTOs with persisted order identities and modifiers.

Batch lookup includes launches referenced by transferred items, not only the
launches originally created in this check. Missing identity remains null.
"""

from sqlalchemy import and_
from sqlalchemy.orm import Session

from ..domain.orders.types import read_order_display_number
from ..models import Comanda, Lancamento, Pagamento, Usuario
from ..operational_models import AtendimentoMesa, LancamentoIdentidade
from ..schemas import ComandaDetail, ItemModifierResponse


def _attach_item_modifiers(
    db: Session,
    details: list[ComandaDetail],
    restaurante_id: int,
) -> None:
    item_ids = [
        str(item.id)
        for detail in details
        for item in detail.itens
        if item.id
    ]
    if not item_ids:
        return

    from .order_item_composition import load_item_modifiers, uses_grouped_composition

    modifiers_by_item = load_item_modifiers(db, restaurante_id, item_ids)
    if not modifiers_by_item:
        return
    grouped = uses_grouped_composition(db, restaurante_id)
    for detail in details:
        for item in detail.itens:
            item.modificadores = [ItemModifierResponse(
                id=modifier.id, nome=modifier.nome, preco=modifier.preco,
                grupo_id=modifier.grupo_id, grupo_nome=modifier.grupo_nome,
            ) for modifier in modifiers_by_item.get(str(item.id), [])]
            item.composicao_agrupada = grouped


def project_check_details(
    db: Session, checks: list[Comanda], restaurante_id: int,
) -> list[ComandaDetail]:
    details = [ComandaDetail.model_validate(check) for check in checks]
    _attach_item_modifiers(db, details, restaurante_id)
    # The requested method is not evidence of what was collected. Resolve only
    # checks with a registered balance, in one tenant-scoped query.
    paid_ids = [detail.id for detail in details if (detail.valor_pago or 0) > 0 and detail.online_payment_status != "approved"]
    received_methods: dict[str, set[str]] = {}
    if paid_ids:
        for check_id, method in db.query(Pagamento.comanda_id, Pagamento.metodo).filter(
            Pagamento.restaurante_id == restaurante_id,
            Pagamento.comanda_id.in_(paid_ids),
            Pagamento.status == "aprovado",
        ).distinct().all():
            received_methods.setdefault(check_id, set()).add(method)
    for detail in details:
        methods = received_methods.get(detail.id, set())
        if len(methods) == 1:
            detail.confirmed_payment_method = next(iter(methods))

    from ..scheduled_models import ScheduledOrder
    schedules = {
        row.comanda_id: row.scheduled_for
        for row in db.query(ScheduledOrder).filter(
            ScheduledOrder.restaurante_id == restaurante_id,
            ScheduledOrder.comanda_id.in_([check.id for check in checks]),
        ).all()
    } if checks else {}
    for detail in details:
        detail.scheduled_for = schedules.get(detail.id)

    launch_ids = {
        launch.id for detail in details for launch in detail.lancamentos
    } | {
        item.lancamento_id for detail in details for item in detail.itens
        if item.lancamento_id
    }
    if not launch_ids:
        return details
    ifood_checks = [
        check.id for check in checks if any(
            str(launch.idempotency_key or "").startswith("ext:ifood:") for launch in check.lancamentos
        )
    ]
    if ifood_checks:
        from .courier_order_projection import load_external_order_sources
        from .ifood_schedule import IfoodScheduleWindow

        sources = load_external_order_sources(db, restaurante_id, ifood_checks)
        for detail in details:
            window = sources.get(detail.id, {}).get("ifood_schedule")
            if window:
                schedule = IfoodScheduleWindow.from_metadata({"schedule": window})
                detail.scheduled_for = schedule.starts_at
                detail.scheduled_window_ends_at = schedule.ends_at
                detail.ifood_preparation_starts_at = schedule.preparation_starts_at
    launch_context = {
        row.id: row for row in db.query(
            Lancamento.id, Lancamento.timestamp, Lancamento.origem, Lancamento.idempotency_key,
            Usuario.nome.label("responsavel_nome"),
            LancamentoIdentidade.sequencia, AtendimentoMesa.numero_conta,
            Comanda.tipo, Comanda.mesa_id, Comanda.numero_pedido,
        ).select_from(Lancamento).join(Comanda, and_(
            Comanda.id == Lancamento.comanda_id,
            Comanda.restaurante_id == Lancamento.restaurante_id,
        )).outerjoin(Usuario, and_(
            Usuario.id == Lancamento.garcom_id,
            Usuario.restaurante_id == Lancamento.restaurante_id,
        )).outerjoin(LancamentoIdentidade, and_(
            LancamentoIdentidade.lancamento_id == Lancamento.id,
            LancamentoIdentidade.restaurante_id == Lancamento.restaurante_id,
        )).outerjoin(AtendimentoMesa, and_(
            AtendimentoMesa.id == LancamentoIdentidade.atendimento_id,
            AtendimentoMesa.restaurante_id == Lancamento.restaurante_id,
        )).filter(
            Lancamento.restaurante_id == restaurante_id,
            Lancamento.id.in_(launch_ids),
        ).all()
    }
    labels = {
        launch_id: read_order_display_number(
            context.tipo, context.mesa_id, context.numero_pedido, context.numero_conta, context.sequencia,
        )
        for launch_id, context in launch_context.items()
    }
    for detail in details:
        for launch in detail.lancamentos:
            launch.display_number = labels.get(launch.id)
            context = launch_context.get(launch.id)
            if context and (
                context.origem == "smartpos"
                or str(context.idempotency_key or "").startswith("smartpos-")
            ):
                # Historical SmartPOS launches used the canonical waiter channel.
                launch.origem = "smartpos"
        for item in detail.itens:
            item.lancamento_display_number = labels.get(item.lancamento_id)
            context = launch_context.get(item.lancamento_id)
            if context:
                item.lancamento_timestamp = context.timestamp
                item.lancamento_origem = (
                    "smartpos"
                    if context.origem == "smartpos"
                    or str(context.idempotency_key or "").startswith("smartpos-")
                    else context.origem
                )
                item.lancamento_responsavel_nome = context.responsavel_nome
    return details
