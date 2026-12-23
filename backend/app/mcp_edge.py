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
from .mcp_coordination import get_agent_coordination_board
from .mcp_db_guard import (
    MCPBusyError,
    MCPQueryTimeoutError,
    last_mcp_read_meta,
    run_protected_db_read,
)
from .mcp_health import build_in_memory_system_health
from .mcp_knowledge import (
    DEFAULT_KNOWLEDGE_MAX_CHARS,
    build_prompt_messages,
    list_knowledge_topics,
    query_knowledge,
    read_knowledge_resource,
)
from .mcp_observability import get_mcp_self_health, record_mcp_tool_call
from .mcp_operational_intelligence import (
    build_guided_support_diagnosis,
    get_operations_floor_diagnostics,
    get_payment_diagnostics,
    get_platform_overview,
    get_release_status,
    get_restaurant_360,
    trace_order_journey,
)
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
from .mcp_veracity import (
    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
    CLAIMED_PIX_NOT_SETTLED,
    DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
    LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
    PRINT_JOB_NOT_PHYSICAL_PAPER,
    SAAS_BILLING_NOT_CONSUMER_PAYMENT,
    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
    ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
    attach_veracity_envelope,
)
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


def _consume_read_meta() -> tuple[dict[str, Any] | None, int | None, int | None]:
    meta = last_mcp_read_meta.get()
    if meta is None:
        return None, None, None
    last_mcp_read_meta.set(None)
    return (
        {
            "used": meta.cache_used,
            "age_seconds": meta.cache_age_seconds,
            "ttl_seconds": meta.ttl_seconds,
        },
        meta.db_queries_executed,
        meta.query_budget,
    )


def _with_veracity(
    payload: dict[str, Any],
    *,
    tool_name: str,
    information_source: list[str] | tuple[str, ...],
    verification_status: str | None = None,
    observed_state: str | None = None,
    tenant_id: int | None = None,
    window_minutes: int | None = None,
    verifiable_evidence: list[str] | None = None,
    not_covered: list[str] | None = None,
    limitations: list[str] | tuple[str, ...] = (),
    divergences: list[Any] | None = None,
    next_verification: str | None = None,
    db_queries_override: int | None = None,
) -> dict[str, Any]:
    raw_meta = last_mcp_read_meta.get()
    duration_ms = raw_meta.duration_ms if raw_meta is not None else 0.0
    cache_meta, db_queries, query_budget = _consume_read_meta()
    used_queries = db_queries_override if db_queries_override is not None else db_queries
    envelope = attach_veracity_envelope(
        payload,
        tool_name=tool_name,
        information_source=information_source,
        verification_status=verification_status,
        observed_state=observed_state,
        tenant_id=tenant_id,
        window_minutes=window_minutes,
        verifiable_evidence=verifiable_evidence,
        not_covered=not_covered,
        limitations=limitations,
        cache_meta=cache_meta,
        db_queries_executed=used_queries,
        query_budget=query_budget if db_queries_override is None else 0,
        divergences=divergences,
        next_verification=next_verification,
    )
    err_obj = payload.get("error") if isinstance(payload, dict) else None
    err_code = str(err_obj.get("code")) if isinstance(err_obj, dict) and err_obj.get("code") else None
    record_mcp_tool_call(
        tool_name=tool_name,
        duration_ms=duration_ms,
        verification_status=envelope["veracity"]["verification_status"],
        cache_used=bool(cache_meta and cache_meta.get("used")),
        db_queries=int(used_queries or 0),
        error_code=err_code,
    )
    return envelope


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
            return _with_veracity(denied, tool_name="ops_get_product_contract", information_source=["mcp_rbac"], db_queries_override=0)
        payload = {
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
        return _with_veracity(
            payload,
            tool_name="ops_get_product_contract",
            information_source=["static_product_contract"],
            observed_state="published_contract",
            verification_status="confirmed",
            verifiable_evidence=[f"product_contract_version={catalog.get('version')}"],
            not_covered=["tenant_runtime_state", "live_billing_status"],
            limitations=[CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY],
            db_queries_override=0,
            next_verification="Consultar ops_get_restaurant_readiness ou ops_get_restaurant_billing_and_contract para estado real de uma loja.",
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    def ops_get_system_health() -> dict[str, Any]:
        """Saúde em memória por fluxo (pool DB, WebSocket, outbox) sem abrir conexão ao banco."""
        logger.info('{"event":"tool_call","tool":"ops_get_system_health"}')
        if denied := authorize_mcp_tool("ops_get_system_health"):
            return _with_veracity(denied, tool_name="ops_get_system_health", information_source=["mcp_rbac"], db_queries_override=0)
        payload = build_in_memory_system_health()
        return _with_veracity(
            payload,
            tool_name="ops_get_system_health",
            information_source=["in_memory_runtime_telemetry"],
            observed_state=payload.get("overall_status"),
            verification_status="partially_verified",
            verifiable_evidence=[
                f"db_pool={payload['flows']['db_pool']['status']}",
                f"realtime_websocket={payload['flows']['realtime_websocket']['status']}",
                f"outbox_worker={payload['flows']['outbox_worker']['status']}",
            ],
            not_covered=payload["coverage"]["not_covered"],
            limitations=[LOCAL_INSTANCE_NOT_GLOBAL_HEALTH],
            db_queries_override=0,
            next_verification="Cruzar com ops_get_checkout_outcomes e ops_get_print_flow_summary para evidência em banco.",
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_checkout_outcomes(window_minutes: int = 60) -> dict[str, Any]:
        """Desfechos agregados de pedidos persistidos e pagamentos online em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_checkout_outcomes"}')
        if denied := authorize_mcp_tool("ops_get_checkout_outcomes"):
            return _with_veracity(denied, tool_name="ops_get_checkout_outcomes", information_source=["mcp_rbac"], db_queries_override=0)
        if isinstance(window_minutes, bool) or not isinstance(window_minutes, int) or window_minutes not in (15, 60, 1440):
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "window_minutes must be one of 15, 60, or 1440.",
                        "retryable": False,
                    },
                },
                tool_name="ops_get_checkout_outcomes",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"checkout_outcomes:{window_minutes}",
                lambda db: get_checkout_outcomes(db, window_minutes=window_minutes),
            )
            total_orders = int(payload.get("persisted_orders", {}).get("total", 0))
            if total_orders == 0:
                status = "no_data_in_coverage"
                limitations = [ZERO_ORDERS_NOT_HEALTHY_CHECKOUT, CLAIMED_PIX_NOT_SETTLED]
                next_check = "Sem pedidos persistidos na janela; verificar tráfego real e saúde de captura no cliente antes de assumir checkout saudável."
            else:
                status = "partially_verified"
                limitations = [CLAIMED_PIX_NOT_SETTLED]
                next_check = "Confirmar liquidação real no provedor de pagamento para pedidos Pix pendentes."
            return _with_veracity(
                payload,
                tool_name="ops_get_checkout_outcomes",
                information_source=["postgresql_readonly_rls"],
                verification_status=status,
                window_minutes=window_minutes,
                verifiable_evidence=[f"persisted_orders_total={total_orders}"],
                not_covered=["pre_persistence_client_failures", "external_psp_settlement_webhooks"],
                limitations=limitations,
                next_verification=next_check,
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_checkout_outcomes",
                information_source=["postgresql_readonly_rls"],
                window_minutes=window_minutes,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_checkout_outcomes",
                information_source=["postgresql_readonly_rls"],
                window_minutes=window_minutes,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_print_flow_summary() -> dict[str, Any]:
        """Resumo agregado da fila de impressão e atividade dos agentes em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_print_flow_summary"}')
        if denied := authorize_mcp_tool("ops_get_print_flow_summary"):
            return _with_veracity(denied, tool_name="ops_get_print_flow_summary", information_source=["mcp_rbac"], db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                "print_flow_summary",
                lambda db: get_print_flow_summary(db),
            )
            return _with_veracity(
                payload,
                tool_name="ops_get_print_flow_summary",
                information_source=["postgresql_readonly_rls"],
                verification_status="partially_verified",
                not_covered=["physical_paper_output", "printer_hardware_usb_bluetooth"],
                limitations=[PRINT_JOB_NOT_PHYSICAL_PAPER, SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE],
                next_verification="Verificar horário de funcionamento da loja e estado físico no terminal antes de concluir falha de hardware.",
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_print_flow_summary",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_print_flow_summary",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_list_restaurants(limit: int = 50, include_suspended: bool = True) -> dict[str, Any]:
        """Lista resumo operacional dos restaurantes sem PII em transação READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_list_restaurants"}')
        if denied := authorize_mcp_tool("ops_list_restaurants"):
            return _with_veracity(denied, tool_name="ops_list_restaurants", information_source=["mcp_rbac"], db_queries_override=0)
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 100:
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "limit must be an integer between 1 and 100.",
                        "retryable": False,
                    },
                },
                tool_name="ops_list_restaurants",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        principal = current_mcp_principal.get()
        allowed_tenants = principal.allowed_tenants if principal else None
        try:
            last_mcp_read_meta.set(None)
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
                payload = {**payload, "restaurants": filtered, "total": len(filtered)}
            total_listed = int(payload.get("total", 0)) if isinstance(payload, dict) else 0
            return _with_veracity(
                payload,
                tool_name="ops_list_restaurants",
                information_source=["postgresql_readonly_rls"],
                observed_state="listed" if total_listed > 0 else "empty",
                verification_status="no_data_in_coverage" if total_listed == 0 else "partially_verified",
                limitations=[CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY, SAAS_BILLING_NOT_CONSUMER_PAYMENT],
                next_verification="Usar ops_get_restaurant_readiness para diagnosticar uma loja específica.",
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_list_restaurants",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_list_restaurants",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_restaurant_readiness(tenant_id: int) -> dict[str, Any]:
        """Consulta prontidão, catálogo e impressão de um restaurante em transação READ ONLY sem PII."""
        logger.info('{"event":"tool_call","tool":"ops_get_restaurant_readiness"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "tenant_id must be a positive integer.",
                        "retryable": False,
                    },
                },
                tool_name="ops_get_restaurant_readiness",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_restaurant_readiness", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_restaurant_readiness", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"restaurant_readiness:{tenant_id}",
                lambda db: get_restaurant_readiness_summary(db, tenant_id),
            )
            exists = payload.get("exists") is True
            status = "partially_verified" if exists else "no_data_in_coverage"
            obs_state = (
                "ready"
                if exists and payload.get("configurationComplete")
                else ("needs_attention" if exists else "not_found")
            )
            return _with_veracity(
                payload,
                tool_name="ops_get_restaurant_readiness",
                information_source=["postgresql_readonly_rls"],
                observed_state=obs_state,
                verification_status=status,
                tenant_id=tenant_id,
                not_covered=["physical_paper_output", "end_to_end_live_checkout"],
                limitations=[
                    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
                    PRINT_JOB_NOT_PHYSICAL_PAPER,
                    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                ],
                next_verification="Conferir steps pendentes ou validar o pedido teste ponta a ponta em QA isolado.",
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_restaurant_readiness",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_restaurant_readiness",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_restaurant_billing_and_contract(tenant_id: int) -> dict[str, Any]:
        """Consulta situação contratual, trial, faturas e divergências de um restaurante em READ ONLY sem PII."""
        logger.info('{"event":"tool_call","tool":"ops_get_restaurant_billing_and_contract"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "tenant_id must be a positive integer.",
                        "retryable": False,
                    },
                },
                tool_name="ops_get_restaurant_billing_and_contract",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_restaurant_billing_and_contract", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_restaurant_billing_and_contract", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"restaurant_billing:{tenant_id}",
                lambda db: get_restaurant_billing_and_contract_summary(db, tenant_id),
            )
            not_found = payload.get("error", {}).get("code") == "NOT_FOUND"
            divergences = payload.get("divergences") or []
            status = (
                "no_data_in_coverage"
                if not_found
                else ("source_divergence" if divergences else "partially_verified")
            )
            return _with_veracity(
                payload,
                tool_name="ops_get_restaurant_billing_and_contract",
                information_source=["postgresql_readonly_rls"],
                verification_status=status,
                tenant_id=tenant_id,
                not_covered=["live_asaas_remote_pull_without_sync"],
                limitations=[SAAS_BILLING_NOT_CONSUMER_PAYMENT, CLAIMED_PIX_NOT_SETTLED],
                divergences=divergences,
                next_verification="Conferir sincronização Asaas ou extrato se houver fatura em divergência.",
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_restaurant_billing_and_contract",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_restaurant_billing_and_contract",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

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
            return _with_veracity(denied, tool_name="ops_preview_restaurant_provisioning", information_source=["mcp_rbac"], db_queries_override=0)
        if not (structured_text or name):
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "Provide structured_text or name to preview.",
                        "retryable": False,
                    },
                },
                tool_name="ops_preview_restaurant_provisioning",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        parsed_blueprint: ProvisioningBlueprint | None = None
        if blueprint is not None:
            try:
                parsed_blueprint = ProvisioningBlueprint.model_validate(blueprint)
            except ValidationError as exc:
                return _with_veracity(
                    {
                        "status": "unknown",
                        "error": {
                            "code": "VALIDATION_ERROR",
                            "message": str(exc.errors()[0].get("msg") if exc.errors() else exc),
                            "retryable": False,
                        },
                    },
                    tool_name="ops_preview_restaurant_provisioning",
                    information_source=["input_validation"],
                    db_queries_override=0,
                )
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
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
            return _with_veracity(
                payload,
                tool_name="ops_preview_restaurant_provisioning",
                information_source=["postgresql_readonly_rls", "provisioning_blueprint_validator"],
                observed_state="ready_to_provision" if payload.get("readyToProvision") else "incomplete_briefing",
                verification_status="partially_verified",
                limitations=[CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY, DEPLOY_NOT_RESTAURANT_HOMOLOGATION],
                next_verification="Executar POST /api/provisioning/express somente após revisão do dry-run.",
            )
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": str(exc.detail), "retryable": False}},
                tool_name="ops_preview_restaurant_provisioning",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_preview_restaurant_provisioning",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_preview_restaurant_provisioning",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_verify_tenant_deprovision(tenant_id: int) -> dict[str, Any]:
        """Audita resíduos operacionais, storage e política de ID de um tenant em READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_verify_tenant_deprovision"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return _with_veracity(
                {
                    "status": "unknown",
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "message": "tenant_id must be a positive integer.",
                        "retryable": False,
                    },
                },
                tool_name="ops_verify_tenant_deprovision",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_verify_tenant_deprovision", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_verify_tenant_deprovision", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"tenant_deprovision_verify:{tenant_id}",
                lambda db: verify_tenant_deprovision_readonly(db, tenant_id),
            )
            return _with_veracity(
                payload,
                tool_name="ops_verify_tenant_deprovision",
                information_source=["postgresql_readonly_rls"],
                observed_state="clean" if payload.get("clean") else "residuals_found",
                verification_status="confirmed" if payload.get("clean") else "partially_verified",
                tenant_id=tenant_id,
                limitations=[DEPLOY_NOT_RESTAURANT_HOMOLOGATION],
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_verify_tenant_deprovision",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_verify_tenant_deprovision",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_catalog_modifier_anomalies() -> dict[str, Any]:
        """Agregado READ ONLY de complementos obrigatórios; cobertura parcial sem achados é inconclusiva."""
        logger.info('{"event":"tool_call","tool":"ops_get_catalog_modifier_anomalies"}')
        if denied := authorize_mcp_tool("ops_get_catalog_modifier_anomalies"):
            return _with_veracity(denied, tool_name="ops_get_catalog_modifier_anomalies", information_source=["mcp_rbac"], db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                "catalog_modifier_anomalies",
                lambda db: get_catalog_modifier_anomalies(db),
            )
            truncated = bool(payload.get("bounds", {}).get("truncated")) if isinstance(payload, dict) else False
            return _with_veracity(
                payload,
                tool_name="ops_get_catalog_modifier_anomalies",
                information_source=["postgresql_readonly_rls"],
                verification_status="not_verified" if truncated else "partially_verified",
                not_covered=["protected_tenant_6", "families_or_inactive_products"],
                limitations=[CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY],
                next_verification="Se bounds.truncated=true, inspecionar lojas individualmente via ops_get_restaurant_readiness.",
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_catalog_modifier_anomalies",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_catalog_modifier_anomalies",
                information_source=["postgresql_readonly_rls"],
            )
        except DBAPIError as exc:
            # PostgreSQL statement_timeout raises query_canceled before the
            # outer guard can return its own MCPQueryTimeoutError.
            if getattr(exc.orig, "pgcode", None) != "57014" and getattr(exc.orig, "sqlstate", None) != "57014":
                raise
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_catalog_modifier_anomalies",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_read_journey(
        journey: Literal["health", "triage", "qa", "guided_support"],
        tenant_id: int | None = None,
        area: str | None = None,
        incident_time: str | None = None,
        incident_ref: str | None = None,
    ) -> dict[str, Any]:
        """Leitura recomendada: health sem banco; triage/qa/guided_support exigem restaurante. Evidência parcial não comprova operação física."""
        from .mcp_journeys import build_journey

        logger.info(json.dumps({"event": "tool_call", "tool": "ops_read_journey", "journey": journey}))
        if denied := authorize_mcp_tool("ops_read_journey", tenant_id=tenant_id if isinstance(tenant_id, int) and tenant_id > 0 else None):
            return _with_veracity(denied, tool_name="ops_read_journey", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        if journey == "health":
            payload = build_journey(journey, build_in_memory_system_health())
            return _with_veracity(
                payload,
                tool_name="ops_read_journey",
                information_source=["in_memory_runtime_telemetry"],
                verification_status="partially_verified",
                limitations=[LOCAL_INSTANCE_NOT_GLOBAL_HEALTH],
                db_queries_override=0,
            )
        if type(tenant_id) is not int or tenant_id <= 0:
            return _with_veracity(
                build_journey(journey, {"error": {"code": "VALIDATION_ERROR"}}),
                tool_name="ops_read_journey",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if journey == "guided_support":
            try:
                last_mcp_read_meta.set(None)
                guided = await run_protected_db_read(
                    None if incident_ref else f"guided_support:{tenant_id}:{area or 'geral'}",
                    lambda db: build_guided_support_diagnosis(
                        db,
                        tenant_id,
                        area=area,
                        incident_time=incident_time,
                        incident_ref=incident_ref,
                    ),
                    ttl_seconds=0.0 if incident_ref else 20.0,
                )
                payload = build_journey(journey, guided)
                return _with_veracity(
                    payload,
                    tool_name="ops_read_journey",
                    information_source=["postgresql_readonly_rls", "support_diagnostics", "incident_service"],
                    verification_status="no_data_in_coverage" if guided.get("exists") is False else "partially_verified",
                    tenant_id=tenant_id,
                    limitations=[
                        PRINT_JOB_NOT_PHYSICAL_PAPER,
                        SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                        DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
                    ],
                )
            except MCPBusyError:
                return _with_veracity(
                    build_journey(journey, {"error": {"code": "BUSY", "retryable": True}}),
                    tool_name="ops_read_journey",
                    information_source=["postgresql_readonly_rls"],
                    tenant_id=tenant_id,
                )
            except MCPQueryTimeoutError:
                return _with_veracity(
                    build_journey(journey, {"error": {"code": "TIMEOUT", "retryable": True}}),
                    tool_name="ops_read_journey",
                    information_source=["postgresql_readonly_rls"],
                    tenant_id=tenant_id,
                )
        # Reuse the existing bounded reader/cache, tenant context and READ ONLY
        # transaction. No global scan or second query for the QA view.
        readiness = await ops_get_restaurant_readiness(tenant_id)
        payload = build_journey(journey, readiness)
        readiness_veracity = readiness.get("veracity", {}) if isinstance(readiness, dict) else {}
        return attach_veracity_envelope(
            payload,
            tool_name="ops_read_journey",
            information_source=["postgresql_readonly_rls"],
            verification_status=readiness_veracity.get("verification_status", "partially_verified"),
            tenant_id=tenant_id,
            limitations=[
                PRINT_JOB_NOT_PHYSICAL_PAPER,
                SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
            ],
            cache_meta=readiness_veracity.get("cache"),
            db_queries_executed=readiness_veracity.get("coverage", {}).get("db_queries_executed"),
            query_budget=readiness_veracity.get("coverage", {}).get("query_budget"),
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_overview() -> dict[str, Any]:
        """Visão geral consolidada do KÔMA: saúde de fluxos, SHA, checkout 60m, impressão e incidentes."""
        logger.info('{"event":"tool_call","tool":"ops_get_overview"}')
        if denied := authorize_mcp_tool("ops_get_overview"):
            return _with_veracity(denied, tool_name="ops_get_overview", information_source=["mcp_rbac"], db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read("ops_overview", lambda db: get_platform_overview(db))
            return _with_veracity(
                payload,
                tool_name="ops_get_overview",
                information_source=["in_memory_runtime_telemetry", "postgresql_readonly_rls"],
                verification_status="partially_verified",
                limitations=[
                    LOCAL_INSTANCE_NOT_GLOBAL_HEALTH,
                    PRINT_JOB_NOT_PHYSICAL_PAPER,
                    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                    ZERO_ORDERS_NOT_HEALTHY_CHECKOUT,
                ],
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_overview",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_overview",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_restaurant_360(tenant_id: int) -> dict[str, Any]:
        """Diagnóstico 360 READ ONLY de um restaurante: prontidão, Asaas, pedidos, caixa, KDS, dispositivos e alertas."""
        logger.info('{"event":"tool_call","tool":"ops_get_restaurant_360"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": "tenant_id must be a positive integer.", "retryable": False}},
                tool_name="ops_get_restaurant_360",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_restaurant_360", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_restaurant_360", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"restaurant_360:{tenant_id}",
                lambda db: get_restaurant_360(db, tenant_id),
            )
            exists = payload.get("exists") is True
            return _with_veracity(
                payload,
                tool_name="ops_get_restaurant_360",
                information_source=["postgresql_readonly_rls", "central_360_services"],
                verification_status="partially_verified" if exists else "no_data_in_coverage",
                tenant_id=tenant_id,
                limitations=[
                    PRINT_JOB_NOT_PHYSICAL_PAPER,
                    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                    SAAS_BILLING_NOT_CONSUMER_PAYMENT,
                    DEPLOY_NOT_RESTAURANT_HOMOLOGATION,
                ],
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_restaurant_360",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_restaurant_360",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_trace_order(tenant_id: int, order_reference: str) -> dict[str, Any]:
        """Reconstrói a jornada persistida de um pedido (ID ou número) com horários, origem e lacunas, sem PII."""
        logger.info('{"event":"tool_call","tool":"ops_trace_order"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0 or not str(order_reference or "").strip():
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": "Provide positive tenant_id and non-empty order_reference.", "retryable": False}},
                tool_name="ops_trace_order",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_trace_order", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_trace_order", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                None,
                lambda db: trace_order_journey(db, tenant_id, order_reference),
                ttl_seconds=0.0,
            )
            exists = payload.get("exists") is True
            return _with_veracity(
                payload,
                tool_name="ops_trace_order",
                information_source=["postgresql_readonly_rls"],
                observed_state="traced" if exists else "not_found",
                verification_status="partially_verified" if exists else "no_data_in_coverage",
                tenant_id=tenant_id,
                limitations=[PRINT_JOB_NOT_PHYSICAL_PAPER, CLAIMED_PIX_NOT_SETTLED],
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_trace_order",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_trace_order",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_payment_diagnostics(
        tenant_id: int,
        window_minutes: int = 1440,
        order_reference: str | None = None,
    ) -> dict[str, Any]:
        """Diagnostica Pix, provedores de pagamento do consumidor, webhooks, duplicidades e divergências em READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_payment_diagnostics"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0 or window_minutes not in (15, 60, 1440, 4320):
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": "Invalid tenant_id or window_minutes (15, 60, 1440, 4320).", "retryable": False}},
                tool_name="ops_get_payment_diagnostics",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_payment_diagnostics", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_payment_diagnostics", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                None if order_reference else f"payment_diag:{tenant_id}:{window_minutes}",
                lambda db: get_payment_diagnostics(db, tenant_id, window_minutes=window_minutes, order_reference=order_reference),
                ttl_seconds=0.0 if order_reference else 20.0,
            )
            exists = payload.get("exists") is True
            divergences = payload.get("divergences") or []
            status = "no_data_in_coverage" if not exists else ("source_divergence" if divergences else "partially_verified")
            return _with_veracity(
                payload,
                tool_name="ops_get_payment_diagnostics",
                information_source=["postgresql_readonly_rls"],
                verification_status=status,
                tenant_id=tenant_id,
                window_minutes=window_minutes,
                limitations=[CLAIMED_PIX_NOT_SETTLED, SAAS_BILLING_NOT_CONSUMER_PAYMENT],
                divergences=divergences,
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_payment_diagnostics",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_payment_diagnostics",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_operations_floor_diagnostics(tenant_id: int) -> dict[str, Any]:
        """Diagnostica caixa, cozinha, estoque, catálogo e impressão/dispositivos de um restaurante em READ ONLY."""
        logger.info('{"event":"tool_call","tool":"ops_get_operations_floor_diagnostics"}')
        if isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": "tenant_id must be a positive integer.", "retryable": False}},
                tool_name="ops_get_operations_floor_diagnostics",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_operations_floor_diagnostics", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_operations_floor_diagnostics", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                f"ops_floor:{tenant_id}",
                lambda db: get_operations_floor_diagnostics(db, tenant_id),
            )
            exists = payload.get("exists") is True
            return _with_veracity(
                payload,
                tool_name="ops_get_operations_floor_diagnostics",
                information_source=["postgresql_readonly_rls"],
                verification_status="partially_verified" if exists else "no_data_in_coverage",
                tenant_id=tenant_id,
                limitations=[
                    PRINT_JOB_NOT_PHYSICAL_PAPER,
                    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE,
                    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY,
                ],
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_operations_floor_diagnostics",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_operations_floor_diagnostics",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_release_status() -> dict[str, Any]:
        """Cruza SHA do backend, head Alembic, catálogo MCP, frontend publicado e branch main."""
        logger.info('{"event":"tool_call","tool":"ops_get_release_status"}')
        if denied := authorize_mcp_tool("ops_get_release_status"):
            return _with_veracity(denied, tool_name="ops_get_release_status", information_source=["mcp_rbac"], db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read("release_status", lambda db: get_release_status(db))
            divergences = payload.get("divergences") or []
            gh_unavailable = payload.get("github", {}).get("status") != "available"
            status = "source_divergence" if divergences else ("partially_verified" if gh_unavailable else "confirmed")
            return _with_veracity(
                payload,
                tool_name="ops_get_release_status",
                information_source=["postgresql_readonly_rls", "runtime_env", "http_release_probes"],
                verification_status=status,
                limitations=["MERGED_PR_NOT_DEPLOYED", DEPLOY_NOT_RESTAURANT_HOMOLOGATION],
                divergences=divergences,
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_release_status",
                information_source=["postgresql_readonly_rls"],
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_release_status",
                information_source=["postgresql_readonly_rls"],
            )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_list_knowledge_topics() -> dict[str, Any]:
        """Lista os 11 tópicos oficiais de conhecimento institucional do KÔMA filtrados pelo papel do operador."""
        logger.info('{"event":"tool_call","tool":"ops_list_knowledge_topics"}')
        if denied := authorize_mcp_tool("ops_list_knowledge_topics"):
            return _with_veracity(denied, tool_name="ops_list_knowledge_topics", information_source=["mcp_rbac"], db_queries_override=0)
        payload = list_knowledge_topics()
        return _with_veracity(
            payload,
            tool_name="ops_list_knowledge_topics",
            information_source=["versioned_repo_knowledge_index"],
            verification_status="confirmed",
            db_queries_override=0,
            next_verification="Use ops_query_knowledge(topic=..., query=...) para consultar trechos paginados.",
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_query_knowledge(
        topic: str | None = None,
        query: str | None = None,
        offset: int = 0,
        limit: int = 5,
        max_chars: int = DEFAULT_KNOWLEDGE_MAX_CHARS,
    ) -> dict[str, Any]:
        """Busca seletiva e paginada na documentação oficial, decisões e skills do KÔMA (<= 6000 chars)."""
        logger.info('{"event":"tool_call","tool":"ops_query_knowledge"}')
        if denied := authorize_mcp_tool("ops_query_knowledge"):
            return _with_veracity(denied, tool_name="ops_query_knowledge", information_source=["mcp_rbac"], db_queries_override=0)
        payload = query_knowledge(
            topic=topic,
            query=query,
            offset=offset,
            limit=limit,
            max_chars=max_chars,
        )
        if payload.get("status") == "permission_denied":
            status = "permission_denied"
        elif payload.get("status") == "no_data" or (
            payload.get("pagination", {}).get("total_matched", 0) == 0 and not payload.get("error")
        ):
            status = "no_data_in_coverage"
        elif payload.get("error"):
            status = "not_verified"
        else:
            status = "confirmed"
        return _with_veracity(
            payload,
            tool_name="ops_query_knowledge",
            information_source=["versioned_repo_knowledge_index"],
            verification_status=status,
            db_queries_override=0,
        )

    @server.resource(
        "koma://knowledge/catalog",
        name="koma_knowledge_catalog",
        title="KÔMA Institutional Knowledge Catalog",
        description="Catálogo filtrado por RBAC dos 11 tópicos institucionais do KÔMA.",
        mime_type="application/json",
    )
    async def koma_knowledge_catalog_resource() -> str:
        if denied := authorize_mcp_tool("ops_list_knowledge_topics"):
            return json.dumps(denied, ensure_ascii=False)
        return read_knowledge_resource("catalog")

    @server.resource(
        "koma://knowledge/{topic}",
        name="koma_knowledge_topic",
        title="KÔMA Institutional Knowledge Topic",
        description="Trechos versionados, decisões e skills do tópico solicitado (somente referência não executável).",
        mime_type="application/json",
    )
    async def koma_knowledge_topic_resource(topic: str) -> str:
        if denied := authorize_mcp_tool("ops_query_knowledge"):
            return json.dumps(denied, ensure_ascii=False)
        return read_knowledge_resource(topic)

    @server.prompt(
        name="koma_executive_briefing",
        title="Briefing Executivo do KÔMA",
        description="Roteiro para contextualizar um agente em conversa sem histórico.",
    )
    def koma_executive_briefing_prompt() -> str:
        return build_prompt_messages("koma_executive_briefing")

    @server.prompt(
        name="koma_restaurant_triage",
        title="Triagem Operacional de Restaurante",
        description="Sequência guiada para diagnosticar prontidão, caixa, cozinha e impressão de um tenant.",
    )
    def koma_restaurant_triage_prompt(tenant_id: str = "1", area: str = "geral") -> str:
        return build_prompt_messages("koma_restaurant_triage", {"tenant_id": tenant_id, "area": area})

    @server.prompt(
        name="koma_pix_investigation",
        title="Investigação Pix vs Assinatura Asaas",
        description="Diagnóstico de pagamentos de consumidores separado do billing SaaS Asaas.",
    )
    def koma_pix_investigation_prompt(tenant_id: str = "1", order_reference: str = "") -> str:
        return build_prompt_messages(
            "koma_pix_investigation",
            {"tenant_id": tenant_id, "order_reference": order_reference},
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_mcp_self_health() -> dict[str, Any]:
        """Auto-observabilidade do servidor MCP V2: latências, taxa de cache, erros e streaks OAuth/DB."""
        logger.info('{"event":"tool_call","tool":"ops_get_mcp_self_health"}')
        if denied := authorize_mcp_tool("ops_get_mcp_self_health"):
            return _with_veracity(denied, tool_name="ops_get_mcp_self_health", information_source=["mcp_rbac"], db_queries_override=0)
        payload = get_mcp_self_health()
        return _with_veracity(
            payload,
            tool_name="ops_get_mcp_self_health",
            information_source=["in_memory_mcp_observability"],
            verification_status="partially_verified",
            limitations=[LOCAL_INSTANCE_NOT_GLOBAL_HEALTH],
            db_queries_override=0,
        )

    @server.tool(annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=False))
    async def ops_get_agent_coordination_board(
        tenant_id: int | None = None,
        include_recent_released: bool = False,
    ) -> dict[str, Any]:
        """Painel READ ONLY de frentes ativas e liberações de trabalho entre agentes autorizados."""
        logger.info('{"event":"tool_call","tool":"ops_get_agent_coordination_board"}')
        if tenant_id is not None and (isinstance(tenant_id, bool) or not isinstance(tenant_id, int) or tenant_id <= 0):
            return _with_veracity(
                {"status": "unknown", "error": {"code": "VALIDATION_ERROR", "message": "tenant_id must be a positive integer.", "retryable": False}},
                tool_name="ops_get_agent_coordination_board",
                information_source=["input_validation"],
                db_queries_override=0,
            )
        if denied := authorize_mcp_tool("ops_get_agent_coordination_board", tenant_id=tenant_id):
            return _with_veracity(denied, tool_name="ops_get_agent_coordination_board", information_source=["mcp_rbac"], tenant_id=tenant_id, db_queries_override=0)
        try:
            last_mcp_read_meta.set(None)
            payload = await run_protected_db_read(
                None,
                lambda db: get_agent_coordination_board(
                    db,
                    tenant_id=tenant_id,
                    include_recent_released=include_recent_released,
                ),
                ttl_seconds=0.0,
            )
            return _with_veracity(
                payload,
                tool_name="ops_get_agent_coordination_board",
                information_source=["postgresql_readonly_rls"],
                verification_status="confirmed",
                tenant_id=tenant_id,
            )
        except MCPBusyError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "BUSY", "message": "Database read slot busy.", "retryable": True}},
                tool_name="ops_get_agent_coordination_board",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )
        except MCPQueryTimeoutError:
            return _with_veracity(
                {"status": "unknown", "error": {"code": "TIMEOUT", "message": "Database read timed out.", "retryable": True}},
                tool_name="ops_get_agent_coordination_board",
                information_source=["postgresql_readonly_rls"],
                tenant_id=tenant_id,
            )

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
