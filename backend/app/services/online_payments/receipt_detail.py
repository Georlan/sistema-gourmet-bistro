"""Contexto somente leitura do pedido no pagamento, inclusive fora do turno."""

from __future__ import annotations

import re

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from ...models import (
    Comanda,
    DirectPixReceipt,
    IntegrationOutbox,
    Item,
    Lancamento,
    OnlinePaymentIntent,
    Produto,
    Usuario,
)
from ...online_order_control_models import OnlineOrderOperationalAudit as Audit
from ...security import ensure_permission
from ..central_whatsapp import EVENT_NAME as OPERATOR_NOTICE
from ..customer_whatsapp_dispatch import EVENT_NAME as CUSTOMER_NOTICE
from .late_receipts import LATE_RECEIPT_ACTION
from .receipts import ReceiptFilter, _iso, read_receipts

_LABELS = {
    LATE_RECEIPT_ACTION: "Recebimento tardio registrado para conferência",
    "direct_pix_unpaid_released": "Preparo autorizado sem confirmação de pagamento",
    "direct_pix_cancelled_after_review": "Extrato conferido sem recebimento",
    "online_payment_creation_failure_closed": "Falha de criação encerrada após conferência",
    "pix_receipt_reconciled": "Provedor consultado pelo operador",
}


def permitted(user, permission):
    try:
        ensure_permission(user, permission)
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False
    return True


def _notices(db, rid, order_id):
    # O agregado de cliente usa a Comanda. O da equipe usa o Lançamento.
    launches = select(Lancamento.id).where(
        Lancamento.restaurante_id == rid, Lancamento.comanda_id == order_id
    )
    out = IntegrationOutbox
    notices = db.execute(
        select(out.event_name, out.processed_at).where(
            out.restaurante_id == rid,
            out.processed_at.isnot(None),
            out.status == "delivered",
            out.response_status_code.between(200, 299),
            or_(
                and_(
                    out.event_name == CUSTOMER_NOTICE,
                    out.aggregate_type == "customer_whatsapp",
                    out.aggregate_id == order_id,
                ),
                and_(
                    out.event_name == OPERATOR_NOTICE,
                    out.aggregate_type == "central_whatsapp_operator",
                    out.aggregate_id.in_(launches),
                ),
            ),
        )
    )
    for name, at in notices:
        recipient = "ao cliente" if name == CUSTOMER_NOTICE else "à equipe"
        yield {
            "label": f"Aviso do pedido {recipient} aceito pelo conector WhatsApp",
            "at": _iso(at),
            "actor": None,
        }


def _reviews(db, rid, intent_id):
    reviews = (
        select(Audit.action, Audit.created_at, Usuario.nome)
        .outerjoin(Usuario, and_(Usuario.restaurante_id == rid, Usuario.id == Audit.actor_user_id))
        .where(
            Audit.restaurante_id == rid,
            Audit.action.in_(tuple(_LABELS)),
            Audit.after_data["intent_id"].as_string() == intent_id,
        )
    )
    direct = (
        select(DirectPixReceipt.intent_id, DirectPixReceipt.confirmed_at, Usuario.nome)
        .outerjoin(Usuario, and_(Usuario.restaurante_id == rid, Usuario.id == DirectPixReceipt.confirmed_by))
        .where(DirectPixReceipt.restaurante_id == rid, DirectPixReceipt.intent_id == intent_id)
    )
    for action, at, actor in db.execute(reviews.union_all(direct)):
        yield {"label": _LABELS.get(action, "Extrato bancário conferido"), "at": _iso(at), "actor": actor}


def _items(db, rid, order_id):
    items = db.execute(
        select(Produto.nome, func.count(Item.id))
        .select_from(Item)
        .join(Produto, and_(Produto.restaurante_id == rid, Produto.id == Item.produto_id))
        .where(Item.restaurante_id == rid, Item.comanda_id == order_id)
        .group_by(Produto.id, Produto.nome)
        .order_by(Produto.nome, Produto.id)
    )
    return [{"name": name, "quantity": count} for name, count in items]


def receipt_detail(db: Session, rid: int, intent_id: str, user: Usuario):
    intent = OnlinePaymentIntent
    context = db.execute(
        select(Comanda, intent.external_payment_id)
        .select_from(intent)
        .join(Comanda, and_(Comanda.id == intent.comanda_id, Comanda.restaurante_id == rid))
        .where(intent.restaurante_id == rid, intent.id == intent_id, intent.method == "pix")
    ).one_or_none()
    if not context:
        raise HTTPException(404, "Recebimento Pix não encontrado.")
    order, reference = context
    data = read_receipts(
        db,
        rid,
        ReceiptFilter(comanda_id=order.id),
        offset=0,
        limit=1,
        include_refund_link=permitted(user, "financeiro:exportar_pix")
        and permitted(user, "financeiro:estornar_pix"),
        detail_only=True,
    )
    if not data["items"] or data["items"][0]["id"] != intent_id:
        raise HTTPException(404, "Recebimento Pix não encontrado.")
    receipt = data["items"][0]
    external_id = None
    if (
        receipt["provider"] != "direct_pix"
        and permitted(user, "financeiro:referencia_pix")
        and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}", reference or "")
    ):
        external_id = reference
    customer = None
    if not getattr(user, "is_support_mode", False) and permitted(user, "pedidos:consultar_cliente"):
        customer = order.identificador
    reviews = list(_reviews(db, rid, intent_id))
    status = receipt["status"]
    terminal_at = None
    reason = None
    if status in ("expired", "cancelled", "rejected"):
        # O encerramento operacional é uma evidência local. updated_at não é data de cancelamento.
        if order.online_payment_status == status and order.fechada and order.delivery_status == "recusado":
            terminal_at = _iso(order.fechado_em)
        for entry in reviews:
            if entry["label"] in (
                _LABELS["direct_pix_cancelled_after_review"],
                _LABELS["online_payment_creation_failure_closed"],
            ):
                terminal_at = entry["at"]
                reason = entry["label"]
        if status == "expired":
            reason = "Prazo de pagamento encerrado."
    events = reviews + list(_notices(db, rid, order.id))
    return {
        **receipt,
        "timezone": data["timezone"],
        "customer": customer,
        "items": _items(db, rid, order.id),
        "terminal_at": terminal_at,
        "reason": reason,
        "external_id": external_id,
        "events": sorted(events, key=lambda e: e["at"]),
    }
