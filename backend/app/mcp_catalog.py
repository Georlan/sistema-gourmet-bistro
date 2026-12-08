"""Catalog version metadata and tool schema compatibility helpers for KÔMA MCP."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

MCP_CATALOG_VERSION = "2026-12-mcp-v2"


@dataclass(frozen=True)
class MCPToolSpec:
    name: str
    category: str
    introduced_in: str
    read_only: bool = True
    requires_db: bool = True


CORE_TOOL_SPECS: tuple[MCPToolSpec, ...] = (
    MCPToolSpec("ops_get_product_contract", "contract", "v1", requires_db=False),
    MCPToolSpec("ops_get_system_health", "health", "v1", requires_db=False),
    MCPToolSpec("ops_get_checkout_outcomes", "checkout", "v1", requires_db=True),
    MCPToolSpec("ops_get_print_flow_summary", "printing", "v1", requires_db=True),
    MCPToolSpec("ops_list_restaurants", "tenants", "v1", requires_db=True),
    MCPToolSpec("ops_get_restaurant_readiness", "tenants", "v1", requires_db=True),
    MCPToolSpec("ops_get_restaurant_billing_and_contract", "billing", "v1", requires_db=True),
    MCPToolSpec("ops_preview_restaurant_provisioning", "onboarding", "v1", requires_db=True),
    MCPToolSpec("ops_verify_tenant_deprovision", "deprovision", "v1", requires_db=True),
    MCPToolSpec("ops_get_catalog_modifier_anomalies", "catalog", "v1", requires_db=True),
    MCPToolSpec("ops_read_journey", "journey", "v1", requires_db=True),
    MCPToolSpec("ops_get_overview", "overview", "v2", requires_db=True),
    MCPToolSpec("ops_get_restaurant_360", "tenants", "v2", requires_db=True),
    MCPToolSpec("ops_trace_order", "orders", "v2", requires_db=True),
    MCPToolSpec("ops_get_payment_diagnostics", "payments", "v2", requires_db=True),
    MCPToolSpec("ops_get_operations_floor_diagnostics", "operations", "v2", requires_db=True),
    MCPToolSpec("ops_get_release_status", "engineering", "v2", requires_db=True),
    MCPToolSpec("ops_list_knowledge_topics", "knowledge", "v2", requires_db=False),
    MCPToolSpec("ops_query_knowledge", "knowledge", "v2", requires_db=False),
    MCPToolSpec("ops_get_mcp_self_health", "observability", "v2", requires_db=False),
    MCPToolSpec("ops_get_agent_coordination_board", "coordination", "v2", requires_db=True),
)


def has_incompatible_schema_defs(schema: Any) -> bool:
    """Detect nested JSON Schema $defs/definitions that strict MCP connector parsers reject."""
    if not isinstance(schema, dict):
        return False
    if "$defs" in schema or "definitions" in schema or "$ref" in schema:
        return True
    return any(has_incompatible_schema_defs(v) for v in schema.values() if isinstance(v, dict))
