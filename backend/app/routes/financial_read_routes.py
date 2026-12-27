from __future__ import annotations

import datetime
from collections import defaultdict
from decimal import Decimal
from typing import Optional
from types import SimpleNamespace

from fastapi import Depends, HTTPException, Query
from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..models import (
    Cliente,
    Comanda,
    ConfiguracaoRestaurante,
    Item as ComandaItem,
    Produto,
    Usuario,
)
from ..operational_models import AtendimentoMesa
from ..security import ensure_permission, require_entitled_permission, require_permission
from ..services.financeiro import money
from ..services.financial_read import (
    current_operational_day,
    daily_financial_rows,
    load_financial_snapshot,
    load_period_comparison,
    load_period_totals,
    load_today_financial_summary,
    peak_hour_rows,
    report_activity,
)

from ..services.menu_intelligence import order_entry_hour_rows
from ..services.online_payments.pending_review import pix_review_summary
from ..services.online_payments.receipts import connection as pix_connection
from ..services.today_operation import load_today_operation
from ..services.today_breakdown import monthly_receipt_breakdown, report_pix_sources

COMMERCIAL_ROLES = {"garcom", "caixa", "atendente", "operador_caixa"}


def _snapshot_or_400(
    db: Session,
    restaurante_id: int,
    data_inicio: str | None,
    data_fim: str | None,
):
    try:
        return load_financial_snapshot(
            db,
            restaurante_id,
            data_inicio,
            data_fim,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _float(value: Decimal | float | int | None) -> float:
    return float(money(value))


def _pct(current: Decimal, previous: Decimal) -> Optional[float]:
    if previous <= Decimal("0.00"):
        return None
    return round(float((current - previous) / previous * Decimal("100")), 1)


def _method_dict(values: dict[str, Decimal]) -> dict[str, float]:
    return {
        "dinheiro": _float(values.get("dinheiro", Decimal("0.00"))),
        "pix": _float(values.get("pix", Decimal("0.00"))),
        "cartao": _float(values.get("cartao", Decimal("0.00"))),
    }


def _command_context(db: Session, restaurante_id: int, command_ids: set[str]):
    if not command_ids:
        return {}, {}
    rows = (
        db.query(Comanda.id, Comanda.garcom_id, Comanda.numero_pedido)
        .filter(
            Comanda.restaurante_id == restaurante_id,
            Comanda.id.in_(command_ids),
        )
        .all()
    )
    command_map = {
        str(cid): SimpleNamespace(id=cid, garcom_id=garcom_id, numero_pedido=numero_pedido)
        for cid, garcom_id, numero_pedido in rows
    }
    user_ids = {garcom_id for _, garcom_id, _ in rows if garcom_id}
    users = (
        db.query(Usuario.id, Usuario.nome)
        .filter(
            Usuario.restaurante_id == restaurante_id,
            Usuario.id.in_(user_ids),
        )
        .all()
        if user_ids
        else []
    )
    return command_map, {str(uid): nome for uid, nome in users}


def _attendance_numbers(db: Session, restaurante_id: int, attendance_ids: set[str]) -> dict[str, int]:
    if not attendance_ids:
        return {}
    rows = (
        db.query(AtendimentoMesa.id, AtendimentoMesa.numero_conta)
        .filter(
            AtendimentoMesa.restaurante_id == restaurante_id,
            AtendimentoMesa.id.in_(attendance_ids),
        )
        .all()
    )
    return {str(atendimento_id): int(numero_conta) for atendimento_id, numero_conta in rows}


def _sale_mode(command_types: set[str]) -> str:
    normalized = {str(value or "").strip().lower() for value in command_types}
    if any(value in {"delivery", "entrega"} or "delivery" in value for value in normalized):
        return "delivery"
    if any(value in {"balcão", "balcao", "retirada"} or "retirada" in value for value in normalized):
        return "balcao"
    return "local"



def get_hoje_financeiro(
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("relatorios:consultar")),
):
    rest_id = require_tenant_id()
    operation, reports = load_today_operation(db, rest_id, current_operational_day(db, rest_id))
    # Only unresolved tasks, never receipt amounts or payment totals. A future
    # reports-only role must still receive its dashboard without cashier data.
    try:
        ensure_permission(current_user, "caixa:operar")
        ensure_permission(current_user, "financeiro:consultar_pix")
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
    else:
        receiver = pix_connection(db, rest_id)
        operation["pix_connection"] = {
            key: receiver[key] for key in ("provider", "state", "last_confirmation_at")
        }
        review = pix_review_summary(db, rest_id)
        if review["count"]:
            operation["pix_review"] = review
    # Pocket and other non-entitled tenants receive only operational state.
    # No amounts or counts of financial activity are returned without the
    # exact capability used by all existing advanced report endpoints.
    if not reports:
        return operation
    return {**operation, **load_today_financial_summary(db, rest_id)}


def get_inicio_panorama_financeiro(
    data_inicio: Optional[str] = Query(None),
    data_fim: Optional[str] = Query(None),
    hora_inicio: Optional[str] = Query(None),
    hora_fim: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:consultar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
):
    from ..services.inicio_panorama import load_inicio_panorama

    rest_id = require_tenant_id()
    try:
        return load_inicio_panorama(
            db,
            rest_id,
            data_inicio=data_inicio,
            data_fim=data_fim,
            hora_inicio=hora_inicio,
            hora_fim=hora_fim,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def get_relatorio_visao_geral_financeiro(
    data_inicio: Optional[str] = Query(None),
    data_fim: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:consultar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
):
    rest_id = require_tenant_id()
    snapshot = _snapshot_or_400(db, rest_id, data_inicio, data_fim)

    net = snapshot.totals.vendas_liquidas
    gross = snapshot.totals.vendas_brutas
    refunds = snapshot.totals.estornos
    total_sales = len(snapshot.sales)
    avg_ticket = money(net / total_sales) if total_sales else Decimal("0.00")
    avg_ticket_gross = money(gross / total_sales) if total_sales else Decimal("0.00")

    period_days = (snapshot.period.end_day - snapshot.period.start_day).days + 1
    prev_end = snapshot.period.start_day - datetime.timedelta(days=1)
    prev_start = prev_end - datetime.timedelta(days=period_days - 1)
    raw_monthly_goal = (
        db.query(ConfiguracaoRestaurante.meta_mensal)
        .filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
        .scalar()
    )
    monthly_goal = _float(raw_monthly_goal or 0)

    activity, goal_fields = report_activity(db, rest_id, snapshot, prev_start, prev_end, money(monthly_goal))
    prev_sales_count = activity.previous_count

    active_clients = int(
        db.query(func.count(Cliente.id)).filter(Cliente.restaurante_id == rest_id).scalar() or 0
    )

    return {
        # Compatibilidade: faturamento_total agora representa receita líquida reconhecida.
        "faturamento_total": _float(net),
        "vendas_brutas": _float(gross),
        "estornos": _float(refunds),
        "vendas_liquidas": _float(net),
        "total_pedidos": total_sales,
        "ticket_medio": _float(avg_ticket),
        "ticket_medio_bruto": _float(avg_ticket_gross),
        "clientes_ativos": active_clients,
        "meta_mensal": monthly_goal,
        **goal_fields,
        "vendas_por_dia": daily_financial_rows(snapshot),
        "horarios_pico": peak_hour_rows(snapshot),
        "entrada_pedidos_por_hora": order_entry_hour_rows(db, rest_id, snapshot.period),
        "fonte_pico": "lancamentos_por_data_entrada",
        "breakdown_pagamentos": _method_dict(snapshot.totals.liquido_por_metodo),
        "breakdown_bruto": _method_dict(snapshot.totals.bruto_por_metodo),
        "breakdown_estornos": _method_dict(snapshot.totals.estornos_por_metodo),
        "dia_operacional_inicio": snapshot.period.start_day.isoformat(),
        "dia_operacional_fim": snapshot.period.end_day.isoformat(),
        "fonte_financeira": "pagamentos_aprovados_menos_estornos_por_data_evento",
        "comparativo_anterior": {
            "tem_base_anterior": prev_sales_count > 0,
            "faturamento_anterior": _float(activity.previous_net),
            "vendas_brutas_anteriores": _float(activity.previous_gross),
            "estornos_anteriores": _float(activity.previous_gross - activity.previous_net),
            "variacao_faturamento_pct": _pct(net, activity.previous_net),
            "pedidos_anteriores": prev_sales_count,
            "variacao_pedidos_pct": (
                round((total_sales - prev_sales_count) / prev_sales_count * 100.0, 1)
                if prev_sales_count
                else None
            ),
        },
    }


def get_vendas_detalhes_financeiro(
    data_inicio: Optional[str] = Query(None),
    data_fim: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:consultar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
):
    rest_id = require_tenant_id()
    snapshot = _snapshot_or_400(db, rest_id, data_inicio, data_fim)
    if not snapshot.sales:
        return []

    command_ids = {command_id for sale in snapshot.sales.values() for command_id in sale.command_ids}
    command_map, user_map = _command_context(db, rest_id, command_ids)
    attendance_ids = {
        str(sale.atendimento_id)
        for sale in snapshot.sales.values()
        if sale.atendimento_id
    }
    attendance_numbers = _attendance_numbers(db, rest_id, attendance_ids)

    result = []
    for sale in snapshot.sales.values():
        commands = [command_map[cid] for cid in sale.command_ids if cid in command_map]
        operator_names = sorted({
            user_map.get(str(command.garcom_id), "Operador Caixa")
            for command in commands
        })
        methods = sorted(sale.methods)
        if sale.atendimento_id:
            number = attendance_numbers.get(str(sale.atendimento_id))
            identity_type = "Conta"
        else:
            number = next(
                (
                    int(command.numero_pedido)
                    for command in commands
                    if getattr(command, "numero_pedido", None) is not None
                ),
                0,
            )
            identity_type = "Comanda"

        operational_day = max(sale.operational_days).isoformat() if sale.operational_days else None
        result.append({
            "id": sale.key,
            "data_hora": sale.last_paid_at.isoformat() if sale.last_paid_at else "",
            "dia_operacional": operational_day,
            "numero_pedido": number or 0,
            "identidade_financeira": identity_type,
            "valor_total": _float(sale.gross),
            "valor_bruto": _float(sale.gross),
            # Estorno não é atribuído artificialmente a uma Conta quando um
            # pagamento foi alocado entre várias famílias financeiras.
            "valor_liquido_atribuido": None,
            "forma_pagamento": " + ".join(methods) if methods else "Não informado",
            "operador": " + ".join(operator_names) if operator_names else "Operador Caixa",
            "status": "Recebido",
        })
    return sorted(result, key=lambda row: row["data_hora"], reverse=True)


def get_dashboard_financeiro(
    data_inicio: Optional[str] = None,
    data_fim: Optional[str] = None,
    incluir_origens: bool = False,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:consultar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
):
    rest_id = require_tenant_id()
    snapshot = _snapshot_or_400(db, rest_id, data_inicio, data_fim)
    total_sales = len(snapshot.sales)
    net = snapshot.totals.vendas_liquidas
    gross = snapshot.totals.vendas_brutas
    refunds = snapshot.totals.estornos

    period_days = (snapshot.period.end_day - snapshot.period.start_day).days + 1
    prev_end = snapshot.period.start_day - datetime.timedelta(days=1)
    prev_start = prev_end - datetime.timedelta(days=period_days - 1)
    prev_totals, prev_sales_count = load_period_comparison(
        db, rest_id, prev_start.isoformat(), prev_end.isoformat()
    )

    op_today = current_operational_day(db, rest_id)
    today_totals = (snapshot.totals
                    if snapshot.period.start_day == op_today and snapshot.period.end_day == op_today
                    else load_period_totals(db, rest_id, op_today.isoformat(), op_today.isoformat()))

    command_ids = {command_id for sale in snapshot.sales.values() for command_id in sale.command_ids}
    command_types_rows = (
        db.query(Comanda.id, Comanda.tipo)
        .filter(
            Comanda.restaurante_id == rest_id,
            Comanda.id.in_(command_ids),
        )
        .all()
        if command_ids
        else []
    )
    command_type_map = {str(cid): str(ctipo or "") for cid, ctipo in command_types_rows}

    days = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sab"]
    weekly = {day: {"delivery": 0, "local": 0, "balcao": 0} for day in days}
    modes = {"local": 0, "delivery": 0, "balcao": 0}
    for sale in snapshot.sales.values():
        mode = _sale_mode({command_type_map[cid] for cid in sale.command_ids if cid in command_type_map})
        modes[mode] += 1
        if sale.operational_days:
            op_day = max(sale.operational_days)
            # Python segunda=0; API histórica usa domingo=0.
            day_label = days[(op_day.weekday() + 1) % 7]
            weekly[day_label][mode] += 1

    total_products, optimized_products = (
        db.query(
            func.count(Produto.id),
            func.coalesce(
                func.sum(
                    case(
                        (
                            and_(
                                Produto.descricao.isnot(None),
                                Produto.descricao != "",
                                Produto.imagem.isnot(None),
                                Produto.imagem != "",
                            ),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ),
        )
        .filter(Produto.restaurante_id == rest_id)
        .one()
    )
    if total_products:
        menu_quality = int(int(optimized_products or 0) / int(total_products) * 100)
    else:
        menu_quality = 100

    # Top itens é deliberadamente métrica operacional de consumo, não fonte de
    # receita. Agregado no banco para evitar carregar milhares de itens/produtos em memória.
    item_counts: dict[str, dict[str, float | int]] = {}
    if command_ids:
        agg_items = (
            db.query(
                ComandaItem.produto_id,
                Produto.nome,
                func.count(ComandaItem.id),
                func.min(ComandaItem.preco_unit),
            )
            .outerjoin(
                Produto,
                (Produto.id == ComandaItem.produto_id)
                & (Produto.restaurante_id == ComandaItem.restaurante_id),
            )
            .filter(
                ComandaItem.restaurante_id == rest_id,
                ComandaItem.comanda_id.in_(command_ids),
                or_(ComandaItem.status.is_(None), ComandaItem.status != "cancelado"),
            )
            .group_by(ComandaItem.produto_id, Produto.nome)
            .order_by(func.count(ComandaItem.id).desc())
            .all()
        )
        for prod_id, prod_nome, qty, price in agg_items:
            product_name = prod_nome if prod_nome else f"Item {prod_id}"
            row = item_counts.setdefault(product_name, {"count": 0, "price": float(price or 0)})
            row["count"] = int(row["count"]) + int(qty or 0)

    top_items = []
    for index, (name, row) in enumerate(
        sorted(item_counts.items(), key=lambda pair: int(pair[1]["count"]), reverse=True)[:5]
    ):
        top_items.append({
            "rank": f"{index + 1}º",
            "name": name,
            "count": int(row["count"]),
            "price": round(float(row["price"]), 2),
        })

    client_ids = {payment.cliente_id for payment in snapshot.payments if payment.cliente_id}
    cpfs = {payment.cpf_cliente for payment in snapshot.payments if payment.cpf_cliente}
    active_clients = len(client_ids or cpfs) if (client_ids or cpfs) else total_sales

    return {
        # Compatibilidade: `faturamento` e `faturamento_hoje` são líquidos.
        "faturamento": _float(net),
        "vendas_brutas": _float(gross),
        "estornos": _float(refunds),
        "vendas_liquidas": _float(net),
        "faturamento_hoje": _float(today_totals.vendas_liquidas),
        "vendas_brutas_hoje": _float(today_totals.vendas_brutas),
        "estornos_hoje": _float(today_totals.estornos),
        "ticket_medio": _float(money(net / total_sales) if total_sales else 0),
        "ticket_medio_bruto": _float(money(gross / total_sales) if total_sales else 0),
        "total_pedidos": total_sales,
        "clientes_ativos": active_clients,
        "weekly_chart": [
            {
                "label": day,
                "delivery": weekly[day]["delivery"],
                "local": weekly[day]["local"],
                "balcao": weekly[day]["balcao"],
            }
            for day in days
        ],
        "qualidade_cardapio": menu_quality,
        "pedidos_modalidade": modes,
        "top_itens": top_items,
        "top_itens_natureza": "consumo_operacional_nao_faturamento",
        **({
            "origens_detalhe": monthly_receipt_breakdown(db, rest_id, snapshot, include_detail=True)["origens_detalhe"],
            "pix_por_provedor": report_pix_sources(db, rest_id, snapshot),
        } if incluir_origens else {}),
        "breakdown_pagamentos": _method_dict(snapshot.totals.liquido_por_metodo),
        "breakdown_bruto": _method_dict(snapshot.totals.bruto_por_metodo),
        "breakdown_estornos": _method_dict(snapshot.totals.estornos_por_metodo),
        "dia_operacional_inicio": snapshot.period.start_day.isoformat(),
        "dia_operacional_fim": snapshot.period.end_day.isoformat(),
        "fonte_financeira": "pagamentos_aprovados_menos_estornos_por_data_evento",
        "comparativo_anterior": {
            "tem_base_anterior": prev_sales_count > 0,
            "recebido_anterior": _float(prev_totals.vendas_liquidas),
            "variacao_recebido_pct": _pct(net, prev_totals.vendas_liquidas),
            "contas_anteriores": prev_sales_count,
            "variacao_contas_pct": (
                round((total_sales - prev_sales_count) / prev_sales_count * 100.0, 1)
                if prev_sales_count
                else None
            ),
        },
    }


def get_equipe_desempenho_financeiro(
    data_inicio: Optional[str] = Query(None),
    data_fim: Optional[str] = Query(None),
    cargo: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_entitled_permission(
        "relatorios:consultar",
        "advanced_reports",
        detail="Relatórios avançados não estão disponíveis no plano atual.",
    )),
):
    """Atribui o valor recebido pela equipe a partir do mesmo ledger dos demais relatórios."""
    rest_id = require_tenant_id()
    snapshot = _snapshot_or_400(db, rest_id, data_inicio, data_fim)

    command_ids = {allocation.command_id for allocation in snapshot.allocations}
    command_owner_rows = (
        db.query(Comanda.id, Comanda.garcom_id)
        .filter(
            Comanda.restaurante_id == rest_id,
            Comanda.id.in_(command_ids),
            Comanda.garcom_id.isnot(None),
        )
        .all()
        if command_ids
        else []
    )
    command_owner = {
        str(cid): str(garcom_id)
        for cid, garcom_id in command_owner_rows
        if garcom_id
    }

    sales_by_member: dict[str, set[str]] = defaultdict(set)
    gross_by_member: dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
    for allocation in snapshot.allocations:
        member_id = command_owner.get(str(allocation.command_id))
        if not member_id:
            continue
        sales_by_member[member_id].add(allocation.sale_key)
        gross_by_member[member_id] += money(allocation.value)

    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == rest_id)
        .first()
    )
    service_active = config.taxa_servico_ativa if config else True
    service_rate = money(config.taxa_servico_padrao or 10.0) if config else Decimal("10.00")

    members = db.query(Usuario).filter(Usuario.restaurante_id == rest_id).all()
    role_filter = (cargo or "").lower().strip()
    result = []
    for member in members:
        member_role = (member.role or "garcom").lower().strip()
        if role_filter == "todos":
            pass
        elif role_filter == "atendimento":
            if member_role not in {"garcom", "atendente"}:
                continue
        elif role_filter:
            if member_role != role_filter:
                continue
        elif member_role not in COMMERCIAL_ROLES:
            continue

        member_id = str(member.id)
        sale_count = len(sales_by_member.get(member_id, set()))
        gross = money(gross_by_member.get(member_id, Decimal("0.00")))
        average_ticket = money(gross / sale_count) if sale_count else Decimal("0.00")
        commission = money(gross * service_rate / Decimal("100")) if service_active else Decimal("0.00")

        result.append({
            "id": member_id,
            "nome": member.nome,
            "email": member.email,
            "role": member_role,
            "pedidos_atendidos": sale_count,
            "faturamento": _float(gross),
            "ticket_medio": _float(average_ticket),
            "comissao": _float(commission),
            "taxa_servico_usada": _float(service_rate) if service_active else 0.0,
        })

    result.sort(key=lambda row: (row["faturamento"], row["pedidos_atendidos"]), reverse=True)
    return {
        "taxa_servico_ativa": service_active,
        "taxa_servico_padrao": _float(service_rate),
        "fonte_financeira": "pagamentos_aprovados_alocados_por_data_evento",
        "membros": result,
    }
