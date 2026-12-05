"""Validate opaque operator tokens against the configured issuer on every request."""

import json
import logging
import time
import uuid
from dataclasses import dataclass, field

import httpx

logger = logging.getLogger("koma.mcp.auth")
logger.setLevel(logging.INFO)

READ_SCOPE = "mcp:ops:read"


@dataclass(frozen=True)
class OperatorAccess:
    issuer: str
    resource: str
    client_id: str
    subject: str
    secret: str = field(repr=False)

    client_ids: tuple[str, ...] = ()

    async def check(self, token: str, client: httpx.AsyncClient) -> int:
        started = time.perf_counter()
        request_id = uuid.uuid4().hex

        def decision(status: int, reason: str) -> int:
            # Fixed categories only: never log tokens, subjects, URLs or claims.
            logger.info(json.dumps({
                "event": "mcp_introspection", "status": status, "reason": reason,
                "request_id": request_id,
                "duration_ms": round((time.perf_counter() - started) * 1000, 2),
            }))
            return status

        try:
            response = await client.post(
                self.issuer.rstrip("/") + "/introspect",
                headers={"Authorization": f"Bearer {self.secret}", "X-MCP-Request-ID": request_id},
                data={"token": token},
            )
            if response.status_code != 200:
                return decision(503, "issuer_http_error")
            claims = response.json()
        except httpx.TimeoutException:
            return decision(503, "issuer_timeout")
        except httpx.HTTPError:
            return decision(503, "issuer_transport_error")
        except ValueError:
            return decision(503, "issuer_invalid_json")
        if not isinstance(claims, dict) or type(claims.get("active")) is not bool:
            return decision(503, "issuer_invalid_claims")
        if claims["active"] is False:
            return decision(401, "inactive")
        if (
            claims.get("iss") != self.issuer
            or claims.get("aud") != self.resource
            or claims.get("client_id") not in (self.client_ids or (self.client_id,))
            or claims.get("sub") != self.subject
        ):
            return decision(401, "binding_mismatch")
        if type(claims.get("exp")) is not int:
            return decision(503, "issuer_invalid_expiry")
        if claims["exp"] <= time.time():
            return decision(401, "access_expired")
        scopes = claims.get("scope")
        if not isinstance(scopes, str) or READ_SCOPE not in scopes.split(" "):
            return decision(403, "insufficient_scope")
        return decision(200, "active")
