"""Consumidor de saída da Outbox para sincronizar status locais com marketplaces."""

from __future__ import annotations

import datetime
from typing import Any, Optional
from uuid import UUID
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
from ..models import ExternalOrderReference, Lancamento


_EVENT_TO_OUTBOUND_COMMAND: dict[str, str] = {
    "koma.order.accepted": "confirm",
    "koma.order.preparing": "start_preparation",
    "koma.order.ready": "ready_to_pickup",
    "koma.order.dispatched": "dispatch",
    "koma.order.rejected": "request_cancellation",
    "koma.order.cancelled": "request_cancellation",
}


class IfoodOutboundSyncService:
    """Envia transições locais (aceite, preparo, pronto, despacho, cancelamento) ao iFood."""

    @classmethod
    def find_external_reference(
        cls,
        db: Session,
        *,
        restaurant_id: int,
        snapshot: dict[str, Any],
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
        return (
            db.query(ExternalOrderReference)
            .filter(
                ExternalOrderReference.restaurante_id == restaurant_id,
                ExternalOrderReference.provider == "ifood",
                ExternalOrderReference.internal_order_id.in_(all_ids),
            )
            .first()
        )

    @classmethod
    def dispatch_snapshot(
        cls,
        db: Session,
        *,
        snapshot: dict[str, Any],
        api: IfoodAPI,
        default_cancellation_code: str = "501",
    ) -> dict[str, Any]:
        """Executa o comando iFood correspondente ao evento da outbox.

        Retorna um resumo estruturado; erros transitórios (`IfoodAPIError` sem status
        ou 429/5xx) são propagados para que o `OutboxWorker` agende retry com backoff.
        """
        event_name = str(snapshot.get("event_name") or "")
        command = _EVENT_TO_OUTBOUND_COMMAND.get(event_name)
        if not command:
            return {"handled": False, "reason": "unsupported_event"}

        rid = int(snapshot["restaurante_id"])
        ref = cls.find_external_reference(db, restaurant_id=rid, snapshot=snapshot)
        if ref is None:
            return {"handled": False, "reason": "not_ifood_order"}

        meta = dict(ref.raw_payload) if isinstance(ref.raw_payload, dict) else {}
        delivered_by = meta.get("delivered_by")
        if command == "dispatch" and delivered_by == "marketplace":
            # Logística operada pelo iFood: KÔMA envia readyToPickup, nunca /dispatch.
            cls._record_sync_state(
                db,
                ref,
                outbound_command="dispatch_skipped_marketplace_logistics",
                outbound_status="confirmed",
            )
            return {"handled": True, "skipped": True, "reason": "marketplace_logistics"}

        order_uuid = UUID(str(ref.external_order_id))
        payload = snapshot.get("payload") if isinstance(snapshot.get("payload"), dict) else {}
        cls._record_sync_state(db, ref, outbound_command=command, outbound_status="sending")
        db.commit()

        try:
            if command == "confirm":
                api.confirm_order(order_uuid)
            elif command == "start_preparation":
                api.start_preparation(order_uuid)
            elif command == "ready_to_pickup":
                api.ready_to_pickup(order_uuid)
            elif command == "dispatch":
                api.dispatch_order(order_uuid)
            elif command == "request_cancellation":
                reasons = api.get_cancellation_reasons(order_uuid)
                chosen_code = str(
                    reasons[0].get("cancelCodeId")
                    or reasons[0].get("code")
                    or default_cancellation_code
                ) if reasons else default_cancellation_code
                reason_text = str(payload.get("reason") or "Cancelado pela operação do restaurante")
                api.request_cancellation(order_uuid, reason=reason_text, cancellation_code=chosen_code)
        except IfoodAPIError as exc:
            cls._record_sync_state(
                db,
                ref,
                outbound_command=command,
                outbound_status="failed",
                last_error=str(exc),
            )
            db.commit()
            raise

        cls._record_sync_state(
            db,
            ref,
            outbound_command=command,
            outbound_status="pending_external_confirm",
            last_error=None,
        )
        db.commit()
        return {"handled": True, "command": command, "external_order_id": str(order_uuid)}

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
        sync["outbound_command"] = outbound_command
        sync["outbound_status"] = outbound_status
        sync["last_error"] = last_error
        sync["updated_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        meta["external_sync"] = sync
        ref.raw_payload = meta
        db.add(ref)
