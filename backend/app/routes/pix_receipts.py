"""Recebimentos do restaurante. A exportação usa o recorte integral do histórico."""

from __future__ import annotations

import csv
import io
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from ..database import get_db, require_tenant_id
from ..models import Usuario
from ..online_order_control_models import OnlineOrderOperationalAudit
from ..security import ensure_permission, require_permission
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
    user: Annotated[Usuario, Depends(require_permission("caixa:operar"))],
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
):
    response.headers["Cache-Control"] = "private, no-store"
    rid = require_tenant_id()
    try:
        ensure_permission(user, EXPORT_PERMISSION)
        can_export = True
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        can_export = False
    data = read_receipts(
        db, rid, filters, offset=(page - 1) * page_size, limit=page_size, include_refund_link=can_export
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
