"""Safe remote device command execution for KÔMA Print Agent (protocol v2).

Security invariants:
- Closed allowlisted command catalog only (no arbitrary shell, eval, or exec).
- Verifies min_protocol_version, expiration, replay nonce, and HMAC-SHA256 signature
  before running any remote command.
- Log collection strictly redacts tokens, bearer headers, query secrets, emails,
  phone numbers, documents, and IP addresses.
- App updates enforce HTTPS allowlisted origins and SHA-256 verification before staging,
  with cleanup/rollback on failure.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import logging
import os
import platform
import re
import sys
import tempfile
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Mapping, Optional, Tuple
from urllib.parse import urlparse, urljoin

import requests

from agent_runtime import credentials_path, read_agent_status

log = logging.getLogger("print-agent.remote_commands")

PROTOCOL_VERSION = 2
RESTART_REQUESTED_EXIT = 75

REMOTE_CAPABILITIES: Tuple[str, ...] = (
    "request_diagnostics",
    "collect_sanitized_logs",
    "sync_config",
    "update_print_config",
    "restart_component",
    "recover_communication",
)

# Recognized for a future integrated installer, but never advertised as available.
ALLOWED_REMOTE_COMMANDS = frozenset((*REMOTE_CAPABILITIES, "request_app_update"))

ALLOWED_UPDATE_URL_PREFIXES: Tuple[str, ...] = (
    "https://github.com/Georlan/koma-print-distribution/releases/download/",
    "https://objects.githubusercontent.com/",
    "https://release-assets.githubusercontent.com/",
    "https://releases.komafood.com.br/",
    "https://downloads.komafood.com.br/",
    "https://app.komafood.com.br/",
)

POLLING_PROFILES: Dict[str, Tuple[float, float]] = {
    "fast": (0.5, 20.0),
    "balanced": (1.0, 25.0),
    "eco": (2.0, 30.0),
    "economic": (2.0, 30.0),
}

ALLOWED_CONFIG_KEYS = frozenset(
    {
        "polling_profile",
        "paper_width",
        "printer_endpoint_map",
        "printer_name",
        "copies",
        "feature_flags",
    }
)

ALLOWED_PRINT_DESTINATIONS = frozenset(
    {"PADRAO", "COZINHA", "BAR", "CAIXA", "FECHAMENTO", "ENTREGA"}
)

MAX_LOG_LINES = 200
MAX_UPDATE_BYTES = 150 * 1024 * 1024  # 150 MiB

_REDACTION_PATTERNS: Tuple[Tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"Bearer\s+[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE), "Bearer [REDACTED]"),
    (re.compile(r"koma_ag_[A-Za-z0-9._-]+", re.IGNORECASE), "[REDACTED_AGENT_TOKEN]"),
    (
        re.compile(r"(X-Agent-Token\s*[:=]\s*)[^\s,;\"']+", re.IGNORECASE),
        r"\1[REDACTED]",
    ),
    (
        re.compile(
            r"([?&](?:token|secret|password|auth|authorization|api_key|sig|signature|code)=)[^&\s\"']+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    (
        re.compile(
            r"((?:token|secret|password|api_key)\s*[:=]\s*['\"]?)[^'\"\s,;}{]+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    (
        re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
        "[REDACTED_EMAIL]",
    ),
    (
        re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b"),
        "[REDACTED_DOC]",
    ),
    (
        re.compile(r"(?<!\d)(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?(?:9\d{4}|\d{4})-?\d{4}(?!\d)"),
        "[REDACTED_PHONE]",
    ),
    (
        re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b"),
        "[REDACTED_IP]",
    ),
)


def sanitize_log_text(text: str) -> str:
    """Remove tokens, query secrets, emails, phones, documents, and IPs from logs."""
    sanitized = text
    for pattern, replacement in _REDACTION_PATTERNS:
        sanitized = pattern.sub(replacement, sanitized)
    return sanitized


def collect_sanitized_logs(
    *,
    lines: int = 80,
    log_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Read tail of agent.log and strip sensitive secrets/PII before upload."""
    safe_lines = max(1, min(int(lines or 80), MAX_LOG_LINES))
    target = Path(log_path) if log_path is not None else credentials_path().with_name("agent.log")
    if not target.is_file():
        return {
            "log_available": False,
            "line_count": 0,
            "lines": [],
        }
    try:
        raw_text = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return {
            "log_available": False,
            "error": str(exc)[:160],
            "line_count": 0,
            "lines": [],
        }
    tail = raw_text.splitlines()[-safe_lines:]
    sanitized_lines = [sanitize_log_text(line)[:500] for line in tail]
    return {
        "log_available": True,
        "line_count": len(sanitized_lines),
        "lines": sanitized_lines,
    }


def detect_os_family() -> str:
    if sys.platform == "win32":
        return "windows"
    if sys.platform.startswith("linux"):
        return "linux"
    return "unknown"


def compute_config_hash(config_payload: Mapping[str, Any]) -> str:
    canonical = json.dumps(
        dict(config_payload),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def resolve_device_uid(agent_id: str, config_path: Optional[str] = None) -> str:
    """Return a stable, opaque device_uid persisted locally next to config/credentials."""
    should_persist = bool(config_path and config_path != "config.json" and not os.getenv("PYTEST_CURRENT_TEST"))
    if config_path and config_path != "config.json":
        base_dir = Path(config_path).resolve().parent
        # Allow persistence in explicit temp test dirs too
        if os.getenv("PYTEST_CURRENT_TEST"):
            should_persist = True
    else:
        base_dir = credentials_path().parent

    uid_file = base_dir / ".device_uid"
    if should_persist:
        try:
            if uid_file.is_file():
                existing = uid_file.read_text(encoding="utf-8").strip()
                if re.fullmatch(r"[a-zA-Z0-9._-]{8,128}", existing):
                    return existing
        except OSError:
            pass

    seed = f"{platform.node()}|{detect_os_family()}|{agent_id}"
    generated = f"pa-{hashlib.sha256(seed.encode('utf-8')).hexdigest()[:24]}"
    if should_persist:
        try:
            uid_file.parent.mkdir(parents=True, exist_ok=True)
            uid_file.write_text(generated, encoding="utf-8")
        except OSError:
            pass
    return generated


def derive_agent_hmac_key(agent_token: str) -> bytes:
    """Derive deterministic HMAC verification key matching backend remote_command_engine."""
    token_hash = hashlib.sha256((agent_token or "").strip().encode("utf-8")).hexdigest()
    return hashlib.sha256(f"koma-remote-cmd-v2:{token_hash}".encode("utf-8")).digest()


def _normalize_expires_iso(raw_value: Any) -> str:
    parsed = _parse_iso_utc(raw_value)
    if parsed is None:
        return str(raw_value or "").strip()
    return parsed.replace(microsecond=0).isoformat()


def build_canonical_command_payload(command: Mapping[str, Any]) -> bytes:
    """Canonical representation signed by backend remote_command_engine."""
    params = command.get("params")
    if params is None:
        params = command.get("params_json")
    if not isinstance(params, Mapping):
        params = {}
    command_id = str(command.get("command_id") or command.get("id") or "")
    restaurante_id = str(command.get("restaurante_id") if command.get("restaurante_id") is not None else "")
    device_id = str(command.get("device_id") or "")
    command_type = str(command.get("command_type") or command.get("action") or "")
    nonce = str(command.get("nonce") or "")
    min_protocol_version = int(command.get("min_protocol_version") or 1)
    expires_at_iso = _normalize_expires_iso(command.get("expires_at"))
    canonical_params = json.dumps(
        dict(params),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    msg = (
        f"{command_id}|{restaurante_id}|{device_id}|{command_type}|"
        f"{nonce}|{min_protocol_version}|{expires_at_iso}|{canonical_params}"
    )
    return msg.encode("utf-8")


def compute_command_hmac(command: Mapping[str, Any], key: bytes | str) -> str:
    key_bytes = key.encode("utf-8") if isinstance(key, str) else key
    return hmac.new(
        key_bytes,
        build_canonical_command_payload(command),
        hashlib.sha256,
    ).hexdigest()


def _parse_iso_utc(raw_value: Any) -> Optional[dt.datetime]:
    if not isinstance(raw_value, str) or not raw_value.strip():
        return None
    text = raw_value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def is_allowed_update_url(
    url: str,
    *,
    allowed_prefixes: Iterable[str] = ALLOWED_UPDATE_URL_PREFIXES,
) -> bool:
    if not isinstance(url, str):
        return False
    candidate = url.strip()
    if not candidate:
        return False
    parsed = urlparse(candidate)
    if parsed.scheme.lower() != "https":
        return False
    if parsed.username or parsed.password:
        return False
    if ".." in parsed.path:
        return False
    return any(candidate.startswith(prefix) for prefix in allowed_prefixes)


class NonceReplayGuard:
    """Bounded in-memory + optional file-backed replay prevention for command nonces."""

    def __init__(self, max_entries: int = 512, store_path: Optional[Path] = None):
        self.max_entries = max(16, int(max_entries))
        self.store_path = Path(store_path) if store_path is not None else None
        self._seen: "OrderedDict[str, str]" = OrderedDict()
        self._load()

    def _load(self) -> None:
        if self.store_path is None or not self.store_path.is_file():
            return
        try:
            raw = json.loads(self.store_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return
        if isinstance(raw, list):
            for entry in raw[-self.max_entries :]:
                if isinstance(entry, str) and entry:
                    self._seen[entry] = "1"

    def _save(self) -> None:
        if self.store_path is None:
            return
        try:
            self.store_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.store_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(list(self._seen.keys())), encoding="utf-8")
            os.replace(tmp, self.store_path)
        except OSError:
            pass

    def seen(self, nonce: str) -> bool:
        return nonce in self._seen

    def record(self, nonce: str) -> bool:
        if not nonce:
            return False
        if nonce in self._seen:
            return False
        self._seen[nonce] = "1"
        while len(self._seen) > self.max_entries:
            self._seen.popitem(last=False)
        self._save()
        return True


def verify_remote_command(
    command: Mapping[str, Any],
    *,
    agent_token: str,
    nonce_guard: Optional[NonceReplayGuard] = None,
    protocol_version: int = PROTOCOL_VERSION,
    now: Optional[dt.datetime] = None,
    hmac_key: Optional[bytes | str] = None,
) -> Tuple[bool, str, str]:
    """Validate protocol version, expiration, replay nonce, and HMAC signature."""
    if not isinstance(command, Mapping):
        return False, "invalid_command", "Formato de comando remoto inválido."

    cmd_id = str(command.get("id") or "").strip()
    cmd_type = str(command.get("command_type") or command.get("action") or "").strip()
    if not cmd_id or not cmd_type:
        return False, "invalid_command", "Comando remoto sem identificador ou tipo."

    if cmd_type not in ALLOWED_REMOTE_COMMANDS:
        return (
            False,
            "unsupported_command",
            f"Comando '{cmd_type}' não pertence ao catálogo permitido.",
        )

    try:
        min_proto = int(command.get("min_protocol_version") or 1)
    except (TypeError, ValueError):
        return False, "invalid_command", "min_protocol_version inválido."
    if min_proto > protocol_version:
        return (
            False,
            "incompatible_protocol_version",
            f"Agente na versão de protocolo {protocol_version}; comando exige >= {min_proto}.",
        )

    expires_at = _parse_iso_utc(command.get("expires_at"))
    if expires_at is None:
        return False, "invalid_expiration", "Comando sem expires_at ISO-8601 válido."
    current_time = now or dt.datetime.now(dt.timezone.utc)
    if expires_at <= current_time:
        return False, "command_expired", "Comando expirado antes da execução."

    nonce = str(command.get("nonce") or "").strip()
    if len(nonce) < 8:
        return False, "invalid_nonce", "Nonce ausente ou curto no comando remoto."
    if nonce_guard is not None and nonce_guard.seen(nonce):
        return False, "replayed_nonce", "Nonce já consumido; possível replay recusado."

    provided_sig = str(command.get("signature_hmac") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", provided_sig):
        return False, "invalid_signature", "Assinatura HMAC ausente ou malformada."

    candidate_keys = []
    if hmac_key is not None:
        candidate_keys.append(hmac_key.encode("utf-8") if isinstance(hmac_key, str) else hmac_key)
    env_secret = os.getenv("KOMA_REMOTE_COMMAND_HMAC_SECRET", "").strip()
    if env_secret:
        candidate_keys.append(env_secret.encode("utf-8"))
    if agent_token:
        candidate_keys.append(derive_agent_hmac_key(agent_token))

    verified = any(
        hmac.compare_digest(provided_sig, compute_command_hmac(command, key))
        for key in candidate_keys
    )
    if not verified:
        return False, "invalid_signature", "Assinatura HMAC inválida para este agente."

    if nonce_guard is not None:
        nonce_guard.record(nonce)
    return True, "verified", "Comando verificado."


class RemoteCommandJournal:
    """Durable local journal preventing duplicate re-execution and recovering lost ACKs."""

    def __init__(self, max_entries: int = 200, store_path: Optional[Path] = None):
        self.max_entries = max(16, int(max_entries))
        self.store_path = Path(store_path) if store_path is not None else None
        self._entries: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
        self._load_error = False
        try:
            self._load()
        except (OSError, ValueError, TypeError):
            # A damaged remote-command journal must never stop ticket printing.
            # Only the remote execution lane remains closed until reconciled.
            self._load_error = True
            log.error("[REMOTE CMD] Journal indisponível; comandos remotos bloqueados.")

    def _load(self) -> None:
        if self.store_path is None or not self.store_path.is_file():
            return
        raw = json.loads(self.store_path.read_text(encoding="utf-8"))
        if not isinstance(raw, list) or any(not isinstance(entry, dict) or not entry.get("command_id") for entry in raw):
            raise ValueError("Journal de comandos inválido; reconciliação local necessária.")
        for entry in raw:
            self._entries[str(entry["command_id"])] = dict(entry)

    def _save(self) -> None:
        if self.store_path is None:
            return
        self.store_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.store_path.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as handle:
            json.dump(list(self._entries.values()), handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.store_path)
        if os.name != "nt":
            descriptor = os.open(str(self.store_path.parent), os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)

    def begin(self, command: Mapping[str, Any], fingerprint: str) -> None:
        if self._load_error:
            raise OSError("Journal inválido; reconciliação necessária.")
        cid = str(command.get("command_id") or command.get("id") or "").strip()
        # Never evict unreported effects. Refuse new work if reconciliation is
        # stalled, while leaving the official print queue independent.
        while len(self._entries) >= self.max_entries:
            confirmed = next((key for key, item in self._entries.items()
                              if item.get("state") == "backend_confirmed"), None)
            if confirmed is None:
                raise OSError("Journal cheio; reconciliação de comandos pendente.")
            del self._entries[confirmed]
        self._entries[cid] = {
            "command_id": cid,
            "command_type": str(command.get("command_type") or ""),
            "nonce": str(command.get("nonce") or ""),
            "fingerprint": fingerprint,
            "state": "execution_started",
            "result": {
                "success": False,
                "result_code": "execution_outcome_unknown",
                "result_message": "Execução interrompida; efeito não será repetido automaticamente.",
                "evidence": {"requires_reconciliation": True},
            },
        }
        self._save()

    def get(self, command_id: str) -> Optional[Dict[str, Any]]:
        item = self._entries.get(str(command_id or "").strip())
        return dict(item) if item is not None else None

    def record_execution(
        self,
        command_id: str,
        command_type: str,
        result: Mapping[str, Any],
        *,
        nonce: str = "",
    ) -> Dict[str, Any]:
        cid = str(command_id or "").strip()
        if not cid:
            return dict(result)
        existing = self._entries.get(cid)
        entry = {
            **(existing or {}),
            "command_id": cid,
            "command_type": str(command_type or "").strip(),
            "nonce": str(nonce or "").strip(),
            "state": "executed_unconfirmed",
            "result": dict(result),
            "recorded_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }
        self._entries[cid] = entry
        self._save()
        return dict(entry)

    def mark_backend_confirmed(self, command_id: str) -> None:
        cid = str(command_id or "").strip()
        if cid in self._entries:
            self._entries[cid]["state"] = "backend_confirmed"
            self._entries[cid]["confirmed_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
            self._save()

    def unconfirmed(self) -> list[Dict[str, Any]]:
        return [
            dict(entry)
            for entry in self._entries.values()
            if entry.get("state") != "backend_confirmed"
        ]


class RemoteCommandExecutor:
    """Executes verified v2 remote commands without blocking the print queue."""

    def __init__(
        self,
        *,
        config: Any,
        adapter: Any,
        agent_token: str,
        log_path: Optional[Path] = None,
        nonce_guard: Optional[NonceReplayGuard] = None,
        command_journal: Optional[RemoteCommandJournal] = None,
        http_session: Optional[requests.Session] = None,
        allowed_update_prefixes: Iterable[str] = ALLOWED_UPDATE_URL_PREFIXES,
        on_recover_communication: Optional[Callable[[], Dict[str, Any]]] = None,
        on_restart_requested: Optional[Callable[[str], None]] = None,
        on_update_staged: Optional[Callable[[Path, str], Any]] = None,
        hmac_key: Optional[bytes | str] = None,
        allow_autonomous_update: Optional[bool] = None,
    ):
        self.config = config
        self.adapter = adapter
        self.agent_token = agent_token
        self.log_path = log_path
        self.nonce_guard = nonce_guard or NonceReplayGuard()
        self.command_journal = command_journal or RemoteCommandJournal()
        self.http_session = http_session or requests.Session()
        self.allowed_update_prefixes = tuple(allowed_update_prefixes)
        self.on_recover_communication = on_recover_communication
        self.on_restart_requested = on_restart_requested
        self.on_update_staged = on_update_staged
        self.hmac_key = hmac_key
        if allow_autonomous_update is None:
            self.allow_autonomous_update = os.getenv(
                "KOMA_PRINT_AUTONOMOUS_UPDATE_ENABLED", "false"
            ).strip().lower() in {"1", "true", "yes"}
        else:
            self.allow_autonomous_update = bool(allow_autonomous_update)
        self.applied_config_rev = int(getattr(config, "applied_config_rev", 0) or 0)
        self.applied_config_hash = str(getattr(config, "applied_config_hash", "") or "")
        self.restart_pending = False
        self.restart_component_name: Optional[str] = None

    def execute(
        self,
        command: Mapping[str, Any],
        *,
        now: Optional[dt.datetime] = None,
    ) -> Dict[str, Any]:
        cmd_id = str((command.get("command_id") or command.get("id") or "") if isinstance(command, Mapping) else "").strip()
        if cmd_id:
            existing = self.command_journal.get(cmd_id)
            if existing is not None and isinstance(existing.get("result"), Mapping):
                if not existing.get("fingerprint") or not hmac.compare_digest(str(existing["fingerprint"]), self._fingerprint(command)):
                    return {"success": False, "result_code": "journal_command_mismatch",
                            "result_message": "Identificador reutilizado com comando diferente.", "evidence": {}}
                cached = dict(existing["result"])
                cached["journal_replayed"] = True
                return cached

        ok, code, message = verify_remote_command(
            command,
            agent_token=self.agent_token,
            nonce_guard=self.nonce_guard,
            now=now,
            hmac_key=self.hmac_key,
        )
        if not ok:
            return {
                "success": False,
                "result_code": code,
                "result_message": message,
                "evidence": {"protocol_version": PROTOCOL_VERSION},
            }

        cmd_type = str(command.get("command_type") or command.get("action") or "").strip()
        params = command.get("params")
        if params is None:
            params = command.get("params_json")
        if not isinstance(params, Mapping):
            params = {}

        try:
            self.command_journal.begin(command, self._fingerprint(command))
        except (OSError, ValueError, TypeError):
            return {"success": False, "result_code": "journal_unavailable",
                    "result_message": "Não foi possível registrar a execução com segurança.", "evidence": {}}
        result = self._dispatch_verified(cmd_type, params)
        if cmd_id:
            try:
                self.command_journal.record_execution(
                    cmd_id, cmd_type, result, nonce=str(command.get("nonce") or ""),
                )
            except (OSError, ValueError, TypeError):
                # The durable 'started' entry still prevents another side effect
                # after a crash. Keep the result in memory for this connection.
                log.error("[REMOTE CMD] Resultado pendente de persistência no journal.")
        return result

    @staticmethod
    def _fingerprint(command: Mapping[str, Any]) -> str:
        try:
            payload = build_canonical_command_payload(command)
        except (TypeError, ValueError):
            return ""
        return hashlib.sha256(payload + str(command.get("signature_hmac") or "").encode()).hexdigest()

    def _dispatch_verified(self, cmd_type: str, params: Mapping[str, Any]) -> Dict[str, Any]:
        try:
            if cmd_type == "request_diagnostics":
                return self._handle_request_diagnostics()
            if cmd_type == "collect_sanitized_logs":
                return self._handle_collect_sanitized_logs(params)
            if cmd_type in ("sync_config", "update_print_config"):
                return self._handle_sync_config(params)
            if cmd_type == "recover_communication":
                return self._handle_recover_communication()
            if cmd_type == "restart_component":
                return self._handle_restart_component(params)
            if cmd_type == "request_app_update":
                return self._handle_app_update(params)
        except Exception as exc:
            log.exception("[REMOTE CMD] Falha ao executar comando '%s'.", cmd_type)
            return {
                "success": False,
                "result_code": "execution_error",
                "result_message": f"Erro ao executar '{cmd_type}': {str(exc)[:180]}",
                "evidence": {"protocol_version": PROTOCOL_VERSION},
            }

        return {
            "success": False,
            "result_code": "unsupported_command",
            "result_message": f"Comando '{cmd_type}' não suportado.",
            "evidence": {"protocol_version": PROTOCOL_VERSION},
        }

    def _handle_request_diagnostics(self) -> Dict[str, Any]:
        diag = self.adapter.get_diagnostics() if self.adapter is not None else {}
        status_snapshot = read_agent_status()
        evidence = {
            "protocol_version": PROTOCOL_VERSION,
            "os_family": detect_os_family(),
            "os_version": platform.release()[:64],
            "python_version": platform.python_version(),
            "local_status": status_snapshot,
            "diagnostics": diag,
            "applied_config_rev": self.applied_config_rev,
            "applied_config_hash": self.applied_config_hash,
        }
        return {
            "success": True,
            "result_code": "diagnostics_collected",
            "result_message": "Diagnóstico de hardware e comunicação coletado.",
            "evidence": evidence,
            "diagnostics": diag,
        }

    def _handle_collect_sanitized_logs(self, params: Mapping[str, Any]) -> Dict[str, Any]:
        raw_lines = params.get("lines", 80)
        try:
            lines_count = int(raw_lines)
        except (TypeError, ValueError):
            return {
                "success": False,
                "result_code": "invalid_params",
                "result_message": "Parâmetro 'lines' inválido.",
                "evidence": {},
            }
        collected = collect_sanitized_logs(lines=lines_count, log_path=self.log_path)
        return {
            "success": True,
            "result_code": "logs_collected",
            "result_message": f"{collected['line_count']} linhas sanitizadas coletadas.",
            "evidence": collected,
        }

    def _handle_sync_config(self, params: Mapping[str, Any]) -> Dict[str, Any]:
        config_payload = params.get("desired_config") if isinstance(params.get("desired_config"), Mapping) else params
        unknown_keys = sorted(
            str(k) for k in config_payload.keys()
            if str(k) not in ALLOWED_CONFIG_KEYS and str(k) not in {"desired_config_rev", "config_rev"}
        )
        if unknown_keys:
            return {
                "success": False,
                "result_code": "invalid_config_param",
                "result_message": f"Chaves não permitidas na configuração remota: {', '.join(unknown_keys[:5])}.",
                "evidence": {"rejected_keys": unknown_keys},
            }

        applied_snapshot: Dict[str, Any] = {}
        if "polling_profile" in config_payload:
            profile = str(config_payload["polling_profile"] or "").strip().lower()
            if profile not in POLLING_PROFILES:
                return {
                    "success": False,
                    "result_code": "invalid_config_param",
                    "result_message": f"polling_profile '{profile}' inválido.",
                    "evidence": {},
                }
            poll_sec, hb_sec = POLLING_PROFILES[profile]
            self.config.poll_interval_seconds = poll_sec
            self.config.heartbeat_interval_seconds = hb_sec
            applied_snapshot["polling_profile"] = profile

        if "paper_width" in config_payload:
            try:
                paper_width = int(config_payload["paper_width"])
            except (TypeError, ValueError):
                paper_width = 0
            if paper_width not in (58, 80):
                return {
                    "success": False,
                    "result_code": "invalid_config_param",
                    "result_message": "paper_width deve ser 58 ou 80.",
                    "evidence": {},
                }
            for ep in getattr(self.config, "endpoints", []) or []:
                options = getattr(ep, "options", None)
                if isinstance(options, dict):
                    options["paper_width_mm"] = paper_width
            applied_snapshot["paper_width"] = paper_width

        if "printer_endpoint_map" in config_payload:
            raw_map = config_payload["printer_endpoint_map"]
            if not isinstance(raw_map, Mapping):
                return {
                    "success": False,
                    "result_code": "invalid_config_param",
                    "result_message": "printer_endpoint_map deve ser um dicionário.",
                    "evidence": {},
                }
            sanitized_map: Dict[str, str] = {}
            for raw_dest, raw_target in raw_map.items():
                dest = str(raw_dest or "").strip().upper()
                target = str(raw_target or "").strip()
                if dest not in ALLOWED_PRINT_DESTINATIONS or not target or len(target) > 200:
                    return {
                        "success": False,
                        "result_code": "invalid_config_param",
                        "result_message": f"Mapeamento inválido para destino '{dest}'.",
                        "evidence": {},
                    }
                sanitized_map[dest] = target
            destinations = getattr(self.config, "destinations", None)
            if isinstance(destinations, dict):
                destinations.update(sanitized_map)
            applied_snapshot["printer_endpoint_map"] = sanitized_map

        rev_raw = params.get("desired_config_rev", config_payload.get("desired_config_rev", config_payload.get("config_rev")))
        if rev_raw is not None:
            try:
                self.applied_config_rev = max(self.applied_config_rev, int(rev_raw))
            except (TypeError, ValueError):
                return {
                    "success": False,
                    "result_code": "invalid_config_param",
                    "result_message": "desired_config_rev inválido.",
                    "evidence": {},
                }
        else:
            self.applied_config_rev += 1

        self.applied_config_hash = compute_config_hash(applied_snapshot)
        self._persist_allowlisted_config(applied_snapshot)

        return {
            "success": True,
            "result_code": "config_applied",
            "result_message": f"Configuração aplicada (rev {self.applied_config_rev}).",
            "evidence": {
                "applied_config_rev": self.applied_config_rev,
                "applied_config_hash": self.applied_config_hash,
                "applied_keys": sorted(applied_snapshot.keys()),
            },
        }

    def _persist_allowlisted_config(self, applied_snapshot: Mapping[str, Any]) -> None:
        config_path = getattr(self.config, "config_path", None)
        if not config_path:
            return
        target = Path(config_path)
        data: Dict[str, Any] = {}
        if target.is_file():
            try:
                loaded = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except (OSError, ValueError, TypeError):
                data = {}
        data["poll_interval_seconds"] = float(self.config.poll_interval_seconds)
        data["heartbeat_interval_seconds"] = float(self.config.heartbeat_interval_seconds)
        if isinstance(getattr(self.config, "destinations", None), dict):
            data["destinations"] = dict(self.config.destinations)
        if isinstance(getattr(self.config, "endpoints", None), list):
            data["endpoints"] = [
                ep.to_dict() if hasattr(ep, "to_dict") else ep
                for ep in self.config.endpoints
            ]
        data["applied_config_rev"] = self.applied_config_rev
        data["applied_config_hash"] = self.applied_config_hash
        data["last_remote_config_snapshot"] = dict(applied_snapshot)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(f"{target.suffix}.tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, target)
        except OSError as exc:
            log.warning("[REMOTE CMD] Falha ao persistir config.json: %s", exc)

    def _handle_recover_communication(self) -> Dict[str, Any]:
        callback_info: Dict[str, Any] = {}
        if self.on_recover_communication is not None:
            callback_info = self.on_recover_communication() or {}
        diag = self.adapter.get_diagnostics() if self.adapter is not None else {}
        return {
            "success": True,
            "result_code": "communication_recovered",
            "result_message": "Ciclo de reconexão e verificação de portas concluído.",
            "evidence": {
                **callback_info,
                "printers_found": len(diag.get("printers") or []),
                "diagnostics_error": diag.get("error"),
            },
            "diagnostics": diag,
        }

    def _handle_restart_component(self, params: Mapping[str, Any]) -> Dict[str, Any]:
        component = str(params.get("component") or "agent").strip().lower()
        allowed_components = {
            "agent",
            "print_agent",
            "wakeup_listener",
            "diagnostics",
        }
        if component not in allowed_components:
            return {
                "success": False,
                "result_code": "invalid_params",
                "result_message": f"Componente '{component}' não permitido para reinício.",
                "evidence": {},
            }
        if self.on_restart_requested is None:
            return {"success": False, "result_code": "restart_handler_unavailable",
                    "result_message": "Este runtime não possui um reiniciador integrado.", "evidence": {}}
        is_full_agent_restart = component in {"agent", "print_agent"}
        self.restart_component_name = component
        if is_full_agent_restart:
            self.restart_pending = True
        if self.on_restart_requested is not None:
            self.on_restart_requested("agent" if is_full_agent_restart else component)
        return {
            "success": True,
            "result_code": "restart_scheduled" if is_full_agent_restart else "component_reloaded",
            "result_message": f"Reinício controlado agendado para '{component}'.",
            "evidence": {
                "component": component,
                "exit_code": RESTART_REQUESTED_EXIT if is_full_agent_restart else 0,
            },
        }

    def _handle_app_update(self, params: Mapping[str, Any]) -> Dict[str, Any]:
        download_url = str(params.get("download_url") or "").strip()
        expected_sha256 = str(params.get("sha256") or "").strip().lower()
        target_version = str(params.get("version") or "").strip()

        if not is_allowed_update_url(download_url, allowed_prefixes=self.allowed_update_prefixes):
            return {
                "success": False,
                "result_code": "untrusted_source",
                "result_message": "Origem de atualização rejeitada fora da allowlist oficial KÔMA.",
                "evidence": {"download_url": download_url[:200]},
            }

        if not re.fullmatch(r"[0-9a-f]{64}", expected_sha256):
            return {
                "success": False,
                "result_code": "invalid_checksum_spec",
                "result_message": "SHA-256 esperado ausente ou malformado.",
                "evidence": {},
            }

        from api_client import AGENT_VERSION
        def version_tuple(value: str) -> tuple[int, ...]:
            if not re.fullmatch(r"\d+(?:\.\d+){1,4}", value):
                raise ValueError("Versão numérica inválida.")
            parts = tuple(int(part) for part in value.split("."))
            return parts + (0,) * (5 - len(parts))
        try:
            if version_tuple(target_version) <= version_tuple(AGENT_VERSION):
                return {"success": False, "result_code": "update_version_not_newer",
                        "result_message": "Downgrade ou reinstalação automática recusados.", "evidence": {"installed": False}}
        except ValueError:
            return {"success": False, "result_code": "invalid_update_version",
                    "result_message": "Versão de atualização inválida.", "evidence": {"installed": False}}

        if not self.allow_autonomous_update or self.on_update_staged is None:
            return {
                "success": False,
                "result_code": "autonomous_update_not_enabled" if not self.allow_autonomous_update else "update_installer_unavailable",
                "result_message": "Atualização autônoma indisponível neste dispositivo; instalador não homologado.",
                "evidence": {"phase": "not_started", "downloaded": False, "installed": False},
            }

        staged_file: Optional[Path] = None
        resp = None
        try:
            # Validate every redirect before contacting its destination. SHA-256
            # validates integrity, not the identity of an arbitrary publisher.
            current_url = download_url
            for redirect_count in range(6):
                resp = self.http_session.get(current_url, stream=True, timeout=30, allow_redirects=False)
                if resp.status_code not in (301, 302, 303, 307, 308):
                    break
                next_url = urljoin(current_url, str(resp.headers.get("Location") or ""))
                resp.close()
                if redirect_count == 5 or not is_allowed_update_url(next_url, allowed_prefixes=self.allowed_update_prefixes):
                    return {"success": False, "result_code": "untrusted_redirect",
                            "result_message": "Redirecionamento do pacote recusado.", "evidence": {"installed": False}}
                current_url = next_url
            final_url = getattr(resp, "url", None)
            if isinstance(final_url, str) and not is_allowed_update_url(final_url, allowed_prefixes=self.allowed_update_prefixes):
                return {"success": False, "result_code": "untrusted_redirect",
                        "result_message": "Destino final do pacote recusado.", "evidence": {"installed": False}}
            if resp.status_code != 200:
                return {
                    "success": False,
                    "result_code": "download_failed",
                    "result_message": f"Falha ao baixar pacote de atualização (HTTP {resp.status_code}).",
                    "evidence": {"status_code": resp.status_code},
                }

            base_dir = Path(getattr(self.config, "config_path", "") or ".").resolve().parent
            staging_dir = base_dir / ".update-staging"
            staging_dir.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(prefix="koma-update-", suffix=".pkg", dir=str(staging_dir))
            os.close(fd)
            staged_file = Path(tmp_name)

            digest = hashlib.sha256()
            total_bytes = 0
            with staged_file.open("wb") as handle:
                for chunk in resp.iter_content(chunk_size=65536):
                    if not chunk:
                        continue
                    total_bytes += len(chunk)
                    if total_bytes > MAX_UPDATE_BYTES:
                        raise ValueError("Pacote excede o limite máximo permitido.")
                    digest.update(chunk)
                    handle.write(chunk)

            actual_sha256 = digest.hexdigest().lower()
            if not hmac.compare_digest(actual_sha256, expected_sha256):
                staged_file.unlink(missing_ok=True)
                return {
                    "success": False,
                    "result_code": "checksum_mismatch",
                    "result_message": "SHA-256 do pacote baixado diverge do manifesto oficial.",
                    "evidence": {
                        "expected_sha256": expected_sha256,
                        "actual_sha256": actual_sha256,
                    },
                }

            try:
                stage_outcome = self.on_update_staged(staged_file, target_version)
            except Exception as exc:
                staged_file.unlink(missing_ok=True)
                return {
                    "success": False,
                    "result_code": "update_installation_failed",
                    "result_message": f"Falha no instalador; recuperação precisa ser verificada: {str(exc)[:140]}",
                    "evidence": {
                        "phase": "installation_failed",
                        "downloaded": True,
                        "checksum_verified": True,
                        "rolled_back": False,
                        "requires_reconciliation": True,
                        "version": target_version,
                    },
                }

            stage_meta = dict(stage_outcome) if isinstance(stage_outcome, Mapping) else {}
            if stage_meta.get("installed") is not True:
                return {
                    "success": False,
                    "result_code": "update_installation_pending",
                    "result_message": "Pacote verificado; instalação não comprovada.",
                    "evidence": {"phase": "installation_pending", "downloaded": True,
                                 "checksum_verified": True, "installed": False, "version": target_version},
                }
            phase = "awaiting_version_confirmation"
            result_code = "update_applied_awaiting_version_confirmation"
            return {
                "success": True,
                "result_code": result_code,
                "result_message": (
                    f"Atualização '{target_version or 'verificada'}' preparada e aguardando confirmação da versão em execução."
                    if result_code == "update_applied_awaiting_version_confirmation"
                    else f"Atualização '{target_version or 'verificada'}' validada com SHA-256."
                ),
                "evidence": {
                    "phase": phase,
                    "downloaded": True,
                    "checksum_verified": True,
                    "staged": True,
                    "installed": True,
                    "install_dispatched": bool(stage_meta.get("install_dispatched", False)),
                    "restart_requested": bool(stage_meta.get("restart_requested", self.restart_pending)),
                    "target_version": target_version,
                    "previous_version": stage_meta.get("previous_version"),
                    "version": target_version,
                    "sha256": actual_sha256,
                    "bytes": total_bytes,
                },
            }
        except Exception as exc:
            if staged_file is not None:
                staged_file.unlink(missing_ok=True)
            return {
                "success": False,
                "result_code": "update_download_failed",
                "result_message": f"Erro durante atualização segura; estado anterior preservado: {str(exc)[:140]}",
                "evidence": {"phase": "download_failed", "installed": False, "rolled_back": False},
            }
        finally:
            if resp is not None:
                resp.close()
