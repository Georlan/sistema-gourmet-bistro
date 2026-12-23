"""Despachador assíncrono e resiliente de eventos da IntegrationOutbox com claim transacional em duas fases."""

from __future__ import annotations

from contextlib import nullcontext
import datetime
import json
import logging
import uuid
from collections import deque
from typing import Any, Callable, Optional
import httpx
from sqlalchemy import and_, case, or_
from sqlalchemy.orm import Session

from ...database import tenant_session_scope
from ...models import ConfiguracaoRestaurante, IntegrationOutbox
from .signer import build_webhook_headers

logger = logging.getLogger("koma.outbox.dispatcher")

DEFAULT_TIMEOUT_SECONDS = 5.0
DEFAULT_STALE_TIMEOUT_SECONDS = 120
DEFAULT_BATCH_SIZE = 20


def _calculate_backoff_seconds(attempts: int) -> int:
    """Calcula backoff exponencial: 10s, 20s, 40s, 80s, até o teto de 1h."""
    return min(3600, (2 ** max(1, attempts)) * 5)


def recover_stale_outbox_claims(
    db: Session,
    *,
    stale_timeout_seconds: int = DEFAULT_STALE_TIMEOUT_SECONDS,
    restaurant_id: Optional[int] = None,
) -> int:
    """Recupera eventos que ficaram presos em 'processing' devido a crash ou interrupção do worker."""
    now = datetime.datetime.now(datetime.timezone.utc)
    cutoff = now - datetime.timedelta(seconds=stale_timeout_seconds)

    query = (
        db.query(IntegrationOutbox)
        .filter(
            IntegrationOutbox.status == "processing",
            or_(
                IntegrationOutbox.locked_at.is_(None),
                IntegrationOutbox.locked_at <= cutoff,
            ),
        )
    )
    if restaurant_id is not None:
        query = query.filter(IntegrationOutbox.restaurante_id == restaurant_id)

    stale_events = query.all()
    count = len(stale_events)
    if count > 0:
        for ev in stale_events:
            if ev.event_name in {"koma.whatsapp.order_created", "koma.whatsapp.central_operator_order", "koma.whatsapp.customer_status", "koma.whatsapp.campaign"} and ev.attempts > 0:
                ev.status = "dead_letter"
                ev.last_error = "Tentativa incerta após interrupção; reenvio automático bloqueado."
                ev.locked_at = None
                ev.locked_by = None
                ev.processed_at = now
                continue
            ev.status = "failed" if ev.attempts > 0 else "pending"
            ev.last_error = f"Stale claim recovered (locked > {stale_timeout_seconds}s)"
            ev.locked_at = None
            ev.locked_by = None
        db.commit()
        logger.warning("[OUTBOX RECOVERY] %d eventos presos em 'processing' foram recuperados para nova tentativa.", count)

    return count


def renew_outbox_claim_lease(
    db: Session,
    outbox_id: str,
    worker_id: Optional[str] = None,
) -> bool:
    """Renova atômica e imediatamente o lease do claim antes de disparar a requisição HTTP."""
    now = datetime.datetime.now(datetime.timezone.utc)
    query = db.query(IntegrationOutbox).filter(
        IntegrationOutbox.id == outbox_id,
        IntegrationOutbox.status == "processing",
    )
    if worker_id is not None:
        query = query.filter(IntegrationOutbox.locked_by == worker_id)

    rows_affected = query.update({"locked_at": now}, synchronize_session=False)
    db.commit()
    return rows_affected > 0


def _whatsapp_priority(event) -> int:
    if event.event_name == "koma.whatsapp.central_operator_order":
        return 0
    if event.event_name == "koma.whatsapp.customer_status":
        kind = (event.payload or {}).get("kind") if isinstance(event.payload, dict) else None
        if kind == "customer_cancelled":
            return 1
        if kind == "customer_received":
            return 3
    return 4 if event.event_name == "koma.whatsapp.campaign" else 2


def fair_claim_candidates(events, batch_size: int):
    """Interleave tenants within each priority while preserving FIFO per tenant.

    Candidate selection remains bounded and SKIP LOCKED; this is best-effort
    fairness, not a global guarantee when one tenant fills the candidate pool.
    """
    if batch_size <= 0:
        return []
    by_priority = {}
    for ev in events:
        by_priority.setdefault(_whatsapp_priority(ev), {}).setdefault(
            ev.restaurante_id, deque(),
        ).append(ev)
    selected = []
    for level in sorted(by_priority):
        by_tenant = by_priority[level]
        while any(by_tenant.values()) and len(selected) < batch_size:
            for queue in by_tenant.values():
                if queue and len(selected) < batch_size:
                    selected.append(queue.popleft())
        if len(selected) >= batch_size:
            break
    return selected


def claim_outbox_batch(
    db: Session,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    worker_id: Optional[str] = None,
    restaurant_id: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Fase 1: claim curto com SKIP LOCKED; HTTP fica fora de locks de banco."""
    now = datetime.datetime.now(datetime.timezone.utc)
    wid = worker_id or f"worker-{uuid.uuid4().hex[:8]}"

    query = (
        db.query(IntegrationOutbox)
        .filter(
            IntegrationOutbox.status.in_(["pending", "failed"]),
            or_(
                IntegrationOutbox.next_retry_at.is_(None),
                IntegrationOutbox.next_retry_at <= now,
            ),
        )
    )
    if restaurant_id is not None:
        query = query.filter(IntegrationOutbox.restaurante_id == restaurant_id)

    # Keep the restaurant alert ahead of its optional customer notices.
    customer_notice = IntegrationOutbox.event_name == "koma.whatsapp.customer_status"
    priority = case(
        (IntegrationOutbox.event_name == "koma.whatsapp.central_operator_order", 0),
        (and_(customer_notice, IntegrationOutbox.payload["kind"].as_string() == "customer_cancelled"), 1),
        (and_(customer_notice, IntegrationOutbox.payload["kind"].as_string() == "customer_received"), 3),
        (IntegrationOutbox.event_name == "koma.whatsapp.campaign", 4),
        else_=2,
    )
    # Bounded over-fetch gives other tenants a slot even under a busy restaurant.
    # Keep the existing SQL priority and FIFO, then round-robin within each tier.
    candidate_limit = batch_size if restaurant_id is not None else min(400, max(batch_size, batch_size * 6))
    query = query.order_by(priority, IntegrationOutbox.created_at.asc()).limit(candidate_limit)

    try:
        events = query.with_for_update(skip_locked=True).all()
    except Exception:
        events = query.all()

    snapshots: list[dict[str, Any]] = []
    if not events:
        return snapshots

    events = fair_claim_candidates(events, batch_size)
    for ev in events:
        snapshots.append({
            "id": ev.id,
            "restaurante_id": ev.restaurante_id,
            "event_id": ev.event_id,
            "event_name": ev.event_name,
            "aggregate_type": ev.aggregate_type,
            "aggregate_id": ev.aggregate_id,
            "payload": ev.payload,
            "attempts": ev.attempts,
            "max_attempts": ev.max_attempts,
            "created_at": ev.created_at,
            "locked_by": wid,
        })
        ev.status = "processing"
        ev.locked_at = now
        ev.locked_by = wid

    db.commit()
    return snapshots


def settle_outbox_event(
    db: Session,
    outbox_id: str,
    *,
    status: str,
    attempts: Optional[int] = None,
    next_retry_at: Optional[datetime.datetime] = None,
    response_status_code: Optional[int] = None,
    last_error: Optional[str] = None,
    worker_id: Optional[str] = None,
) -> bool:
    """Fase 3: liquidação curta após a tentativa de entrega."""
    query = db.query(IntegrationOutbox).filter(IntegrationOutbox.id == outbox_id)
    if worker_id is not None:
        query = query.filter(IntegrationOutbox.locked_by == worker_id)

    record = query.first()
    if not record:
        logger.warning("[OUTBOX SETTLE] Registro %s não encontrado ou posse expirada ao liquidar.", outbox_id)
        return False
    if record.status in {"delivered", "dead_letter"}:
        return False

    now = datetime.datetime.now(datetime.timezone.utc)
    record.status = status
    record.locked_at = None
    record.locked_by = None
    record.last_error = last_error
    if response_status_code is not None:
        record.response_status_code = response_status_code
    if attempts is not None:
        record.attempts = attempts
    if next_retry_at is not None:
        record.next_retry_at = next_retry_at
    if status in {"delivered", "dead_letter"}:
        record.processed_at = now
    if record.event_name in {"koma.whatsapp.central_operator_order", "koma.whatsapp.customer_status", "koma.whatsapp.campaign"}:
        from ..whatsapp_usage import record_outcome
        if status == "delivered":
            outcome = "accepted"  # Evolution 2xx, not handset delivery.
        elif status == "dead_letter":
            outcome = "discarded"
        elif status == "failed":
            outcome = "deferred" if (
                (last_error or "").startswith(("Remetente central em pausa", "Limite de vazão", "Campanha aguardando"))
            ) else "failed"
        else:
            outcome = ""
        if outcome:
            record_outcome(db, int(record.restaurante_id), outcome)

    db.commit()
    return True


def _settle_dispatch_failure(
    db: Session,
    snapshot: dict[str, Any],
    exc: Exception,
    *,
    response_status_code: Optional[int] = None,
    force_retry: bool = False,
) -> None:
    """Aplica a mesma política de retry/dead-letter a webhooks e push interno."""
    now = datetime.datetime.now(datetime.timezone.utc)
    new_attempts = int(snapshot["attempts"]) + 1
    max_attempts = int(snapshot["max_attempts"])
    outbox_id = str(snapshot["id"])
    worker_id = snapshot.get("locked_by")

    if not force_retry and new_attempts >= max_attempts:
        logger.error(
            "[OUTBOX DEAD LETTER] Evento %s (%s) atingiu limite de %d tentativas: %s",
            snapshot["event_id"], snapshot["event_name"], max_attempts, exc,
        )
        settle_outbox_event(
            db,
            outbox_id,
            status="dead_letter",
            attempts=new_attempts,
            response_status_code=response_status_code,
            last_error=str(exc)[:500],
            worker_id=worker_id,
        )
        return

    delay = _calculate_backoff_seconds(new_attempts)
    next_retry = now + datetime.timedelta(seconds=delay)
    logger.warning(
        "[OUTBOX RETRY] Evento %s falhou (tentativa %d/%d). Próximo retry em %ds: %s",
        snapshot["event_id"], new_attempts, max_attempts, delay, exc,
    )
    settle_outbox_event(
        db,
        outbox_id,
        status="failed",
        attempts=new_attempts,
        next_retry_at=next_retry,
        response_status_code=response_status_code,
        last_error=str(exc)[:500],
        worker_id=worker_id,
    )


_MARKETPLACE_OUTBOUND_EVENTS = {
    "koma.order.accepted": ("confirm", {"CONFIRMED", "PREPARATION_STARTED", "SEPARATION_STARTED", "READY_TO_PICKUP", "DISPATCHED", "CONCLUDED"}),
    "koma.order.preparing": ("start_preparation", {"PREPARATION_STARTED", "SEPARATION_STARTED", "READY_TO_PICKUP", "DISPATCHED", "CONCLUDED"}),
    "koma.order.ready": ("ready_to_pickup", {"READY_TO_PICKUP", "DISPATCHED", "CONCLUDED"}),
    "koma.order.dispatched": ("dispatch", {"DISPATCHED", "CONCLUDED"}),
    "koma.order.rejected": ("request_cancellation", {"CANCELLED", "CANCELLATION_REQUESTED"}),
    "koma.order.cancelled": ("request_cancellation", {"CANCELLED", "CANCELLATION_REQUESTED"}),
}


def _await_ifood_confirmation(db: Session, snapshot: dict[str, Any]) -> bool:
    # In production the immutable order detail is not a status probe. Re-check
    # the durable command after backoff, without repeating any external request.
    db.rollback()
    _settle_dispatch_failure(
        db, snapshot, RuntimeError("iFood: aguardando evento oficial de confirmação"), force_retry=True,
    )
    return False


def dispatch_marketplace_outbound_event(
    db: Session,
    snapshot: dict[str, Any],
    *,
    api_factory: Optional[Callable[[], Any]] = None,
    status_fetcher: Optional[Callable[[str, str], str]] = None,
) -> Optional[bool]:
    """Despacha ou reconcilia mutações externas sem reenvio duplicado em caso de timeout."""
    event_name = str(snapshot.get("event_name") or "")
    spec = _MARKETPLACE_OUTBOUND_EVENTS.get(event_name)
    if spec is None or api_factory is None:
        return None

    command, expected_statuses = spec
    rid = int(snapshot["restaurante_id"])
    outbox_id = str(snapshot["id"])
    worker_id = snapshot.get("locked_by")

    from ..marketplace_outbound_sync import MarketplaceOutboundSyncService
    from ...adapters.orders.ifood_api import IfoodAPIError

    with tenant_session_scope(db, rid):
        ref = MarketplaceOutboundSyncService.find_external_reference(
            db, restaurant_id=rid, snapshot=snapshot,
        )
        if ref is None:
            db.rollback()
            return None

        meta = dict(ref.raw_payload) if isinstance(ref.raw_payload, dict) else {}
        sync = meta.get("external_sync") or {}
        commands = sync.get("commands") or {}
        cmd_state = (commands.get(command) or {}).get("status")

        if ref.provider == "ifood":
            from ..ifood_cancellation import require_active_binding
            try:
                pilot = require_active_binding(db, ref)
            except IfoodAPIError as exc:
                db.rollback()
                settle_outbox_event(db, outbox_id, status="dead_letter",
                                    last_error=str(exc), worker_id=worker_id)
                return False
            if pilot.environment == "production" and cmd_state in {"sending", "needs_reconciliation"}:
                return _await_ifood_confirmation(db, snapshot)
        api = api_factory()
        if cmd_state in {"sending", "needs_reconciliation"}:
            fetcher = status_fetcher
            if fetcher is None:
                def fetcher(provider: str, external_order_id: str) -> str:
                    if provider == "ifood":
                        order_data = api.get_order(uuid.UUID(external_order_id), merchant_id=uuid.UUID(ref.merchant_id))
                    else:
                        order_data = api.get_order(external_order_id)
                    return str((order_data or {}).get("orderStatus") or (order_data or {}).get("status") or "")
            try:
                reconciled = MarketplaceOutboundSyncService.reconcile_pending_command(
                    db,
                    ref=ref,
                    command=command,
                    fetch_external_status=fetcher,
                    expected_external_statuses=expected_statuses,
                )
            except Exception as exc:
                db.rollback()
                # Consulta inconclusiva mantém a pendência; não converte em dead_letter.
                _settle_dispatch_failure(db, snapshot, exc, force_retry=True)
                return False

            if reconciled == "confirmed":
                settle_outbox_event(
                    db,
                    outbox_id,
                    status="delivered",
                    response_status_code=200,
                    last_error=None,
                    worker_id=worker_id,
                )
                return True

            _settle_dispatch_failure(
                db,
                snapshot,
                RuntimeError(f"Reconciliação inconclusiva para {command}; mantendo pendência."),
                force_retry=True,
            )
            return False

        try:
            result = MarketplaceOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=api)
        except Exception as exc:
            db.rollback()
            is_ambiguous = isinstance(exc, (TimeoutError, httpx.TimeoutException)) or (
                isinstance(exc, IfoodAPIError) and (exc.status is None or exc.status >= 500 or exc.status == 409)
            )
            if isinstance(exc, IfoodAPIError) and exc.status in {400, 403, 404, 422}:
                settle_outbox_event(
                    db,
                    outbox_id,
                    status="dead_letter",
                    response_status_code=exc.status,
                    last_error=str(exc)[:500],
                    worker_id=worker_id,
                )
                return False
            _settle_dispatch_failure(
                db,
                snapshot,
                exc,
                response_status_code=getattr(exc, "status", None),
                force_retry=is_ambiguous,
            )
            return False

        if result.get("handled"):
            settle_outbox_event(
                db,
                outbox_id,
                status="delivered",
                response_status_code=204 if result.get("skipped") else 202,
                last_error=None,
                worker_id=worker_id,
            )
            return True
        return None


def dispatch_single_claimed_snapshot(
    db: Session,
    snapshot: dict[str, Any],
    *,
    client: Optional[httpx.Client] = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    marketplace_api_factory: Optional[Callable[[], Any]] = None,
    marketplace_status_fetcher: Optional[Callable[[str, str], str]] = None,
) -> bool:
    """Fase 2: entrega HTTP/Web Push completamente fora do lock de claim."""
    rid = snapshot["restaurante_id"]
    outbox_id = snapshot["id"]
    worker_id = snapshot.get("locked_by")

    if not renew_outbox_claim_lease(db, outbox_id, worker_id):
        logger.warning(
            "[OUTBOX LEASE ABORT] Claim %s não pertence mais ao worker %s ou expirou. Abortando envio duplicado.",
            outbox_id,
            worker_id,
        )
        return False

    outbound_handled = dispatch_marketplace_outbound_event(
        db,
        snapshot,
        api_factory=marketplace_api_factory,
        status_fetcher=marketplace_status_fetcher,
    )
    if outbound_handled is not None:
        return outbound_handled

    event_name = snapshot.get("event_name")
    # Reuse the standard claim, retries and settlement. Disabled pilots and
    # ordinary KÔMA orders keep the previous dispatch path.
    if event_name in {
        "koma.ifood.cancellation_requested", "koma.order.accepted",
        "koma.order.preparing", "koma.order.ready", "koma.order.dispatched",
        "koma.order.rejected", "koma.order.cancelled",
    }:
        from ..ifood_cancellation import application_api, require_active_binding
        from ..ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
        from ..marketplace_outbound_sync import IfoodOutboundSyncService
        from ...adapters.orders.ifood_api import IfoodAPIError

        dedicated = event_name == "koma.ifood.cancellation_requested"
        try:
            pilot = IfoodPilotConfig.from_environment()
        except IfoodPilotBlocked:
            pilot = None
        pilot_matches = pilot is not None and pilot.restaurant_id == rid
        scope = tenant_session_scope(db, int(rid)) if dedicated or pilot_matches else nullcontext()
        with scope:
            try:
                if pilot_matches and pilot is not None:
                    ref = IfoodOutboundSyncService.find_external_reference(
                        db, restaurant_id=rid, snapshot=snapshot,
                    )
                    if ref is not None:
                        if ref.merchant_id != str(pilot.merchant_id):
                            raise IfoodAPIError("outbound", "merchant_outside_pilot", status=409)
                        payload = snapshot.get("payload") or {}
                        if isinstance(payload, dict) and payload.get("external_origin") == "ifood":
                            db.rollback()
                            if dedicated:
                                settle_outbox_event(
                                    db, outbox_id, status="delivered",
                                    response_status_code=204, worker_id=worker_id,
                                )
                                return True
                        else:
                            require_active_binding(db, ref)
                            command, expected_statuses = (
                                ("request_cancellation", {"CANCELLED", "CANCELLATION_REQUESTED"})
                                if dedicated else _MARKETPLACE_OUTBOUND_EVENTS[event_name]
                            )
                            meta = ref.raw_payload if isinstance(ref.raw_payload, dict) else {}
                            command_state = ((meta.get("external_sync") or {}).get("commands") or {}).get(command, {})
                            uncertain = command_state.get("status") in {"sending", "needs_reconciliation"}
                            if uncertain and pilot.environment == "production":
                                return _await_ifood_confirmation(db, snapshot)
                            api = application_api()
                            if uncertain:
                                def fetch_status(_provider: str, external_order_id: str) -> str:
                                    detail = api.get_order(uuid.UUID(external_order_id), merchant_id=pilot.merchant_id)
                                    status = str(detail.get("orderStatus") or detail.get("status") or "").strip().upper()
                                    return status if status in expected_statuses else ""

                                try:
                                    reconciled = IfoodOutboundSyncService.reconcile_pending_command(
                                        db, ref=ref, command=command, fetch_external_status=fetch_status,
                                        expected_external_statuses=expected_statuses,
                                    )
                                except (IfoodAPIError, httpx.RequestError, ValueError):
                                    db.rollback()
                                    reconciled = None
                                if reconciled == "confirmed":
                                    settle_outbox_event(
                                        db, outbox_id, status="delivered", response_status_code=200, worker_id=worker_id,
                                    )
                                    return True
                                _settle_dispatch_failure(
                                    db, snapshot, RuntimeError("iFood: confirmação externa inconclusiva"),
                                    force_retry=True,
                                )
                                return False
                            db.rollback()
                            result = IfoodOutboundSyncService.dispatch_snapshot(db, snapshot=snapshot, api=api)
                            if not result.get("handled"):
                                raise IfoodAPIError("outbound", result["reason"], status=409)
                            settle_outbox_event(
                                db, outbox_id, status="delivered",
                                response_status_code=202, worker_id=worker_id,
                            )
                            return True
                    elif dedicated:
                        raise IfoodAPIError("outbound", "ifood_reference_required", status=409)
                elif dedicated:
                    raise IfoodAPIError("outbound", "pilot_not_enabled_for_tenant", status=409)
            except IfoodPilotBlocked:
                db.rollback()
                settle_outbox_event(db, outbox_id, status="dead_letter",
                                    last_error="iFood: pilot_scope_blocked", worker_id=worker_id)
                return False
            except IfoodAPIError as exc:
                db.rollback()
                ambiguous_mutation = exc.operation in {
                    "confirm", "start_preparation", "ready_to_pickup", "dispatch", "request_cancellation",
                } and (exc.status is None or exc.status >= 500 or exc.status == 409)
                if ambiguous_mutation and exc.reason != "ifood_schedule_not_due_or_invalid":
                    _settle_dispatch_failure(db, snapshot, exc, response_status_code=exc.status, force_retry=True)
                elif exc.status in {400, 401, 403, 404, 409, 422}:
                    settle_outbox_event(db, outbox_id, status="dead_letter", last_error=str(exc), worker_id=worker_id)
                else:
                    _settle_dispatch_failure(db, snapshot, exc, response_status_code=exc.status)
                return False

    if snapshot.get("event_name") == "koma.staff_push.order_created":
        try:
            from ..staff_push import dispatch_staff_push
            with tenant_session_scope(db, int(rid)):
                dispatch_staff_push(db, snapshot)
            settle_outbox_event(db, outbox_id, status="delivered", response_status_code=204,
                last_error=None, worker_id=worker_id)
            return True
        except Exception as exc:
            _settle_dispatch_failure(db, snapshot, exc)
            return False

    if snapshot.get("event_name") == "koma.whatsapp.order_created":
        # Historical individual-channel work remains auditable but must never
        # reconnect a tenant device or send outside the central registration.
        with tenant_session_scope(db, int(rid)):
            settle_outbox_event(db, outbox_id, status="dead_letter",
                last_error="Canal individual encerrado; nenhum envio ou reconexão.",
                worker_id=worker_id)
        return False

    if snapshot.get("event_name") == "koma.whatsapp.central_operator_order":
        from ..central_whatsapp import dispatch_operator_alert
        with tenant_session_scope(db, int(rid)):
            return dispatch_operator_alert(db, snapshot)

    if snapshot.get("event_name") == "koma.whatsapp.campaign":
        from ..central_whatsapp_campaigns import dispatch_campaign
        with tenant_session_scope(db, int(rid)):
            return dispatch_campaign(db, snapshot)

    if snapshot.get("event_name") == "koma.whatsapp.customer_status":
        from ..customer_whatsapp_dispatch import dispatch_customer_notice
        with tenant_session_scope(db, int(rid)):
            return dispatch_customer_notice(db, snapshot)

    # Web Push é transporte interno do KÔMA: não deve cair no webhook configurado
    # pelo restaurante. FORCE RLS exige que o worker entre explicitamente no
    # tenant do evento antes de ler/decriptar as subscriptions.
    if str(snapshot.get("event_name") or "").startswith("koma.push."):
        try:
            from ..web_push import dispatch_order_push_event
            with tenant_session_scope(db, int(rid)):
                dispatch_order_push_event(db, snapshot)
                # last_sent_at/disabled (404/410) precisam ser duráveis antes de
                # o escopo temporário restaurar o tenant e fazer rollback residual.
                db.commit()
            settle_outbox_event(
                db,
                outbox_id,
                status="delivered",
                response_status_code=204,
                last_error=None,
                worker_id=worker_id,
            )
            return True
        except Exception as exc:
            _settle_dispatch_failure(db, snapshot, exc)
            return False

    config = (
        db.query(ConfiguracaoRestaurante)
        .filter(ConfiguracaoRestaurante.restaurante_id == rid)
        .first()
    )

    webhook_url = (config.webhook_url or "").strip() if config else ""
    webhook_secret = (config.webhook_secret or "").strip() if config else ""
    webhook_ativo = bool(config.webhook_ativo) if config else False
    # The lease was committed above. These are read-only configuration values;
    # release their transaction before waiting on the external webhook.
    db.rollback()

    if not webhook_ativo or not webhook_url:
        settle_outbox_event(
            db,
            outbox_id,
            status="delivered",
            last_error="Webhook inativo ou não configurado para o restaurante.",
            worker_id=worker_id,
        )
        return True

    payload_bytes = json.dumps(snapshot["payload"], ensure_ascii=False).encode("utf-8")
    headers = build_webhook_headers(
        secret=webhook_secret,
        payload_bytes=payload_bytes,
        event_id=snapshot["event_id"],
        event_name=snapshot["event_name"],
    )

    http_client = client or httpx.Client(timeout=timeout_seconds)
    close_client = client is None
    resp_code: Optional[int] = None

    try:
        response = http_client.post(webhook_url, content=payload_bytes, headers=headers)
        resp_code = response.status_code
        if 200 <= response.status_code < 300:
            settle_outbox_event(
                db,
                outbox_id,
                status="delivered",
                response_status_code=response.status_code,
                last_error=None,
                worker_id=worker_id,
            )
            return True
        raise RuntimeError(f"HTTP {response.status_code}: {response.text[:200]}")
    except Exception as exc:
        _settle_dispatch_failure(db, snapshot, exc, response_status_code=resp_code)
        return False
    finally:
        if close_client:
            http_client.close()


def dispatch_single_outbox_event(
    db: Session,
    event_record: IntegrationOutbox,
    *,
    client: Optional[httpx.Client] = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> bool:
    """Compatibilidade direta para envio de um registro existente sem reabrir estados terminais."""
    if event_record.status == "delivered":
        logger.info(
            "[OUTBOX DIRECT DISPATCH] Evento %s já foi entregue; replay ignorado.",
            event_record.id,
        )
        return True
    if event_record.status == "dead_letter":
        logger.warning(
            "[OUTBOX DIRECT DISPATCH] Evento %s está em dead_letter; reenvio automático recusado.",
            event_record.id,
        )
        return False

    now = datetime.datetime.now(datetime.timezone.utc)
    wid = event_record.locked_by or "direct-dispatcher"
    event_record.status = "processing"
    event_record.locked_at = now
    event_record.locked_by = wid
    db.commit()

    snapshot = {
        "id": event_record.id,
        "restaurante_id": event_record.restaurante_id,
        "event_id": event_record.event_id,
        "event_name": event_record.event_name,
        "aggregate_type": event_record.aggregate_type,
        "aggregate_id": event_record.aggregate_id,
        "payload": event_record.payload,
        "attempts": event_record.attempts,
        "max_attempts": event_record.max_attempts,
        "created_at": event_record.created_at,
        "locked_by": wid,
    }
    result = dispatch_single_claimed_snapshot(db, snapshot, client=client, timeout_seconds=timeout_seconds)
    db.refresh(event_record)
    return result


def dispatch_pending_outbox_events(
    db: Session,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    worker_id: Optional[str] = None,
    stale_timeout_seconds: int = DEFAULT_STALE_TIMEOUT_SECONDS,
    client: Optional[httpx.Client] = None,
    restaurant_id: Optional[int] = None,
) -> dict[str, int]:
    """Recupera claims, reivindica lote e despacha cada snapshot."""
    stats = {
        "claimed": 0,
        "delivered": 0,
        "failed": 0,
        "dead_letter": 0,
        "recovered_stale": 0,
        "total": 0,
    }

    recovered = recover_stale_outbox_claims(
        db,
        stale_timeout_seconds=stale_timeout_seconds,
        restaurant_id=restaurant_id,
    )
    stats["recovered_stale"] = recovered

    claimed_snapshots = claim_outbox_batch(
        db,
        batch_size=batch_size,
        worker_id=worker_id,
        restaurant_id=restaurant_id,
    )
    stats["claimed"] = len(claimed_snapshots)
    stats["total"] = len(claimed_snapshots)

    if not claimed_snapshots:
        return stats

    for snapshot in claimed_snapshots:
        success = dispatch_single_claimed_snapshot(
            db,
            snapshot,
            client=client,
        )
        if success:
            stats["delivered"] += 1
        else:
            ev = db.query(IntegrationOutbox).filter(IntegrationOutbox.id == snapshot["id"]).first()
            if ev and ev.status == "dead_letter":
                stats["dead_letter"] += 1
            else:
                stats["failed"] += 1

    return stats
