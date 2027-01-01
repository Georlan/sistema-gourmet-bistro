"""Evidência local da fila iFood, por vínculo exato. Não é monitor de heartbeat."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from ..models import Comanda, ExternalOrderReference, IfoodInboxEvent, Lancamento, MarketplaceMerchantBinding
from .ifood_channel_settings import _channel_bindings, _normalize_modules, _utc_now
from .marketplace_inbox_consumer import _require_tenant_scope, summarize_inbox_metrics


def _stamp(value: datetime | None) -> str | None:
    return _utc_now(value).isoformat() if value is not None else None


def operational_snapshot(
    db: Session, *, restaurant_id: int, now: datetime | None = None,
) -> dict[str, Any]:
    """Somente SELECT; sem inicializar regras, chamar provedor ou executar fila.

    Os eventos e referências legados não carregam ambiente ou geração do vínculo.
    Separar a configuração TEST/comercial não transforma seu histórico em prova
    do ambiente atual, nem uma referência persistida em confirmação do Kanban.
    """
    _require_tenant_scope(db, restaurant_id)
    moment = _utc_now(now)
    result = {
        "checked_at": moment.isoformat(),
        "authorization_state": "not_connected",
        "binding_environment": None,
        "worker_status": "not_proven",
        "evidence_environment": "unverified",
        "last_received_at": None,
        "last_acknowledged_at": None,
        "last_reference_at": None,
        "last_linked_order_at": None,
        "queue": None,
        "window_metrics": None,
    }
    rows = _channel_bindings(db, restaurant_id, refresh=True)
    if len(rows) != 1:
        if rows:
            result["authorization_state"] = "ambiguous"
        return result
    binding: MarketplaceMerchantBinding = rows[0]
    if binding.environment not in {"test", "production"}:
        result["authorization_state"] = "action_required"
        return result
    result["binding_environment"] = binding.environment
    state = str(binding.authorization_status)
    modules = _normalize_modules(binding.authorized_modules)
    if state == "pending":
        result["authorization_state"] = "pending"
        return result
    if state != "authorized" or not (modules["events"] and modules["order"]):
        result["authorization_state"] = "action_required"
        return result
    if not binding.active:
        result["authorization_state"] = "authorized_inactive"
        return result
    binding_revision = (binding.id, binding.merchant_id, binding.environment)
    result["authorization_state"] = "authorized"
    # Never use last_sync_error verbatim: it is not an audited public error field.
    result["binding_issue_reported"] = bool(binding.last_sync_error)

    events = db.query(IfoodInboxEvent).filter(
        IfoodInboxEvent.restaurante_id == restaurant_id,
        IfoodInboxEvent.merchant_id == binding.merchant_id,
    )
    received, acknowledged = events.with_entities(
        func.max(IfoodInboxEvent.received_at), func.max(IfoodInboxEvent.acknowledged_at),
    ).one()
    aggregate = events.with_entities(
        IfoodInboxEvent.processing_status,
        func.count(),
        func.sum(case((IfoodInboxEvent.attempts > 0, 1), else_=0)),
        func.min(IfoodInboxEvent.received_at),
    ).group_by(IfoodInboxEvent.processing_status).all()
    by_status = {status: (count, attempted, oldest) for status, count, attempted, oldest in aggregate}
    pending, retries, oldest = by_status.get("pending", (0, 0, None))
    def count(status: str) -> int:
        return int(by_status.get(status, (0,))[0])

    references = db.query(ExternalOrderReference).filter(
        ExternalOrderReference.restaurante_id == restaurant_id,
        ExternalOrderReference.provider == "ifood",
        ExternalOrderReference.merchant_id == binding.merchant_id,
    )
    last_reference = references.with_entities(func.max(ExternalOrderReference.created_at)).scalar()
    # Current marketplace references target the launch ID, not the check ID.
    # Preserve explicitly supported legacy direct check references only when
    # there is no matching launch in the tenant. Both joins require same tenant.
    last_order = references.outerjoin(
        Lancamento,
        and_(
            Lancamento.id == ExternalOrderReference.internal_order_id,
            Lancamento.restaurante_id == ExternalOrderReference.restaurante_id,
        ),
    ).join(
        Comanda,
        and_(
            Comanda.restaurante_id == ExternalOrderReference.restaurante_id,
            or_(
                Comanda.id == Lancamento.comanda_id,
                and_(Lancamento.id.is_(None), Comanda.id == ExternalOrderReference.internal_order_id),
            ),
        ),
    ).with_entities(func.max(Comanda.criado_em)).scalar()
    metrics = summarize_inbox_metrics(
        db, restaurant_id=restaurant_id, merchant_id=binding.merchant_id, now=moment,
    )
    # A concurrent disconnect/rebind should not return history as the new binding.
    current = _channel_bindings(db, restaurant_id, refresh=True)
    if (
        len(current) != 1
        or (current[0].id, current[0].merchant_id, current[0].environment) != binding_revision
        or not current[0].active
        or current[0].authorization_status != "authorized"
        or not all(_normalize_modules(current[0].authorized_modules)[key] for key in ("events", "order"))
    ):
        result.update(authorization_state="changed", binding_environment=None)
        result.pop("binding_issue_reported", None)
        return result
    result["binding_issue_reported"] = bool(current[0].last_sync_error)
    result.update(
        last_received_at=_stamp(received),
        last_acknowledged_at=_stamp(acknowledged),
        last_reference_at=_stamp(last_reference),
        last_linked_order_at=_stamp(last_order),
        queue={
            "pending_count": int(pending),
            "retry_pending_count": int(retries or 0),
            "processing_count": count("processing"),
            "needs_review_count": count("needs_review"),
            "dead_letter_count": count("dead_letter"),
            "oldest_pending_age_seconds": max(0, int((moment - _utc_now(oldest)).total_seconds())) if oldest else None,
        },
        window_metrics=metrics,
    )
    return result
