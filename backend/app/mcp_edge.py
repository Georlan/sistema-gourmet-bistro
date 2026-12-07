"""Optional, stateless engineering MCP at the existing ASGI entry point."""

import json
import logging
import os
from contextlib import asynccontextmanager
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError
from sqlalchemy.exc import DBAPIError
from starlette.datastructures import Headers
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .mcp_auth import (
    DEFAULT_RATE_LIMIT_PER_MINUTE,
    READ_SCOPE,
    OperatorAccess,
    parse_operators_json,
)
from .mcp_catalog import MCP_CATALOG_VERSION
from .mcp_db_guard import MCPBusyError, MCPQueryTimeoutError, run_protected_db_read
from .mcp_health import build_in_memory_system_health
from .mcp_ops_queries import (
    get_catalog_modifier_anomalies,
    get_checkout_outcomes,
    get_print_flow_summary,
    get_restaurant_billing_and_contract_summary,
    get_restaurant_readiness_summary,
    list_restaurants_operational_summary,
    preview_restaurant_provisioning_readonly,
    verify_tenant_deprovision_readonly,
)
from .mcp_profiles import authorize_mcp_tool, current_mcp_principal
from .product_catalog import load_product_catalog
from .services.provisioning_blueprint import ProvisioningBlueprint

MCP_PATH = "/mcp"
METADATA_PATH = "/.well-known/oauth-protected-resource/mcp"
logger = logging.getLogger("koma.mcp")
logger.setLevel(logging.INFO)


def _https_url(key: str, path: str | None = None) -> str:
    value = os.environ[key]
    url = urlsplit(value)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.query
        or url.fragment
        or (path is not None and url.path != path)
    ):
        raise ValueError(f"Invalid {key}")
    return value


def _product_server(resource: str):
    from mcp.server.mcpserver import MCPServer
    from mcp.server.transport_security import TransportSecuritySettings
    from mcp.types import ToolAnnotations

    server = MCPServer("KÔMA Engenharia")
    catalog = load_product_catalog()

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    def ops_get_product_contract() -> dict[str, Any]:
        """Contrato versionado de planos, capacidades e regras. Estados são declarações do catálogo."""
        logger.info('{"event":"tool_call","tool":"ops_get_product_contract"}')
        if denied := authorize_mcp_tool("ops_get_product_contract"):
            return denied
        return {
            key: catalog[key]
            for key in (
                "version",
                "plans",
                "capabilities",
                "future_modules",
                "navigation_rules",
                "endpoint_rules",
                "commercial_comparison_rules",
                "comparison_matrix",
                "online_order_commission_enabled",
                "annual_discount_rate",
                "founders_program",
                "onboarding",
            )
        }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    def ops_get_system_health() -> dict[str, Any]:
        """Saúde em memória por fluxo (pool DB, WebSocket, outbox) sem abrir conexão ao banco."""
        logger.info('{"event":"tool_call","tool":"ops_get_system_health"}')
        if denied := authorize_mcp_tool("ops_get_system_health"):
            return denied
        return build_in_memory_system_health()

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_checkout_outcomes(window_minutes: int = 60) -> dict[str, Any]:
        """Desfechos agregados de pedidos persistidos e pagamentos online em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_checkout_outcomes"}')
        if denied := authorize_mcp_tool("ops_get_checkout_outcomes"):
            return denied
        if isinstance(window_minutes, bool) or not isinstance(window_minutes, int) or window_minutes not in (15, 60, 1440):
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "window_minutes must be one of 15, 60, or 1440.",
                    "retryable": False,
                },
            }
        try:
            return await run_protected_db_read(
                f"checkout_outcomes:{window_minutes}",
                lambda db: get_checkout_outcomes(db, window_minutes=window_minutes),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_print_flow_summary() -> dict[str, Any]:
        """Resumo agregado da fila de impressão e atividade dos agentes em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_print_flow_summary"}')
        if denied := authorize_mcp_tool("ops_get_print_flow_summary"):
            return denied
        try:
            return await run_protected_db_read(
                "print_flow_summary",
                lambda db: get_print_flow_summary(db),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_list_restaurants(limit: int = 50, include_suspended: bool = True) -> dict[str, Any]:
        """Lista resumo operacional dos restaurantes sem PII em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_list_restaurants"}')
        if denied := authorize_mcp_tool("ops_list_restaurants"):
            return denied
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 100:
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "limit must be an integer between 1 and 100.",
                    "retryable": False,
                },
            }
        principal = current_mcp_principal.get()
        allowed_tenants = principal.allowed_tenants if principal else None
        try:
            payload = await run_protected_db_read(
                f"restaurants_list:{limit}:{bool(include_suspended)}",
                lambda db: list_restaurants_operational_summary(
                    db,
                    limit=limit,
                    include_suspended=bool(include_suspended),
                ),
            )
            if allowed_tenants is not None and isinstance(payload, dict) and isinstance(payload.get("restaurants"), list):
                filtered = [r for r in payload["restaurants"] if int(r.get("id", 0)) in allowed_tenants]
                return {**payload, "restaurants": filtered, "total": len(filtered)}
            return payload
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_restaurant_readiness(tenant_id: int) -> dict[str, Any]:
        """Consulta prontidão, catálogo e impressão de um restaurante em transação READ ONLY sem PII."""
        logger.info('{"event":"tool_call","tool":"ops_get_restaurant_readiness"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "tenant_id must be a positive integer.",
                    "retryable": False,
                },
            }
        if denied := authorize_mcp_tool("ops_get_restaurant_readiness", tenant_id=tenant_id):
            return denied
        try:
            return await run_protected_db_read(
                f"restaurant_readiness:{tenant_id}",
                lambda db: get_restaurant_readiness_summary(db, tenant_id),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_restaurant_billing_and_contract(tenant_id: int) -> dict[str, Any]:
        """Consulta situação contratual, trial, faturas e divergências de um restaurante em READ ONLY sem PII."""
        logger.info('{"event":"tool_call","tool":"ops_get_restaurant_billing_and_contract"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "tenant_id must be a positive integer.",
                    "retryable": False,
                },
            }
        if denied := authorize_mcp_tool("ops_get_restaurant_billing_and_contract", tenant_id=tenant_id):
            return denied
        try:
            return await run_protected_db_read(
                f"restaurant_billing:{tenant_id}",
                lambda db: get_restaurant_billing_and_contract_summary(db, tenant_id),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_preview_restaurant_provisioning(
        structured_text: str | None = None,
        name: str | None = None,
        subdomain: str | None = None,
        plan: str | None = None,
        operation_profile: str | None = None,
        segment_preset: str | None = None,
        menu_text: str | None = None,
        blueprint: dict[str, Any] | None = None,
        temporary_access: bool = False,
    ) -> dict[str, Any]:
        """Pré-visualiza provisionamento (dry-run sem escrita nem PII) em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_preview_restaurant_provisioning"}')
        if denied := authorize_mcp_tool("ops_preview_restaurant_provisioning"):
            return denied
        if not (structured_text or name):
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Provide structured_text or name to preview.",
                    "retryable": False,
                },
            }
        parsed_blueprint: ProvisioningBlueprint | None = None
        if blueprint is not None:
            try:
                parsed_blueprint = ProvisioningBlueprint.model_validate(blueprint)
            except ValidationError as exc:
                return {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": str(exc.errors()[0].get("msg") if exc.errors() else exc),
                        "retryable": False,
                    },
                }
        try:
            return await run_protected_db_read(
                None,
                lambda db: preview_restaurant_provisioning_readonly(
                    db,
                    structured_text=structured_text,
                    name=name,
                    subdomain=subdomain,
                    plan=plan,
                    operation_profile=operation_profile,
                    segment_preset=segment_preset,
                    menu_text=menu_text,
                    blueprint=parsed_blueprint,
                    temporary_access=temporary_access,
                ),
                ttl_seconds=0.0,
            )
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            return {
                "status": "unknown",
                "error": {"code": "VALIDATION_ERROR", "message": str(exc.detail), "retryable": False},
            }
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_verify_tenant_deprovision(tenant_id: int) -> dict[str, Any]:
        """Audita resíduos operacionais, storage e política de ID de um tenant em READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_verify_tenant_deprovision"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return {
                "status": "unknown",
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "tenant_id must be a positive integer.",
                    "retryable": False,
                },
            }
        if denied := authorize_mcp_tool("ops_verify_tenant_deprovision", tenant_id=tenant_id):
            return denied
        try:
            return await run_protected_db_read(
                f"tenant_deprovision_verify:{tenant_id}",
                lambda db: verify_tenant_deprovision_readonly(db, tenant_id),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_catalog_modifier_anomalies() -> dict[str, Any]:
        """Agregado READ ONLY de complementos obrigatórios; cobertura parcial sem achados é inconclusiva."""
        logger.info('{"event":"tool_call","tool":"ops_get_catalog_modifier_anomalies"}')
        if denied := authorize_mcp_tool("ops_get_catalog_modifier_anomalies"):
            return denied
        try:
            return await run_protected_db_read(
                "catalog_modifier_anomalies",
                lambda db: get_catalog_modifier_anomalies(db),
            )
        except MCPBusyError:
            return {
                "status": "unknown",
                "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True},
            }
        except MCPQueryTimeoutError:
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }
        except DBAPIError as exc:
            # PostgreSQL statement_timeout raises query_canceled before the
            # outer guard can return its own MCPQueryTimeoutError.
            if getattr(exc.orig, "pgcode", None) != "57014" and getattr(exc.orig, "sqlstate", None) != "57014":
                raise
            return {
                "status": "unknown",
                "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True},
            }

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_read_journey(
        journey: Literal["health", "triage", "qa"], tenant_id: int | None = None,
    ) -> dict[str, Any]:
        """Leitura recomendada: health sem banco; triage/qa exigem restaurante. Evidência parcial não comprova operação física."""
        from .mcp_journeys import build_journey

        logger.info(json.dumps({"event": "tool_call", "tool": "ops_read_journey", "journey": journey}))
        if denied := authorize_mcp_tool("ops_read_journey", tenant_id=tenant_id if isinstance(tenant_id, int) and tenant_id > 0 else None):
            return denied
        if journey == "health":
            return build_journey(journey, build_in_memory_system_health())
        if type(tenant_id) is not int or tenant_id <= 0:
            return build_journey(journey, {"error": {"code": "VALIDATION_ERROR"}})
        # Reuse the existing bounded reader/cache, tenant context and READ ONLY
        # transaction. No global scan or second query for the QA view.
        readiness = await ops_get_restaurant_readiness(tenant_id)
        return build_journey(journey, readiness)

    host = urlsplit(resource).netloc
    return server.streamable_http_app(
        stateless_http=True,
        json_response=True,
        max_request_body_size=16_384,
        transport_security=TransportSecuritySettings(
            allowed_hosts=[host], allowed_origins=[f"https://{host}"]
        ),
    )


class RootASGIDispatcher:
    def __init__(self, app: ASGIApp, *, access: OperatorAccess | None):
        self.app = app
        self.access = access

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        path = scope.get("path")
        if scope["type"] != "http" or path not in (MCP_PATH, METADATA_PATH):
            await self.app(scope, receive, send)
            return
        access = self.access
        if access is None:
            response = Response(status_code=404)
        elif path == METADATA_PATH:
            if scope["method"] in ("GET", "HEAD"):
                response = JSONResponse(
                    {
                        "resource": access.resource,
                        "authorization_servers": [access.issuer],
                        "scopes_supported": [READ_SCOPE],
                        "bearer_methods_supported": ["header"],
                    },
                    headers={"X-Koma-MCP-Catalog-Version": MCP_CATALOG_VERSION},
                )
            else:
                response = Response(status_code=405, headers={"Allow": "GET, HEAD"})
        else:
            credentials = Headers(scope=scope).getlist("authorization")
            scheme, _, token = (
                credentials[0].partition(" ") if len(credentials) == 1 else ("", "", "")
            )
            status = 401
            principal = None
            if (
                scheme.lower() == "bearer"
                and token
                and len(token) <= 8192
                and not any(c.isspace() for c in token)
            ):
                client = scope.get("state", {}).get("mcp_introspection_client")
                if client is None:
                    status = 503
                else:
                    status, principal = await access.authenticate(token, client)
            logger.info(json.dumps({"event": "mcp_access", "status": status}))
            if status == 200:
                token_ctx = current_mcp_principal.set(principal)
                try:
                    await scope["state"]["mcp_app"](scope, receive, send)
                finally:
                    current_mcp_principal.reset(token_ctx)
                return
            headers = {"Cache-Control": "no-store"}
            if status == 429:
                headers["Retry-After"] = "5"
            elif status == 503:
                headers["Retry-After"] = "2"
            if status in (401, 403):
                metadata = access.resource.removesuffix(MCP_PATH) + METADATA_PATH
                error = "invalid_token" if status == 401 else "insufficient_scope"
                headers["WWW-Authenticate"] = (
                    f'Bearer error="{error}", resource_metadata="{metadata}", scope="{READ_SCOPE}"'
                )
            response = Response(status_code=status, headers=headers)
        await response(scope, receive, send)


def _authorized_client_ids() -> tuple[str, ...]:
    raw = os.getenv("KOMA_MCP_CLIENT_IDS")
    if raw is None:
        return ()
    clients = json.loads(raw)
    if (not isinstance(clients, list) or not 1 <= len(clients) <= 16
            or any(not isinstance(value, str) or not value.strip() for value in clients)):
        raise ValueError("Invalid KOMA_MCP_CLIENT_IDS")
    return tuple(clients)


def install_engineering_mcp(app: FastAPI):
    access = None
    if os.getenv("KOMA_MCP_ENABLED", "false").strip().lower() == "true":
        operators = parse_operators_json(os.getenv("KOMA_MCP_OPERATORS_JSON"))
        rate_limit = int(os.getenv("KOMA_MCP_RATE_LIMIT_PER_MINUTE", str(DEFAULT_RATE_LIMIT_PER_MINUTE)))
        access = OperatorAccess(
            issuer=_https_url("KOMA_MCP_ISSUER"),
            resource=_https_url("KOMA_MCP_RESOURCE", MCP_PATH),
            client_id=os.environ["KOMA_MCP_CLIENT_ID"],
            subject=os.environ["KOMA_MCP_OPERATOR_SUB"],
            secret=os.environ["KOMA_MCP_INTROSPECTION_SECRET"],
            client_ids=_authorized_client_ids(),
            operators=operators,
            rate_limit_per_minute=rate_limit,
        )
        if not all(
            (access.client_id.strip(), access.subject.strip(), access.secret.strip())
        ):
            raise ValueError("Empty MCP operator configuration")
        original_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def lifespan(application):
            mcp_app = _product_server(access.resource)
            async with (
                original_lifespan(application) as state,
                mcp_app.router.lifespan_context(mcp_app),
                httpx.AsyncClient(
                    timeout=2, trust_env=False, follow_redirects=False
                ) as client,
            ):
                yield {
                    **(state or {}),
                    "mcp_introspection_client": client,
                    "mcp_app": mcp_app,
                }

        app.router.lifespan_context = lifespan

    # Registered last so the two dedicated paths are handled before tenant JWT middleware.
    app.add_middleware(RootASGIDispatcher, access=access)
