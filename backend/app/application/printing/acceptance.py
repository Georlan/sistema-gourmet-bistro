"""First production print at acceptance: enqueue, record failure and recover."""
import logging

from sqlalchemy.orm import Session

from ...models import PrintJob
from ...online_order_control_models import OnlineOrderOperationalAudit
from ...websocket_manager import manager
from .intent import PrintIntent, PrintSourceType, PrintTrigger
from .service import PrintingApplicationService, UniversalPrintingError


logger = logging.getLogger(__name__)
_FAILED = "first_production_print_failed"
_RECOVERED = "first_production_print_recovered"
_KEY_PREFIX = "aceite:pedido:"


def _production_key(comanda_id: str) -> str:
    return f"{_KEY_PREFIX}{comanda_id}:producao"


def _canonical_jobs(db: Session, restaurant_id: int, ids: list[str]):
    return db.query(PrintJob).filter(
        PrintJob.restaurante_id == restaurant_id,
        PrintJob.source_id.in_(ids),
        PrintJob.document_type == "producao",
        PrintJob.idempotency_key.startswith(_KEY_PREFIX),
        PrintJob.idempotency_key.like(_KEY_PREFIX + PrintJob.source_id + ":producao:%"),
    )


def _audit_state(db: Session, restaurant_id: int, ids: list[str]) -> dict[str, str]:
    order_id = OnlineOrderOperationalAudit.after_data["comanda_id"].as_string()
    rows = db.query(order_id, OnlineOrderOperationalAudit.action).filter(
        OnlineOrderOperationalAudit.restaurante_id == restaurant_id,
        OnlineOrderOperationalAudit.action.in_((_FAILED, _RECOVERED)),
        order_id.in_(ids),
    ).order_by(OnlineOrderOperationalAudit.id.asc())
    return {comanda_id: action for comanda_id, action in rows}


def _record(
    db: Session, restaurant_id: int, comanda_id: str, action: str, operator_id: str | int | None,
) -> None:
    db.add(OnlineOrderOperationalAudit(
        restaurante_id=restaurant_id,
        actor_user_id=str(operator_id) if operator_id is not None else None,
        action=action,
        reason=("A via de produção não entrou na fila." if action == _FAILED else "Via de produção enfileirada."),
        after_data={"comanda_id": comanda_id},
    ))


def load_unqueued_first_prints(db: Session, restaurant_id: int, ids: list[str]) -> set[str]:
    """Batch lookup; absent jobs alone do not establish a failure."""
    if not ids:
        return set()
    failed = {order_id for order_id, action in _audit_state(db, restaurant_id, ids).items() if action == _FAILED}
    if not failed:
        return set()
    queued = {
        row.source_id
        for row in _canonical_jobs(db, restaurant_id, list(failed)).with_entities(PrintJob.source_id).distinct()
    }
    return failed - queued


def _intent(restaurant_id: int, comanda_id: str, requested_by: str, trigger: PrintTrigger) -> PrintIntent:
    return PrintIntent(
        restaurant_id=restaurant_id,
        source_type=PrintSourceType.ORDER,
        source_id=comanda_id,
        trigger=trigger,
        requested_by=requested_by,
        idempotency_key=_production_key(comanda_id),
    )


def try_first_accept_print(
    db: Session, restaurant_id: int, comanda_id: str, requested_by: str, operator_id: str | int | None,
) -> bool:
    """An exception rolls back all print jobs from the attempt, not the order."""
    for attempt in range(2):
        try:
            with db.begin_nested():
                PrintingApplicationService.request_print(
                    db, _intent(restaurant_id, comanda_id, requested_by, PrintTrigger.AUTOMATIC),
                )
            # No jobs without an exception is legitimate (e.g. plan policy).
            return True
        except UniversalPrintingError as exc:
            if attempt == 0 and 500 <= exc.status_code < 600:
                continue
            # Falhas de SQL/renderer podem incluir dados do cliente no texto.
            logger.warning(
                "Falha no Core Universal de Impressão ao aceitar pedido %s "
                "restaurant_id=%s status=%s attempt=%s cause=%s",
                comanda_id, restaurant_id, exc.status_code, attempt + 1,
                type(exc.__cause__ if exc.__cause__ is not None else exc).__name__,
            )
            # A scheduled order may already have queued its first production print.
            if _canonical_jobs(db, restaurant_id, [comanda_id]).with_entities(PrintJob.id).first():
                return True
            _record(db, restaurant_id, comanda_id, _FAILED, operator_id)
            return False
    return False


def recover_first_accept_print(
    db: Session, restaurant_id: int, comanda_id: str, requested_by: str, operator_id: str | int | None,
) -> list[PrintJob]:
    """Called under the order lock; the original job identity survives retries."""
    jobs = _canonical_jobs(db, restaurant_id, [comanda_id]).order_by(PrintJob.id.asc()).all()
    if jobs:
        return jobs
    state = _audit_state(db, restaurant_id, [comanda_id]).get(comanda_id)
    if state == _RECOVERED:
        # History maintenance can remove jobs; do not recreate a recovered copy.
        return []
    if state != _FAILED:
        raise UniversalPrintingError("Este pedido não tem uma via inicial pendente de recuperação.", status_code=409)
    jobs = PrintingApplicationService.request_print(
        db, _intent(restaurant_id, comanda_id, requested_by, PrintTrigger.MANUAL),
    )
    if not jobs:
        raise UniversalPrintingError("A impressão física não está disponível no plano atual.", status_code=403)
    _record(db, restaurant_id, comanda_id, _RECOVERED, operator_id)
    manager.queue_committed_broadcast(db, {"event": "tables_updated"}, restaurant_id)
    return jobs
