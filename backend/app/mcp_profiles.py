"""Least-privilege operator profiles, tenant scoping, and auditable authorization for KÔMA MCP."""

from __future__ import annotations

import hashlib
import json
import logging
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("koma.mcp.audit")
logger.setLevel(logging.INFO)

VALID_MCP_ROLES = frozenset({
    "founder",
    "engineering",
    "support",
    "onboarding",
    "commercial",
    "marketing",
    "automation",
})

_ENGINEERING_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_get_system_health",
    "ops_get_checkout_outcomes",
    "ops_get_print_flow_summary",
    "ops_list_restaurants",
    "ops_get_restaurant_readiness",
    "ops_get_restaurant_billing_and_contract",
    "ops_preview_restaurant_provisioning",
    "ops_verify_tenant_deprovision",
    "ops_get_catalog_modifier_anomalies",
    "ops_read_journey",
    "ops_get_overview",
    "ops_get_restaurant_360",
    "ops_trace_order",
    "ops_get_payment_diagnostics",
    "ops_get_operations_floor_diagnostics",
    "ops_get_release_status",
    "ops_list_knowledge_topics",
    "ops_query_knowledge",
    "ops_get_mcp_self_health",
    "ops_get_agent_coordination_board",
})

_SUPPORT_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_get_system_health",
    "ops_get_checkout_outcomes",
    "ops_get_print_flow_summary",
    "ops_list_restaurants",
    "ops_get_restaurant_readiness",
    "ops_get_restaurant_billing_and_contract",
    "ops_get_catalog_modifier_anomalies",
    "ops_read_journey",
    "ops_get_overview",
    "ops_get_restaurant_360",
    "ops_trace_order",
    "ops_get_payment_diagnostics",
    "ops_get_operations_floor_diagnostics",
    "ops_list_knowledge_topics",
    "ops_query_knowledge",
    "ops_get_agent_coordination_board",
})

_ONBOARDING_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_list_restaurants",
    "ops_get_restaurant_readiness",
    "ops_preview_restaurant_provisioning",
    "ops_get_catalog_modifier_anomalies",
    "ops_read_journey",
    "ops_get_restaurant_360",
    "ops_get_operations_floor_diagnostics",
    "ops_list_knowledge_topics",
    "ops_query_knowledge",
})

_COMMERCIAL_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_list_restaurants",
    "ops_get_restaurant_readiness",
    "ops_get_restaurant_billing_and_contract",
    "ops_list_knowledge_topics",
    "ops_query_knowledge",
})

_MARKETING_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_list_knowledge_topics",
    "ops_query_knowledge",
})

_AUTOMATION_TOOLS = frozenset({
    "ops_get_product_contract",
    "ops_get_system_health",
    "ops_get_checkout_outcomes",
    "ops_get_print_flow_summary",
    "ops_get_restaurant_readiness",
    "ops_read_journey",
    "ops_get_overview",
    "ops_get_mcp_self_health",
    "ops_get_agent_coordination_board",
})

ROLE_TOOL_PERMISSIONS: dict[str, frozenset[str]] = {
    "founder": _ENGINEERING_TOOLS,
    "engineering": _ENGINEERING_TOOLS,
    "support": _SUPPORT_TOOLS,
    "onboarding": _ONBOARDING_TOOLS,
    "commercial": _COMMERCIAL_TOOLS,
    "marketing": _MARKETING_TOOLS,
    "automation": _AUTOMATION_TOOLS,
}

PROTECTED_TENANT_IDS = frozenset({6})


@dataclass(frozen=True)
class MCPPrincipal:
    sub: str
    client_id: str
    role: str = "founder"
    scopes: frozenset[str] = frozenset({"mcp:ops:read"})
    allowed_tenants: frozenset[int] | None = None  # None means all permitted tenants ("*")
    request_id: str = ""

    def allows_tool(self, tool_name: str) -> bool:
        allowed = ROLE_TOOL_PERMISSIONS.get(self.role, frozenset())
        return tool_name in allowed

    def allows_tenant(self, tenant_id: int) -> bool:
        if tenant_id in PROTECTED_TENANT_IDS and self.role != "founder":
            # Non-founder roles can only read protected tenant if explicitly granted in allowed_tenants.
            return self.allowed_tenants is not None and tenant_id in self.allowed_tenants
        if self.allowed_tenants is None:
            return True
        return tenant_id in self.allowed_tenants


current_mcp_principal: ContextVar[MCPPrincipal | None] = ContextVar(
    "current_mcp_principal", default=None
)


def _client_fingerprint(client_id: str) -> str:
    return hashlib.sha256(client_id.encode("utf-8")).hexdigest()[:8]


def _sub_fingerprint(sub: str) -> str:
    return hashlib.sha256(sub.encode("utf-8")).hexdigest()[:8]


def audit_mcp_tool_access(
    *,
    principal: MCPPrincipal | None,
    tool_name: str,
    tenant_id: int | None,
    decision: str,
    reason: str,
) -> None:
    payload: dict[str, Any] = {
        "event": "mcp_tool_audit",
        "tool": tool_name,
        "decision": decision,
        "reason": reason,
    }
    if tenant_id is not None:
        payload["tenant_id"] = int(tenant_id)
    if principal is not None:
        payload["role"] = principal.role
        payload["sub_fp"] = _sub_fingerprint(principal.sub)
        payload["client_fp"] = _client_fingerprint(principal.client_id)
        if principal.request_id:
            payload["request_id"] = principal.request_id
    logger.info(json.dumps(payload, separators=(",", ":")))


def authorize_mcp_tool(
    tool_name: str,
    *,
    tenant_id: int | None = None,
) -> dict[str, Any] | None:
    """Enforce role + tenant authorization before touching any cache or database."""
    principal = current_mcp_principal.get()
    if principal is None:
        return None
    if not principal.allows_tool(tool_name):
        audit_mcp_tool_access(
            principal=principal,
            tool_name=tool_name,
            tenant_id=tenant_id,
            decision="deny",
            reason="role_tool_forbidden",
        )
        return {
            "status": "permission_denied",
            "error": {
                "code": "FORBIDDEN",
                "message": f"Profile '{principal.role}' is not authorized to invoke '{tool_name}'.",
                "retryable": False,
            },
        }
    if tenant_id is not None and not principal.allows_tenant(int(tenant_id)):
        audit_mcp_tool_access(
            principal=principal,
            tool_name=tool_name,
            tenant_id=tenant_id,
            decision="deny",
            reason="tenant_scope_forbidden",
        )
        return {
            "status": "permission_denied",
            "error": {
                "code": "FORBIDDEN",
                "message": "Operator profile is not authorized for the requested tenant.",
                "retryable": False,
            },
        }
    audit_mcp_tool_access(
        principal=principal,
        tool_name=tool_name,
        tenant_id=tenant_id,
        decision="allow",
        reason="authorized",
    )
    return None
