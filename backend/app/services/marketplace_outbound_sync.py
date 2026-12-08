"""Consumidor de saída da Outbox para sincronizar status locais com marketplaces."""

from __future__ import annotations

import datetime
import json
import logging
from typing import Any, Callable, Optional
from uuid import UUID
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
from ..domain.orders.channel_capabilities import resolve_channel_capabilities
from ..models import ExternalOrderReference, Lancamento

logger = logging.getLogger("koma.marketplace.outbound")


_EVENT_TO_OUTBOUND_COMMAND: dict[str, str] = {
    "koma.order.accepted": "confirm",
    "koma.order.preparing": "start_preparation",
    "koma.order.ready": "ready_to_pickup",
    "koma.order.dispatched": "dispatch",
    "koma.ifood.cancellation_requested": "request_cancellation",
    "koma.order.rejected": "request_cancellation",
    "koma.order.cancelled": "request_cancellation",
}


class MarketplaceOutboundSyncService:
    """Envia transições locais (aceite, preparo, pronto, despacho, cancelamento) ao canal externo."""

    default_provider: Optional[str] = None

    @staticmethod
    def _provider_order_id(external_order_id: str) -> str | UUID:
        """Preserve opaque identifiers in the universal path."""
        return external_order_id

    @classmethod
    def find_external_reference(
        cls,
        db: Session,
        *,
        restaurant_id: int,
        snapshot: dict[str, Any],
        provider: Optional[str] = None,
    ) -> Optional[ExternalOrderReference]:
        payload = snapshot.get("payload") if isinstance(snapshot.get("payload"), dict) else {}
        candidates = [
            str(snapshot.get("aggregate_id") or "").strip(),
            str(payload.get("order_id") or "").strip(),
            str(payload.get("check_id") or "").strip(),
        ]
        lookup_ids = [cid for cid in dict.fromkeys(candidates) if cid]
        if not lookup_ids:
            return None

        launch_ids = [
            row[0]
            for row in db.query(Lancamento.id)
            .filter(
                Lancamento.restaurante_id == restaurant_id,
                Lancamento.comanda_id.in_(lookup_ids),
            )
            .all()
        ]
        all_ids = list(dict.fromkeys(lookup_ids + launch_ids))
        query = db.query(ExternalOrderReference).filter(
            ExternalOrderReference.restaurante_id == restaurant_id,
            ExternalOrderReference.internal_order_id.in_(all_ids),
        )
        effective_provider = (provider or cls.default_provider or "").strip().lower()
        if effective_provider:
            query = query.filter(ExternalOrderReference.provider == effective_provider)
        return (
            query
            .with_for_update()
            .populate_existing()
            .first()
        )

    @classmethod
    def dispatch_snapshot(
        cls,
        db: Session,
        *,
        snapshot: dict[str, Any],
        api: IfoodAPI,
    ) -> dict[str, Any]:
        """Executa o comando iFood correspondente ao evento da outbox.

        A reserva persiste antes do POST. Uma resposta ambígua exige reconciliação
        antes de reenviar o mesmo comando.
        """
        event_name = str(snapshot.get("event_name") or "")
        command = _EVENT_TO_OUTBOUND_COMMAND.get(event_name)
        if not command:
            return {"handled": False, "reason": "unsupported_event"}

        payload = snapshot.get("payload")
        payload = payload if isinstance(payload, dict) else {}
        rid = int(snapshot["restaurante_id"])
        ref = cls.find_external_reference(db, restaurant_id=rid, snapshot=snapshot)
        if ref is None:
            return {"handled": False, "reason": "not_external_order" if not cls.default_provider else f"not_{cls.default_provider}_order"}

        provider_clean = str(ref.provider or "").strip().lower()
        if payload.get("external_origin") == provider_clean:
            return {"handled": True, "skipped": True, "reason": "external_origin"}

        meta = dict(ref.raw_payload) if isinstance(ref.raw_payload, dict) else {}
        delivered_by = meta.get("delivered_by")
        caps = resolve_channel_capabilities(provider_clean, delivered_by=delivered_by)
        if command == "dispatch" and not caps.supports_outbound_dispatch:
            return {"handled": True, "skipped": True, "reason": "not_merchant_delivery"}
        if command == "request_cancellation" and not caps.supports_outbound_cancel:
            return {"handled": False, "reason": "unsupported_outbound_cancel"}

        sync = meta.get("external_sync") or {}
        commands = sync.get("commands") or {}
        state = (commands.get(command) or {}).get("status")
        if state in {"pending_external_confirm", "confirmed"}:
            return {"handled": True, "skipped": True, "reason": "already_submitted"}
        if state in {"sending", "needs_reconciliation"}:
            raise IfoodAPIError(command, "reconciliation_required", status=409)
        if command == "dispatch" and (commands.get("ready_to_pickup") or {}).get("status") not in {
            "pending_external_confirm", "confirmed",
        }:
            raise IfoodAPIError(command, "ready_to_pickup_pending")

        cancellation_code = str(payload.get("ifood_cancellation_code") or "").strip()
        if command == "request_cancellation" and not cancellation_code:
            return {"handled": False, "reason": "cancellation_code_required"}

        if provider_clean == "ifood":
            from ..domain.orders.errors import OrderValidationError
            from ..domain.orders.types import OrderStatus
            from .ifood_schedule import IfoodScheduleWindow

            timed_targets = {
                "start_preparation": OrderStatus.PREPARING,
                "ready_to_pickup": OrderStatus.READY,
                "dispatch": OrderStatus.DISPATCHED,
            }
            if command in timed_targets:
                try:
                    schedule = IfoodScheduleWindow.from_metadata(meta)
                    if schedule:
                        schedule.require_transition_time(timed_targets[command])
                except OrderValidationError:
                    raise IfoodAPIError(command, "ifood_schedule_not_due_or_invalid", status=409) from None

            # Revoking the tenant binding must stop every provider mutation, including
            # pre-existing queued confirmations, preparation, ready and dispatch.
            from .ifood_cancellation import require_active_binding
            require_active_binding(db, ref)
        order_id = cls._provider_order_id(str(ref.external_order_id))
        cls._record_sync_state(db, ref, outbound_command=command, outbound_status="sending")
        db.commit()

        try:
            if command == "confirm":
                api.confirm_order(order_id)
            elif command == "start_preparation":
                api.start_preparation(order_id)
            elif command == "ready_to_pickup":
                api.ready_to_pickup(order_id)
            elif command == "dispatch":
                api.dispatch_order(order_id)
            elif command == "request_cancellation":
                reasons = api.get_cancellation_reasons(order_id)
                allowed_codes = {str(entry.get("code") or entry.get("cancelCodeId") or ""): entry for entry in reasons}
                if cancellation_code not in allowed_codes:
                    raise IfoodAPIError("cancellation_reasons", "invalid_cancellation_code", status=422)
                api.request_cancellation(order_id, cancellation_code=cancellation_code,
                                         reason=allowed_codes[cancellation_code].get("description"))
        except IfoodAPIError as exc:
            db.refresh(ref, with_for_update=True)
            ambiguous = exc.operation not in {"authentication", "cancellation_reasons"} and (
                exc.status is None or exc.status >= 500 or exc.status == 409
            )
            cls._record_sync_state(
                db,
                ref,
                outbound_command=command,
                outbound_status="needs_reconciliation" if ambiguous else "failed",
                last_error=str(exc),
            )
            db.commit()
            raise

        db.refresh(ref, with_for_update=True)
        cls._record_sync_state(
            db,
            ref,
            outbound_command=command,
            outbound_status="pending_external_confirm",
            last_error=None,
        )
        db.commit()
        logger.info(json.dumps({
            "event": "marketplace_outbound",
            "restaurante_id": rid,
            "channel": provider_clean,
            "order_id": str(ref.internal_order_id),
            "phase": "outbound_sync",
            "command": command,
            "result": "pending_external_confirm",
        }, ensure_ascii=False))
        return {"handled": True, "command": command, "external_order_id": str(order_id)}

    @classmethod
    def reconcile_pending_command(
        cls,
        db: Session,
        *,
        ref: ExternalOrderReference,
        command: str,
        fetch_external_status: Callable[[str, str], str],
        expected_external_statuses: set[str],
    ) -> str:
        """Consulta o estado externo antes de reenviar uma mutação incerta."""
        meta = dict(ref.raw_payload) if isinstance(ref.raw_payload, dict) else {}
        sync = meta.get("external_sync") or {}
        commands = sync.get("commands") or {}
        current_state = (commands.get(command) or {}).get("status")
        if current_state not in {"sending", "needs_reconciliation"}:
            return str(current_state or "none")

        remote_status = str(fetch_external_status(ref.provider, ref.external_order_id) or "").strip().upper()
        if remote_status in {s.upper() for s in expected_external_statuses}:
            cls._record_sync_state(
                db,
                ref,
                outbound_command=command,
                outbound_status="confirmed",
                last_error=None,
            )
            db.commit()
            return "confirmed"

        # Consulta inconclusiva ou estado remoto ainda anterior: mantém pendência
        # para nova reconciliação sem converter em falha definitiva.
        cls._record_sync_state(
            db,
            ref,
            outbound_command=command,
            outbound_status="needs_reconciliation",
            last_error=f"reconciled_inconclusive:{remote_status or 'unknown'}",
        )
        db.commit()
        return "needs_reconciliation"

    @staticmethod
    def _record_sync_state(
        db: Session,
        ref: ExternalOrderReference,
        *,
        outbound_command: str,
        outbound_status: str,
        last_error: Optional[str] = None,
    ) -> None:
        meta = dict(ref.raw_payload) if isinstance(ref.raw_payload, dict) else {}
        sync = dict(meta.get("external_sync") or {})
        if (sync.get("commands", {}).get(outbound_command) or {}).get("status") == "confirmed":
            return
        sync["outbound_command"] = outbound_command
        sync["outbound_status"] = outbound_status
        sync["last_error"] = last_error
        sync["updated_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        commands = dict(sync.get("commands") or {})
        commands[outbound_command] = {"status": outbound_status}
        sync["commands"] = commands
        meta["external_sync"] = sync
        ref.raw_payload = meta
        db.add(ref)


class IfoodOutboundSyncService(MarketplaceOutboundSyncService):
    """Especialização compatível para o provedor iFood."""

    default_provider = "ifood"

    @staticmethod
    def _provider_order_id(external_order_id: str) -> UUID:
        return UUID(external_order_id)
