"""Signed delivery callbacks; discard recipients, subject and message contents."""
import asyncio
import datetime as dt
import json
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from svix.webhooks import Webhook, WebhookVerificationError

from ..config import settings
from ..database import SessionLocal, get_db
from ..database_diagnostics import db_operation_scope
from ..services.email_delivery import record_event

router = APIRouter(prefix='/api/webhooks/resend', tags=['Integrações'])
EVENTS = {'email.sent', 'email.delivered', 'email.delivery_delayed', 'email.bounced',
          'email.complained', 'email.failed', 'email.suppressed'}


def _persist_resend_event(
    email_id: str,
    event_name: str,
    occurred_at: dt.datetime,
    db_override=None,
) -> None:
    with db_operation_scope("POST /api/webhooks/resend"):
        if db_override is not None:
            result = db_override()
            if hasattr(result, "__next__"):
                db = next(result)
                try:
                    record_event(db, email_id, event_name, occurred_at)
                    db.commit()
                finally:
                    try:
                        next(result)
                    except StopIteration:
                        pass
            else:
                record_event(result, email_id, event_name, occurred_at)
                result.commit()
            return
        with SessionLocal() as db:
            record_event(db, email_id, event_name, occurred_at)
            db.commit()


@router.post('')
async def receive(request: Request):
    if not settings.RESEND_WEBHOOK_SECRET:
        raise HTTPException(503, 'Not configured')
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 65536:
            raise HTTPException(413, 'Payload too large')
    try:
        Webhook(settings.RESEND_WEBHOOK_SECRET).verify(bytes(body), dict(request.headers))
    except (WebhookVerificationError, ValueError):
        raise HTTPException(400, 'Invalid signature') from None
    try:
        payload = json.loads(body)
        event = payload.get('type')
        if event not in EVENTS:
            return {'received': True}
        email_id = str(UUID(payload['data']['email_id']))
        occurred_at = dt.datetime.fromisoformat(payload['created_at'].replace('Z', '+00:00'))
        if occurred_at.tzinfo is None:
            raise ValueError('Missing timezone')
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(400, 'Invalid event') from None
    db_override = request.app.dependency_overrides.get(get_db)
    await asyncio.to_thread(
        _persist_resend_event,
        email_id,
        event.removeprefix('email.'),
        occurred_at,
        db_override,
    )
    return {'received': True}
