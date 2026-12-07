"""Validate opaque operator tokens against the configured issuer on every request."""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any

import httpx

from .mcp_observability import record_oauth_introspection
from .mcp_profiles import VALID_MCP_ROLES, MCPPrincipal

logger = logging.getLogger("koma.mcp.auth")
logger.setLevel(logging.INFO)

READ_SCOPE = "mcp:ops:read"
DEFAULT_RATE_LIMIT_PER_MINUTE = 120


def parse_operators_json(raw: str | None) -> dict[str, dict[str, Any]]:
    """Parse optional KOMA_MCP_OPERATORS_JSON registry with strict schema checks."""
    if raw is None or not raw.strip():
        return {}
    parsed = json.loads(raw)
    if not isinstance(parsed, dict) or not 1 <= len(parsed) <= 32:
        raise ValueError("Invalid KOMA_MCP_OPERATORS_JSON")
    registry: dict[str, dict[str, Any]] = {}
    for sub, spec in parsed.items():
        if not isinstance(sub, str) or not sub.strip() or not isinstance(spec, dict):
            raise ValueError("Invalid operator entry in KOMA_MCP_OPERATORS_JSON")
        role = str(spec.get("role") or "founder").strip()
        if role not in VALID_MCP_ROLES:
            raise ValueError(f"Invalid MCP role: {role}")
        raw_tenants = spec.get("allowed_tenants", "*")
        allowed_tenants: frozenset[int] | None
        if raw_tenants is None or raw_tenants == "*":
            allowed_tenants = None
        elif isinstance(raw_tenants, list) and all(
            type(v) is int and v > 0 for v in raw_tenants
        ):
            allowed_tenants = frozenset(raw_tenants)
        else:
            raise ValueError("Invalid allowed_tenants in KOMA_MCP_OPERATORS_JSON")
        raw_scopes = spec.get("scopes") or [READ_SCOPE]
        if not isinstance(raw_scopes, list) or not raw_scopes or any(
            not isinstance(s, str) or not s.strip() for s in raw_scopes
        ):
            raise ValueError("Invalid scopes in KOMA_MCP_OPERATORS_JSON")
        registry[sub.strip()] = {
            "role": role,
            "allowed_tenants": allowed_tenants,
            "scopes": frozenset(s.strip() for s in raw_scopes),
        }
    return registry


def _merge_allowed_tenants(
    local_tenants: frozenset[int] | None,
    issuer_tenants: Any,
) -> frozenset[int] | None:
    parsed_issuer: frozenset[int] | None
    if issuer_tenants is None or issuer_tenants == "*":
        parsed_issuer = None
    elif isinstance(issuer_tenants, list) and all(type(v) is int and v > 0 for v in issuer_tenants):
        parsed_issuer = frozenset(issuer_tenants)
    else:
        parsed_issuer = local_tenants
    if local_tenants is None:
        return parsed_issuer
    if parsed_issuer is None:
        return local_tenants
    return local_tenants & parsed_issuer


@dataclass(frozen=True)
class OperatorAccess:
    issuer: str
    resource: str
    client_id: str
    subject: str
    secret: str = field(repr=False)

    client_ids: tuple[str, ...] = ()
    operators: dict[str, dict[str, Any]] = field(default_factory=dict)
    rate_limit_per_minute: int = DEFAULT_RATE_LIMIT_PER_MINUTE
    _rate_lock: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False, compare=False)
    _rate_windows: dict[tuple[str, str], deque[float]] = field(
        default_factory=dict, init=False, repr=False, compare=False
    )

    def _effective_operators(self) -> dict[str, dict[str, Any]]:
        if self.operators:
            return self.operators
        return {
            self.subject: {
                "role": "founder",
                "allowed_tenants": None,
                "scopes": frozenset({READ_SCOPE}),
            }
        }

    def _within_rate_limit(self, sub: str, client_id: str) -> bool:
        limit = self.rate_limit_per_minute
        if limit <= 0:
            return True
        now = time.monotonic()
        cutoff = now - 60.0
        key = (sub, client_id)
        with self._rate_lock:
            bucket = self._rate_windows.get(key)
            if bucket is None:
                if len(self._rate_windows) > 256:
                    self._rate_windows.clear()
                bucket = deque()
                self._rate_windows[key] = bucket
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                return False
            bucket.append(now)
            return True

    async def authenticate(
        self, token: str, client: httpx.AsyncClient
    ) -> tuple[int, MCPPrincipal | None]:
        started = time.perf_counter()
        request_id = uuid.uuid4().hex

        def decision(status: int, reason: str, principal: MCPPrincipal | None = None) -> tuple[int, MCPPrincipal | None]:
            # Fixed categories only: never log tokens, subjects, URLs or claims.
            duration_ms = round((time.perf_counter() - started) * 1000, 2)
            logger.info(json.dumps({
                "event": "mcp_introspection", "status": status, "reason": reason,
                "request_id": request_id,
                "duration_ms": duration_ms,
            }))
            record_oauth_introspection(
                status=status,
                reason=reason,
                duration_ms=duration_ms,
                request_id=request_id,
            )
            return status, principal

        try:
            response = await client.post(
                self.issuer.rstrip("/") + "/introspect",
                headers={"Authorization": f"Bearer {self.secret}", "X-MCP-Request-ID": request_id},
                data={"token": token},
            )
            if response.status_code == 429:
                return decision(503, "issuer_rate_limited")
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

        allowed_clients = self.client_ids or (self.client_id,)
        operators = self._effective_operators()
        sub = claims.get("sub")
        client_id = claims.get("client_id")
        if (
            claims.get("iss") != self.issuer
            or claims.get("aud") != self.resource
            or client_id not in allowed_clients
            or not isinstance(sub, str)
            or sub not in operators
        ):
            return decision(401, "binding_mismatch")
        if type(claims.get("exp")) is not int:
            return decision(503, "issuer_invalid_expiry")
        if claims["exp"] <= time.time():
            return decision(401, "access_expired")

        scopes = claims.get("scope")
        if not isinstance(scopes, str) or READ_SCOPE not in scopes.split(" "):
            return decision(403, "insufficient_scope")

        op_policy = operators[sub]
        granted_scopes = frozenset(s for s in scopes.split(" ") if s)
        if not op_policy["scopes"] & granted_scopes:
            return decision(403, "insufficient_scope")

        issuer_role = claims.get("role")
        role = op_policy["role"]
        if isinstance(issuer_role, str) and issuer_role in VALID_MCP_ROLES and role == "founder" and self.operators:
            role = op_policy["role"]
        elif isinstance(issuer_role, str) and issuer_role in VALID_MCP_ROLES and not self.operators:
            role = issuer_role

        if not self._within_rate_limit(sub, str(client_id)):
            return decision(429, "rate_limit_exceeded")

        principal = MCPPrincipal(
            sub=sub,
            client_id=str(client_id),
            role=role,
            scopes=granted_scopes,
            allowed_tenants=_merge_allowed_tenants(
                op_policy["allowed_tenants"], claims.get("allowed_tenants")
            ),
            request_id=request_id,
        )
        return decision(200, "active", principal)

    async def check(self, token: str, client: httpx.AsyncClient) -> int:
        status, _ = await self.authenticate(token, client)
        return status
