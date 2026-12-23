import asyncio
import logging
import os
import uuid
from collections import defaultdict
from fastapi import WebSocket

from .services.operational_realtime_bus import OperationalRealtimeBus

logger = logging.getLogger(__name__)

MAX_PUBLIC_WS_PER_IP = max(1, int(os.getenv("WS_MAX_PUBLIC_PER_IP", "20")))
MAX_PUBLIC_WS_PER_TENANT = max(10, int(os.getenv("WS_MAX_PUBLIC_PER_TENANT", "300")))
MAX_PUBLIC_WS_GLOBAL = max(50, int(os.getenv("WS_MAX_PUBLIC_GLOBAL", "1500")))

# Events that public clients (/ws/cliente) are permitted to receive
PUBLIC_CLIENT_EVENTS = {
    "config_updated",
    "catalog_updated",
    "store_status_changed",
    "order_status_updated",
    "order_updated",
}

class ConnectionManager:
    def __init__(self, *, shared_transport: bool = False) -> None:
        # Keeps track of active WebSocket connections grouped by restaurante_id and client_type
        # Structure: { tenant: {"internal": [...], "client": [...], "courier:<id>": [...] } }
        self.active_connections: dict[int, dict[str, list[WebSocket]]] = {}
        self.super_admin_connections: list[WebSocket] = []
        self.super_admin_identities: dict[WebSocket, tuple[str | None, str, asyncio.AbstractEventLoop]] = {}
        self.identities: dict[WebSocket, tuple[int, str, asyncio.AbstractEventLoop]] = {}
        self._public_client_ips: dict[WebSocket, str] = {}
        self._public_ip_counts: dict[str, int] = defaultdict(int)
        self._loop: asyncio.AbstractEventLoop | None = None
        self.bus = OperationalRealtimeBus(self._on_bus_event) if shared_transport else None

    def public_connection_allowed(self, restaurante_id: int, client_ip: str) -> bool:
        """Verifica caps de conexões públicas simultâneas por IP, tenant e global."""
        if client_ip and self._public_ip_counts.get(client_ip, 0) >= MAX_PUBLIC_WS_PER_IP:
            return False
        tenant_clients = len(self.active_connections.get(restaurante_id, {}).get("client", ()))
        if tenant_clients >= MAX_PUBLIC_WS_PER_TENANT:
            return False
        total_public = len(self._public_client_ips)
        if total_public >= MAX_PUBLIC_WS_GLOBAL:
            return False
        return True

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        if self.bus:
            self.bus.start()

    def stop(self) -> None:
        if self.bus:
            self.bus.stop()

    def _on_bus_event(self, envelope: dict) -> None:
        if self.bus and envelope.get("origin") == self.bus.instance_id:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        if envelope.get("action") == "super_admin_broadcast":
            message = envelope.get("message")
            if isinstance(message, dict):
                loop.call_soon_threadsafe(
                    lambda: asyncio.create_task(self._broadcast_super_admin_local(message))
                )
            return
        if envelope.get("action") == "super_admin_revoke":
            operator_id = envelope.get("operator_id")
            username = envelope.get("username")
            if (operator_id is None or isinstance(operator_id, str)) and (
                username is None or isinstance(username, str)
            ):
                loop.call_soon_threadsafe(
                    self._revoke_super_admin_local, operator_id, username
                )
            return
        rid = envelope.get("restaurante_id")
        if not isinstance(rid, int) or isinstance(rid, bool) or rid <= 0:
            return
        if envelope.get("action") == "revoke":
            user_id = envelope.get("user_id")
            if user_id is None or isinstance(user_id, str):
                loop.call_soon_threadsafe(self._revoke_local, rid, user_id)
        elif envelope.get("action") == "broadcast":
            message = envelope.get("message")
            audience = envelope.get("audience")
            if isinstance(message, dict) and audience in {"internal", "client", "all", "courier"}:
                loop.call_soon_threadsafe(
                    lambda: asyncio.create_task(self._broadcast_local(message, rid, audience))
                )

    @staticmethod
    def _audience(message: dict, target_audience: str | None) -> str:
        if target_audience in {"internal", "client", "all", "courier"}:
            return target_audience
        event_name = message.get("event") or message.get("type") or ""
        return "all" if event_name in PUBLIC_CLIENT_EVENTS else "internal"

    def _envelope(self, action: str, restaurante_id: int, **fields) -> dict:
        return {
            "version": 1, "event_id": uuid.uuid4().hex,
            "origin": self.bus.instance_id if self.bus else None,
            "action": action, "restaurante_id": restaurante_id, **fields,
        }

    def queue_committed_broadcast(self, db, message: dict, restaurante_id: int, *, target_audience: str | None = None) -> None:
        if not self.bus:
            db.info.setdefault("operational_realtime_after_commit", []).append(
                self._envelope("broadcast", restaurante_id, message=message, audience=self._audience(message, target_audience))
            )
            return
        envelope = self._envelope("broadcast", restaurante_id, message=message, audience=self._audience(message, target_audience))
        # No local send occurred: the publishing process must consume this after commit too.
        envelope["origin"] = None
        self.bus.queue_committed(db, envelope)

    def queue_committed_super_admin_sync(self, db, scope: str = "all", *, reason: str | None = None) -> None:
        """Queue a Super Admin sync broadcast inside the caller's DB transaction."""
        message: dict[str, str] = {"type": "central_sync", "scope": scope}
        if reason:
            message["reason"] = reason
        envelope = self._envelope("super_admin_broadcast", 0, message=message)
        envelope["origin"] = None
        if not self.bus:
            db.info.setdefault("operational_realtime_after_commit", []).append(envelope)
            return
        self.bus.queue_committed(db, envelope)

    async def connect(
        self,
        websocket: WebSocket,
        restaurante_id: int,
        client_type: str = "internal",
        subprotocol: str | None = None,
        user_id: str | None = None,
        client_ip: str | None = None,
    ) -> bool:
        if not isinstance(restaurante_id, int) or isinstance(restaurante_id, bool) or restaurante_id <= 0:
            logger.warning("Conexão WebSocket rejeitada: restaurante_id ausente ou inválido.")
            try:
                await websocket.close(code=1008)
            except Exception:
                pass
            return False

        if client_type == "client" and not self.public_connection_allowed(restaurante_id, client_ip or ""):
            logger.warning(
                "Conexão WebSocket pública rejeitada por limite de recursos: restaurante_id=%s",
                restaurante_id,
            )
            try:
                await websocket.close(code=1008)
            except Exception:
                pass
            return False

        if self.bus:
            await websocket.accept(subprotocol=subprotocol, headers=[
                (b"x-koma-instance", self.bus.instance_id[:8].encode())
            ])
        else:
            await websocket.accept(subprotocol=subprotocol)
        self._loop = asyncio.get_running_loop()
        if user_id is not None:
            self.identities[websocket] = (restaurante_id, user_id, asyncio.get_running_loop())

        if restaurante_id not in self.active_connections:
            self.active_connections[restaurante_id] = {"internal": [], "client": []}

        if client_type not in self.active_connections[restaurante_id]:
            self.active_connections[restaurante_id][client_type] = []

        if websocket not in self.active_connections[restaurante_id][client_type]:
            self.active_connections[restaurante_id][client_type].append(websocket)
            if client_type == "client" and client_ip:
                self._public_client_ips[websocket] = client_ip
                self._public_ip_counts[client_ip] += 1
        logger.info(f"WebSocket conectado: restaurante_id={restaurante_id}, client_type={client_type}")
        return True

    def disconnect(self, websocket: WebSocket, restaurante_id: int | None = None) -> None:
        self.identities.pop(websocket, None)
        tracked_ip = self._public_client_ips.pop(websocket, None)
        if tracked_ip:
            remaining = self._public_ip_counts.get(tracked_ip, 0) - 1
            if remaining <= 0:
                self._public_ip_counts.pop(tracked_ip, None)
            else:
                self._public_ip_counts[tracked_ip] = remaining
        if restaurante_id is not None and isinstance(restaurante_id, int) and not isinstance(restaurante_id, bool) and restaurante_id > 0:
            if restaurante_id in self.active_connections:
                for ctype, connections in list(self.active_connections[restaurante_id].items()):
                    if websocket in connections:
                        connections.remove(websocket)
                if not any(self.active_connections[restaurante_id].values()):
                    del self.active_connections[restaurante_id]
        else:
            for rid, ctype_dict in list(self.active_connections.items()):
                for ctype, connections in list(ctype_dict.items()):
                    if websocket in connections:
                        connections.remove(websocket)
                if not any(ctype_dict.values()):
                    del self.active_connections[rid]

    def revoke(self, restaurante_id: int, user_id: str | None = None) -> None:
        """Called after commit, including from synchronous request threads."""
        self._revoke_local(restaurante_id, user_id)
        if self.bus:
            try:
                self.bus.publish(self._envelope("revoke", restaurante_id, user_id=user_id))
            except Exception as exc:
                logger.warning("Cross-process WebSocket revocation publish failed: %s", type(exc).__name__)

    def _revoke_local(self, restaurante_id: int, user_id: str | None = None) -> None:
        for socket, (rid, uid, loop) in list(self.identities.items()):
            if rid != restaurante_id or (user_id is not None and uid != user_id):
                continue
            def close_connection(ws=socket, tenant=rid):
                self.disconnect(ws, tenant)
                async def close():
                    try:
                        await ws.close(code=1008)
                    except Exception:
                        pass
                asyncio.create_task(close())
            if not loop.is_closed():
                loop.call_soon_threadsafe(close_connection)

    async def broadcast(
        self,
        message: dict,
        restaurante_id: int | None = None,
        tenant_id: int | None = None,
        target_audience: str | None = None
    ) -> None:
        """
        Envia mensagem JSON para conexões ativas do restaurante.
        target_audience:
          - "internal": apenas app de garçom, caixa, KDS (padrão para operações internas).
          - "client": apenas clientes do cardápio público.
          - "all": conexões internas e públicas; nunca entregadores.
          - "courier": somente o grupo autenticado do courier_id, com hint mínimo.
          - None: determina automaticamente (eventos em PUBLIC_CLIENT_EVENTS -> "all", outros -> "internal").
        """
        if restaurante_id is None:
            restaurante_id = tenant_id

        if restaurante_id is None:
            try:
                from .database import current_restaurante_id
                restaurante_id = current_restaurante_id.get()
            except Exception:
                restaurante_id = None

        if not isinstance(restaurante_id, int) or isinstance(restaurante_id, bool) or restaurante_id <= 0:
            logger.warning("Broadcast ignorado: restaurante_id ausente ou inválido.")
            return

        audience = self._audience(message, target_audience)
        await self._broadcast_local(message, restaurante_id, audience)
        if self.bus:
            try:
                await asyncio.to_thread(self.bus.publish, self._envelope("broadcast", restaurante_id, message=message, audience=audience))
            except Exception as exc:
                logger.warning("Cross-process WebSocket broadcast failed: %s", type(exc).__name__)

    async def _broadcast_local(self, message: dict, restaurante_id: int, target_audience: str) -> None:
        if restaurante_id not in self.active_connections:
            return

        ctype_dict = self.active_connections[restaurante_id]
        sockets_to_send: list[WebSocket] = []

        if target_audience == "internal":
            sockets_to_send = list(ctype_dict.get("internal", []))
        elif target_audience == "client":
            sockets_to_send = list(ctype_dict.get("client", []))
        elif target_audience == "courier":
            courier_id = message.get("courier_id")
            if isinstance(courier_id, int) and not isinstance(courier_id, bool) and courier_id > 0:
                sockets_to_send = list(ctype_dict.get(f"courier:{courier_id}", []))
            # Never send operator payloads or IDs to a courier, even through the shared bus.
            message = {"event": "courier_panel_updated"}
        elif target_audience == "all":
            for kind in ("internal", "client"):
                sockets_to_send.extend(ctype_dict.get(kind, []))
        else:
            sockets_to_send = list(ctype_dict.get("internal", []))

        if not sockets_to_send:
            return

        # Uma conexão lenta não deve atrasar todos os outros caixas, garçons e
        # cardápios do restaurante. Envia em paralelo e remove apenas os peers
        # que falharam.
        results = await asyncio.gather(
            *(
                asyncio.wait_for(connection.send_json(message), timeout=2.0)
                for connection in sockets_to_send
            ),
            return_exceptions=True,
        )
        for connection, result in zip(sockets_to_send, results):
            if isinstance(result, Exception):
                self.disconnect(connection, restaurante_id)

    def broadcast_sync(
        self,
        message: dict,
        restaurante_id: int | None = None,
        tenant_id: int | None = None,
        target_audience: str | None = None,
    ) -> None:
        """Dispara broadcast de forma segura a partir de código síncrono ou threads de worker."""
        try:
            loop = asyncio.get_running_loop()
            if loop.is_running():
                loop.create_task(self.broadcast(message, restaurante_id=restaurante_id, tenant_id=tenant_id, target_audience=target_audience))
                return
        except RuntimeError:
            pass

        rid = restaurante_id if restaurante_id is not None else tenant_id
        if rid is None:
            from .database import current_restaurante_id
            rid = current_restaurante_id.get()
        if not isinstance(rid, int) or isinstance(rid, bool) or rid <= 0:
            return
        audience = self._audience(message, target_audience)
        if self._loop and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(
                lambda: asyncio.create_task(self._broadcast_local(message, rid, audience))
            )
        if self.bus:
            try:
                self.bus.publish(self._envelope("broadcast", rid, message=message, audience=audience))
            except Exception as exc:
                logger.warning("Cross-process WebSocket broadcast failed: %s", type(exc).__name__)

    async def connect_super_admin(
        self,
        websocket: WebSocket,
        *,
        subprotocol: str | None = None,
        operator_id: str | None = None,
        username: str | None = None,
    ) -> bool:
        if self.bus:
            await websocket.accept(subprotocol=subprotocol, headers=[
                (b"x-koma-instance", self.bus.instance_id[:8].encode())
            ])
        else:
            await websocket.accept(subprotocol=subprotocol)
        loop = asyncio.get_running_loop()
        self._loop = loop
        if username is not None:
            self.super_admin_identities[websocket] = (operator_id, str(username), loop)
        if websocket not in self.super_admin_connections:
            self.super_admin_connections.append(websocket)
        logger.info("WebSocket SuperAdmin conectado.")
        return True

    def disconnect_super_admin(self, websocket: WebSocket) -> None:
        self.super_admin_identities.pop(websocket, None)
        if websocket in self.super_admin_connections:
            self.super_admin_connections.remove(websocket)

    def revoke_super_admin(
        self,
        *,
        operator_id: str | None = None,
        username: str | None = None,
    ) -> None:
        """Fecha sockets SuperAdmin afetados após commit (inclusive entre processos)."""
        self._revoke_super_admin_local(operator_id, username)
        if self.bus:
            try:
                self.bus.publish(
                    self._envelope(
                        "super_admin_revoke",
                        0,
                        operator_id=operator_id,
                        username=username,
                    )
                )
            except Exception as exc:
                logger.warning("Cross-process SuperAdmin revocation publish failed: %s", type(exc).__name__)

    def _revoke_super_admin_local(
        self,
        operator_id: str | None = None,
        username: str | None = None,
    ) -> None:
        for socket, (op_id, uname, loop) in list(self.super_admin_identities.items()):
            if operator_id is not None and op_id != operator_id:
                if username is None or uname != username:
                    continue
            elif username is not None and uname != username:
                continue

            def close_connection(ws=socket):
                self.disconnect_super_admin(ws)

                async def close():
                    try:
                        await ws.close(code=1008)
                    except Exception:
                        pass

                asyncio.create_task(close())

            if not loop.is_closed():
                loop.call_soon_threadsafe(close_connection)

    async def _broadcast_super_admin_local(self, message: dict) -> None:
        sockets = list(self.super_admin_connections)
        if not sockets:
            return
        results = await asyncio.gather(
            *(asyncio.wait_for(ws.send_json(message), timeout=2.0) for ws in sockets),
            return_exceptions=True,
        )
        for ws, result in zip(sockets, results):
            if isinstance(result, Exception):
                self.disconnect_super_admin(ws)

    async def broadcast_super_admin(self, scope: str = "all", *, reason: str | None = None) -> None:
        message: dict[str, str] = {"type": "central_sync", "scope": scope}
        if reason:
            message["reason"] = reason
        await self._broadcast_super_admin_local(message)
        if self.bus:
            try:
                await asyncio.to_thread(
                    self.bus.publish,
                    self._envelope("super_admin_broadcast", 0, message=message),
                )
            except Exception as exc:
                logger.warning("Cross-process SuperAdmin WebSocket broadcast failed: %s", type(exc).__name__)

    def broadcast_super_admin_sync(self, scope: str = "all", *, reason: str | None = None) -> None:
        """Notifica sessões da KÔMA Central de forma segura a partir de código síncrono."""
        try:
            loop = asyncio.get_running_loop()
            if loop.is_running():
                loop.create_task(self.broadcast_super_admin(scope, reason=reason))
                return
        except RuntimeError:
            pass

        message: dict[str, str] = {"type": "central_sync", "scope": scope}
        if reason:
            message["reason"] = reason
        if self._loop and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(
                lambda: asyncio.create_task(self._broadcast_super_admin_local(message))
            )
        if self.bus:
            try:
                self.bus.publish(self._envelope("super_admin_broadcast", 0, message=message))
            except Exception as exc:
                logger.warning("Cross-process SuperAdmin WebSocket broadcast failed: %s", type(exc).__name__)

# Singleton instance of the connection manager
manager = ConnectionManager(shared_transport=True)
