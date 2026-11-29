"""Commit-safe queue hints. The monitor always reads actual state over HTTP."""

from sqlalchemy.orm import Session

from ..websocket_manager import manager


def queue_print_monitor_update(db: Session, restaurante_id: int) -> None:
    """Emit at most one internal print hint per tenant in the write transaction."""
    queued = db.info.setdefault("print_monitor_commit_tenants", set())
    if restaurante_id in queued:
        return
    manager.queue_committed_broadcast(
        db, {"event": "print_monitor_updated"}, restaurante_id, target_audience="internal",
    )
    queued.add(restaurante_id)
