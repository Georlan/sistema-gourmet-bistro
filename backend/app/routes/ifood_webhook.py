"""One authenticated HTTP ingress for the configured centralized iFood application.

The pilot remains opt-in, single-merchant and fail-closed. No provider HTTP or
order processing runs within the webhook request. The supervised inbox worker
continues to own the order lifecycle and the polling recovery path.
"""
from contextlib import nullcontext
import logging

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from ..adapters.orders.ifood_webhook import verify_ifood_webhook_signature
from ..database import SessionLocal
from ..services.ifood_event_ingress import (
    IfoodEventIngress, IfoodWebhookRejected, _MAX_WEBHOOK_BODY_BYTES,
)
from ..services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, _require_only_binding
from ..services.ifood_readiness import pilot_credentials

router = APIRouter(prefix='/api/webhooks/ifood', tags=['Integrações'])
logger = logging.getLogger('koma.ifood_webhook')


def _accept(body: bytes, signature: str | None) -> dict[str, list[str]] | None:
    try:
        config = IfoodPilotConfig.from_environment()
        if config is None:
            raise IfoodPilotBlocked('pilot_not_enabled')
        credentials = pilot_credentials(config)
    except IfoodPilotBlocked:
        raise HTTPException(503, 'Webhook iFood indisponível.') from None

    # Reject before touching the database or parsing JSON. Never log the raw
    # body, the received digest or the credential.
    if not verify_ifood_webhook_signature(body, signature, client_secret=credentials.client_secret):
        raise HTTPException(401, 'Assinatura iFood inválida.')

    try:
        with SessionLocal(restaurante_id=config.restaurant_id) as db:
            # Bound PostgreSQL lock/statement waits in this intake transaction.
            # SET LOCAL preserves the RLS tenant and resets at commit/rollback.
            # This is not an end-to-end deadline (pool/network waits are separate).
            if db.get_bind().dialect.name == 'postgresql':
                db.execute(text("SET LOCAL lock_timeout = '1000ms'"))
                db.execute(text("SET LOCAL statement_timeout = '1500ms'"))
            # Same tenant transaction/lock covers authorization and the insert.
            # Revocation cannot interleave with a successful acknowledgment.
            _require_only_binding(db, config, lock=True)
            def scoped_session(*, restaurante_id: int):
                if restaurante_id != config.restaurant_id:
                    raise IfoodPilotBlocked('webhook_scope_mismatch')
                return nullcontext(db)

            ingress = IfoodEventIngress(scoped_session, {config.merchant_id: config.restaurant_id})
            result = ingress.accept_webhook(body, signature, client_secret=credentials.client_secret)
            if result is not None and not config.presence_enabled:
                return {'merchantIds': []}
            return result
    except IfoodPilotBlocked:
        raise HTTPException(403, 'Loja iFood não autorizada.') from None
    except IfoodWebhookRejected as exc:
        status = {'invalid_signature': 401, 'payload_too_large': 413, 'merchant_not_active': 403}.get(str(exc), 400)
        raise HTTPException(status, 'Evento iFood recusado.') from None
    except SQLAlchemyError:
        logger.warning('ifood_webhook_storage_unavailable')
        # Only a durable commit may produce 202. 5xx lets iFood retry.
        raise HTTPException(503, 'Não foi possível persistir o evento iFood.') from None


@router.post('', status_code=202)
async def receive(request: Request):
    try:
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > _MAX_WEBHOOK_BODY_BYTES:
                raise HTTPException(413, 'Evento iFood excede o limite permitido.')
            body.extend(chunk)
        result = await run_in_threadpool(_accept, bytes(body), request.headers.get('X-IFood-Signature'))
    except HTTPException as exc:
        # iFood's webhook error contract uses "error", not FastAPI's "detail".
        # Keep the adaptation local to this route.
        return JSONResponse(status_code=exc.status_code, content={'error': exc.detail}, headers=exc.headers)
    if result is not None:
        return JSONResponse(status_code=200, content=result)
    return Response(status_code=202)
