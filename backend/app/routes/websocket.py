from collections.abc import Collection
import os
import json
import logging
import asyncio
import contextlib
import re
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, HTTPException, status
import jwt
from starlette.concurrency import run_in_threadpool

from ..config import settings, normalize_cors_origin
from ..database import SessionLocal, current_restaurante_id
from ..security import IPRateLimiter, _authenticated_user_from_token
from ..services.client_ip import resolve_client_ip
from ..websocket_manager import manager

router = APIRouter(
    tags=["WebSocket"]
)

KOMA_AUTH_SUBPROTOCOL = "koma-auth"
SESSION_REVALIDATION_SECONDS = 180.0
KOMA_TENANT_ORIGIN_RE = re.compile(r"^https://[a-z0-9-]+\.komafood\.com\.br$")
MAX_WS_MESSAGE_BYTES = max(512, int(os.getenv("WS_MAX_MESSAGE_BYTES", "4096")))
_ws_connect_rate_limiter = IPRateLimiter(requests_per_minute=60)


async def _watch_internal_session(websocket, token, user_id, restaurante_id):
    """Recheck across processes and expire idle sockets without blocking the loop."""
    code = status.WS_1008_POLICY_VIOLATION
    try:
        expires_at = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM],
                                options={"require": ["exp"]})["exp"]
        while True:
            remaining = float(expires_at) - time.time()
            if remaining <= 0:
                break
            await asyncio.sleep(min(SESSION_REVALIDATION_SECONDS, remaining))
            await run_in_threadpool(_validated_internal_websocket_identity, token, user_id)
    except asyncio.CancelledError:
        raise
    except (HTTPException, jwt.PyJWTError, ValueError):
        pass
    except Exception:
        code = status.WS_1011_INTERNAL_ERROR
    manager.disconnect(websocket, restaurante_id)
    with contextlib.suppress(Exception):
        await websocket.close(code=code)


def _websocket_auth_token(websocket: WebSocket, legacy_query_token: str | None) -> str | None:
    """Prefere o subprotocolo, que não é incluído na URL dos logs de acesso."""

    protocols = websocket.scope.get("subprotocols") or []
    for index, protocol in enumerate(protocols[:-1]):
        if protocol == KOMA_AUTH_SUBPROTOCOL:
            candidate = str(protocols[index + 1] or "").strip()
            if candidate:
                return candidate
    # Compatibilidade durante a atualização de abas já abertas. O filtro de
    # logging mascara essa query antes que o Uvicorn a grave.
    return (legacy_query_token or "").strip() or None


def _validated_internal_websocket_identity(token: str, requested_user_id: str):
    """Resolve a identidade canônica do socket interno e falha fechado.

    O caminho `/ws/{garcom_id}` é legado e continua existindo por compatibilidade,
    mas nunca pode escolher a identidade operacional. A identidade vem do JWT e
    é revalidada no banco para que troca de cargo, desativação ou remoção da conta
    tenha efeito também em novas conexões WebSocket.
    """
    payload = jwt.decode(
        token,
        settings.SECRET_KEY,
        algorithms=[settings.ALGORITHM],
    )
    token_user_id = str(payload.get("sub") or "").strip()
    restaurante_id_raw = payload.get("restaurante_id")

    if not token_user_id or not requested_user_id or token_user_id != requested_user_id:
        raise ValueError("Identidade do WebSocket diverge do token autenticado.")
    if (
        not isinstance(restaurante_id_raw, int)
        or isinstance(restaurante_id_raw, bool)
        or restaurante_id_raw <= 0
    ):
        raise ValueError("Tenant inválido no token do WebSocket.")

    restaurante_id = int(restaurante_id_raw)
    tenant_token = current_restaurante_id.set(restaurante_id)
    db = SessionLocal(restaurante_id=restaurante_id)
    try:
        user = _authenticated_user_from_token(token, db)
        if str(user.id) != token_user_id:
            raise ValueError("Identidade autenticada inconsistente.")
        return restaurante_id, str(user.id), str(user.nome or "Operador")
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)


def _websocket_origin_allowed(clean_origin: str, allowed_origins: Collection[str]) -> bool:
    return clean_origin in allowed_origins or bool(KOMA_TENANT_ORIGIN_RE.fullmatch(clean_origin))


async def validate_websocket_origin(websocket: WebSocket) -> bool:
    """
    Valida a origem da conexão WebSocket contra a allowlist configurada.
    - Origem presente e autorizada: aceita.
    - Subdomínio HTTPS canônico de primeiro nível em komafood.com.br: aceita.
    - Origem presente e não autorizada: encerra com WS_1008_POLICY_VIOLATION.
    - Origem ausente: em produção, encerra com WS_1008_POLICY_VIOLATION por padrão.
      Em ambiente de desenvolvimento/teste ou com WEBSOCKET_ALLOW_MISSING_ORIGIN=true, autoriza.
    Registra apenas a origem sanitizada (nunca tokens, query params ou dados de usuário).
    """
    raw_origin = websocket.headers.get("origin") or websocket.headers.get("Origin")
    allowed_origins = settings.get_cors_allowed_origins_set()

    if raw_origin:
        try:
            clean_origin = normalize_cors_origin(raw_origin)
        except RuntimeError:
            logging.getLogger("koma.websocket").warning(
                "[WEBSOCKET BLOQUEADO] Cabeçalho Origin malformado."
            )
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return False

        if not _websocket_origin_allowed(clean_origin, allowed_origins):
            logging.getLogger("koma.websocket").warning(
                f"[WEBSOCKET BLOQUEADO] Origem não autorizada: {clean_origin}"
            )
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return False
        return True
    else:
        env = os.getenv("ENVIRONMENT", "production").lower()
        if env in ("development", "test") or settings.WEBSOCKET_ALLOW_MISSING_ORIGIN:
            return True

        logging.getLogger("koma.websocket").warning(
            "[WEBSOCKET BLOQUEADO] Conexão sem cabeçalho Origin rejeitada em produção."
        )
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return False


@router.websocket("/ws/cliente")
async def websocket_cliente_endpoint(
    websocket: WebSocket,
    restaurante_id: str = None
):
    """
    WebSocket endpoint público para clientes do Cardápio Digital.
    Aceita restaurante_id numérico. Exige restaurante_id válido.
    Registra conexão com client_type="client" para receber apenas eventos públicos.
    """
    if not await validate_websocket_origin(websocket):
        return

    try:
        _ws_connect_rate_limiter.check(websocket)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    if not restaurante_id:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    restaurante_id_val = None
    try:
        restaurante_id_val = int(restaurante_id)
    except ValueError:
        pass

    if not restaurante_id_val or restaurante_id_val <= 0:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    client_ip = resolve_client_ip(websocket)
    connected = await manager.connect(
        websocket,
        restaurante_id_val,
        client_type="client",
        client_ip=client_ip,
    )
    if not connected:
        return
    try:
        while True:
            msg = await websocket.receive_text()
            if len(msg.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await websocket.close(code=status.WS_1009_MESSAGE_TOO_BIG)
                break
    except WebSocketDisconnect:
        manager.disconnect(websocket, restaurante_id_val)
    except Exception:
        manager.disconnect(websocket, restaurante_id_val)
    finally:
        manager.disconnect(websocket, restaurante_id_val)


def _validated_courier_websocket_identity(token):
    from ..security import verify_motoboy_token
    from ..services.plan_entitlements import require_plan_entitlement, ENTITLEMENT_COURIER_APP
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM], options={"require": ["exp", "jti"]})
    with SessionLocal() as db:
        identity = verify_motoboy_token(token, db)
        require_plan_entitlement(db, identity["restaurante_id"], ENTITLEMENT_COURIER_APP)
        return identity, float(payload["exp"])


async def _watch_courier_session(websocket, token, rid, expires):
    from fastapi import HTTPException
    code = 1008
    try:
        while expires > time.time():
            await asyncio.sleep(min(60, expires - time.time()))
            await run_in_threadpool(_validated_courier_websocket_identity, token)
    except asyncio.CancelledError:
        raise
    except (HTTPException, jwt.PyJWTError):
        pass
    except Exception:
        code = 1011  # A database outage is not proof that the access was revoked.
    manager.disconnect(websocket, rid)
    with contextlib.suppress(Exception):
        await websocket.close(code=code)


@router.websocket("/ws/entregador")
async def websocket_courier_endpoint(websocket: WebSocket):
    if not await validate_websocket_origin(websocket):
        return
    token = _websocket_auth_token(websocket, None)
    if not token:
        await websocket.close(code=1008)
        return
    try:
        identity, expires = await run_in_threadpool(_validated_courier_websocket_identity, token)
    except (HTTPException, jwt.PyJWTError, ValueError):
        await websocket.close(code=1008)
        return
    except Exception:
        await websocket.close(code=1011)
        return
    rid, mid = identity["restaurante_id"], identity["motoboy_id"]
    await manager.connect(websocket, rid, client_type=f"courier:{mid}", subprotocol=KOMA_AUTH_SUBPROTOCOL, user_id=f"courier:{mid}")
    watcher = asyncio.create_task(_watch_courier_session(websocket, token, rid, expires))
    try:
        await websocket.send_json({"event": "courier_ready"})
        while True:
            data = await websocket.receive_text()
            if len(data.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await websocket.close(code=status.WS_1009_MESSAGE_TOO_BIG)
                break
            if data == "ping":
                await websocket.send_json({"event": "pong"})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        manager.disconnect(websocket, rid)
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher


def _validated_super_admin_websocket_identity(token: str) -> dict:
    from ..services.super_admin_rbac import has_super_admin_permission, resolve_admin_principal

    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    principal = resolve_admin_principal(payload, db=None)
    if not principal.get("active", True) or not has_super_admin_permission(principal, "overview:read"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Acesso negado ao WebSocket da KÔMA Central.")
    return principal


async def _watch_super_admin_session(websocket: WebSocket, token: str):
    """Revalida sessão SuperAdmin periodicamente e fecha o socket se expirar ou for revogada."""
    code = status.WS_1008_POLICY_VIOLATION
    try:
        expires_at = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            options={"require": ["exp"]},
        )["exp"]
        while True:
            remaining = float(expires_at) - time.time()
            if remaining <= 0:
                break
            await asyncio.sleep(min(SESSION_REVALIDATION_SECONDS, remaining))
            await run_in_threadpool(_validated_super_admin_websocket_identity, token)
    except asyncio.CancelledError:
        raise
    except (HTTPException, jwt.PyJWTError, ValueError):
        pass
    except Exception:
        code = status.WS_1011_INTERNAL_ERROR
    manager.disconnect_super_admin(websocket)
    with contextlib.suppress(Exception):
        await websocket.close(code=code)


@router.websocket("/ws/super-admin")
async def websocket_super_admin_endpoint(
    websocket: WebSocket,
    token: str = None,
):
    if not await validate_websocket_origin(websocket):
        return

    token = _websocket_auth_token(websocket, token)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    try:
        principal = await run_in_threadpool(_validated_super_admin_websocket_identity, token)
    except (HTTPException, jwt.PyJWTError, ValueError):
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    except Exception:
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        return

    await manager.connect_super_admin(
        websocket,
        subprotocol=KOMA_AUTH_SUBPROTOCOL,
        operator_id=principal.get("operator_id"),
        username=principal.get("user"),
    )
    watcher = asyncio.create_task(_watch_super_admin_session(websocket, token))
    try:
        await websocket.send_json({"type": "central_ready"})
        while True:
            data = await websocket.receive_text()
            if websocket not in manager.super_admin_connections:
                break
            if len(data.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await websocket.close(code=status.WS_1009_MESSAGE_TOO_BIG)
                break
            if data == "ping":
                await websocket.send_json({"type": "pong"})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        manager.disconnect_super_admin(websocket)
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher


@router.websocket("/ws/{garcom_id}")
async def websocket_endpoint(
    websocket: WebSocket,
    garcom_id: str,
    token: str = None,
):
    if not await validate_websocket_origin(websocket):
        return

    token = _websocket_auth_token(websocket, token)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    try:
        restaurante_id_val, authenticated_user_id, authenticated_user_name = (
            await run_in_threadpool(_validated_internal_websocket_identity, token, garcom_id)
        )
    except Exception:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await manager.connect(
        websocket,
        restaurante_id_val,
        client_type="internal",
        subprotocol=KOMA_AUTH_SUBPROTOCOL,
        user_id=authenticated_user_id,
    )
    watcher = asyncio.create_task(_watch_internal_session(
        websocket, token, authenticated_user_id, restaurante_id_val,
    ))

    waiter_disconnected_sent = False
    try:
        await manager.broadcast({
            "event": "waiter_connected",
            "garcom_id": authenticated_user_id,
        }, restaurante_id_val, target_audience="internal")
        while True:
            raw_data = await websocket.receive_text()
            if websocket not in manager.identities:
                break
            if len(raw_data.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await websocket.close(code=status.WS_1009_MESSAGE_TOO_BIG)
                break
            data = json.loads(raw_data)
            if not isinstance(data, dict):
                continue

            if data.get("action") != "draft_status":
                continue

            mesa_id = data.get("mesa_id")
            ativo = data.get("ativo")
            if (
                not isinstance(mesa_id, int)
                or isinstance(mesa_id, bool)
                or mesa_id <= 0
                or not isinstance(ativo, bool)
            ):
                continue

            await manager.broadcast({
                "event": "draft_status",
                "mesa_id": mesa_id,
                "garcom_id": authenticated_user_id,
                "garcom_nome": authenticated_user_name,
                "ativo": ativo,
            }, restaurante_id_val, target_audience="internal")
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        manager.disconnect(websocket, restaurante_id_val)
        if not waiter_disconnected_sent:
            waiter_disconnected_sent = True
            with contextlib.suppress(Exception):
                await manager.broadcast({
                    "event": "waiter_disconnected",
                    "garcom_id": authenticated_user_id,
                }, restaurante_id_val, target_audience="internal")
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher
