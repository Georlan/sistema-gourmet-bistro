"""Motor seguro e tipado de comandos remotos para dispositivos gerenciados KÔMA."""
from __future__ import annotations

import datetime
import hashlib
import hmac
import json
import os
import re
import secrets
import uuid
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy import event
from sqlalchemy.orm import Session

from ..central_control_models import DeviceAppRelease, ManagedDevice, RemoteDeviceCommand
from ..config import settings
from ..integrations.sanitizer import sanitize_payload, sanitize_text
from ..models import PrintAgentToken, SuperAdminAuditLog

COMMAND_STATUS_REQUESTED = "requested"
COMMAND_STATUS_PENDING = "pending"
COMMAND_STATUS_DELIVERED = "delivered"
COMMAND_STATUS_RUNNING = "running"
COMMAND_STATUS_SUCCEEDED = "succeeded"
COMMAND_STATUS_FAILED = "failed"
COMMAND_STATUS_EXPIRED = "expired"
COMMAND_STATUS_CANCELED = "canceled"

ACTIVE_COMMAND_STATUSES = (
    COMMAND_STATUS_REQUESTED,
    COMMAND_STATUS_PENDING,
    COMMAND_STATUS_DELIVERED,
    COMMAND_STATUS_RUNNING,
)
TERMINAL_COMMAND_STATUSES = (
    COMMAND_STATUS_SUCCEEDED,
    COMMAND_STATUS_FAILED,
    COMMAND_STATUS_EXPIRED,
    COMMAND_STATUS_CANCELED,
)

ALLOWED_COMMAND_TRANSITIONS: dict[str, set[str]] = {
    COMMAND_STATUS_REQUESTED: {
        COMMAND_STATUS_PENDING,
        COMMAND_STATUS_DELIVERED,
        COMMAND_STATUS_EXPIRED,
        COMMAND_STATUS_CANCELED,
    },
    COMMAND_STATUS_PENDING: {
        COMMAND_STATUS_DELIVERED,
        COMMAND_STATUS_RUNNING,
        COMMAND_STATUS_EXPIRED,
        COMMAND_STATUS_CANCELED,
    },
    COMMAND_STATUS_DELIVERED: {
        COMMAND_STATUS_RUNNING,
        COMMAND_STATUS_SUCCEEDED,
        COMMAND_STATUS_FAILED,
        COMMAND_STATUS_EXPIRED,
        COMMAND_STATUS_CANCELED,
    },
    COMMAND_STATUS_RUNNING: {
        COMMAND_STATUS_SUCCEEDED,
        COMMAND_STATUS_FAILED,
        COMMAND_STATUS_EXPIRED,
        COMMAND_STATUS_CANCELED,
    },
    COMMAND_STATUS_SUCCEEDED: set(),
    COMMAND_STATUS_FAILED: set(),
    COMMAND_STATUS_EXPIRED: set(),
    COMMAND_STATUS_CANCELED: set(),
}

SENSITIVE_COMMAND_TYPES = frozenset(
    {
        "revoke_device_link",
        "disable_koma_feature",
        "request_app_update",
        "restart_component",
        "deactivate_legacy_agent",
        "request_managed_install_action",
    }
)

DEFAULT_MIN_PROTOCOL_VERSION: dict[str, int] = {
    "request_diagnostics": 1,
    "sync_config": 1,
    "deactivate_legacy_agent": 1,
    "revoke_device_link": 1,
    "disable_koma_feature": 1,
    "collect_sanitized_logs": 2,
    "request_app_update": 2,
    "restart_component": 2,
    "update_print_config": 2,
    "recover_communication": 2,
    "request_managed_install_action": 2,
}

OFFICIAL_RELEASE_HOSTS = frozenset(
    {
        "komafood.com.br",
        "releases.komafood.com.br",
        "downloads.komafood.com.br",
        "app.komafood.com.br",
        "sistema-gourmet-bistro.pages.dev",
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    }
)

OFFICIAL_GITHUB_PATH_PREFIXES = (
    "/georlan/koma-print-distribution/",
    "/georlan/sistema-gourmet-bistro/",
)

_DANGEROUS_PATTERN = re.compile(
    r"(\$\(|`|\|\||&&|;\s*(?:rm|sh|bash|cmd|powershell|curl|wget|python)|"
    r"\beval\s*\(|\bexec\s*\(|subprocess\.|os\.system\(|/bin/sh|/bin/bash|"
    r"powershell(?:\.exe)?|cmd\.exe)",
    re.IGNORECASE,
)
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_SAFE_IDENT_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$")
_SAFE_VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$")

MIN_COMMAND_PRIORITY = 50
DEFAULT_COMMAND_PRIORITY = 50
DEFAULT_COMMAND_TTL_SECONDS = 3600
MAX_COMMAND_TTL_SECONDS = 7 * 24 * 3600
MIN_COMMAND_TTL_SECONDS = 60


class RemoteCommandError(Exception):
    """Erro estruturado do motor de comandos remotos."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 400,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


def _utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)


def _as_utc(value: datetime.datetime | None) -> datetime.datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _assert_safe_text(value: Any, *, field_name: str = "value") -> Any:
    if isinstance(value, str):
        if _DANGEROUS_PATTERN.search(value):
            raise ValueError(
                f"Parâmetro '{field_name}' contém padrão proibido de shell/script arbitrário."
            )
    elif isinstance(value, list):
        for item in value:
            _assert_safe_text(item, field_name=field_name)
    elif isinstance(value, dict):
        for k, v in value.items():
            key_lower = str(k).lower().strip()
            if key_lower in {"shell", "script", "bash", "cmd", "command", "eval", "exec", "powershell"}:
                raise ValueError(f"Chave proibida '{k}' em parâmetros remotos.")
            _assert_safe_text(v, field_name=f"{field_name}.{k}")
    return value


def validate_release_download_url(raw_url: str) -> str:
    """Valida URL oficial HTTPS de distribuição de artefatos KÔMA."""
    url = str(raw_url or "").strip()
    if not url:
        raise ValueError("download_url é obrigatória.")
    if _DANGEROUS_PATTERN.search(url):
        raise ValueError("download_url contém caracteres inválidos.")
    try:
        parsed = urlsplit(url)
    except Exception as exc:
        raise ValueError("download_url inválida.") from exc
    if parsed.scheme.lower() != "https":
        raise ValueError("download_url deve usar HTTPS.")
    if parsed.username or parsed.password:
        raise ValueError("download_url não pode conter credenciais.")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("download_url sem hostname válido.")
    if host not in OFFICIAL_RELEASE_HOSTS:
        raise ValueError(
            f"Origem '{host}' não está na allowlist oficial de releases KÔMA."
        )
    if parsed.port not in (None, 443):
        raise ValueError("download_url deve usar a porta HTTPS padrão.")
    if host == "github.com":
        path_lower = (parsed.path or "").lower()
        if not any(path_lower.startswith(prefix) for prefix in OFFICIAL_GITHUB_PATH_PREFIXES):
            raise ValueError("Repositório GitHub fora da allowlist oficial do KÔMA.")
    return url


class _StrictCommandParams(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class RequestDiagnosticsParams(_StrictCommandParams):
    include_spooler: bool = True
    include_network: bool = True
    include_printers: bool = True
    reason: str = Field(default="Diagnóstico remoto solicitado", min_length=3, max_length=240)

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


class CollectSanitizedLogsParams(_StrictCommandParams):
    lines: int = Field(default=100, ge=10, le=500)
    include_categories: list[Literal["agent", "printer", "network", "commands"]] = Field(
        default_factory=lambda: ["agent", "printer", "commands"],
        max_length=4,
    )


class SyncConfigParams(_StrictCommandParams):
    desired_config_rev: int | None = Field(default=None, ge=0)
    polling_profile: Literal["economic", "balanced", "fast"] | None = None
    paper_width: Literal[58, 80] | None = None
    printer_endpoint_map: dict[str, str] | None = None
    feature_flags: dict[str, bool] | None = None

    @field_validator("printer_endpoint_map")
    @classmethod
    def _validate_endpoint_map(cls, v: dict[str, str] | None) -> dict[str, str] | None:
        if v is None:
            return None
        cleaned: dict[str, str] = {}
        for k, target in v.items():
            if not _SAFE_IDENT_RE.fullmatch(str(k).strip()):
                raise ValueError(f"Chave de endpoint inválida: {k}")
            val = str(target).strip()
            if not val or len(val) > 120:
                raise ValueError(f"Destino de impressora inválido para '{k}'.")
            _assert_safe_text(val, field_name=f"printer_endpoint_map.{k}")
            cleaned[str(k).strip()] = val
        return cleaned


def is_remote_autonomous_update_enabled() -> bool:
    """Gate de segurança: atualização autônoma remota só libera quando explicitamente habilitada."""
    return os.getenv("KOMA_REMOTE_AUTONOMOUS_UPDATE_ENABLED", "false").strip().lower() in {
        "1",
        "true",
        "yes",
    }


class RequestAppUpdateParams(_StrictCommandParams):
    release_id: str | None = Field(default=None, min_length=2, max_length=64)
    app_name: str = Field(min_length=2, max_length=64)
    version: str = Field(min_length=1, max_length=64)
    download_url: str = Field(min_length=12, max_length=512)
    sha256: str = Field(min_length=64, max_length=64)
    channel: Literal["stable", "beta", "canary"] = "stable"
    rollback_version: str | None = Field(default=None, max_length=64)

    @field_validator("app_name")
    @classmethod
    def _validate_app_name(cls, v: str) -> str:
        if not _SAFE_IDENT_RE.fullmatch(v):
            raise ValueError("app_name inválido.")
        return v

    @field_validator("version", "rollback_version")
    @classmethod
    def _validate_version(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not _SAFE_VERSION_RE.fullmatch(v):
            raise ValueError("Versão inválida.")
        return v

    @field_validator("download_url")
    @classmethod
    def _validate_url(cls, v: str) -> str:
        return validate_release_download_url(v)

    @field_validator("sha256")
    @classmethod
    def _validate_sha256(cls, v: str) -> str:
        norm = v.strip().lower()
        if not _SHA256_RE.fullmatch(norm):
            raise ValueError("sha256 deve conter 64 caracteres hexadecimais.")
        return norm


class RestartComponentParams(_StrictCommandParams):
    component: Literal[
        "print_agent",
        "spooler_bridge",
        "bluetooth_worker",
        "sync_worker",
        "kiosk_view",
    ] = "print_agent"
    graceful: bool = True
    reason: str = Field(default="Reinício controlado solicitado", min_length=3, max_length=240)

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


class UpdatePrintConfigParams(_StrictCommandParams):
    printer_name: str | None = Field(default=None, max_length=120)
    paper_width: Literal[58, 80] | None = None
    polling_profile: Literal["economic", "balanced", "fast"] | None = None
    printer_endpoint_map: dict[str, str] | None = None
    copies: int | None = Field(default=None, ge=1, le=5)

    @field_validator("printer_name")
    @classmethod
    def _safe_printer_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _assert_safe_text(v, field_name="printer_name")

    @field_validator("printer_endpoint_map")
    @classmethod
    def _validate_map(cls, v: dict[str, str] | None) -> dict[str, str] | None:
        return SyncConfigParams._validate_endpoint_map(v)


class DeactivateLegacyAgentParams(_StrictCommandParams):
    agent_id: str | None = Field(default=None, max_length=128)
    reason: str = Field(min_length=3, max_length=240)

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


class RevokeDeviceLinkParams(_StrictCommandParams):
    reason: str = Field(min_length=3, max_length=300)
    revoke_print_token: bool = True

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


class RecoverCommunicationParams(_StrictCommandParams):
    target: Literal["all", "printer_spooler", "bluetooth", "backend_poll", "websocket"] = "all"
    reset_backoff: bool = True


class DisableKomaFeatureParams(_StrictCommandParams):
    feature_key: Literal[
        "online_orders",
        "kiosk",
        "printing",
        "waiter_app",
        "smartpos_terminal",
        "telemetry",
    ]
    reason: str = Field(min_length=3, max_length=240)

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


class RequestManagedInstallActionParams(_StrictCommandParams):
    action: Literal["install", "update", "uninstall", "repair"]
    app_name: str = Field(min_length=2, max_length=64)
    version: str | None = Field(default=None, max_length=64)
    reason: str = Field(default="Ação gerenciada solicitada", min_length=3, max_length=240)

    @field_validator("app_name")
    @classmethod
    def _validate_app_name(cls, v: str) -> str:
        if not _SAFE_IDENT_RE.fullmatch(v):
            raise ValueError("app_name inválido.")
        return v

    @field_validator("version")
    @classmethod
    def _validate_version(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not _SAFE_VERSION_RE.fullmatch(v):
            raise ValueError("version inválida.")
        return v

    @field_validator("reason")
    @classmethod
    def _safe_reason(cls, v: str) -> str:
        return _assert_safe_text(v, field_name="reason")


COMMAND_PARAM_MODELS: dict[str, type[_StrictCommandParams]] = {
    "request_diagnostics": RequestDiagnosticsParams,
    "collect_sanitized_logs": CollectSanitizedLogsParams,
    "sync_config": SyncConfigParams,
    "request_app_update": RequestAppUpdateParams,
    "restart_component": RestartComponentParams,
    "update_print_config": UpdatePrintConfigParams,
    "deactivate_legacy_agent": DeactivateLegacyAgentParams,
    "revoke_device_link": RevokeDeviceLinkParams,
    "recover_communication": RecoverCommunicationParams,
    "disable_koma_feature": DisableKomaFeatureParams,
    "request_managed_install_action": RequestManagedInstallActionParams,
}

ALLOWED_COMMAND_TYPES = tuple(COMMAND_PARAM_MODELS.keys())


def validate_command_params(command_type: str, params: dict[str, Any] | None) -> dict[str, Any]:
    """Valida comando contra o catálogo tipado fechado sem permitir shell ou campos livres."""
    model_cls = COMMAND_PARAM_MODELS.get(command_type)
    if model_cls is None:
        raise RemoteCommandError(
            "unsupported_command_type",
            f"Tipo de comando '{command_type}' não pertence ao catálogo fechado KÔMA.",
            status_code=422,
        )
    raw = params if isinstance(params, dict) else {}
    try:
        _assert_safe_text(raw, field_name="params")
        validated = model_cls(**raw)
    except (ValidationError, ValueError) as exc:
        raise RemoteCommandError(
            "invalid_command_params",
            f"Parâmetros inválidos para '{command_type}': {exc}",
            status_code=422,
        ) from exc
    return validated.model_dump(mode="json", exclude_none=True)


def derive_command_hmac_key(signing_secret: str | None = None) -> bytes:
    secret = (signing_secret or settings.SECRET_KEY).strip()
    return hashlib.sha256(f"koma-remote-cmd-v2:{secret}".encode("utf-8")).digest()


def build_command_signature_message(
    *,
    command_id: str,
    restaurante_id: int,
    device_id: str,
    command_type: str,
    nonce: str,
    min_protocol_version: int,
    expires_at: datetime.datetime | str,
    params: dict[str, Any] | None,
) -> str:
    if isinstance(expires_at, datetime.datetime):
        expires_iso = _as_utc(expires_at).replace(microsecond=0).isoformat()
    else:
        expires_iso = str(expires_at)
    canonical_params = json.dumps(
        params or {},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return (
        f"{command_id}|{int(restaurante_id)}|{device_id}|{command_type}|"
        f"{nonce}|{int(min_protocol_version)}|{expires_iso}|{canonical_params}"
    )


def sign_remote_command(
    *,
    command_id: str,
    restaurante_id: int,
    device_id: str,
    command_type: str,
    nonce: str,
    min_protocol_version: int,
    expires_at: datetime.datetime | str,
    params: dict[str, Any] | None,
    signing_secret: str | None = None,
) -> str:
    msg = build_command_signature_message(
        command_id=command_id,
        restaurante_id=restaurante_id,
        device_id=device_id,
        command_type=command_type,
        nonce=nonce,
        min_protocol_version=min_protocol_version,
        expires_at=expires_at,
        params=params,
    )
    key = derive_command_hmac_key(signing_secret)
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).hexdigest()


def verify_remote_command_signature(
    *,
    signature_hmac: str,
    command_id: str,
    restaurante_id: int,
    device_id: str,
    command_type: str,
    nonce: str,
    min_protocol_version: int,
    expires_at: datetime.datetime | str,
    params: dict[str, Any] | None,
    signing_secret: str | None = None,
) -> bool:
    if not signature_hmac:
        return False
    expected = sign_remote_command(
        command_id=command_id,
        restaurante_id=restaurante_id,
        device_id=device_id,
        command_type=command_type,
        nonce=nonce,
        min_protocol_version=min_protocol_version,
        expires_at=expires_at,
        params=params,
        signing_secret=signing_secret,
    )
    return hmac.compare_digest(expected, str(signature_hmac).strip().lower())


def _resolve_device_signing_secret(db: Session, device: ManagedDevice) -> str | None:
    if not device.print_agent_token_id:
        return None
    token_row = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == device.restaurante_id,
            PrintAgentToken.id == device.print_agent_token_id,
        )
        .one_or_none()
    )
    if token_row is not None and token_row.token_hash:
        return str(token_row.token_hash)
    return None


def _invalidate_print_agent_token_caches(token_hash: str | None) -> None:
    if not token_hash:
        return
    try:
        from ..routes.print_agents import (
            _forget_agent_token_tenant,
            _remember_invalid_agent_token,
        )

        _forget_agent_token_tenant(token_hash)
        _remember_invalid_agent_token(token_hash)
    except Exception:
        # Mantém revogação no banco mesmo se caches em memória ainda não estiverem ativos.
        pass


PLATFORM_CAPABILITIES_MATRIX: dict[str, dict[str, Any]] = {
    "print_agent_pc": {
        "label": "Print Agent Desktop (Windows / Linux)",
        "silent_commands": [
            "request_diagnostics",
            "collect_sanitized_logs",
            "sync_config",
            "update_print_config",
            "recover_communication",
            "restart_component",
            "request_app_update",
            "deactivate_legacy_agent",
        ],
        "local_confirmation_commands": ["request_managed_install_action"],
        "unsupported_commands": [],
        "server_side_enforcement": ["revoke_device_link", "disable_koma_feature"],
        "notes": (
            "Atualizações usam URL oficial HTTPS allowlisted + verificação SHA-256. "
            "Revogação invalida o token no servidor imediatamente; desinstalação física exige ação local."
        ),
    },
    "print_agent_android": {
        "label": "Print Android (Celular / Tablet)",
        "silent_commands": [
            "request_diagnostics",
            "sync_config",
            "update_print_config",
            "recover_communication",
        ],
        "local_confirmation_commands": [
            "request_app_update",
            "request_managed_install_action",
        ],
        "unsupported_commands": ["restart_component"],
        "server_side_enforcement": ["revoke_device_link", "disable_koma_feature"],
        "notes": (
            "Android comum não permite instalação ou desinstalação silenciosa de APK fora de Play Store/MDM Device Owner; "
            "updates retornam requires_local_confirmation."
        ),
    },
    "smartpos_terminal": {
        "label": "SmartPOS (PagBank / adquirente)",
        "silent_commands": [
            "request_diagnostics",
            "sync_config",
        ],
        "local_confirmation_commands": [],
        "unsupported_commands": [
            "request_app_update",
            "restart_component",
            "request_managed_install_action",
            "collect_sanitized_logs",
        ],
        "server_side_enforcement": ["revoke_device_link", "disable_koma_feature"],
        "notes": (
            "Maquininhas SmartPOS operam sob loja e políticas da adquirente sem Device Owner KÔMA; "
            "fluxos financeiros PlugPag nunca são alterados remotamente."
        ),
    },
    "waiter_mobile": {
        "label": "App Garçom (Mobile / Web)",
        "silent_commands": [
            "request_diagnostics",
            "sync_config",
            "recover_communication",
        ],
        "local_confirmation_commands": ["request_app_update"],
        "unsupported_commands": ["restart_component", "request_managed_install_action"],
        "server_side_enforcement": ["revoke_device_link", "disable_koma_feature"],
        "notes": "Configuração aplicada no sync; sessão revogada imediatamente no backend.",
    },
    "web_kiosk": {
        "label": "Aplicação Web (Caixa / KDS / Totem)",
        "silent_commands": [
            "request_diagnostics",
            "sync_config",
            "recover_communication",
        ],
        "local_confirmation_commands": ["request_app_update"],
        "unsupported_commands": ["request_managed_install_action"],
        "server_side_enforcement": ["revoke_device_link", "disable_koma_feature"],
        "notes": (
            "Atualização web ocorre via Service Worker no próximo reload; "
            "não existe desinstalação remota de aba do navegador."
        ),
    },
}


@event.listens_for(Session, "after_commit")
def _commit_revoked_agent_token_cache(session: Session) -> None:
    if session.in_nested_transaction():
        return
    for token_hash in session.info.pop("central_revoked_agent_token_hashes", set()):
        _invalidate_print_agent_token_caches(token_hash)


@event.listens_for(Session, "after_rollback")
def _rollback_revoked_agent_token_cache(session: Session) -> None:
    session.info.pop("central_revoked_agent_token_hashes", None)


def _schedule_token_cache_invalidation(db: Session, token_hash: str | None) -> None:
    if token_hash:
        db.info.setdefault("central_revoked_agent_token_hashes", set()).add(token_hash)


def _lock_command_device(db: Session, restaurante_id: int, device_id: str) -> None:
    # Write-side order is token (when present), device, then command.
    db.query(ManagedDevice.id).filter(
        ManagedDevice.restaurante_id == restaurante_id, ManagedDevice.id == device_id,
    ).with_for_update().first()


def check_device_command_compatibility(
    device: ManagedDevice,
    command_type: str,
    *,
    min_protocol_version: int | None = None,
) -> int:
    """Valida versão de protocolo e capacidades antes de enfileirar comando."""
    if command_type in {"revoke_device_link", "deactivate_legacy_agent"}:
        raise RemoteCommandError("server_side_action_required", "Use a ação Revogar vínculo da Central; revogação é aplicada no servidor, sem executar no equipamento.", status_code=422)
    required_version = (
        int(min_protocol_version)
        if min_protocol_version is not None
        else DEFAULT_MIN_PROTOCOL_VERSION.get(command_type, 1)
    )
    device_version = int(device.protocol_version or 1)
    if device_version < required_version:
        raise RemoteCommandError(
            "incompatible_agent_version",
            (
                f"Agente versão protocolo v{device_version} incompatível com comando "
                f"'{command_type}' (requer v{required_version})."
            ),
            status_code=409,
            details={
                "device_protocol_version": device_version,
                "min_protocol_version": required_version,
                "command_type": command_type,
            },
        )

    matrix = PLATFORM_CAPABILITIES_MATRIX.get(str(device.device_type or ""), {})
    unsupported_platform = set(matrix.get("unsupported_commands") or [])
    if command_type in unsupported_platform:
        raise RemoteCommandError(
            "unsupported_platform_action",
            (
                f"Comando '{command_type}' não é suportado na plataforma "
                f"'{device.device_type}'."
            ),
            status_code=422,
            details={"device_type": device.device_type, "command_type": command_type},
        )

    declared_caps = [str(c) for c in (device.capabilities_json or []) if c]
    if (
        (declared_caps or command_type == "request_app_update")
        and command_type not in declared_caps
        and command_type not in {"revoke_device_link", "deactivate_legacy_agent", "disable_koma_feature"}
    ):
        raise RemoteCommandError(
            "unsupported_device_capability",
            (
                f"Dispositivo '{device.friendly_name}' não declarou capacidade "
                f"para '{command_type}'."
            ),
            status_code=422,
            details={"declared_capabilities": declared_caps, "command_type": command_type},
        )
    return required_version


def serialize_command(cmd: RemoteDeviceCommand) -> dict[str, Any]:
    expires_at = _as_utc(cmd.expires_at)
    return {
        "id": str(cmd.id),
        "command_id": str(cmd.id),
        "restaurante_id": int(cmd.restaurante_id),
        "device_id": str(cmd.device_id),
        "command_type": str(cmd.command_type),
        "params": dict(cmd.params_json or {}),
        "status": str(cmd.status),
        "actor_username": str(cmd.actor_username),
        "actor_role": str(cmd.actor_role),
        "correlation_id": str(cmd.correlation_id),
        "idempotency_key": str(cmd.idempotency_key),
        "nonce": str(cmd.nonce),
        "signature_hmac": str(cmd.signature_hmac),
        "min_protocol_version": int(cmd.min_protocol_version or 1),
        "priority": int(cmd.priority or DEFAULT_COMMAND_PRIORITY),
        "attempts": int(cmd.attempts or 0),
        "max_attempts": int(cmd.max_attempts or 3),
        "expires_at": expires_at.isoformat() if expires_at else None,
        "acked_at": _as_utc(cmd.acked_at).isoformat() if cmd.acked_at else None,
        "started_at": _as_utc(cmd.started_at).isoformat() if cmd.started_at else None,
        "completed_at": _as_utc(cmd.completed_at).isoformat() if cmd.completed_at else None,
        "result_code": cmd.result_code,
        "result_message": cmd.result_message,
        "evidence": cmd.evidence_json,
        "created_at": _as_utc(cmd.created_at).isoformat() if cmd.created_at else None,
        "updated_at": _as_utc(cmd.updated_at).isoformat() if cmd.updated_at else None,
    }


def issue_command(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    command_type: str,
    params: dict[str, Any] | None = None,
    actor_username: str,
    actor_role: str = "founder",
    idempotency_key: str | None = None,
    correlation_id: str | None = None,
    ttl_seconds: int = DEFAULT_COMMAND_TTL_SECONDS,
    priority: int = DEFAULT_COMMAND_PRIORITY,
    min_protocol_version: int | None = None,
    audit_reason: str | None = None,
) -> tuple[RemoteDeviceCommand, bool]:
    """Emite comando remoto tipado, assinado e idempotente para um dispositivo alvo."""
    device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.id == device_id,
        )
        .one_or_none()
    )
    if device is None:
        raise RemoteCommandError(
            "device_not_found",
            f"Dispositivo '{device_id}' não encontrado no restaurante #{restaurante_id}.",
            status_code=404,
        )

    clean_idem = (idempotency_key or "").strip() or f"cmd-{uuid.uuid4().hex}"
    existing = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device.id,
            RemoteDeviceCommand.idempotency_key == clean_idem,
        )
        .one_or_none()
    )
    if existing is not None:
        candidate = validate_command_params(command_type, params)
        if (existing.command_type != command_type or existing.params_json != candidate
                or existing.actor_username != actor_username):
            raise RemoteCommandError("idempotency_conflict", "Chave de idempotência já utilizada para outra solicitação.", status_code=409)
        return existing, True

    if device.link_state not in {"paired", "active"} and command_type != "revoke_device_link":
        raise RemoteCommandError(
            "device_link_inactive",
            f"Dispositivo em estado '{device.link_state}' não pode receber '{command_type}'.",
            status_code=409,
        )

    clean_params = validate_command_params(command_type, params)
    required_version = check_device_command_compatibility(
        device,
        command_type,
        min_protocol_version=min_protocol_version,
    )

    if command_type == "request_app_update":
        if not is_remote_autonomous_update_enabled():
            raise RemoteCommandError(
                "autonomous_update_disabled",
                "Atualização autônoma remota desabilitada neste ambiente até homologação física.",
                status_code=409,
                details={"feature_flag": "KOMA_REMOTE_AUTONOMOUS_UPDATE_ENABLED"},
            )
        release = validate_release_for_device_update(db, device=device, params=clean_params)
        clean_params["release_id"] = str(release.id)
        required_version = max(required_version, int(release.min_protocol_version or 1))

    now = _utc_now()
    bounded_ttl = max(MIN_COMMAND_TTL_SECONDS, min(int(ttl_seconds), MAX_COMMAND_TTL_SECONDS))
    expires_at = (now + datetime.timedelta(seconds=bounded_ttl)).replace(microsecond=0)
    bounded_priority = max(MIN_COMMAND_PRIORITY, int(priority))
    command_id = str(uuid.uuid4())
    nonce = secrets.token_hex(16)
    corr_id = (correlation_id or "").strip() or f"corr-{uuid.uuid4().hex[:16]}"
    signing_secret = _resolve_device_signing_secret(db, device)
    signature = sign_remote_command(
        command_id=command_id,
        restaurante_id=restaurante_id,
        device_id=device.id,
        command_type=command_type,
        nonce=nonce,
        min_protocol_version=required_version,
        expires_at=expires_at,
        params=clean_params,
        signing_secret=signing_secret,
    )

    # Transição canônica requested -> pending no enfileiramento síncrono.
    cmd = RemoteDeviceCommand(
        id=command_id,
        restaurante_id=restaurante_id,
        device_id=device.id,
        command_type=command_type,
        params_json=clean_params,
        status=COMMAND_STATUS_PENDING,
        actor_username=actor_username[:128],
        actor_role=actor_role[:32],
        correlation_id=corr_id[:64],
        idempotency_key=clean_idem[:128],
        nonce=nonce,
        signature_hmac=signature,
        min_protocol_version=required_version,
        priority=bounded_priority,
        attempts=0,
        max_attempts=3,
        expires_at=expires_at,
        created_at=now,
        updated_at=now,
    )
    db.add(cmd)
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurante_id,
            actor=actor_username,
            action="SUPERADMIN_REMOTE_COMMAND_ISSUED",
            reason=sanitize_text(audit_reason or f"Comando remoto '{command_type}' emitido"),
            after_data={
                "command_id": command_id,
                "device_id": device.id,
                "device_uid": device.device_uid,
                "command_type": command_type,
                "correlation_id": corr_id,
                "min_protocol_version": required_version,
                "expires_at": expires_at.isoformat(),
            },
        )
    )
    db.flush()
    return cmd, False


def _transition_command(cmd: RemoteDeviceCommand, target_status: str) -> None:
    current = str(cmd.status)
    if current == target_status:
        return
    allowed = ALLOWED_COMMAND_TRANSITIONS.get(current, set())
    if target_status not in allowed:
        raise RemoteCommandError(
            "invalid_command_transition",
            f"Transição de comando inválida: '{current}' -> '{target_status}'.",
            status_code=409,
        )
    cmd.status = target_status


def reconcile_device_poll(
    db: Session,
    *,
    restaurante_id: int,
    device: ManagedDevice,
    token_hash: str | None = None,
    mark_delivered: bool = True,
    limit: int = 10,
) -> dict[str, Any]:
    """Reconcilia fila ao reconectar: expira vencidos, ignora cancelados e entrega válidos."""
    _lock_command_device(db, restaurante_id, device.id)
    now = _utc_now()
    candidates = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device.id,
            RemoteDeviceCommand.status.in_(ACTIVE_COMMAND_STATUSES),
        )
        .order_by(RemoteDeviceCommand.priority.asc(), RemoteDeviceCommand.created_at.asc())
        .with_for_update()
        .all()
    )

    expired_ids: list[str] = []
    valid_commands: list[dict[str, Any]] = []
    device_proto = int(device.protocol_version or 1)
    signing_secret = token_hash or _resolve_device_signing_secret(db, device)

    for cmd in candidates:
        expires_at = _as_utc(cmd.expires_at)
        if expires_at is not None and expires_at <= now:
            _transition_command(cmd, COMMAND_STATUS_EXPIRED)
            cmd.result_code = cmd.result_code or "expired_before_delivery"
            cmd.completed_at = cmd.completed_at or now
            cmd.updated_at = now
            expired_ids.append(str(cmd.id))
            continue

        if int(cmd.min_protocol_version or 1) > device_proto:
            # Não entrega comando incompatível para agente legado nem quebra o poll.
            continue

        # Verifica assinatura íntegra antes de entregar (aceita token_hash ou SECRET_KEY).
        sig_ok = verify_remote_command_signature(
            signature_hmac=cmd.signature_hmac,
            command_id=cmd.id,
            restaurante_id=cmd.restaurante_id,
            device_id=cmd.device_id,
            command_type=cmd.command_type,
            nonce=cmd.nonce,
            min_protocol_version=cmd.min_protocol_version,
            expires_at=expires_at or now,
            params=cmd.params_json,
            signing_secret=signing_secret,
        ) or (
            signing_secret is not None
            and verify_remote_command_signature(
                signature_hmac=cmd.signature_hmac,
                command_id=cmd.id,
                restaurante_id=cmd.restaurante_id,
                device_id=cmd.device_id,
                command_type=cmd.command_type,
                nonce=cmd.nonce,
                min_protocol_version=cmd.min_protocol_version,
                expires_at=expires_at or now,
                params=cmd.params_json,
                signing_secret=None,
            )
        )
        if not sig_ok:
            continue

        if cmd.command_type in SENSITIVE_COMMAND_TYPES and cmd.status in {
            COMMAND_STATUS_DELIVERED,
            COMMAND_STATUS_RUNNING,
        }:
            # Nunca reentrega comando sensível já entregue/em execução para evitar reexecução duplicada em perda de ACK.
            continue

        if len(valid_commands) >= limit:
            continue

        if cmd.status in {COMMAND_STATUS_REQUESTED, COMMAND_STATUS_PENDING} and mark_delivered:
            if int(cmd.attempts or 0) >= int(cmd.max_attempts or 3):
                _transition_command(cmd, COMMAND_STATUS_FAILED)
                cmd.result_code = "max_attempts_exceeded"
                cmd.completed_at = now
                cmd.updated_at = now
                continue
            _transition_command(cmd, COMMAND_STATUS_DELIVERED)
            cmd.attempts = int(cmd.attempts or 0) + 1
            cmd.updated_at = now

        payload = serialize_command(cmd)
        valid_commands.append(
            {
                "id": payload["id"],
                "command_id": payload["command_id"],
                "restaurante_id": payload["restaurante_id"],
                "device_id": payload["device_id"],
                "command_type": payload["command_type"],
                "params": payload["params"],
                "nonce": payload["nonce"],
                "signature_hmac": payload["signature_hmac"],
                "min_protocol_version": payload["min_protocol_version"],
                "priority": payload["priority"],
                "expires_at": payload["expires_at"],
                "correlation_id": payload["correlation_id"],
                "status": payload["status"],
            }
        )

    desired_rev = int(device.desired_config_rev or 0)
    applied_rev = int(device.applied_config_rev or 0)
    config_sync_needed = desired_rev > applied_rev

    return {
        "device_id": str(device.id),
        "remote_commands": valid_commands,
        "expired_command_ids": expired_ids,
        "config_sync_needed": config_sync_needed,
        "desired_config_rev": desired_rev,
        "applied_config_rev": applied_rev,
        "desired_config": dict(device.desired_config_json or {}) if config_sync_needed else None,
    }


def ack_command(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    command_id: str,
    nonce: str | None = None,
) -> RemoteDeviceCommand:
    """Confirma recebimento e início de execução pelo agente de forma idempotente."""
    _lock_command_device(db, restaurante_id, device_id)
    cmd = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device_id,
            RemoteDeviceCommand.id == command_id,
        )
        .with_for_update()
        .one_or_none()
    )
    if cmd is None:
        raise RemoteCommandError("command_not_found", "Comando não localizado.", status_code=404)

    if nonce and not hmac.compare_digest(str(cmd.nonce), str(nonce)):
        raise RemoteCommandError("nonce_mismatch", "Nonce divergente para confirmação.", status_code=403)

    now = _utc_now()
    expires_at = _as_utc(cmd.expires_at)
    if cmd.status in ACTIVE_COMMAND_STATUSES and expires_at is not None and expires_at <= now:
        _transition_command(cmd, COMMAND_STATUS_EXPIRED)
        cmd.result_code = cmd.result_code or "expired_before_ack"
        cmd.completed_at = now
        cmd.updated_at = now
        raise RemoteCommandError("command_expired", "Comando expirou antes da confirmação.", status_code=409)

    if cmd.status in TERMINAL_COMMAND_STATUSES:
        if cmd.status == COMMAND_STATUS_CANCELED:
            raise RemoteCommandError("command_canceled", "Comando cancelado no servidor.", status_code=409)
        return cmd

    if cmd.status == COMMAND_STATUS_REQUESTED:
        _transition_command(cmd, COMMAND_STATUS_PENDING)
    if cmd.status == COMMAND_STATUS_PENDING:
        _transition_command(cmd, COMMAND_STATUS_DELIVERED)
    if cmd.status == COMMAND_STATUS_DELIVERED:
        _transition_command(cmd, COMMAND_STATUS_RUNNING)

    cmd.acked_at = cmd.acked_at or now
    cmd.started_at = cmd.started_at or now
    cmd.updated_at = now
    db.flush()
    return cmd


def _release_compatible_platforms(device: ManagedDevice) -> set[str]:
    dev_type = str(device.device_type or "")
    os_fam = str(device.os_family or "unknown")
    if dev_type == "smartpos_terminal":
        return {"smartpos", "android"}
    if dev_type == "print_agent_android":
        return {"android"}
    if dev_type == "web_kiosk":
        return {"web"}
    if os_fam in {"windows", "linux", "android", "web"}:
        return {os_fam}
    return {os_fam}


def validate_release_for_device_update(
    db: Session,
    *,
    device: ManagedDevice,
    params: dict[str, Any],
) -> DeviceAppRelease:
    """Garante que request_app_update venha exclusivamente do catálogo oficial de releases aprovadas."""
    release_id = str(params.get("release_id") or "").strip()
    app_name = str(params.get("app_name") or "").strip()
    version = str(params.get("version") or "").strip()
    channel = str(params.get("channel") or "stable").strip()
    expected_sha = str(params.get("sha256") or "").strip().lower()
    expected_url = str(params.get("download_url") or "").strip()

    compatible_platforms = _release_compatible_platforms(device)
    if release_id:
        release = db.query(DeviceAppRelease).filter(DeviceAppRelease.id == release_id).one_or_none()
    else:
        release = (
            db.query(DeviceAppRelease)
            .filter(
                DeviceAppRelease.app_name == app_name,
                DeviceAppRelease.version == version,
                DeviceAppRelease.platform.in_(compatible_platforms),
            )
            .order_by(DeviceAppRelease.created_at.desc())
            .first()
        )

    if release is None:
        raise RemoteCommandError(
            "release_not_found",
            "A versão solicitada não existe no catálogo oficial de releases aprovadas para esta plataforma.",
            status_code=404,
        )
    if not bool(release.active):
        raise RemoteCommandError(
            "release_inactive",
            "Esta release foi desativada no catálogo oficial.",
            status_code=409,
        )
    if str(release.platform) not in compatible_platforms:
        raise RemoteCommandError(
            "release_platform_incompatible",
            f"Release '{release.platform}' incompatível com dispositivo '{device.device_type}' ({device.os_family}).",
            status_code=409,
        )
    if int(device.protocol_version or 1) < int(release.min_protocol_version or 1):
        raise RemoteCommandError(
            "incompatible_agent_version",
            f"Release exige protocolo >= {release.min_protocol_version}; dispositivo está em {device.protocol_version}.",
            status_code=409,
        )
    if (
        str(release.app_name) != app_name
        or str(release.version) != version
        or str(release.channel) != channel
        or not hmac.compare_digest(str(release.sha256).lower(), expected_sha)
        or str(release.download_url) != expected_url
    ):
        raise RemoteCommandError(
            "release_manifest_mismatch",
            "Parâmetros de atualização divergem da release oficial aprovada (origem/hash/versão/canal).",
            status_code=409,
        )
    return release


def reconcile_update_confirmation_on_heartbeat(
    db: Session,
    *,
    restaurante_id: int,
    device: ManagedDevice,
    reported_version: str | None,
    now: datetime.datetime | None = None,
    rollback_detected_hint: bool = False,
) -> list[str]:
    """Confirma conclusão de atualização somente após heartbeat subir na nova versão."""
    if not reported_version and not rollback_detected_hint:
        return []
    _lock_command_device(db, restaurante_id, device.id)
    ref = now or _utc_now()
    pending_confirmations = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device.id,
            RemoteDeviceCommand.command_type == "request_app_update",
            RemoteDeviceCommand.status == COMMAND_STATUS_RUNNING,
        )
        .all()
    )
    updated_ids: list[str] = []
    for cmd in pending_confirmations:
        ev = dict(cmd.evidence_json) if isinstance(cmd.evidence_json, dict) else {}
        if ev.get("phase") != "awaiting_version_confirmation":
            continue
        target_version = str(ev.get("target_version") or (cmd.params_json or {}).get("version") or "").strip()
        if rollback_detected_hint:
            _transition_command(cmd, COMMAND_STATUS_FAILED)
            cmd.result_code = "update_rollback_detected"
            cmd.result_message = "Agente reportou rollback após tentativa de atualização."
            cmd.completed_at = ref
            cmd.updated_at = ref
            ev["phase"] = "rolled_back"
            ev["confirmed_running_version"] = reported_version
            cmd.evidence_json = sanitize_payload(ev)
            updated_ids.append(str(cmd.id))
        elif target_version and reported_version and reported_version.strip() == target_version:
            _transition_command(cmd, COMMAND_STATUS_SUCCEEDED)
            cmd.result_code = "update_confirmed_running_version"
            cmd.result_message = f"Nova versão '{target_version}' confirmada em execução via heartbeat."
            cmd.completed_at = ref
            cmd.updated_at = ref
            ev["phase"] = "confirmed_running_version"
            ev["confirmed_running_version"] = reported_version.strip()
            cmd.evidence_json = sanitize_payload(ev)
            updated_ids.append(str(cmd.id))
    return updated_ids


def complete_command(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    command_id: str,
    succeeded: bool,
    result_code: str | None = None,
    result_message: str | None = None,
    evidence: dict[str, Any] | None = None,
    applied_config_rev: int | None = None,
    applied_config: dict[str, Any] | None = None,
) -> RemoteDeviceCommand:
    """Finaliza comando remoto com sanitização de evidência e atualização de estado do dispositivo."""
    _lock_command_device(db, restaurante_id, device_id)
    cmd = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device_id,
            RemoteDeviceCommand.id == command_id,
        )
        .with_for_update()
        .one_or_none()
    )
    if cmd is None:
        raise RemoteCommandError("command_not_found", "Comando não localizado.", status_code=404)

    if succeeded and cmd.command_type in {"revoke_device_link", "deactivate_legacy_agent"}:
        succeeded = False
        result_code = "server_enforcement_unverified"
        result_message = "O cliente não comprova revogação no servidor; utilize a ação administrativa dedicada."
    if succeeded and cmd.command_type == "request_app_update" and result_code != "update_applied_awaiting_version_confirmation":
        succeeded = False
        result_code = "update_installation_unverified"
        result_message = "Instalação não comprovada; download e integridade não concluem atualização."
    target_status = COMMAND_STATUS_SUCCEEDED if succeeded else COMMAND_STATUS_FAILED
    awaiting_version = (
        succeeded
        and cmd.command_type == "request_app_update"
        and str(result_code or "").strip() == "update_applied_awaiting_version_confirmation"
    )
    if awaiting_version:
        target_status = COMMAND_STATUS_RUNNING

    if cmd.status == target_status and not awaiting_version:
        return cmd
    if (cmd.status == COMMAND_STATUS_RUNNING and awaiting_version
            and isinstance(cmd.evidence_json, dict)
            and cmd.evidence_json.get("phase") == "awaiting_version_confirmation"):
        return cmd
    if cmd.status in TERMINAL_COMMAND_STATUSES:
        raise RemoteCommandError(
            "command_already_terminal",
            f"Comando já finalizado em '{cmd.status}'.",
            status_code=409,
        )

    now = _utc_now()
    if cmd.status == COMMAND_STATUS_REQUESTED:
        _transition_command(cmd, COMMAND_STATUS_PENDING)
    if cmd.status == COMMAND_STATUS_PENDING:
        _transition_command(cmd, COMMAND_STATUS_DELIVERED)

    _transition_command(cmd, target_status)
    cmd.acked_at = cmd.acked_at or now
    cmd.started_at = cmd.started_at or now
    cmd.completed_at = None if awaiting_version else now
    cmd.updated_at = now
    cmd.result_code = (result_code or ("ok" if succeeded else "execution_failed"))[:64]
    cmd.result_message = sanitize_text(result_message or "")[:2000] if result_message else None
    merged_evidence = dict(evidence) if isinstance(evidence, dict) else {}
    if awaiting_version:
        merged_evidence.setdefault("phase", "awaiting_version_confirmation")
        merged_evidence.setdefault("target_version", (cmd.params_json or {}).get("version"))
    cmd.evidence_json = sanitize_payload(merged_evidence) if merged_evidence else None

    device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.id == device_id,
        )
        .one_or_none()
    )
    if device is not None and succeeded:
        device.last_seen_at = now
        if cmd.command_type in {"sync_config", "update_print_config"}:
            if applied_config_rev is not None:
                device.applied_config_rev = int(applied_config_rev)
            elif int(device.desired_config_rev or 0) > int(device.applied_config_rev or 0):
                device.applied_config_rev = int(device.desired_config_rev)
            if isinstance(applied_config, dict):
                device.applied_config_json = sanitize_payload(applied_config)
            elif device.desired_config_json:
                device.applied_config_json = dict(device.desired_config_json)
        if cmd.command_type == "request_diagnostics" and isinstance(cmd.evidence_json, dict):
            device.diagnostics_json = cmd.evidence_json
        device.updated_at = now

    db.flush()
    return cmd


def cancel_command(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    command_id: str,
    actor_username: str,
    reason: str,
) -> RemoteDeviceCommand:
    _lock_command_device(db, restaurante_id, device_id)
    cmd = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device_id,
            RemoteDeviceCommand.id == command_id,
        )
        .with_for_update()
        .one_or_none()
    )
    if cmd is None:
        raise RemoteCommandError("command_not_found", "Comando não localizado.", status_code=404)
    if cmd.status == COMMAND_STATUS_CANCELED:
        return cmd
    if cmd.status in TERMINAL_COMMAND_STATUSES:
        raise RemoteCommandError(
            "command_already_terminal",
            f"Comando já está em estado terminal '{cmd.status}'.",
            status_code=409,
        )

    if cmd.status == COMMAND_STATUS_RUNNING:
        raise RemoteCommandError("command_already_running", "Comando em execução; cancelamento físico não é garantido.", status_code=409)
    now = _utc_now()
    _transition_command(cmd, COMMAND_STATUS_CANCELED)
    cmd.completed_at = now
    cmd.result_code = "canceled_by_operator"
    cmd.result_message = sanitize_text(reason)[:1000]
    cmd.updated_at = now

    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurante_id,
            actor=actor_username,
            action="SUPERADMIN_REMOTE_COMMAND_CANCELED",
            reason=sanitize_text(reason),
            after_data={"command_id": cmd.id, "device_id": device_id, "command_type": cmd.command_type},
        )
    )
    db.flush()
    return cmd


def revoke_device_access(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    actor_username: str,
    reason: str,
) -> dict[str, Any]:
    """Revoga vínculo e credenciais no servidor imediatamente, mesmo com dispositivo offline."""
    device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.id == device_id,
        )
        .one_or_none()
    )
    if device is None:
        raise RemoteCommandError("device_not_found", "Dispositivo não localizado.", status_code=404)

    if device.link_state == "revoked":
        return {"device_id": str(device.id), "link_state": "revoked", "idempotent_replay": True, "physical_uninstall_performed": False}
    if device.print_agent_token_id:
        from .central_print_transition import assert_no_inflight_print_jobs
        token = db.query(PrintAgentToken).filter(
            PrintAgentToken.id == device.print_agent_token_id,
            PrintAgentToken.restaurante_id == restaurante_id,
        ).one_or_none()
        if token is not None:
            assert_no_inflight_print_jobs(db, restaurante_id=restaurante_id, token=token)
    now = _utc_now()
    clean_reason = sanitize_text(reason.strip())
    previous_state = str(device.link_state)

    device.link_state = "revoked"
    device.observed_state = "offline"
    device.is_primary = False
    device.revoked_at = now
    device.revoked_reason = clean_reason
    device.updated_at = now

    revoked_token_id: str | None = None
    if device.print_agent_token_id:
        token_row = (
            db.query(PrintAgentToken)
            .filter(
                PrintAgentToken.restaurante_id == restaurante_id,
                PrintAgentToken.id == device.print_agent_token_id,
            )
            .one_or_none()
        )
        if token_row is not None:
            token_row.ativo = False
            revoked_token_id = str(token_row.id)
            _schedule_token_cache_invalidation(db, token_row.token_hash)

    pending_cmds = (
        db.query(RemoteDeviceCommand)
        .filter(
            RemoteDeviceCommand.restaurante_id == restaurante_id,
            RemoteDeviceCommand.device_id == device.id,
            RemoteDeviceCommand.status.in_(ACTIVE_COMMAND_STATUSES),
        )
        .order_by(RemoteDeviceCommand.id)
        .with_for_update()
        .all()
    )
    canceled_count = 0
    for pending in pending_cmds:
        _transition_command(pending, COMMAND_STATUS_CANCELED)
        pending.completed_at = now
        pending.result_code = "device_revoked"
        pending.result_message = "Cancelado devido à revogação do vínculo do dispositivo."
        pending.updated_at = now
        canceled_count += 1

    honest_note = (
        "Vínculo e credenciais revogados imediatamente no servidor; "
        "a desinstalação física do aplicativo na máquina local não é executada remotamente."
    )
    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurante_id,
            actor=actor_username,
            action="SUPERADMIN_DEVICE_REVOKED",
            reason=clean_reason,
            before_data={"link_state": previous_state, "device_id": device.id},
            after_data={
                "link_state": "revoked",
                "revoked_token_id": revoked_token_id,
                "canceled_commands": canceled_count,
                "physical_uninstall_performed": False,
            },
        )
    )
    db.flush()
    return {
        "device_id": str(device.id),
        "device_uid": str(device.device_uid),
        "link_state": "revoked",
        "revoked_at": now.isoformat(),
        "revoked_print_token_id": revoked_token_id,
        "canceled_commands": canceled_count,
        "physical_uninstall_performed": False,
        "honest_note": honest_note,
    }


def replace_device_safe(
    db: Session,
    *,
    restaurante_id: int,
    device_id: str,
    replacement_device_id: str,
    actor_username: str,
    reason: str,
    revoke_old: bool = False,
) -> dict[str, Any]:
    """Substitui computador/agente transferindo is_primary sem afetar outros equipamentos."""
    if device_id == replacement_device_id:
        raise RemoteCommandError(
            "invalid_replacement",
            "O dispositivo substituto deve ser diferente do dispositivo original.",
            status_code=422,
        )

    old_device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.id == device_id,
        )
        .one_or_none()
    )
    new_device = (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == restaurante_id,
            ManagedDevice.id == replacement_device_id,
        )
        .one_or_none()
    )
    if old_device is None or new_device is None:
        raise RemoteCommandError(
            "device_not_found",
            "Dispositivo original ou substituto não encontrado neste restaurante.",
            status_code=404,
        )
    if new_device.link_state == "revoked":
        raise RemoteCommandError(
            "replacement_revoked",
            "Dispositivo substituto está revogado e não pode assumir a operação.",
            status_code=409,
        )

    from .central_print_transition import transition_print_agent_replacement
    print_transition = transition_print_agent_replacement(
        db, restaurante_id=restaurante_id, old_device=old_device, new_device=new_device,
    )
    if print_transition:
        _schedule_token_cache_invalidation(db, print_transition["retired_token_hash"])
    now = _utc_now()
    clean_reason = sanitize_text(reason.strip())
    transferred_primary = (bool(print_transition["transferred_primary"]) if print_transition
                           else bool(old_device.is_primary))

    old_device.replaced_by_device_id = str(new_device.id)
    old_device.is_primary = False
    old_device.link_state = "revoked" if revoke_old else "disabled"
    if revoke_old:
        old_device.revoked_at = now
        old_device.revoked_reason = clean_reason
    old_device.updated_at = now

    if transferred_primary:
        new_device.is_primary = True
    if new_device.link_state == "paired":
        new_device.link_state = "active"
    # Copia desired_config se o substituto ainda estiver na revisão 0 e o antigo tinha config.
    if not print_transition and int(new_device.desired_config_rev or 0) == 0 and old_device.desired_config_json:
        new_device.desired_config_json = dict(old_device.desired_config_json)
        new_device.desired_config_rev = int(old_device.desired_config_rev or 1)
    new_device.updated_at = now

    if revoke_old and old_device.print_agent_token_id:
        old_token = (
            db.query(PrintAgentToken)
            .filter(
                PrintAgentToken.restaurante_id == restaurante_id,
                PrintAgentToken.id == old_device.print_agent_token_id,
            )
            .one_or_none()
        )
        if old_token is not None:
            old_token.ativo = False
            _schedule_token_cache_invalidation(db, old_token.token_hash)

    db.add(
        SuperAdminAuditLog(
            restaurante_id=restaurante_id,
            actor=actor_username,
            action="SUPERADMIN_DEVICE_REPLACED",
            reason=clean_reason,
            before_data={
                "old_device_id": old_device.id,
                "old_is_primary": transferred_primary,
                "new_device_id": new_device.id,
            },
            after_data={
                "old_device_id": old_device.id,
                "old_link_state": old_device.link_state,
                "new_device_id": new_device.id,
                "new_is_primary": bool(new_device.is_primary),
                "other_devices_untouched": True,
            },
        )
    )
    db.flush()
    return {
        "old_device_id": str(old_device.id),
        "replacement_device_id": str(new_device.id),
        "transferred_primary": transferred_primary,
        "old_link_state": str(old_device.link_state),
        "new_link_state": str(new_device.link_state),
        "other_devices_untouched": True,
    }
