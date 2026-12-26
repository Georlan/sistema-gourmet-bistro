"""Read a PLACED detail once. Never use the inbox envelope as a payload store."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
from typing import TYPE_CHECKING
from uuid import UUID

from cryptography.fernet import InvalidToken
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
from ..adapters.orders.ifood_order_payload import IfoodOrder, parse_ifood_order
from ..crypt import cipher
from ..database import TenantScopeError, _effective_tenant_id
from ..models import ExternalOrderReference, IfoodOrderRecovery as Recovery

if TYPE_CHECKING:
    from .ifood_pilot import IfoodPilotConfig

# Local privacy ceiling, independent of the provider's confirmation deadline.
_RECOVERY_WINDOW = timedelta(minutes=8)


def _scope(db: Session, restaurant_id: int, merchant_id: str):
    if _effective_tenant_id(db) != restaurant_id:
        raise TenantScopeError("Recuperação iFood fora da loja da sessão.")
    return (Recovery.restaurante_id == restaurant_id, Recovery.merchant_id == str(merchant_id))


def clear_recovery(db: Session, *, restaurant_id: int, merchant_id: str, order_id: str) -> None:
    """Commit with the order and the inbox completion, or roll back all three."""
    db.execute(delete(Recovery).where(*_scope(db, restaurant_id, merchant_id), Recovery.order_id == str(order_id)))


def invalidate_recoveries(db: Session, *, restaurant_id: int, merchant_id: str) -> None:
    """Revoke the projection together with the binding, even if the runner is down."""
    db.execute(update(Recovery).where(
        *_scope(db, restaurant_id, merchant_id), Recovery.ciphertext.is_not(None),
    ).values(ciphertext=None))


def expire_recoveries(db: Session, config: IfoodPilotConfig) -> int:
    """Keep a payload-free marker to prevent a second GET after expiry."""
    result = db.execute(update(Recovery).where(
        *_scope(db, config.restaurant_id, str(config.merchant_id)),
        Recovery.ciphertext.is_not(None), Recovery.expires_at <= datetime.now(timezone.utc),
    ).values(ciphertext=None).execution_options(synchronize_session="fetch"))
    return result.rowcount


def _json_value(value):
    if isinstance(value, Decimal):
        # Recreate only numbers accepted by the strict order parser.
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, UUID):
        return str(value)
    raise TypeError("unsupported_order_field")


def _project(order: IfoodOrder, raw: dict) -> dict:
    # The schema drops unknown fields and iFood courier destinations. Do not
    # serialize the response, customer document, access codes or payment tokens.
    data = order.model_dump(by_alias=True, exclude_none=True, exclude={"delivery": {"pickup_code"}, "status": True})
    customer = raw.get("customer")
    if isinstance(customer, dict):
        phone = customer.get("phone")
        number = phone.get("number") if isinstance(phone, dict) else phone
        data["customer"] = {
            k: v for k, v in (("name", customer.get("name")), ("phone", number)) if isinstance(v, str)
        }
    return data


def _utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _identity(binding, order_id: UUID) -> list:
    return [
        "ifood-detail-v1", binding.restaurante_id, binding.merchant_id, str(order_id),
        binding.environment, binding.id, _utc(binding.updated_at).isoformat(),
    ]


def _restore(record: Recovery, identity: list) -> dict:
    if not record.ciphertext:
        raise ValueError("ifood_detail_unavailable_reconcile")
    try:
        payload = json.loads(cipher.decrypt(record.ciphertext.encode(), ttl=int(_RECOVERY_WINDOW.total_seconds())))
        if payload["scope"] == identity and isinstance(payload["order"], dict):
            return payload["order"]
    except (InvalidToken, ValueError, TypeError, KeyError):
        pass
    raise ValueError("ifood_detail_invalid_reconcile")


def load_or_fetch_order(session_factory, *, config: IfoodPilotConfig, order_id: UUID,
                        api: IfoodAPI, guard) -> dict | None:
    """Return None only for an already imported order. No HTTP inside a transaction."""
    rid, merchant, oid = config.restaurant_id, str(config.merchant_id), str(order_id)
    key = (rid, merchant, oid)
    with session_factory(restaurante_id=rid) as db:
        identity = _identity(guard(db), order_id)
        _scope(db, rid, merchant)
        insert = {"postgresql": pg_insert, "sqlite": sqlite_insert}[db.get_bind().dialect.name]
        reservation = insert(Recovery).values(
            restaurante_id=rid, merchant_id=merchant, order_id=oid,
            expires_at=datetime.now(timezone.utc) + _RECOVERY_WINDOW,
        ).on_conflict_do_nothing().returning(Recovery.order_id)
        reserved = db.scalar(reservation) is not None
        record = None if reserved else db.get(Recovery, key)
        # A concurrent import can delete its reservation and commit its reference
        # while our INSERT waits. Check in a fresh READ COMMITTED statement after
        # the reservation. Closing this session rolls back any speculative insert.
        if db.scalar(select(ExternalOrderReference.id).where(
            ExternalOrderReference.restaurante_id == rid, ExternalOrderReference.provider == "ifood",
            ExternalOrderReference.merchant_id == merchant, ExternalOrderReference.external_order_id == oid,
        )) is not None:
            return None
        if not reserved:
            if not record or _utc(record.expires_at) <= datetime.now(timezone.utc):
                raise ValueError("ifood_detail_expired_reconcile")
            return _restore(record, identity)
        # A crash between GET and persistence must leave a marker, not a new GET.
        db.commit()

    try:
        raw = api.get_order(order_id, merchant_id=config.merchant_id)
    except IfoodAPIError as exc:
        # A known refusal returned no detail. Transport loss or malformed
        # success is ambiguous, so the reservation remains closed for review.
        if exc.status in {404, 429} or (exc.status is not None and exc.status >= 500):
            with session_factory(restaurante_id=rid) as db:
                guard(db)
                clear_recovery(db, restaurant_id=rid, merchant_id=merchant, order_id=oid)
                db.commit()
        raise

    parsed = parse_ifood_order(raw, expected_merchant_id=config.merchant_id, expected_order_id=order_id)
    if parsed.is_test != (config.environment == "test"):
        raise ValueError(f"ifood_{config.environment}_order_required")
    serialized = json.dumps({"scope": identity, "order": _project(parsed, raw)}, default=_json_value, allow_nan=False)
    with session_factory(restaurante_id=rid) as db:
        if _identity(guard(db), order_id) != identity:
            raise ValueError("ifood_detail_binding_changed")
        result = db.execute(update(Recovery).where(
            *_scope(db, rid, merchant), Recovery.order_id == oid, Recovery.ciphertext.is_(None),
            Recovery.expires_at > datetime.now(timezone.utc),
        ).values(ciphertext=cipher.encrypt(serialized.encode()).decode()))
        if result.rowcount != 1:
            raise ValueError("ifood_detail_reservation_lost")
        db.commit()
    return raw
