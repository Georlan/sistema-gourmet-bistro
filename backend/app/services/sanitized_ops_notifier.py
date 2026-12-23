"""Adaptador de notificação operacional sanitizada para Central de Agentes e Slack."""
from __future__ import annotations

import datetime
import logging
import os
import re
import threading
import time
import uuid
from typing import Any

import httpx

from ..integrations.sanitizer import sanitize_payload, sanitize_text

logger = logging.getLogger("koma.services.sanitized_ops_notifier")

_OPS_ALERT_LOCK = threading.Lock()
_OPS_ALERT_LAST_SENT: dict[tuple[str, int | None, str], float] = {}


def clear_ops_alert_cooldowns() -> None:
    """Limpa o histórico de cooldown de alertas (uso em testes)."""
    with _OPS_ALERT_LOCK:
        _OPS_ALERT_LAST_SENT.clear()

_CNPJ_RE = re.compile(r"\b\d{2}\.?\d{3}\.?\d{3}/?\d{4}[-\s]?\d{2}\b")
_AGENT_TOKEN_RE = re.compile(r"(?i)(x-agent-token|kpa_|secret|apikey|token)[=:\s]+[a-zA-Z0-9._\-]{8,}")
_PROVIDER_SECRET_RE = re.compile(r"(?:\$aact_[a-zA-Z0-9_\-]{6,}|whsec_[a-zA-Z0-9_\-]{6,}|(?i:Bearer)\s+[a-zA-Z0-9._\-]{8,})")
_URL_SECRET_RE = re.compile(r"(?i)([?&](?:token|key|secret|auth|signature|password)=)[^&\s]+")


def mask_operational_text(raw: str) -> str:
    """Mascara estritamente PII e segredos operacionais antes de enviar a canais externos."""
    if not raw or not isinstance(raw, str):
        return ""
    masked = sanitize_text(raw)
    masked = _CNPJ_RE.sub("[CNPJ_REDACTED]", masked)
    masked = _PROVIDER_SECRET_RE.sub("[SECRET_REDACTED]", masked)
    masked = _AGENT_TOKEN_RE.sub(r"\1=[TOKEN_REDACTED]", masked)
    masked = _URL_SECRET_RE.sub(r"\1[REDACTED]", masked)
    return masked


def mask_operational_payload(data: Any) -> Any:
    """Aplica sanitização recursiva de chaves banidas, PII e credenciais."""
    cleaned = sanitize_payload(data)
    if isinstance(cleaned, str):
        return mask_operational_text(cleaned)
    if isinstance(cleaned, list):
        return [mask_operational_payload(item) for item in cleaned]
    if isinstance(cleaned, dict):
        out: dict[str, Any] = {}
        for k, v in cleaned.items():
            kl = str(k).lower()
            if any(marker in kl for marker in ("token", "secret", "password", "senha", "key", "cpf", "cnpj", "email", "phone", "telefone", "webhook_url")):
                out[k] = "[REDACTED]"
            else:
                out[k] = mask_operational_payload(v)
        return out
    return cleaned


def build_sanitized_ops_event(
    *,
    event_type: str,
    severity: str,
    summary: str,
    tenant_id: int | None = None,
    device_id: str | None = None,
    correlation_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Constrói envelope estruturado zero-PII para Central de Agentes e Slack."""
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    safe_summary = mask_operational_text(summary)[:500]
    safe_details = mask_operational_payload(details or {})
    return {
        "event_id": str(uuid.uuid4()),
        "event_type": mask_operational_text(event_type)[:80],
        "severity": str(severity or "info").lower(),
        "tenant_id": int(tenant_id) if tenant_id is not None else None,
        "tenant_label": f"Tenant #{int(tenant_id)}" if tenant_id is not None else "Plataforma KÔMA",
        "device_id": str(device_id) if device_id else None,
        "correlation_id": correlation_id or f"ops-{uuid.uuid4().hex[:12]}",
        "summary": safe_summary,
        "details": safe_details,
        "pii_sanitized": True,
        "timestamp": now_iso,
    }


def _format_slack_payload(event: dict[str, Any]) -> dict[str, Any]:
    header = f"[KÔMA {str(event['severity']).upper()}] {event['event_type']} · {event['tenant_label']}"
    lines = [
        f"*{header}*",
        event["summary"],
        f"Correlation: `{event['correlation_id']}` | Timestamp: `{event['timestamp']}`",
    ]
    if event.get("device_id"):
        lines.append(f"Device: `{event['device_id']}`")
    return {
        "text": "\n".join(lines),
        "koma_event": event,
    }


def get_ops_notifier_status() -> dict[str, Any]:
    slack_url = (os.getenv("KOMA_OPS_SLACK_WEBHOOK_URL") or "").strip()
    agent_url = (os.getenv("KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL") or "").strip()
    return {
        "slack_configured": bool(slack_url),
        "agent_central_configured": bool(agent_url),
        "pii_sanitization_enforced": True,
    }


def notify_ops_channels(
    *,
    event_type: str,
    severity: str,
    summary: str,
    tenant_id: int | None = None,
    device_id: str | None = None,
    correlation_id: str | None = None,
    details: dict[str, Any] | None = None,
    timeout_seconds: float = 3.0,
    cooldown_seconds: float = 0.0,
    dedup_key: str | None = None,
) -> dict[str, Any]:
    """Despacha evento sanitizado para Slack e/ou Central de Agentes sem jamais lançar exceção em hotpaths."""
    event = build_sanitized_ops_event(
        event_type=event_type,
        severity=severity,
        summary=summary,
        tenant_id=tenant_id,
        device_id=device_id,
        correlation_id=correlation_id,
        details=details,
    )
    if cooldown_seconds > 0:
        cache_key = (
            str(event["event_type"]),
            int(tenant_id) if tenant_id is not None else None,
            str(dedup_key or ""),
        )
        now_mono = time.monotonic()
        with _OPS_ALERT_LOCK:
            last_sent = _OPS_ALERT_LAST_SENT.get(cache_key)
            if last_sent is not None and (now_mono - last_sent) < float(cooldown_seconds):
                return {
                    "sent": False,
                    "skipped": True,
                    "reason": "cooldown_active",
                    "event": event,
                }
            _OPS_ALERT_LAST_SENT[cache_key] = now_mono

    slack_url = (os.getenv("KOMA_OPS_SLACK_WEBHOOK_URL") or "").strip()
    agent_url = (os.getenv("KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL") or "").strip()

    dispatched: list[str] = []
    errors: list[str] = []

    if not slack_url and not agent_url:
        return {
            "sent": False,
            "skipped": True,
            "reason": "webhook_not_configured",
            "event": event,
        }

    with httpx.Client(timeout=timeout_seconds) as client:
        if slack_url:
            try:
                resp = client.post(slack_url, json=_format_slack_payload(event))
                if 200 <= resp.status_code < 300:
                    dispatched.append("slack")
                else:
                    errors.append(f"slack:http_{resp.status_code}")
            except Exception as exc:
                logger.warning("OPS NOTIFIER slack dispatch failed: %s", mask_operational_text(str(exc)))
                errors.append("slack:request_error")

        if agent_url:
            try:
                resp = client.post(agent_url, json=event)
                if 200 <= resp.status_code < 300:
                    dispatched.append("agent_central")
                else:
                    errors.append(f"agent_central:http_{resp.status_code}")
            except Exception as exc:
                logger.warning("OPS NOTIFIER agent_central dispatch failed: %s", mask_operational_text(str(exc)))
                errors.append("agent_central:request_error")

    return {
        "sent": len(dispatched) > 0,
        "skipped": False,
        "channels": dispatched,
        "errors": errors,
        "event": event,
    }
