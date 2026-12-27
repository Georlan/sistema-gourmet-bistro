"""Recebimentos do restaurante. A exportação usa o recorte integral do histórico."""

from __future__ import annotations

import csv
import io
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..models import Usuario
from ..online_order_control_models import OnlineOrderOperationalAudit
from ..security import require_permission
from ..services.online_payments.receipt_detail import permitted, receipt_detail
from ..services.online_payments.receipts import (
    EXPORT_LIMIT,
    ReceiptFilter,
    connection,
    read_receipts,
)

router = APIRouter(prefix="/payments", tags=["Recebimentos Pix"])
EXPORT_PERMISSION = "financeiro:exportar_pix"


@router.get("/pix-receipts")
def list_receipts(
    response: Response,
    filters: Annotated[ReceiptFilter, Depends()],
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[Usuario, Depends(require_permission("financeiro:consultar_pix"))],
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
):
    response.headers["Cache-Control"] = "private, no-store"
    rid = require_tenant_id()
    can_export = permitted(user, EXPORT_PERMISSION)
    data = read_receipts(
        db,
        rid,
        filters,
        offset=(page - 1) * page_size,
        limit=page_size,
        include_refund_link=can_export and permitted(user, "financeiro:estornar_pix"),
    )
    return dict(**data, connection=connection(db, rid), can_export=can_export, page=page, page_size=page_size)


def _safe_cell(value):
    text = str(value) if value is not None else ""
    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\r", "\n", "\t")):
        return "'" + text
    return text


@router.get("/pix-receipts.csv", response_class=Response)
def export_receipts(
    filters: Annotated[ReceiptFilter, Depends()],
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[Usuario, Depends(require_permission(EXPORT_PERMISSION))],
):
    rid = require_tenant_id()
    data = read_receipts(db, rid, filters, offset=0, limit=EXPORT_LIMIT)
    if data["total"] > EXPORT_LIMIT:
        raise HTTPException(422, "Mais de 10.000 recebimentos. Reduza o período ou refine os filtros.")
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, delimiter=";", quoting=csv.QUOTE_ALL)
    writer.writerow(
        [
            "Criação",
            "Pedido",
            "Provedor",
            "Valor (R$)",
            "Estado",
            "Confirmação",
            "Total estornado confirmado (R$)",
            "Referência mascarada",
            "Turno",
            "Canal",
            "Tarifa informada (R$)",
            "Líquido informado (R$)",
            "Liberação informada",
        ]
    )
    for item in data["items"]:
        writer.writerow(
            map(
                _safe_cell,
                [
                    item["created_at"],
                    item["order_number"],
                    item["provider"],
                    item["amount"].replace(".", ","),
                    item["status"],
                    item["confirmed_at"],
                    item["refunded_amount"].replace(".", ","),
                    item["external_ref"],
                    item["shift_id"],
                    item["channel"],
                    (item["fee_amount"] or "").replace(".", ","),
                    (item["net_amount"] or "").replace(".", ","),
                    item["released_at"],
                ],
            )
        )
    db.add(
        OnlineOrderOperationalAudit(
            restaurante_id=rid,
            actor_user_id=user.id,
            action="pix_receipts_csv",
            reason="Exportação dos recebimentos Pix do restaurante.",
            after_data={
                "filters": filters.model_dump(mode="json", exclude_none=True),
                "timezone": data["timezone"],
                "rows": data["total"],
            },
        )
    )
    db.commit()
    return Response(
        buffer.getvalue().encode("utf-8-sig"),
        media_type="text/csv",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": 'attachment; filename="recebimentos-pix.csv"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/pix-receipts/connection")
def get_connection(
    response: Response,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[Usuario, Depends(require_permission("financeiro:consultar_pix"))],
):
    response.headers["Cache-Control"] = "private, no-store"
    return connection(db, require_tenant_id())


@router.get("/pix-receipts/{intent_id}/detail")
def get_detail(
    response: Response,
    intent_id: Annotated[str, Path(min_length=1, max_length=36)],
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[Usuario, Depends(require_permission("financeiro:consultar_pix"))],
):
    response.headers["Cache-Control"] = "private, no-store"
    return receipt_detail(db, require_tenant_id(), intent_id, user)
