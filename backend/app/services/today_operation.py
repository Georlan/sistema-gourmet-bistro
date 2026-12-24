"""Small, read-only activation and alert aggregates for the merchant's home."""
import datetime
from sqlalchemy import and_, or_, func
from sqlalchemy.orm import Session

from ..b8_finance_models import ContaPagar, ContaPagarParcela, ContaReceber
from ..models import Comanda, Insumo, Item, Lancamento, Pagamento, Produto, Restaurante
from .cash_reconciliation import operational_online_payment_filter
from .plan_entitlements import resolve_plan_entitlements


def load_today_operation(db: Session, tenant: int, day: datetime.date) -> tuple[dict, bool]:
    capabilities = resolve_plan_entitlements(db, tenant, entitlements=("advanced_reports", "inventory"))
    reports = capabilities["advanced_reports"]
    # A real persisted launch, item or approved non-test receipt proves
    # operational history. An empty table account or onboarding test does not.
    real_order = db.query(Comanda.id).filter(
        Comanda.restaurante_id == tenant, Comanda.onboarding_test.is_(False),
        operational_online_payment_filter(),
        or_(Comanda.lancamentos.any(Lancamento.restaurante_id == tenant),
            Comanda.itens.any(Item.restaurante_id == tenant)),
    ).first() is not None
    if not real_order:
        real_order = db.query(Pagamento.id).outerjoin(
            Comanda, and_(Comanda.id == Pagamento.comanda_id, Comanda.restaurante_id == tenant)
        ).filter(Pagamento.restaurante_id == tenant, Pagamento.status == "aprovado",
                 or_(Comanda.id.is_(None), Comanda.onboarding_test.is_(False))).first() is not None
    activation = None
    if not real_order:
        restaurant = db.query(Restaurante.horarios_funcionamento, Restaurante.formas_pagamento_aceitas).filter(Restaurante.id == tenant).one_or_none()
        activation = {
            "catalogo": db.query(Produto.id).filter(Produto.restaurante_id == tenant, Produto.ativo.is_(True)).first() is not None,
            "horarios": bool(restaurant and restaurant.horarios_funcionamento),
            "pagamento": bool(restaurant and restaurant.formas_pagamento_aceitas),
            # Divulgação não tem confirmação persistida; o botão é ação, não etapa concluída.
        }

    alerts = []
    if capabilities["inventory"]:
        # Same threshold as the Ingredients/stock owner.
        stock = db.query(func.count(Insumo.id)).filter(
            Insumo.restaurante_id == tenant,
            func.coalesce(Insumo.estoque_atual, 0) <= func.coalesce(Insumo.estoque_minimo, 0),
        ).scalar() or 0
        if stock:
            alerts.append({"id": "estoque_minimo", "quantidade": int(stock)})
    if reports:
        payable = db.query(func.count(ContaPagarParcela.id)).join(
            ContaPagar, and_(ContaPagar.id == ContaPagarParcela.conta_pagar_id, ContaPagar.restaurante_id == tenant)
        ).filter(ContaPagarParcela.restaurante_id == tenant,
                 ContaPagar.status != "cancelado", ContaPagarParcela.status.in_(("aberto", "parcial")),
                 ContaPagarParcela.data_vencimento <= day,
                 ContaPagarParcela.valor_parcela + ContaPagarParcela.juros - ContaPagarParcela.desconto + ContaPagarParcela.ajuste > ContaPagarParcela.valor_pago).scalar() or 0
        receivable = db.query(func.count(ContaReceber.id)).filter(
            ContaReceber.restaurante_id == tenant, ContaReceber.status.in_(("aberto", "parcial")),
            ContaReceber.data_vencimento <= day, ContaReceber.valor_previsto > ContaReceber.valor_recebido,
        ).scalar() or 0
        if payable:
            alerts.append({"id": "contas_pagar", "quantidade": int(payable)})
        if receivable:
            alerts.append({"id": "contas_receber", "quantidade": int(receivable)})
    return {"ativacao": activation, "alertas": alerts, "financeiro_disponivel": reports}, reports
