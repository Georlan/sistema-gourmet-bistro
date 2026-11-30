from __future__ import annotations

import datetime
from uuid import uuid4
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..application.printing import (
    PrintAction,
    PrintIntent,
    PrintSourceType,
    PrintingApplicationService,
    UniversalPrintingError,
)
from ..application.printing.diagnostics import (
    COMPACT_TEST_PRINT_SOURCE_TYPE,
    render_compact_print_test,
)
from ..database import get_db, require_tenant_id
from ..models import PrintAgentToken, PrintJob, Usuario
from ..security import ensure_permission, get_current_user, require_permission
from ..services.plan_entitlements import (
    ENTITLEMENT_PRINTING,
    require_plan_entitlement,
)
from ..waiter_permissions import require_waiter_permission
from ..services.print_monitor_events import queue_print_monitor_update
from .print_agents import _agent_printer_state


router = APIRouter(prefix="/impressao", tags=["Impressão"])


def _require_physical_printing(db: Session, restaurante_id: int) -> None:
    require_plan_entitlement(
        db,
        restaurante_id,
        ENTITLEMENT_PRINTING,
        detail="A impressão física não está disponível no plano atual.",
    )


def _require_local_print_agent(
    db: Session,
    restaurante_id: int,
    agent_id: Optional[str],
) -> PrintAgentToken:
    agent_id_clean = (agent_id or "").strip()
    if not agent_id_clean:
        raise HTTPException(
            status_code=400,
            detail="Computador de impressão não identificado.",
        )
    local_agent = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == restaurante_id,
            PrintAgentToken.agent_id == agent_id_clean,
            PrintAgentToken.ativo == True,
        )
        .with_for_update(read=True)
        .first()
    )
    if not local_agent:
        raise HTTPException(
            status_code=404,
            detail="O KÔMA Print deste computador não está registrado neste restaurante.",
        )
    return local_agent


class UniversalPrintRequest(BaseModel):
    source_type: PrintSourceType
    source_id: str = Field(min_length=1, max_length=128)
    action: PrintAction = PrintAction.PRINT
    table_id: Optional[int] = Field(default=None, gt=0)
    values_only: bool = False
    courier_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    quantity_added: int = Field(default=0, ge=0, le=999)
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=180)


def _authorize_universal_print(
    db: Session,
    current_user: Usuario,
    source_type: PrintSourceType,
) -> None:
    if source_type == PrintSourceType.CASH_SHIFT:
        ensure_permission(current_user, "caixa:operar")
        return
    require_waiter_permission(db, current_user, "perm_garcom_print")


def _execute_print(
    db: Session,
    current_user: Usuario,
    payload: UniversalPrintRequest,
) -> list:
    _authorize_universal_print(db, current_user, payload.source_type)
    restaurante_id = require_tenant_id()
    _require_physical_printing(db, restaurante_id)
    try:
        jobs = PrintingApplicationService.request_print(
            db,
            PrintIntent(
                restaurant_id=restaurante_id,
                source_type=payload.source_type,
                source_id=payload.source_id,
                action=payload.action,
                table_id=payload.table_id,
                values_only=payload.values_only,
                requested_by=current_user.nome,
                courier_name=payload.courier_name,
                quantity_added=payload.quantity_added,
                idempotency_key=payload.idempotency_key,
            ),
        )
        db.commit()
    except UniversalPrintingError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except Exception as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Não foi possível processar a impressão solicitada.",
        ) from exc

    if not jobs:
        if (
            payload.source_type == PrintSourceType.ITEM
            and payload.action == PrintAction.ITEM_CHANGE
        ):
            return []
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A impressão física não está disponível no plano atual.",
        )
    return jobs


@router.post("", status_code=status.HTTP_200_OK)
def imprimir_universal(
    payload: UniversalPrintRequest,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
):
    """Entrada canônica para qualquer solicitação interna de impressão.

    A rota recebe somente intenção/origem. O Core de Impressão resolve regra,
    motor, snapshot, documento, destino e PrintJob. URLs antigas permanecem
    temporariamente somente como aliases sem lógica própria enquanto o frontend
    termina a migração.
    """
    jobs = _execute_print(db, current_user, payload)
    return {
        "status": "success",
        "detail": (
            "Impressão enviada para a fila."
            if jobs
            else "Nenhuma via necessária para esta intenção."
        ),
        "job_ids": [job.id for job in jobs],
        "jobs": [
            {
                "id": job.id,
                "document_type": job.document_type,
                "destination": job.destination,
                "source_type": job.source_type,
                "source_id": job.source_id,
            }
            for job in jobs
        ],
    }


# Old tabs may call these paths until Cloudflare serves the new UI. They
# deliberately print the same short sample rather than the retired long jobs.
@router.post("/teste-extremo-garcom", deprecated=True, include_in_schema=False)
@router.post("/teste-extremo-cardapio", deprecated=True, include_in_schema=False)
@router.post("/teste")
def imprimir_teste_compacto(
    agent_id: Optional[str] = None,
    db: Session = Depends(get_db),
    _current_user: Usuario = Depends(require_permission("impressao:administrar")),
):
    """Verifica o trajeto até o agente local com uma amostra de duas linhas."""
    restaurante_id = require_tenant_id()
    _require_physical_printing(db, restaurante_id)
    local_agent = _require_local_print_agent(db, restaurante_id, agent_id)
    now = datetime.datetime.now(datetime.timezone.utc)
    agent_state = _agent_printer_state(local_agent, now)
    if not agent_state["online"] or not agent_state["printer_dispatchable"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conecte uma impressora neste computador antes de imprimir o teste.",
        )
    source_id = str(uuid4())
    job = PrintJob(
        restaurante_id=restaurante_id,
        document_type="producao",
        destination="COZINHA",
        source_type=COMPACT_TEST_PRINT_SOURCE_TYPE,
        source_id=source_id,
        payload_text=render_compact_print_test(),
        status="pending",
        agent_id=local_agent.agent_id,
        idempotency_key=f"teste-impressao:{source_id}",
    )
    db.add(job)
    db.flush()
    response = {
        "status": "enqueued",
        "detail": "Teste enviado para a fila.",
        "job_id": job.id,
        "source_id": source_id,
        "destination": job.destination,
    }
    queue_print_monitor_update(db, restaurante_id)
    db.commit()
    return response


@router.post(
    "/caixa/turnos/{turno_id}/comprovante",
    status_code=status.HTTP_200_OK,
)
def imprimir_comprovante_fechamento_caixa(
    turno_id: int,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("caixa:operar")),
):
    """Alias compatível do fechamento para a entrada universal."""
    jobs = _execute_print(
        db,
        current_user,
        UniversalPrintRequest(
            source_type=PrintSourceType.CASH_SHIFT,
            source_id=str(turno_id),
            action=PrintAction.CLOSING,
        ),
    )
    return {
        "status": "success",
        "detail": "Comprovante de fechamento enviado para a fila de impressão.",
        "job_id": jobs[0].id,
    }
