from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPIError
from ..database import get_db, require_tenant_id
from ..models import Comanda
from ..security import require_permission
from ..services import ifood_cancellation as service

router = APIRouter(prefix="/comandas", tags=["Pedidos iFood"])
operator = require_permission("pedidos:operar_logistica")


class SelectedReason(BaseModel):
    code: str = Field(min_length=1, max_length=32)


def _order(db, rid, check_id):
    check = db.query(Comanda).filter_by(restaurante_id=rid, id=check_id).with_for_update().first()
    ref = service.order_reference(db, rid, check_id) if check else None
    if ref is None:
        raise HTTPException(404, "Pedido iFood não encontrado.")
    if check.fechada or check.delivery_status in {"recusado", "cancelado", "finalizado"}:
        raise HTTPException(409, "Pedido encerrado. Atualize o Caixa.")
    try:
        service.require_active_binding(db, ref)
    except IfoodAPIError:
        raise HTTPException(409, "O vínculo da loja com o iFood está inativo.") from None
    return ref


@router.get("/{check_id}/ifood/cancelamento")
def reasons(check_id: str, db: Session = Depends(get_db), user=Depends(operator)):
    rid = require_tenant_id()
    ref = _order(db, rid, check_id)
    previous = service.latest_request(db, rid, ref.internal_order_id)
    remote_id = ref.external_order_id
    sync = (ref.raw_payload or {}).get("external_sync", {}).get("commands", {}).get("request_cancellation", {})
    if sync.get("status") in {"sending", "needs_reconciliation"}:
        return {"pending": True, "reasons": [], "message": "Aguardando conciliação do cancelamento com o iFood."}
    if previous and previous.status != "dead_letter":
        return {"pending": True, "reasons": [], "message": "Aguardando confirmação do iFood."}
    db.rollback()
    try:
        options = service.authorized_reasons(service.application_api(), remote_id)
    except IfoodAPIError:
        raise HTTPException(503, "Não foi possível consultar os motivos no iFood. Tente novamente.") from None
    return {"pending": False, "reasons": options}


@router.post("/{check_id}/ifood/cancelamento", status_code=202)
def request_cancellation(check_id: str, selection: SelectedReason, db: Session = Depends(get_db), user=Depends(operator)):
    rid = require_tenant_id()
    ref = _order(db, rid, check_id)
    order_id = ref.internal_order_id
    # The worker checks the current reasons again before sending the official request.
    try:
        service.queue_request(db, ref, check_id, selection.code, str(user.id))
        db.commit()
    except (IntegrityError, ValueError):
        db.rollback()
        if service.latest_request(db, rid, order_id) is None:
            raise
    return {"pending": True}
