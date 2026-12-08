"""Compact, backwards-compatible views of existing read-only MCP evidence."""
from datetime import UTC, datetime
from typing import Any

from .mcp_health import _deployment_commit


def build_journey(journey: str, evidence: dict[str, Any]) -> dict[str, Any]:
    error = evidence.get("error")
    if journey == "guided_support":
        if error:
            state = "not_verified"
            next_check = (
                "Correct the request."
                if error.get("code") == "VALIDATION_ERROR"
                else "Retry this read after backoff; keep the current authorization."
            )
            data = {"error": error}
        elif evidence.get("exists") is False:
            state = "no_data"
            data = {"exists": False}
            next_check = "Confirm the authorized restaurant identifier; do not infer existence outside the read scope."
        else:
            proven = evidence.get("proven_causes") or []
            hyps = evidence.get("hypotheses") or []
            state = "needs_attention" if (proven or hyps) else "normal"
            data = {
                "area": evidence.get("area"),
                "incident_time": evidence.get("incident_time"),
                "incident_ref": evidence.get("incident_ref"),
                "verified_evidence": evidence.get("verified_evidence", {}),
                "proven_causes": proven,
                "hypotheses": hyps,
                "pending_verifications": evidence.get("pending_verifications", []),
                "applicable_playbooks": evidence.get("applicable_playbooks", []),
                "support_links": evidence.get("support_links", []),
            }
            next_check = (
                (evidence.get("pending_verifications") or [None])[0]
                or "Validar sintomas restantes com o operador na loja."
            )
        return {
            "state": state,
            "observed_at": evidence.get("observed_at") or datetime.now(UTC).isoformat(),
            "commit": _deployment_commit(),
            "evidence": data,
            "coverage": {
                **evidence.get("coverage", {}),
                "journey": journey,
                "not_verified": ["physical_operation", "remote_screen_state"],
            },
            "next_verification": next_check,
        }

    error = evidence.get("error")
    if error:
        state = "not_verified"
        next_check = "Correct the request." if error.get("code") == "VALIDATION_ERROR" else "Retry this read after backoff; keep the current authorization."
        data = {"error": error}
    elif journey == "health":
        state = evidence.get("overall_status", "unknown")
        data = {"flows": evidence.get("flows", {})}
        next_check = "Inspect a specific authorized restaurant with triage; physical operation remains unverified."
    elif evidence.get("exists") is False:
        state = "no_data"
        data = {"exists": False}
        next_check = "Confirm the authorized restaurant identifier; do not infer existence outside the read scope."
    elif evidence.get("exists") is not True:
        state = "not_verified"
        data = {}
        next_check = "Obtain a successful bounded read before drawing conclusions."
    else:
        missing = evidence.get("missingEssentialSteps", [])
        state = "needs_attention" if missing else "configuration_ready"
        fields = ("steps", "missingEssentialSteps", "catalog", "trial", "saasStatus")
        data = {key: evidence[key] for key in fields if key in evidence}
        next_check = ("Review configuration step: " + str(missing[0])) if missing else "Validate the permitted business journey in isolated QA; database configuration alone is insufficient."
    return {
        "state": state,
        "observed_at": evidence.get("observed_at") or datetime.now(UTC).isoformat(),
        "commit": _deployment_commit(),
        "evidence": data,
        "coverage": {
            **evidence.get("coverage", {}),
            "journey": journey,
            "not_verified": ["physical_operation", "client_token_refresh", "end_to_end_qa"],
        },
        "next_verification": next_check,
    }
