"""Bounded self-observability telemetry and sustained-failure alerting for KÔMA MCP V2."""

from __future__ import annotations

import logging
import os
import threading
import time
from collections import deque
from datetime import UTC, datetime
from typing import Any

from .mcp_catalog import CORE_TOOL_SPECS, MCP_CATALOG_VERSION
from .services.sanitized_ops_notifier import mask_operational_text, notify_ops_channels

logger = logging.getLogger("koma.mcp.observability")

_ALERT_COOLDOWN_SECONDS = 900.0
_SUSTAINED_STREAK_THRESHOLD = 3
_MAX_LATENCY_SAMPLES = 256

_LOCK = threading.Lock()
_STARTED_AT_MONO = time.monotonic()

_INTROSPECTION_COUNTS: dict[int, int] = {}
_INTROSPECTION_REASONS: dict[str, int] = {}
_INTROSPECTION_LATENCIES: deque[float] = deque(maxlen=_MAX_LATENCY_SAMPLES)
_CONSECUTIVE_503_STREAK = 0

_TOOL_STATS: dict[str, dict[str, Any]] = {}
_DB_GUARD_SATURATION_STREAK = 0
_LAST_ALERT_MONO: dict[str, float] = {}
_ALERTS_EMITTED: list[dict[str, Any]] = []


def reset_mcp_observability() -> None:
    """Clear in-memory telemetry counters and cooldowns (intended for tests)."""
    global _STARTED_AT_MONO, _CONSECUTIVE_503_STREAK, _DB_GUARD_SATURATION_STREAK
    with _LOCK:
        _STARTED_AT_MONO = time.monotonic()
        _INTROSPECTION_COUNTS.clear()
        _INTROSPECTION_REASONS.clear()
        _INTROSPECTION_LATENCIES.clear()
        _CONSECUTIVE_503_STREAK = 0
        _TOOL_STATS.clear()
        _DB_GUARD_SATURATION_STREAK = 0
        _LAST_ALERT_MONO.clear()
        _ALERTS_EMITTED.clear()


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, round((pct / 100.0) * (len(ordered) - 1))))
    return round(ordered[idx], 2)


def _maybe_dispatch_alert(
    *,
    alert_key: str,
    event_type: str,
    summary: str,
    correlation_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> bool:
    now_mono = time.monotonic()
    with _LOCK:
        last_sent = _LAST_ALERT_MONO.get(alert_key)
        if last_sent is not None and (now_mono - last_sent) < _ALERT_COOLDOWN_SECONDS:
            return False
        _LAST_ALERT_MONO[alert_key] = now_mono
        _ALERTS_EMITTED.append(
            {
                "alert_key": alert_key,
                "event_type": event_type,
                "emitted_at": datetime.now(UTC).isoformat(),
            }
        )
        if len(_ALERTS_EMITTED) > 32:
            del _ALERTS_EMITTED[:-32]

    try:
        notify_ops_channels(
            event_type=event_type,
            severity="warning",
            summary=mask_operational_text(summary),
            correlation_id=correlation_id,
            details=details or {},
        )
    except (RuntimeError, ValueError, OSError):
        logger.warning("Failed to dispatch MCP ops alert event_type=%s", event_type)
    return True


def record_oauth_introspection(
    *,
    status: int,
    reason: str,
    duration_ms: float,
    request_id: str,
) -> None:
    """Record OAuth token introspection telemetry; alert only on sustained 503 outage."""
    global _CONSECUTIVE_503_STREAK
    safe_status = int(status)
    safe_reason = str(reason or "unknown")[:64]
    streak = 0

    with _LOCK:
        _INTROSPECTION_COUNTS[safe_status] = _INTROSPECTION_COUNTS.get(safe_status, 0) + 1
        _INTROSPECTION_REASONS[safe_reason] = _INTROSPECTION_REASONS.get(safe_reason, 0) + 1
        _INTROSPECTION_LATENCIES.append(max(0.0, float(duration_ms)))

        if safe_status == 503:
            _CONSECUTIVE_503_STREAK += 1
        elif safe_status == 200:
            _CONSECUTIVE_503_STREAK = 0
        streak = _CONSECUTIVE_503_STREAK

    # Alert ONLY on sustained 503 issuer unavailability (never on 401/403/discovery).
    if safe_status == 503 and streak >= _SUSTAINED_STREAK_THRESHOLD:
        _maybe_dispatch_alert(
            alert_key="mcp_oauth_503_sustained",
            event_type="MCP_OAUTH_ISSUER_DEGRADED",
            summary=f"KÔMA MCP OAuth issuer indisponível (streak 503={streak}, reason={safe_reason}).",
            correlation_id=request_id,
            details={"consecutive_503_streak": streak, "last_reason": safe_reason},
        )


def record_mcp_tool_call(
    *,
    tool_name: str,
    duration_ms: float,
    verification_status: str,
    cache_used: bool,
    db_queries: int,
    error_code: str | None = None,
) -> None:
    """Record tool execution metrics and alert only on sustained DB guard saturation."""
    global _DB_GUARD_SATURATION_STREAK
    saturation_streak = 0

    with _LOCK:
        entry = _TOOL_STATS.get(tool_name)
        if entry is None:
            entry = {
                "calls": 0,
                "errors": 0,
                "cache_hits": 0,
                "db_queries_total": 0,
                "latencies": deque(maxlen=64),
                "last_status": "unknown",
            }
            _TOOL_STATS[tool_name] = entry

        entry["calls"] += 1
        if error_code:
            entry["errors"] += 1
        if cache_used:
            entry["cache_hits"] += 1
        entry["db_queries_total"] += max(0, int(db_queries))
        entry["latencies"].append(max(0.0, float(duration_ms)))
        entry["last_status"] = verification_status

        if error_code in ("BUSY", "TIMEOUT"):
            _DB_GUARD_SATURATION_STREAK += 1
        elif not error_code:
            _DB_GUARD_SATURATION_STREAK = 0
        saturation_streak = _DB_GUARD_SATURATION_STREAK

    if error_code in ("BUSY", "TIMEOUT") and saturation_streak >= _SUSTAINED_STREAK_THRESHOLD:
        _maybe_dispatch_alert(
            alert_key="mcp_db_guard_saturated",
            event_type="MCP_DB_GUARD_SATURATED",
            summary=f"KÔMA MCP DB guard saturado ({error_code} streak={saturation_streak} em {tool_name}).",
            details={"error_code": error_code, "streak": saturation_streak, "tool": tool_name},
        )


def get_mcp_self_health() -> dict[str, Any]:
    """Return zero-PII self-observability summary of the MCP server instance."""
    with _LOCK:
        total_introspections = sum(_INTROSPECTION_COUNTS.values())
        lat_samples = list(_INTROSPECTION_LATENCIES)
        by_status = {str(k): v for k, v in sorted(_INTROSPECTION_COUNTS.items())}
        by_reason = dict(sorted(_INTROSPECTION_REASONS.items()))
        streak_503 = _CONSECUTIVE_503_STREAK
        sat_streak = _DB_GUARD_SATURATION_STREAK

        total_calls = 0
        total_cache_hits = 0
        total_errors = 0
        tools_summary: dict[str, Any] = {}
        for tname, st in sorted(_TOOL_STATS.items()):
            calls = int(st["calls"])
            hits = int(st["cache_hits"])
            errs = int(st["errors"])
            total_calls += calls
            total_cache_hits += hits
            total_errors += errs
            lats = list(st["latencies"])
            tools_summary[tname] = {
                "calls": calls,
                "errors": errs,
                "cache_hits": hits,
                "db_queries_total": int(st["db_queries_total"]),
                "p50_ms": _percentile(lats, 50),
                "p95_ms": _percentile(lats, 95),
                "last_verification_status": st["last_status"],
            }
        recent_alerts = list(_ALERTS_EMITTED[-5:])

    status = "degraded" if (streak_503 >= _SUSTAINED_STREAK_THRESHOLD or sat_streak >= _SUSTAINED_STREAK_THRESHOLD) else "normal"
    return {
        "status": status,
        "observed_at": datetime.now(UTC).isoformat(),
        "uptime_seconds": round(max(0.0, time.monotonic() - _STARTED_AT_MONO), 1),
        "mcp_enabled": os.getenv("KOMA_MCP_ENABLED", "false").strip().lower() == "true",
        "catalog_version": MCP_CATALOG_VERSION,
        "registered_tools_count": len(CORE_TOOL_SPECS),
        "introspection": {
            "total": total_introspections,
            "by_status": by_status,
            "by_reason": by_reason,
            "consecutive_503_streak": streak_503,
            "p50_ms": _percentile(lat_samples, 50),
            "p95_ms": _percentile(lat_samples, 95),
            "max_ms": round(max(lat_samples), 2) if lat_samples else 0.0,
        },
        "tools": {
            "total_calls": total_calls,
            "total_errors": total_errors,
            "cache_hit_ratio": round(total_cache_hits / total_calls, 3) if total_calls else 0.0,
            "db_guard_saturation_streak": sat_streak,
            "by_tool": tools_summary,
        },
        "alerts": {
            "cooldown_seconds": int(_ALERT_COOLDOWN_SECONDS),
            "sustained_threshold": _SUSTAINED_STREAK_THRESHOLD,
            "recent_emitted": recent_alerts,
        },
        "pii_included": False,
    }
