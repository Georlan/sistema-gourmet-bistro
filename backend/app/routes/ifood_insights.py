"""Leituras administrativas sob demanda. Sem publicação de avaliações ou acesso à produção."""

from dataclasses import asdict
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPIError
from ..adapters.orders.ifood_insights import IfoodTestInsights, Review
from ..database import get_db, require_tenant_id
from ..security import require_permission
from ..services.ifood_pilot import IfoodPilotBlocked
from ..services.ifood_sandbox import read_scoped

router = APIRouter(
    prefix="/api/integracoes/canais/ifood",
    tags=["Integrações Canais"],
    dependencies=[Depends(require_permission("configuracoes:administrar"))],
)


def _snapshot(response: Response, db: Session, module: str, page: int):
    response.headers["Cache-Control"] = "private, no-store"

    def read(api, mid):
        reader = IfoodTestInsights(api, mid)
        return reader.reviews(page=page) if module == "review" else reader.yesterday(page=page)

    try:
        result = read_scoped(db, require_tenant_id(), module, read)
    except IfoodPilotBlocked:
        raise HTTPException(403, "Confira o vínculo da loja de teste e a autorização do módulo.") from None
    except IfoodAPIError as exc:
        if exc.status == 429:
            raise HTTPException(
                429, "Aguarde antes de repetir a consulta.", headers={"Retry-After": exc.retry_after or "30"},
            ) from None
        if exc.status in (401, 403):
            raise HTTPException(403, "Confira as permissões da loja no iFood.") from None
        raise HTTPException(502, "Não foi possível confirmar os dados no iFood.") from None

    rows = [
        {**asdict(row), "suggested_reply": row.suggested_reply()} if isinstance(row, Review) else asdict(row)
        for row in result.rows
    ]
    return {
        "environment": "test",
        "checked_at": datetime.now(UTC),
        "period": "D-1" if result.reference_date else None,
        "reference_date": result.reference_date,
        "page": result.page,
        "pages": result.pages,
        "total_rows": result.total_rows,
        "rows": rows,
    }


@router.get("/reviews")
def reviews(response: Response, db: Annotated[Session, Depends(get_db)], page: Annotated[int, Query(ge=1)] = 1):
    return _snapshot(response, db, "review", page)


@router.get("/analytics")
def analytics(response: Response, db: Annotated[Session, Depends(get_db)], page: Annotated[int, Query(ge=1)] = 1):
    return _snapshot(response, db, "analytics", page)
