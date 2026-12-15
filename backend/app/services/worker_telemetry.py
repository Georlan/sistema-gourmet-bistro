"""Bounded, zero-PII worker and connector reliability telemetry with thresholded alerts."""

from __future__ import annotations

import asyncio
from collections import deque
from datetime import UTC, datetime
import functools
import logging
import threading
from typing import Any

from .sanitized_ops_notifier import mask_operational_text, notify_ops_channels

logger = logging.getLogger("koma.worker.telemetry")

DEFAULT_FAILURE_THRESHOLD = 3
DEFAULT_ALERT_COOLDOWN_SECONDS = 300.0
_MAX_LATENCY_SAMPLES = 64
_VALID_CONNECTOR_STATUSES = frozenset({
    "connected",
    "degraded",
    "unavailable",
    "not_configured",
    "unverified",
})

_LOCK = threading.Lock()
_WORKERS: dict[str, dict[str, Any]] = {}
_CONNECTORS: dict[str, dict[str, Any]] = {}
_ALERTS_EMITTED: list[dict[str, Any]] = []


def reset_worker_telemetry() -> None:
    """Limpa contadores em memória (uso em testes)."""
    with _LOCK:
        _WORKERS.clear()
        _CONNECTORS.clear()
        _ALERTS_EMITTED.clear()


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, round((pct / 100.0) * (len(ordered) - 1))))
    return round(ordered[idx], 2)


def _safe_code(raw: str | None, fallback: str = "unknown") -> str:
    cleaned = mask_operational_text(str(raw or "").strip())
    if not cleaned:
        return fallback
    return cleaned[:80]


def _send_alert_sync(alert_payload: dict[str, Any]) -> None:
    meta = alert_payload.pop("_meta")
    result = notify_ops_channels(**alert_payload)
    if result.get("sent"):
        with _LOCK:
            _ALERTS_EMITTED.append(meta)
            if len(_ALERTS_EMITTED) > 32:
                del _ALERTS_EMITTED[:-32]


def _dispatch_alert_nonblocking_if_async(alert_payload: dict[str, Any] | None) -> None:
    if not alert_payload:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        _send_alert_sync(alert_payload)
        return
    loop.run_in_executor(None, functools.partial(_send_alert_sync, alert_payload))


async def _dispatch_alert_async(alert_payload: dict[str, Any] | None) -> None:
    if not alert_payload:
        return
    await asyncio.to_thread(_send_alert_sync, alert_payload)


def _prepare_worker_cycle(
    worker_name: str,
    *,
    ok: bool,
    duration_ms: float | None = None,
    error_code: str | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    name = str(worker_name or "worker").strip()[:64] or "worker"
    now_iso = datetime.now(UTC).isoformat()
    safe_error = _safe_code(error_code, "worker_error") if not ok else None
    safe_threshold = max(1, int(threshold))

    should_alert = False
    streak = 0
    with _LOCK:
        entry = _WORKERS.get(name)
        if entry is None:
            entry = {
                "runs": 0,
                "failures": 0,
                "consecutive_failures": 0,
                "status": "unverified",
                "last_run_at": None,
                "last_success_at": None,
                "last_failure_at": None,
                "last_error_code": None,
                "durations_ms": deque(maxlen=_MAX_LATENCY_SAMPLES),
            }
            _WORKERS[name] = entry

        entry["runs"] += 1
        entry["last_run_at"] = now_iso
        if duration_ms is not None:
            entry["durations_ms"].append(max(0.0, float(duration_ms)))

        if ok:
            entry["consecutive_failures"] = 0
            entry["status"] = "normal"
            entry["last_success_at"] = now_iso
            entry["last_error_code"] = None
        else:
            entry["failures"] += 1
            entry["consecutive_failures"] += 1
            entry["last_failure_at"] = now_iso
            entry["last_error_code"] = safe_error
            streak = entry["consecutive_failures"]
            entry["status"] = "degraded" if streak >= safe_threshold else "transient_error"
            should_alert = streak >= safe_threshold

        snapshot = {
            "status": entry["status"],
            "runs": entry["runs"],
            "failures": entry["failures"],
            "consecutive_failures": entry["consecutive_failures"],
            "last_error_code": entry["last_error_code"],
        }

    if not ok:
        logger.warning(
            "Worker cycle failed worker=%s streak=%d error_code=%s",
            name,
            streak,
            safe_error,
        )

    if not should_alert:
        return snapshot, None

    alert_payload = {
        "event_type": "WORKER_DEGRADED",
        "severity": "error",
        "summary": f"Worker '{name}' degradado após {streak} falha(s) consecutiva(s).",
        "details": {
            "worker": name,
            "consecutive_failures": streak,
            "threshold": safe_threshold,
            "error_code": safe_error,
        },
        "cooldown_seconds": cooldown_seconds,
        "dedup_key": f"worker:{name}",
        "_meta": {
            "kind": "worker",
            "target": name,
            "event_type": "WORKER_DEGRADED",
            "emitted_at": now_iso,
        },
    }
    return snapshot, alert_payload


def record_worker_cycle(
    worker_name: str,
    *,
    ok: bool,
    duration_ms: float | None = None,
    error_code: str | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> dict[str, Any]:
    """Registra execução de ciclo de worker e dispara alerta sem bloquear event loop."""
    snapshot, alert_payload = _prepare_worker_cycle(
        worker_name,
        ok=ok,
        duration_ms=duration_ms,
        error_code=error_code,
        threshold=threshold,
        cooldown_seconds=cooldown_seconds,
    )
    _dispatch_alert_nonblocking_if_async(alert_payload)
    return snapshot


async def record_worker_cycle_async(
    worker_name: str,
    *,
    ok: bool,
    duration_ms: float | None = None,
    error_code: str | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> dict[str, Any]:
    """Variante assíncrona que despacha alertas em thread executor sem bloquear o loop."""
    snapshot, alert_payload = _prepare_worker_cycle(
        worker_name,
        ok=ok,
        duration_ms=duration_ms,
        error_code=error_code,
        threshold=threshold,
        cooldown_seconds=cooldown_seconds,
    )
    await _dispatch_alert_async(alert_payload)
    return snapshot


def _prepare_connector_status(
    connector: str,
    *,
    status: str,
    source: str,
    error_code: str | None = None,
    latency_ms: float | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    name = str(connector or "connector").strip().lower()[:64] or "connector"
    normalized_status = str(status or "unverified").strip().lower()
    if normalized_status not in _VALID_CONNECTOR_STATUSES:
        normalized_status = "unverified"

    now_iso = datetime.now(UTC).isoformat()
    safe_source = str(source or "runtime").strip()[:64]
    safe_threshold = max(1, int(threshold))
    is_failure = normalized_status in {"degraded", "unavailable"}
    safe_error = _safe_code(error_code, normalized_status) if is_failure else None

    should_alert = False
    streak = 0
    with _LOCK:
        entry = _CONNECTORS.get(name)
        if entry is None:
            entry = {
                "status": "unverified",
                "source": safe_source,
                "checks": 0,
                "failures": 0,
                "consecutive_failures": 0,
                "last_checked_at": None,
                "last_available_at": None,
                "last_unavailable_at": None,
                "last_error_code": None,
                "latencies_ms": deque(maxlen=_MAX_LATENCY_SAMPLES),
            }
            _CONNECTORS[name] = entry

        entry["checks"] += 1
        entry["source"] = safe_source
        entry["status"] = normalized_status
        entry["last_checked_at"] = now_iso
        if latency_ms is not None:
            entry["latencies_ms"].append(max(0.0, float(latency_ms)))

        if normalized_status == "connected":
            entry["consecutive_failures"] = 0
            entry["last_available_at"] = now_iso
            entry["last_error_code"] = None
        elif is_failure:
            entry["failures"] += 1
            entry["consecutive_failures"] += 1
            entry["last_unavailable_at"] = now_iso
            entry["last_error_code"] = safe_error
            streak = entry["consecutive_failures"]
            should_alert = streak >= safe_threshold
        else:
            # not_configured / unverified: explicita ausência de confirmação sem fingir sucesso.
            entry["consecutive_failures"] = 0
            entry["last_error_code"] = _safe_code(error_code, normalized_status) if error_code else None

        snapshot = {
            "status": entry["status"],
            "source": entry["source"],
            "checks": entry["checks"],
            "failures": entry["failures"],
            "consecutive_failures": entry["consecutive_failures"],
            "last_error_code": entry["last_error_code"],
        }

    if is_failure:
        logger.warning(
            "Connector unavailable/degraded connector=%s status=%s source=%s streak=%d error_code=%s",
            name,
            normalized_status,
            safe_source,
            streak,
            safe_error,
        )

    if not should_alert:
        return snapshot, None

    alert_payload = {
        "event_type": "CONNECTOR_UNAVAILABLE",
        "severity": "warning" if normalized_status == "degraded" else "error",
        "summary": f"Conector '{name}' com status '{normalized_status}' em '{safe_source}' (streak={streak}).",
        "details": {
            "connector": name,
            "status": normalized_status,
            "source": safe_source,
            "consecutive_failures": streak,
            "threshold": safe_threshold,
            "error_code": safe_error,
        },
        "cooldown_seconds": cooldown_seconds,
        "dedup_key": f"connector:{name}:{safe_source}",
        "_meta": {
            "kind": "connector",
            "target": name,
            "event_type": "CONNECTOR_UNAVAILABLE",
            "emitted_at": now_iso,
        },
    }
    return snapshot, alert_payload


def record_connector_status(
    connector: str,
    *,
    status: str,
    source: str,
    error_code: str | None = None,
    latency_ms: float | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> dict[str, Any]:
    """Registra explicitamente saúde de conector externo sem bloquear event loop."""
    snapshot, alert_payload = _prepare_connector_status(
        connector,
        status=status,
        source=source,
        error_code=error_code,
        latency_ms=latency_ms,
        threshold=threshold,
        cooldown_seconds=cooldown_seconds,
    )
    _dispatch_alert_nonblocking_if_async(alert_payload)
    return snapshot


async def record_connector_status_async(
    connector: str,
    *,
    status: str,
    source: str,
    error_code: str | None = None,
    latency_ms: float | None = None,
    threshold: int = DEFAULT_FAILURE_THRESHOLD,
    cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
) -> dict[str, Any]:
    """Variante assíncrona que despacha alertas em thread executor sem bloquear o loop."""
    snapshot, alert_payload = _prepare_connector_status(
        connector,
        status=status,
        source=source,
        error_code=error_code,
        latency_ms=latency_ms,
        threshold=threshold,
        cooldown_seconds=cooldown_seconds,
    )
    await _dispatch_alert_async(alert_payload)
    return snapshot


def get_worker_and_connector_health() -> dict[str, Any]:
    """Retorna snapshot agregado e zero-PII de workers e conectores."""
    with _LOCK:
        workers_out: dict[str, Any] = {}
        any_degraded = False
        for name, entry in sorted(_WORKERS.items()):
            lats = list(entry["durations_ms"])
            if entry["status"] == "degraded":
                any_degraded = True
            workers_out[name] = {
                "status": entry["status"],
                "runs": int(entry["runs"]),
                "failures": int(entry["failures"]),
                "consecutive_failures": int(entry["consecutive_failures"]),
                "last_run_at": entry["last_run_at"],
                "last_success_at": entry["last_success_at"],
                "last_failure_at": entry["last_failure_at"],
                "last_error_code": entry["last_error_code"],
                "p50_ms": _percentile(lats, 50),
                "p95_ms": _percentile(lats, 95),
            }

        connectors_out: dict[str, Any] = {}
        for name, entry in sorted(_CONNECTORS.items()):
            lats = list(entry["latencies_ms"])
            if entry["status"] in {"degraded", "unavailable"}:
                any_degraded = True
            connectors_out[name] = {
                "status": entry["status"],
                "source": entry["source"],
                "checks": int(entry["checks"]),
                "failures": int(entry["failures"]),
                "consecutive_failures": int(entry["consecutive_failures"]),
                "last_checked_at": entry["last_checked_at"],
                "last_available_at": entry["last_available_at"],
                "last_unavailable_at": entry["last_unavailable_at"],
                "last_error_code": entry["last_error_code"],
                "p50_ms": _percentile(lats, 50),
                "p95_ms": _percentile(lats, 95),
            }

        recent_alerts = list(_ALERTS_EMITTED[-10:])

    overall_status = (
        "degraded"
        if any_degraded
        else ("normal" if workers_out or connectors_out else "unverified")
    )
    return {
        "overall_status": overall_status,
        "observed_at": datetime.now(UTC).isoformat(),
        "workers": workers_out,
        "connectors": connectors_out,
        "recent_alerts": recent_alerts,
        "pii_included": False,
    }
