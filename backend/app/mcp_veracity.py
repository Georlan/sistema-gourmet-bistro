"""Standardized veracity envelope and anti-inference guardrails for KÔMA MCP responses."""

from __future__ import annotations

import copy
import os
from datetime import UTC, datetime
from typing import Any

from .mcp_catalog import MCP_CATALOG_VERSION
from .mcp_profiles import current_mcp_principal

VERIFICATION_STATES = frozenset({
    "confirmed",
    "partially_verified",
    "not_verified",
    "no_data_in_coverage",
    "source_unavailable",
    "stale_data",
    "source_divergence",
    "permission_denied",
})

PRINT_JOB_NOT_PHYSICAL_PAPER = "PRINT_JOB_NOT_PHYSICAL_PAPER"
SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE = "SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE"
ZERO_ORDERS_NOT_HEALTHY_CHECKOUT = "ZERO_ORDERS_NOT_HEALTHY_CHECKOUT"
CLAIMED_PIX_NOT_SETTLED = "CLAIMED_PIX_NOT_SETTLED"
MERGED_PR_NOT_DEPLOYED = "MERGED_PR_NOT_DEPLOYED"
DEPLOY_NOT_RESTAURANT_HOMOLOGATION = "DEPLOY_NOT_RESTAURANT_HOMOLOGATION"
CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY = "CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY"
LOCAL_INSTANCE_NOT_GLOBAL_HEALTH = "LOCAL_INSTANCE_NOT_GLOBAL_HEALTH"
SAAS_BILLING_NOT_CONSUMER_PAYMENT = "SAAS_BILLING_NOT_CONSUMER_PAYMENT"

LIMITATION_DESCRIPTIONS: dict[str, str] = {
    PRINT_JOB_NOT_PHYSICAL_PAPER: "Job de impressão concluído não comprova papel impresso.",
    SILENT_HEARTBEAT_NOT_BROKEN_HARDWARE: "Heartbeat ausente não comprova equipamento quebrado.",
    ZERO_ORDERS_NOT_HEALTHY_CHECKOUT: "Nenhum pedido persistido não comprova checkout saudável.",
    CLAIMED_PIX_NOT_SETTLED: "Consumidor declarando que pagou Pix não comprova liquidação.",
    MERGED_PR_NOT_DEPLOYED: "PR integrado não comprova deploy.",
    DEPLOY_NOT_RESTAURANT_HOMOLOGATION: "Deploy não comprova homologação no restaurante.",
    CATALOG_CONTRACT_NOT_TECHNICAL_AVAILABILITY: "Catálogo comercial não comprova disponibilidade técnica efetiva.",
    LOCAL_INSTANCE_NOT_GLOBAL_HEALTH: "Saúde local de uma instância não comprova saúde global.",
    SAAS_BILLING_NOT_CONSUMER_PAYMENT: (
        "Cobrança da assinatura KÔMA não deve ser confundida com pagamento de pedido do restaurante."
    ),
}


def _runtime_sha() -> str | None:
    commit = (
        os.getenv("RAILWAY_GIT_COMMIT_SHA")
        or os.getenv("GIT_COMMIT_SHA")
        or ""
    ).strip()
    return commit[:12] or None


def _environment_name() -> str:
    return (os.getenv("ENVIRONMENT") or "production").strip().lower() or "production"


def _resolve_verification_status(
    payload: dict[str, Any],
    explicit: str | None,
    divergences: list[Any],
) -> str:
    if payload.get("status") == "permission_denied" or payload.get("error", {}).get("code") == "FORBIDDEN":
        return "permission_denied"
    error_code = payload.get("error", {}).get("code") if isinstance(payload.get("error"), dict) else None
    if error_code in ("BUSY", "TIMEOUT", "SOURCE_UNAVAILABLE"):
        return "source_unavailable"
    if error_code == "VALIDATION_ERROR" or payload.get("state") == "not_verified":
        return "not_verified"
    if payload.get("state") == "no_data":
        return "no_data_in_coverage"
    if divergences:
        return "source_divergence"
    if explicit and explicit in VERIFICATION_STATES:
        return explicit
    return "partially_verified"


def _resolve_observed_state(payload: dict[str, Any], explicit: str | None) -> str:
    if explicit:
        return explicit
    for key in ("status", "overall_status", "state"):
        val = payload.get(key)
        if isinstance(val, str) and val:
            return val
    return "observed"


def attach_veracity_envelope(
    payload: dict[str, Any],
    *,
    tool_name: str,
    information_source: list[str] | tuple[str, ...],
    observed_state: str | None = None,
    verification_status: str | None = None,
    tenant_id: int | None = None,
    window_minutes: int | None = None,
    verifiable_evidence: list[str] | None = None,
    not_covered: list[str] | None = None,
    limitations: list[str] | tuple[str, ...] = (),
    cache_meta: dict[str, Any] | None = None,
    db_queries_executed: int | None = None,
    query_budget: int | None = None,
    divergences: list[Any] | None = None,
    next_verification: str | None = None,
) -> dict[str, Any]:
    """Return a deep copy of payload with a standardized zero-PII veracity envelope."""
    result = copy.deepcopy(payload)
    observed_at = result.get("observed_at") or datetime.now(UTC).isoformat()
    principal = current_mcp_principal.get()
    resolved_divergences = list(divergences or result.get("divergences") or [])
    resolved_status = _resolve_verification_status(result, verification_status, resolved_divergences)
    resolved_state = _resolve_observed_state(result, observed_state)

    if principal is not None:
        scope_info: dict[str, Any] = {
            "role": principal.role,
            "tenant_id": int(tenant_id) if tenant_id is not None else None,
            "allowed_tenants": (
                "*" if principal.allowed_tenants is None else sorted(principal.allowed_tenants)
            ),
        }
    else:
        scope_info = {
            "role": "internal",
            "tenant_id": int(tenant_id) if tenant_id is not None else None,
            "allowed_tenants": "*",
        }

    coverage_payload = dict(result.get("coverage") or {})
    if db_queries_executed is not None:
        coverage_payload["db_queries_executed"] = int(db_queries_executed)
    if query_budget is not None:
        coverage_payload["query_budget"] = int(query_budget)
    if not_covered is not None:
        coverage_payload["not_covered"] = list(not_covered)

    formatted_limitations = [
        {"code": code, "description": LIMITATION_DESCRIPTIONS.get(code, code)}
        for code in limitations
    ]

    result["veracity"] = {
        "tool": tool_name,
        "observed_state": resolved_state,
        "verification_status": resolved_status,
        "observed_at": observed_at,
        "environment": _environment_name(),
        "published_sha": _runtime_sha(),
        "catalog_version": MCP_CATALOG_VERSION,
        "information_source": list(information_source),
        "authorized_scope": scope_info,
        "queried_window": (
            {"window_minutes": int(window_minutes)} if window_minutes is not None else None
        ),
        "verifiable_evidence": list(verifiable_evidence or []),
        "coverage": coverage_payload,
        "limitations": formatted_limitations,
        "cache": cache_meta or {"used": False, "age_seconds": 0.0, "ttl_seconds": 0.0},
        "divergences": resolved_divergences,
        "next_verification": (
            next_verification
            or result.get("next_verification")
            or "Confirmar evidência operacional complementar antes de declarar conclusão ponta a ponta."
        ),
    }
    return result
