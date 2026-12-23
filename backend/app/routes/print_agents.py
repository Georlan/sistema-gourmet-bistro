import datetime
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import threading
import time
from collections.abc import Mapping
from typing import Any, Literal, Optional, List
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Header,
    Query,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import and_, case, false, func, inspect as sa_inspect, or_, select, text, update
from sqlalchemy.orm import Session

from ..central_control_models import (
    ManagedDevice,
    OS_FAMILIES,
    RemoteDeviceCommand,
)

from ..application.printing.diagnostics import (
    RETIRED_TEST_PRINT_SOURCE_TYPES,
    TARGETED_TEST_PRINT_SOURCE_TYPES,
)
from ..application.printing.failure_lifecycle import (
    PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS,
    actionable_print_failure,
    print_retry_cutoff,
)
from ..application.printing.paper_profile import supported_explicit_endpoint_paper_width
from ..database import (
    SessionLocal,
    bind_session_to_tenant,
    get_db,
    current_restaurante_id,
    tenant_session_scope,
)
from ..models import PrintJob, PrintAgentToken, Restaurante, Usuario
from ..security import ensure_permission, get_current_user, require_permission
from ..services.printing import (
    EXPLICIT_MONITOR_REPRINT_KEY_PREFIX,
    EXPLICIT_ORDER_REPRINT_KEY_PREFIX,
    enqueue_print_job,
    lock_explicit_reprint_request,
)
from ..services.print_monitor_events import queue_print_monitor_update
from ..services import print_android_pairing
from .print_request_identity import PrintActionKey
from ..websocket_manager import manager
from ..timezone_utils import OPERATIONAL_TIMEZONE

router = APIRouter(prefix="/api/print-agents", tags=["Print Agents"])
log = logging.getLogger("koma.print_agents")

MAX_ATTEMPTS = 3
MAX_CLAIM_BATCH_SIZE = 10
EXPLICIT_ENDPOINT_CAPABILITY = "explicit_print_endpoint"
AVAILABLE_PRINT_DESTINATIONS = ("COZINHA", "BAR", "FECHAMENTO", "ENTREGA")
UNCERTAIN_ROUTED_PRINT_ERROR = "Sem confirmação do envio. Confira o papel antes de tentar novamente."
AGENT_ONLINE_THRESHOLD_SECONDS = 90
PRINTER_DIAGNOSTICS_FRESH_SECONDS = 90
PRINT_DELAY_THRESHOLD_SECONDS = 120
PRINT_HISTORY_VISIBLE_LIMIT = 20
PRINT_QUEUE_VISIBLE_LIMIT = 50
AGENT_COMMAND_TIMEOUT_SECONDS = 45
# Stuck/expired recovery has minute/hour thresholds; running its UPDATE probes on
# every 0.5s agent claim only competes with real orders for the database pool.
PRINT_QUEUE_MAINTENANCE_INTERVAL_SECONDS = 30.0
PRINT_HISTORY_MAINTENANCE_INTERVAL_SECONDS = 30.0
UNRESOLVED_JOB_STATUSES = ("pending", "claimed", "printing")
TERMINAL_JOB_STATUSES = ("printed", "failed", "cancelled")

# Repeated requests from a revoked/obsolete desktop agent used to hit PostgreSQL
# on every polling cycle. Keep only hashes (never raw credentials), bound memory,
# and expire entries automatically so a stale installation cannot hammer the DB.
INVALID_AGENT_TOKEN_CACHE_TTL_SECONDS = 1800
INVALID_AGENT_TOKEN_CACHE_MAX_ENTRIES = 2048
_invalid_agent_token_cache: dict[str, float] = {}
_invalid_agent_token_cache_lock = threading.Lock()
_pg_central_tables_present: set[tuple[int, str]] = set()
_pg_central_tables_lock = threading.Lock()
_DEVICE_NOT_QUERIED = object()

# Cached 401s can occur several times a second from outdated executables.
# Emit an aggregate at most once per minute instead of a WARNING per request.
_CACHED_INVALID_AUTH_LOG_INTERVAL_SECONDS = 60.0
_cached_invalid_auth_log_lock = threading.Lock()
_cached_invalid_auth_last_log_at = 0.0
_cached_invalid_auth_suppressed = 0

_CONTROL_CHAR_RE = re.compile(r"[\r\n\t\x00-\x1f\x7f-\x9f]")


def _sanitize_ip(raw_ip: str | None) -> str:
    """Valida e sanitiza endereço IP para evitar log injection e formatos inválidos."""
    if not raw_ip:
        return "unknown"
    cleaned = raw_ip.strip()
    if cleaned.startswith("[") and "]" in cleaned:
        cleaned = cleaned[1 : cleaned.index("]")]
    elif ":" in cleaned and cleaned.count(":") == 1:
        cleaned = cleaned.split(":")[0]
    try:
        return str(ipaddress.ip_address(cleaned))
    except ValueError:
        return "invalid"


def _sanitize_user_agent(raw_ua: str | None) -> str:
    """Sanitiza User-Agent removendo caracteres de controle e limitando o tamanho."""
    if not raw_ua:
        return "unknown"
    cleaned = _CONTROL_CHAR_RE.sub(" ", raw_ua).strip()
    if not cleaned:
        return "unknown"
    return cleaned[:80]


def _log_cached_invalid_agent_token() -> None:
    """Registra contagem agregada de tentativas com token inválido em cache.

    A contagem é global e não deve ser atribuída a um IP ou token específico
    para evitar falso diagnóstico de volume por origem.
    """
    global _cached_invalid_auth_last_log_at, _cached_invalid_auth_suppressed
    now = time.monotonic()
    with _cached_invalid_auth_log_lock:
        if (
            _cached_invalid_auth_last_log_at > 0
            and now - _cached_invalid_auth_last_log_at < _CACHED_INVALID_AUTH_LOG_INTERVAL_SECONDS
        ):
            _cached_invalid_auth_suppressed += 1
            return
        attempts = _cached_invalid_auth_suppressed + 1
        _cached_invalid_auth_suppressed = 0
        _cached_invalid_auth_last_log_at = now
    log.warning(
        "print_agent_auth_rejected reason=cached_invalid_token attempts=%s",
        attempts,
    )


def _extract_client_info(request: Request = None) -> tuple[str, str]:
    """Extrai e sanitiza IP de origem e User-Agent para observabilidade segura."""
    if request is None:
        return "unknown", "unknown"
    from ..services.client_ip import resolve_client_ip

    resolved = resolve_client_ip(request)
    if resolved in {"testclient", "unknown"} and request.headers.get("cf-connecting-ip"):
        resolved = request.headers.get("cf-connecting-ip")
    ip = _sanitize_ip(resolved)
    user_agent = _sanitize_user_agent(request.headers.get("user-agent"))
    return ip, user_agent


# Tenant routing hint cache: maps token_hash -> (token_id, restaurante_id, expires_at).
# Allows get_current_agent to bind the session to the tenant BEFORE opening a DB
# transaction, eliminating the pre-tenant transaction + rollback while still
# verifying token_hash and ativo=True live inside the tenant-scoped transaction.
AGENT_TOKEN_TENANT_CACHE_TTL_SECONDS = 300
AGENT_TOKEN_TENANT_CACHE_MAX_ENTRIES = 4096
_agent_token_tenant_cache: dict[str, tuple[str, int, float]] = {}
_agent_token_tenant_cache_lock = threading.Lock()


_print_queue_maintenance_last_run: dict[int, float] = {}
_print_queue_maintenance_lock = threading.Lock()
_print_history_maintenance_last_scheduled: dict[int, float] = {}
_print_history_maintenance_lock = threading.Lock()


def _should_run_print_queue_maintenance(
    restaurante_id: int,
    *,
    now_monotonic: float | None = None,
) -> bool:
    current = time.monotonic() if now_monotonic is None else now_monotonic
    tenant_id = int(restaurante_id)
    with _print_queue_maintenance_lock:
        previous = _print_queue_maintenance_last_run.get(tenant_id)
        if (
            previous is not None
            and current - previous < PRINT_QUEUE_MAINTENANCE_INTERVAL_SECONDS
        ):
            return False
        _print_queue_maintenance_last_run[tenant_id] = current
        return True


def _clear_print_queue_maintenance_cache() -> None:
    """Test/support helper; production state is only an in-process throttle."""
    with _print_queue_maintenance_lock:
        _print_queue_maintenance_last_run.clear()


def _clear_print_history_maintenance_cache() -> None:
    """Test/support helper for the coalesced retention task."""
    with _print_history_maintenance_lock:
        _print_history_maintenance_last_scheduled.clear()


def _invalid_agent_token_is_cached(token_hash: str, *, now: float | None = None) -> bool:
    current = time.monotonic() if now is None else now
    with _invalid_agent_token_cache_lock:
        expires_at = _invalid_agent_token_cache.get(token_hash)
        if expires_at is None:
            return False
        if expires_at <= current:
            _invalid_agent_token_cache.pop(token_hash, None)
            return False
        return True


def _remember_invalid_agent_token(token_hash: str, *, now: float | None = None) -> None:
    current = time.monotonic() if now is None else now
    with _invalid_agent_token_cache_lock:
        if len(_invalid_agent_token_cache) >= INVALID_AGENT_TOKEN_CACHE_MAX_ENTRIES:
            expired = [
                key for key, expires_at in _invalid_agent_token_cache.items()
                if expires_at <= current
            ]
            for key in expired:
                _invalid_agent_token_cache.pop(key, None)
            if len(_invalid_agent_token_cache) >= INVALID_AGENT_TOKEN_CACHE_MAX_ENTRIES:
                oldest_key = min(
                    _invalid_agent_token_cache,
                    key=_invalid_agent_token_cache.get,
                )
                _invalid_agent_token_cache.pop(oldest_key, None)
        _invalid_agent_token_cache[token_hash] = (
            current + INVALID_AGENT_TOKEN_CACHE_TTL_SECONDS
        )


def _forget_invalid_agent_token(token_hash: str) -> None:
    with _invalid_agent_token_cache_lock:
        _invalid_agent_token_cache.pop(token_hash, None)


def _get_cached_agent_token_tenant(
    token_hash: str,
    *,
    now: float | None = None,
) -> tuple[str, int] | None:
    current = time.monotonic() if now is None else now
    with _agent_token_tenant_cache_lock:
        entry = _agent_token_tenant_cache.get(token_hash)
        if entry is None:
            return None
        token_id, restaurante_id, expires_at = entry
        if expires_at <= current:
            _agent_token_tenant_cache.pop(token_hash, None)
            return None
        return token_id, restaurante_id


def _remember_agent_token_tenant(
    token_hash: str,
    token_id: str,
    restaurante_id: int,
    *,
    now: float | None = None,
) -> None:
    if not token_hash or not token_id or int(restaurante_id) <= 0:
        return
    current = time.monotonic() if now is None else now
    with _agent_token_tenant_cache_lock:
        if len(_agent_token_tenant_cache) >= AGENT_TOKEN_TENANT_CACHE_MAX_ENTRIES:
            expired = [
                key
                for key, (_, _, expires_at) in _agent_token_tenant_cache.items()
                if expires_at <= current
            ]
            for key in expired:
                _agent_token_tenant_cache.pop(key, None)
            if len(_agent_token_tenant_cache) >= AGENT_TOKEN_TENANT_CACHE_MAX_ENTRIES:
                oldest_key = min(
                    _agent_token_tenant_cache,
                    key=lambda k: _agent_token_tenant_cache[k][2],
                )
                _agent_token_tenant_cache.pop(oldest_key, None)
        _agent_token_tenant_cache[token_hash] = (
            str(token_id),
            int(restaurante_id),
            current + AGENT_TOKEN_TENANT_CACHE_TTL_SECONDS,
        )


def _forget_agent_token_tenant(token_hash: str) -> None:
    if not token_hash:
        return
    with _agent_token_tenant_cache_lock:
        _agent_token_tenant_cache.pop(token_hash, None)


def _clear_agent_token_tenant_cache() -> None:
    with _agent_token_tenant_cache_lock:
        _agent_token_tenant_cache.clear()


def _clear_invalid_agent_token_cache() -> None:
    """Test/support helper: never stores or exposes the raw agent credential."""
    global _cached_invalid_auth_last_log_at, _cached_invalid_auth_suppressed
    with _invalid_agent_token_cache_lock:
        _invalid_agent_token_cache.clear()
    with _cached_invalid_auth_log_lock:
        _cached_invalid_auth_last_log_at = 0.0
        _cached_invalid_auth_suppressed = 0
    _clear_agent_token_tenant_cache()


def invalidate_print_agent_token_cache(token_hash: str) -> None:
    """Invalida cache positivo e negativo ao revogar token/dispositivo."""
    if not token_hash:
        return
    _forget_agent_token_tenant(token_hash)
    _remember_invalid_agent_token(token_hash)


def _central_table_exists(db: Session, table_name: str) -> bool:
    # Reuse the request's connection. Engine inspection would borrow a second
    # slot while agent authentication still holds the first under load.
    tables = db.info.setdefault("print_central_table_exists", {})
    if table_name not in tables:
        bind = db.get_bind()
        is_pg = getattr(getattr(bind, "dialect", None), "name", "") == "postgresql"
        if is_pg:
            pg_key = (id(bind), table_name)
            with _pg_central_tables_lock:
                if pg_key in _pg_central_tables_present:
                    tables[table_name] = True
                    return True
        exists = bool(sa_inspect(db.connection()).has_table(table_name))
        tables[table_name] = exists
        if is_pg and exists:
            with _pg_central_tables_lock:
                _pg_central_tables_present.add((id(bind), table_name))
    return tables[table_name]


def _ensure_agent_device_not_revoked(
    db: Session,
    agent_record: PrintAgentToken,
    computed_hash: str,
    *,
    load_full_device: bool = False,
) -> None:
    if not _central_table_exists(db, "managed_devices"):
        return
    if load_full_device:
        device = (
            db.query(ManagedDevice)
            .filter(
                ManagedDevice.restaurante_id == agent_record.restaurante_id,
                ManagedDevice.print_agent_token_id == agent_record.id,
            )
            .first()
        )
        db.info.setdefault("_koma_agent_managed_device", {})[agent_record.id] = device
        link_state = device.link_state if device is not None else None
    else:
        revoked_device = (
            db.query(ManagedDevice.id, ManagedDevice.link_state)
            .filter(
                ManagedDevice.restaurante_id == agent_record.restaurante_id,
                ManagedDevice.print_agent_token_id == agent_record.id,
                ManagedDevice.link_state.in_(["revoked", "disabled"]),
            )
            .first()
        )
        link_state = revoked_device.link_state if revoked_device is not None else None
    if link_state in {"revoked", "disabled"}:
        if link_state == "disabled":
            raise HTTPException(status_code=403, detail="Dispositivo desativado ou substituído pelo administrador.")
        invalidate_print_agent_token_cache(computed_hash)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Dispositivo revogado pelo administrador.",
            headers={"Retry-After": "60"},
        )


def require_internal_print_simulator_user(current_user=Depends(get_current_user)):
    """Restringe a bancada térmica ao Modo Suporte auditado da plataforma."""
    ensure_permission(current_user, "impressao:administrar")
    if not bool(getattr(current_user, "is_support_mode", False)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Simulador térmico restrito ao Modo Suporte interno do KÔMA."
            ),
        )
    return current_user



def _positive_int_env(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name, str(default))))
    except (TypeError, ValueError):
        return default


PRINT_JOB_TOMBSTONE_DAYS = _positive_int_env(
    "KOMA_PRINT_DEDUP_RETENTION_DAYS",
    7,
)
PRINT_JOB_TOMBSTONE_LIMIT = _positive_int_env(
    "KOMA_PRINT_DEDUP_MAX_TOMBSTONES",
    1000,
)
PRINT_HISTORY_TIMEZONE = OPERATIONAL_TIMEZONE

ORDER_REFERENCE_PATTERNS = (
    re.compile(
        # O "#" é obrigatório. Sem isso, "TOTAL DO PEDIDO: R$ 42,00"
        # era interpretado como número de pedido "R".
        r"\bPEDIDO\s*:\s*#\s*([A-Z0-9][A-Z0-9._/-]*)",
        re.IGNORECASE,
    ),
    re.compile(
        r"\bPED(?:IDO)?\s*#\s*([A-Z0-9][A-Z0-9._/-]*)",
        re.IGNORECASE,
    ),
)
TABLE_REFERENCE_PATTERN = re.compile(
    r"\bMESA\s*:?\s*(\d+|BALC[AÃ]O)\b",
    re.IGNORECASE,
)


def hash_token(token: str) -> str:
    """Gera hash SHA-256 seguro para o token do agente."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _field(job, name: str):
    if isinstance(job, Mapping):
        return job.get(name)
    return getattr(job, name)


def _print_job_origin(job) -> dict[str, str]:
    source_type = str(_field(job, "source_type") or "").strip().casefold()
    idempotency_key = str(_field(job, "idempotency_key") or "").strip().casefold()

    if (
        source_type == "reimpressao"
        or idempotency_key.startswith("reprint:")
        or idempotency_key.startswith("universal:reimpressao:")
    ):
        return {"kind": "manual_reprint", "label": "Reimpressão manual"}
    if idempotency_key.startswith("universal:auto:"):
        return {"kind": "automatic", "label": "Automática"}
    if (
        source_type.startswith("teste")
        or idempotency_key.startswith("inject:teste")
    ):
        return {"kind": "test", "label": "Teste"}
    return {"kind": "manual", "label": "Manual"}


def _queue_latency_ms(
    created_at: Optional[datetime.datetime],
    claimed_at: datetime.datetime,
) -> Optional[int]:
    """Calcula a espera na fila usando apenas o relógio do servidor."""
    if not created_at:
        return None
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=datetime.timezone.utc)
    return max(
        0,
        round(
            (
                claimed_at
                - created_at.astimezone(datetime.timezone.utc)
            ).total_seconds()
            * 1000
        ),
    )


def _as_utc(value: Optional[datetime.datetime]) -> Optional[datetime.datetime]:
    """Normaliza timestamps do PostgreSQL e do SQLite para UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=datetime.timezone.utc)
    return value.astimezone(datetime.timezone.utc)


def _print_history_day_bounds(
    now: datetime.datetime,
) -> tuple[datetime.datetime, datetime.datetime, str]:
    """Retorna o dia operacional local convertido para limites UTC."""
    local_now = _as_utc(now).astimezone(PRINT_HISTORY_TIMEZONE)
    local_start = datetime.datetime.combine(
        local_now.date(),
        datetime.time.min,
        tzinfo=PRINT_HISTORY_TIMEZONE,
    )
    local_end = local_start + datetime.timedelta(days=1)
    return (
        local_start.astimezone(datetime.timezone.utc),
        local_end.astimezone(datetime.timezone.utc),
        local_now.date().isoformat(),
    )


def _run_print_history_maintenance(
    restaurante_id: int,
    now: datetime.datetime,
) -> None:
    """
    Mantém os 20 cupons recentes do dia e falhas ainda recuperáveis.

    Registros antigos viram tombstones leves para preservar a chave de
    idempotência e o erro de falhas. O prazo técnico dos tombstones é
    independente da janela operacional. Não compacta trabalhos ativos.
    """
    tenant_token = current_restaurante_id.set(restaurante_id)
    db = SessionLocal(restaurante_id=restaurante_id)
    try:
        day_start, day_end, _ = _print_history_day_bounds(now)
        keep_ids = [
            row[0]
            for row in (
                db.query(PrintJob.id)
                .filter(
                    PrintJob.restaurante_id == restaurante_id,
                    PrintJob.status.in_(TERMINAL_JOB_STATUSES),
                    PrintJob.created_at >= day_start,
                    PrintJob.created_at < day_end,
                )
                .order_by(PrintJob.created_at.desc())
                .limit(PRINT_HISTORY_VISIBLE_LIMIT)
                .all()
            )
        ]

        compact_query = db.query(PrintJob).filter(
            PrintJob.restaurante_id == restaurante_id,
            PrintJob.status.in_(TERMINAL_JOB_STATUSES),
            PrintJob.payload_text != "",
            or_(PrintJob.status != "failed", PrintJob.created_at < print_retry_cutoff(now),
                PrintJob.created_at.is_(None)),
        )
        if keep_ids:
            compact_query = compact_query.filter(
                ~PrintJob.id.in_(keep_ids)
            )
        compacted = compact_query.update(
            {
                "payload_text": "",
                "last_error": case((PrintJob.status == "failed", PrintJob.last_error), else_=None),
            },
            synchronize_session=False,
        )

        retention_cutoff = now - datetime.timedelta(
            days=PRINT_JOB_TOMBSTONE_DAYS
        )
        deleted = (
            db.query(PrintJob)
            .filter(
                PrintJob.restaurante_id == restaurante_id,
                PrintJob.status.in_(TERMINAL_JOB_STATUSES),
                PrintJob.payload_text == "",
                PrintJob.created_at < retention_cutoff,
            )
            .delete(synchronize_session=False)
        )
        retained_tombstone_ids = [
            row[0]
            for row in (
                db.query(PrintJob.id)
                .filter(
                    PrintJob.restaurante_id == restaurante_id,
                    PrintJob.status.in_(TERMINAL_JOB_STATUSES),
                    PrintJob.payload_text == "",
                )
                .order_by(PrintJob.created_at.desc(), PrintJob.id.desc())
                .limit(PRINT_JOB_TOMBSTONE_LIMIT)
                .all()
            )
        ]
        overflow_deleted = 0
        if retained_tombstone_ids:
            overflow_deleted = (
                db.query(PrintJob)
                .filter(
                    PrintJob.restaurante_id == restaurante_id,
                    PrintJob.status.in_(TERMINAL_JOB_STATUSES),
                    PrintJob.payload_text == "",
                    ~PrintJob.id.in_(retained_tombstone_ids),
                )
                .delete(synchronize_session=False)
            )
        db.commit()
        if compacted or deleted or overflow_deleted:
            log.info(
                "[RETENÇÃO DE IMPRESSÃO] restaurante=%s compactados=%s "
                "tombstones_expirados=%s tombstones_excedentes=%s",
                restaurante_id,
                compacted,
                deleted,
                overflow_deleted,
            )
    except Exception:
        db.rollback()
        log.exception(
            "Falha na manutenção do histórico de impressão do restaurante %s",
            restaurante_id,
        )
    finally:
        db.close()
        current_restaurante_id.reset(tenant_token)


def _schedule_print_history_maintenance(
    background_tasks: BackgroundTasks,
    restaurante_id: int,
    now: datetime.datetime,
) -> None:
    """Compacta o histórico fora do ACK, no máximo uma vez/30s por tenant."""
    tenant_id = int(restaurante_id)
    current = time.monotonic()
    with _print_history_maintenance_lock:
        previous = _print_history_maintenance_last_scheduled.get(tenant_id)
        if (
            previous is not None
            and current - previous < PRINT_HISTORY_MAINTENANCE_INTERVAL_SECONDS
        ):
            return
        _print_history_maintenance_last_scheduled[tenant_id] = current
    background_tasks.add_task(
        _run_print_history_maintenance,
        tenant_id,
        now,
    )


def _schedule_print_monitor_refresh(
    background_tasks: BackgroundTasks,
    restaurante_id: int,
) -> None:
    """Atualiza silenciosamente os monitores abertos via WebSocket."""
    background_tasks.add_task(
        manager.broadcast,
        {"event": "print_monitor_updated"},
        restaurante_id=restaurante_id,
        target_audience="internal",
    )


def _age_seconds(
    value: Optional[datetime.datetime],
    now: datetime.datetime,
) -> Optional[int]:
    normalized = _as_utc(value)
    if normalized is None:
        return None
    return max(0, round((now - normalized).total_seconds()))


def _expire_stale_agent_command(
    agent: PrintAgentToken,
    now: datetime.datetime,
) -> bool:
    """Encerra comandos que o agente não confirmou dentro do prazo."""
    command = (
        dict(agent.pending_command)
        if isinstance(agent.pending_command, Mapping)
        else None
    )
    command_age = _age_seconds(agent.command_requested_at, now)
    if (
        not command
        or command_age is None
        or command_age <= AGENT_COMMAND_TIMEOUT_SECONDS
    ):
        return False

    agent.last_command_result = {
        "id": command.get("id"),
        "success": False,
        "code": "command_expired",
        "message": (
            "A ação local de impressão não respondeu dentro do prazo. "
            "Tente novamente; se continuar, contate o suporte."
        ),
        "printer_name": None,
        "completed_at": now.isoformat(),
    }
    agent.command_completed_at = now
    agent.pending_command = None
    agent.command_requested_at = None
    return True


def _is_printer_ready_entry(printer: Mapping[str, Any]) -> bool:
    """Verifica prontidão a partir do estado físico atual reportado pelo agente."""
    if not isinstance(printer, Mapping):
        return False

    connection = str(printer.get("connection") or "unknown").lower()
    if connection == "bluetooth" and not (
        printer.get("paired") is True
        and printer.get("spp") is True
    ):
        return False

    return bool(
        printer.get("available") is True
        and printer.get("present") is True
        and printer.get("configured") is True
    )


def _is_printer_present_entry(printer: Mapping[str, Any]) -> bool:
    """Verifica presença física atual, não mera configuração persistida."""
    if not isinstance(printer, Mapping):
        return False
    return bool(printer.get("present") is True)


def _is_printer_dispatchable_entry(printer: Mapping[str, Any]) -> bool:
    """Indica que o agente consegue tentar o transporte sem fingir conexão."""
    if not isinstance(printer, Mapping):
        return False
    connection = str(printer.get("connection") or "unknown").lower()
    if connection == "bluetooth":
        return bool(
            printer.get("configured") is True
            and printer.get("paired") is True
            and printer.get("spp") is True
            and printer.get("dispatchable") is not False
        )
    return _is_printer_ready_entry(printer)


def _agent_has_multiple_print_queues(agent: PrintAgentToken) -> bool:
    """Conservative guard for whole-computer retirement, not hardware identity."""
    diagnostics = agent.printer_diagnostics
    if not isinstance(diagnostics, Mapping):
        return False
    destinations = diagnostics.get("destinations")
    if isinstance(destinations, Mapping):
        assigned = {value.strip() for value in destinations.values()
                    if isinstance(value, str) and value.strip()}
        if len(assigned) > 1:
            return True

    printers = diagnostics.get("printers")
    if not isinstance(printers, list):
        return False
    # Do not revoke an installation with multiple eligible local queues even
    # if it last reported them before going offline. No auto-discovered name
    # is used as identity across computers.
    usable = {
        (str(item.get("connection") or "").strip().casefold(),
         str(item.get("name") or item.get("uri") or "").strip().casefold())
        for item in printers if _is_printer_dispatchable_entry(item)
    }
    return len(usable) > 1


def _agent_printer_state(
    agent: PrintAgentToken,
    now: datetime.datetime,
) -> dict:
    """
    Separa presença do conector da presença da impressora física.

    Uma fila antiga do CUPS/Spooler não é suficiente. Para ficar ``ready``, o
    agente precisa estar online, o diagnóstico deve ser recente e a impressora
    deve declarar presença física, configuração e disponibilidade.
    """
    last_seen = _as_utc(agent.last_seen_at)
    diagnostics_updated_at = _as_utc(agent.diagnostics_updated_at)
    heartbeat_age = _age_seconds(last_seen, now)
    diagnostics_age = _age_seconds(diagnostics_updated_at, now)
    online = bool(
        heartbeat_age is not None
        and heartbeat_age <= AGENT_ONLINE_THRESHOLD_SECONDS
    )
    diagnostics_fresh = bool(
        online
        and diagnostics_age is not None
        and diagnostics_age <= PRINTER_DIAGNOSTICS_FRESH_SECONDS
    )
    diagnostics = (
        agent.printer_diagnostics
        if isinstance(agent.printer_diagnostics, Mapping)
        else {}
    )
    printers = diagnostics.get("printers")
    if not isinstance(printers, list):
        printers = []
    capabilities = diagnostics.get("capabilities")
    if not isinstance(capabilities, list):
        capabilities = []
    physical_present = any(
        _is_printer_present_entry(printer)
        for printer in printers
    )
    ready_printers = [
        printer
        for printer in printers
        if _is_printer_ready_entry(printer)
    ]
    dispatchable_printers = [
        printer
        for printer in printers
        if _is_printer_dispatchable_entry(printer)
    ]
    return {
        "online": online,
        "heartbeat_age_seconds": heartbeat_age,
        "diagnostics_fresh": diagnostics_fresh,
        "diagnostics_age_seconds": diagnostics_age,
        "physical_printer_present": (
            diagnostics_fresh and physical_present
        ),
        "printer_ready": (
            diagnostics_fresh and bool(ready_printers)
        ),
        "ready_printer_count": (
            len(ready_printers) if diagnostics_fresh else 0
        ),
        "printer_dispatchable": (
            diagnostics_fresh and bool(dispatchable_printers)
        ),
        "dispatchable_printer_count": (
            len(dispatchable_printers) if diagnostics_fresh else 0
        ),
        "supports_usb_commands": (
            diagnostics_fresh and "connect_usb" in capabilities
        ),
        "supports_bluetooth_test": (
            diagnostics_fresh and "test_bluetooth" in capabilities
        ),
    }


def _restaurant_has_ready_printer(
    db: Session,
    restaurante_id: int,
    now: datetime.datetime,
) -> bool:
    agents = db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == restaurante_id,
        PrintAgentToken.ativo == True,
    ).all()
    return any(
        _agent_printer_state(agent, now)["printer_ready"]
        for agent in agents
    )


def _restaurant_has_dispatchable_printer(
    db: Session,
    restaurante_id: int,
    now: datetime.datetime,
) -> bool:
    agents = db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == restaurante_id,
        PrintAgentToken.ativo == True,
    ).all()
    return any(
        _agent_printer_state(agent, now)["printer_dispatchable"]
        for agent in agents
    )


def _match_print_reference(
    patterns: tuple[re.Pattern[str], ...],
    payload_text: str,
) -> Optional[str]:
    for pattern in patterns:
        match = pattern.search(payload_text)
        if match:
            return match.group(1).strip(" .,:;")
    return None


def _print_job_reference(job: PrintJob) -> dict:
    """
    Converte identificadores técnicos em uma referência operacional legível.

    O número exibido no cupom é a fonte preferida porque ``source_id`` pode ser
    um UUID interno da comanda. O payload completo continua restrito ao backend.
    """
    payload_text = job.payload_text or ""
    source_type = (job.source_type or "").strip().casefold()
    source_id = (job.source_id or "").strip()

    if source_type.startswith("teste") or "TESTE REAL" in payload_text.upper():
        return {
            "label": "Teste de impressão",
            "order_number": None,
            "table_number": None,
        }

    order_number = _match_print_reference(
        ORDER_REFERENCE_PATTERNS,
        payload_text,
    )
    table_number = _match_print_reference(
        (TABLE_REFERENCE_PATTERN,),
        payload_text,
    )

    if table_number:
        normalized_table = table_number.casefold()
        if normalized_table in {"balcao", "balcão"}:
            table_number = "Balcão"

    if order_number:
        label = f"Pedido #{order_number}"
        if table_number:
            table_label = (
                table_number
                if table_number == "Balcão"
                else f"Mesa {table_number}"
            )
            label = f"{label} · {table_label}"
    elif source_type == "comanda":
        source_table = re.fullmatch(
            r"(?:mesa[-_\s]*)?(\d+)",
            source_id,
            re.IGNORECASE,
        )
        if source_table:
            table_number = table_number or source_table.group(1)
            label = f"Mesa {table_number}"
        else:
            label = "Fechamento"
    elif (job.document_type or "").casefold() == "entrega":
        label = "Pedido de entrega"
    else:
        label = "Pedido"

    return {
        "label": label,
        "order_number": order_number,
        "table_number": table_number,
    }


def _claimed_job_payload(job, claimed_at: datetime.datetime) -> dict:
    created_at = _field(job, "created_at")
    payload = {
        "id": _field(job, "id"),
        "restaurante_id": _field(job, "restaurante_id"),
        "document_type": _field(job, "document_type"),
        "destination": _field(job, "destination"),
        "source_type": _field(job, "source_type"),
        "source_id": _field(job, "source_id"),
        "payload_text": _field(job, "payload_text"),
        "attempts": _field(job, "attempts"),
        "idempotency_key": _field(job, "idempotency_key"),
        "created_at": created_at.isoformat() if created_at else None,
        "claimed_at": claimed_at.isoformat(),
        "queue_latency_ms": _queue_latency_ms(created_at, claimed_at),
    }
    endpoint_id = _field(job, "printer_endpoint_id")
    if endpoint_id:
        payload["printer_endpoint_id"] = endpoint_id
    return payload


def _resolve_agent_claim_role(
    *,
    is_primary: bool,
    has_other_primary: bool,
    active_agents_count: int,
    restaurante_id: int,
    agent_id: str,
    log_warning_on_unassigned: bool = True,
) -> tuple[bool, str]:
    if is_primary:
        return True, "primary"
    if has_other_primary:
        return False, "secondary"
    if active_agents_count <= 1:
        return True, "standalone"
    if log_warning_on_unassigned:
        log.warning(
            "[PRINT CLAIM] Restaurante %s possui %s agentes ativos mas nenhum principal configurado. "
            "Agente '%s' não consumirá jobs genéricos (agent_id IS NULL) para evitar corrida silenciosa.",
            restaurante_id,
            active_agents_count,
            agent_id,
        )
    return False, "unassigned"


def _can_agent_claim_generic_jobs(
    db: Session,
    agent: PrintAgentToken,
) -> tuple[bool, str]:
    """
    Determina se este agente pode reivindicar trabalhos normais/automáticos
    (onde candidate.agent_id IS NULL).

    Retorna (pode_reivindicar: bool, role: str) onde role pode ser:
    - 'primary': agente principal configurado para o restaurante.
    - 'secondary': agente secundário com outro principal ativo presente.
    - 'standalone': único agente ativo do restaurante (opera normalmente).
    - 'unassigned': múltiplos agentes ativos sem nenhum principal definido.
    """
    if getattr(agent, "is_primary", False):
        return True, "primary"

    cutoff_online = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(
        seconds=AGENT_ONLINE_THRESHOLD_SECONDS * 2
    )
    stats = (
        db.query(
            func.count(PrintAgentToken.id),
            func.count(
                case(
                    (
                        and_(
                            PrintAgentToken.is_primary == True,
                            PrintAgentToken.id != agent.id,
                            PrintAgentToken.last_seen_at >= cutoff_online,
                        ),
                        1,
                    )
                )
            ),
        )
        .filter(
            PrintAgentToken.restaurante_id == agent.restaurante_id,
            PrintAgentToken.ativo == True,
        )
        .one()
    )
    active_agents_count = int(stats[0] or 0)
    has_other_primary = int(stats[1] or 0) > 0

    return _resolve_agent_claim_role(
        is_primary=False,
        has_other_primary=has_other_primary,
        active_agents_count=active_agents_count,
        restaurante_id=agent.restaurante_id,
        agent_id=agent.agent_id,
    )


def _log_claim_batch(
    agent: PrintAgentToken,
    jobs: list[dict],
    *,
    role: str = "primary",
) -> None:
    if not jobs:
        return
    latencies = [
        int(job["queue_latency_ms"])
        for job in jobs
        if isinstance(job.get("queue_latency_ms"), int)
    ]
    log.info(
        json.dumps(
            {
                "event": "print_claim_batch",
                "restaurante_id": agent.restaurante_id,
                "agent_id": agent.agent_id,
                "role": role,
                "job_count": len(jobs),
                "queue_latency_max_ms": max(latencies) if latencies else None,
                "queue_latency_avg_ms": (
                    round(sum(latencies) / len(latencies), 2)
                    if latencies
                    else None
                ),
                "job_ids": [job["id"] for job in jobs],
            },
            separators=(",", ":"),
        )
    )


def _release_stuck_jobs(db: Session, restaurante_id: int, now: datetime.datetime) -> int:
    stuck_cutoff = now - datetime.timedelta(minutes=5)
    explicit = PrintJob.printer_endpoint_id.is_not(None)
    preserve_target = or_(explicit, PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES))
    # A via explícita pode ter chegado ao spooler antes de perder comunicação.
    # Mantenha-a retida em falha em vez de reimprimir automaticamente.
    return db.query(PrintJob).filter(
        PrintJob.restaurante_id == restaurante_id,
        or_(PrintJob.status == "claimed", and_(explicit, PrintJob.status == "printing")),
        PrintJob.claimed_at < stuck_cutoff,
    ).update(
        {
            "status": case((explicit, "failed"), else_="pending"),
            "claimed_at": case((explicit, PrintJob.claimed_at), else_=None),
            "agent_id": case((preserve_target, PrintJob.agent_id), else_=None),
            "last_error": case((explicit, UNCERTAIN_ROUTED_PRINT_ERROR), else_=PrintJob.last_error),
        },
        synchronize_session=False,
    )


def _expire_stale_unresolved_jobs(
    db: Session,
    restaurante_id: int,
    now: datetime.datetime,
) -> int:
    """Cancela trabalhos antigos antes que uma reconexão os imprima horas depois."""
    cutoff = now - datetime.timedelta(
        seconds=PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS
    )
    max_age_hours = max(
        1,
        round(PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS / 3600),
    )
    return db.query(PrintJob).filter(
        PrintJob.restaurante_id == restaurante_id,
        PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
        PrintJob.created_at < cutoff,
    ).update(
        {
            "status": "cancelled",
            "claimed_at": None,
            "agent_id": None,
            "last_error": (
                f"Expirado após {max_age_hours}h sem impressão. "
                "Reimprima manualmente se ainda for necessário."
            ),
        },
        synchronize_session=False,
    )


def _coalesce_pending_reprints(db: Session, restaurante_id: int) -> int:
    """Consolida as cópias idênticas pendentes antes da reconexão.

    Conserva os trabalhos automáticos e a primeira via manual de cada
    conteúdo físico; duas mesas/versões com conteúdo diferente continuam
    independentes. Jamais mexe em registros já impressos ou outros tenants.
    """
    query = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == restaurante_id,
            PrintJob.document_type == "producao",
            PrintJob.source_type == "reimpressao",
            ~PrintJob.idempotency_key.startswith(EXPLICIT_ORDER_REPRINT_KEY_PREFIX),
            ~PrintJob.idempotency_key.startswith(EXPLICIT_MONITOR_REPRINT_KEY_PREFIX),
            PrintJob.status == "pending",
        )
        .order_by(PrintJob.created_at.asc(), PrintJob.id.asc())
    )
    if db.get_bind().dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    pending_reprints = query.all()
    if not pending_reprints:
        return 0

    in_progress = (
        db.query(
            PrintJob.source_id,
            PrintJob.document_type,
            PrintJob.destination,
            PrintJob.payload_text,
        )
        .filter(
            PrintJob.restaurante_id == restaurante_id,
            PrintJob.document_type == "producao",
            PrintJob.source_type == "reimpressao",
            ~PrintJob.idempotency_key.startswith(EXPLICIT_ORDER_REPRINT_KEY_PREFIX),
            ~PrintJob.idempotency_key.startswith(EXPLICIT_MONITOR_REPRINT_KEY_PREFIX),
            PrintJob.status.in_(("claimed", "printing")),
        )
        .all()
    )
    reserved = {
        (row.source_id, row.document_type, row.destination, row.payload_text)
        for row in in_progress
    }
    suppressed = 0
    for job in pending_reprints:
        identity = (
            job.source_id, job.document_type, job.destination, job.payload_text,
        )
        if identity in reserved:
            job.status = "cancelled"
            job.claimed_at = None
            job.agent_id = None
            job.last_error = (
                "Reimpressão idêntica redundante cancelada. Uma via manual "
                "equivalente continua na fila ou já está em processamento."
            )
            suppressed += 1
        else:
            reserved.add(identity)

    if suppressed:
        db.flush()
        log.info(
            "print_reprint_backlog_coalesced restaurante_id=%s suppressed=%s",
            restaurante_id,
            suppressed,
        )
    return suppressed


def _lock_active_claimant(db: Session, agent: PrintAgentToken) -> PrintAgentToken:
    """Fence stale authenticated requests against retirement and re-read primary role."""
    locked = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.id == agent.id,
            PrintAgentToken.restaurante_id == agent.restaurante_id,
            PrintAgentToken.ativo == True,
        )
        .populate_existing()
        .with_for_update(read=True)
        .first()
    )
    if locked is None:
        raise HTTPException(
            status_code=401, detail="Token de agente inválido ou revogado",
            headers={"Retry-After": "60"},
        )
    return locked


def _routing_config(db: Session, restaurante_id: int, *, share_lock: bool = False) -> dict:
    query = db.query(Restaurante.print_destination_routing).filter(
        Restaurante.id == restaurante_id
    )
    if share_lock:
        query = query.with_for_update(read=True)
    return query.scalar() or {}


def _endpoint_options(agent: PrintAgentToken, now: datetime.datetime) -> list[dict]:
    diagnostics = agent.printer_diagnostics or {}
    if not isinstance(diagnostics, Mapping):
        return []
    reports = diagnostics.get("endpoints")
    if not isinstance(reports, list):
        return []
    usable = [
        item for item in reports
        if isinstance(item, Mapping) and isinstance(item.get("id"), str) and item["id"]
    ]
    duplicate_ids = {item["id"] for item in usable if sum(r["id"] == item["id"] for r in usable) > 1}
    state = _agent_printer_state(agent, now)
    capabilities = diagnostics.get("capabilities")
    capable = isinstance(capabilities, list) and EXPLICIT_ENDPOINT_CAPABILITY in capabilities
    endpoints = []
    for item in usable:
        if item["id"] in duplicate_ids:
            continue
        paper_width = supported_explicit_endpoint_paper_width(item)
        reason = None
        if not state["online"]:
            reason = "offline"
        elif not capable:
            reason = "capability_missing"
        elif not paper_width:
            reason = "paper_profile_unsupported"
        elif not state["printer_dispatchable"] or item.get("dispatchable") is not True:
            reason = "endpoint_not_ready"
        endpoints.append({
            "agent_id": agent.agent_id,
            "printer_endpoint_id": item["id"],
            "label": item.get("display_name") or item.get("name") or item["id"],
            "transport": item.get("transport") or "unknown",
            "online": state["online"],
            "eligible": reason is None,
            "reason": reason,
        })
    return endpoints


def _legacy_claim_filter(routes: dict) -> Any:
    return and_(
        PrintJob.printer_endpoint_id.is_(None),
        or_(
            ~PrintJob.destination.in_(list(routes)),
            PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
        ),
    )


def _claim_routing_plan(
    agent: PrintAgentToken, now: datetime.datetime, routes: dict,
    can_claim_generic: bool, explicit_endpoint: bool,
):
    legacy_agent = (
        or_(PrintJob.agent_id.is_(None), PrintJob.agent_id == agent.agent_id)
        if can_claim_generic else PrintJob.agent_id == agent.agent_id
    )
    # Historical bindings can survive policy removal. They are never made
    # generic: a retry still requires the same physically verified endpoint.
    eligible = {
        item["printer_endpoint_id"]
        for item in _endpoint_options(agent, now) if item["eligible"]
    } if explicit_endpoint else set()
    new_targets = {
        destination: pair["printer_endpoint_id"]
        for destination, pair in routes.items()
        if pair["agent_id"] == agent.agent_id and pair["printer_endpoint_id"] in eligible
    }
    new_target_filter = and_(
        PrintJob.printer_endpoint_id.is_(None),
        PrintJob.agent_id.is_(None),
        ~PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
        PrintJob.destination.in_(list(new_targets)),
    ) if new_targets else false()
    bound_target_filter = and_(
        PrintJob.printer_route_agent_id == agent.agent_id,
        PrintJob.printer_endpoint_id.in_(eligible),
    ) if eligible else false()
    claimable = or_(
        and_(_legacy_claim_filter(routes), legacy_agent),
        new_target_filter,
        bound_target_filter,
    )
    endpoint = case(
        (new_target_filter, case(new_targets, value=PrintJob.destination)),
        else_=PrintJob.printer_endpoint_id,
    ) if new_targets else PrintJob.printer_endpoint_id
    return claimable, endpoint


def _claim_pending_jobs(
    db: Session,
    agent: PrintAgentToken,
    now: datetime.datetime,
    limit: int,
    *,
    explicit_endpoint: bool = False,
) -> list[dict]:
    """Reserva atomicamente até ``limit`` trabalhos na ordem da fila."""
    safe_limit = max(1, min(limit, MAX_CLAIM_BATCH_SIZE))
    # The recovery probes are intentionally off the hot claim path. Their own
    # thresholds are five minutes / hours, so checking once per tenant every
    # 30s preserves recovery semantics while removing two write-capable queries
    # from virtually every idle poll made by installed agents.
    maintenance_ran = False
    if _should_run_print_queue_maintenance(agent.restaurante_id):
        expired_jobs = _expire_stale_unresolved_jobs(
            db,
            agent.restaurante_id,
            now,
        )
        released_jobs = _release_stuck_jobs(db, agent.restaurante_id, now)
        if expired_jobs or released_jobs:
            db.flush()
            maintenance_ran = True

    has_pending = (
        db.query(PrintJob.id)
        .filter(
            PrintJob.restaurante_id == agent.restaurante_id,
            PrintJob.status == "pending",
        )
        .first()
        is not None
    )
    if not has_pending:
        if maintenance_ran:
            queue_print_monitor_update(db, agent.restaurante_id)
            db.commit()
        return []

    agent = _lock_active_claimant(db, agent)
    coalesced_reprints = _coalesce_pending_reprints(db, agent.restaurante_id)
    can_claim_generic, role = _can_agent_claim_generic_jobs(db, agent)

    routes = _routing_config(db, agent.restaurante_id, share_lock=True).get("routes", {})
    claimable, endpoint = _claim_routing_plan(agent, now, routes, can_claim_generic, explicit_endpoint)
    if db.get_bind().dialect.name == "postgresql":
        # Lock and bind within one statement. A competing consumer cannot
        # claim the same row or alter a route while this transaction holds it.
        candidates = select(
            PrintJob.id,
            endpoint.label("bound_endpoint"),
        ).where(
            PrintJob.restaurante_id == agent.restaurante_id,
            PrintJob.status == "pending",
            claimable,
        ).order_by(PrintJob.created_at, PrintJob.id).limit(safe_limit).with_for_update(
            skip_locked=True,
        ).cte("candidates")
        jobs = PrintJob.__table__
        claimed_rows = db.execute(
            update(jobs).where(jobs.c.id == candidates.c.id).values(
                status="claimed", claimed_at=now, agent_id=agent.agent_id,
                printer_endpoint_id=candidates.c.bound_endpoint,
                printer_route_agent_id=case(
                    (candidates.c.bound_endpoint.is_not(None), agent.agent_id),
                    else_=jobs.c.printer_route_agent_id,
                ),
            ).returning(
                jobs.c.id, jobs.c.restaurante_id, jobs.c.document_type,
                jobs.c.destination, jobs.c.source_type, jobs.c.source_id,
                jobs.c.payload_text, jobs.c.attempts, jobs.c.idempotency_key,
                jobs.c.created_at, jobs.c.printer_endpoint_id,
            )
        ).mappings().all()
        ordered_rows = sorted(
            claimed_rows,
            key=lambda row: _as_utc(row["created_at"]) or now,
        )
        payload = [
            _claimed_job_payload(row, now)
            for row in ordered_rows
        ]
        _log_claim_batch(agent, payload, role=role)
        if claimed_rows or maintenance_ran or coalesced_reprints:
            queue_print_monitor_update(db, agent.restaurante_id)
            db.commit()
        return payload

    # SQLite é usado nos testes e no desenvolvimento. Cada UPDATE continua
    # condicional para preservar a exclusividade de dois agentes concorrentes.
    claimed_jobs: list[dict] = []
    while len(claimed_jobs) < safe_limit:
        candidate = (
            db.query(PrintJob.id, endpoint.label("bound_endpoint"))
            .filter(
                PrintJob.restaurante_id == agent.restaurante_id,
                PrintJob.status == "pending",
                claimable,
            )
            .order_by(PrintJob.created_at, PrintJob.id)
            .first()
        )
        if not candidate:
            break

        rows_updated = (
            db.query(PrintJob)
            .filter(
                PrintJob.id == candidate[0],
                PrintJob.restaurante_id == agent.restaurante_id,
                PrintJob.status == "pending",
            )
            .update(
                {
                    "status": "claimed",
                    "claimed_at": now,
                    "agent_id": agent.agent_id,
                    "printer_endpoint_id": candidate.bound_endpoint,
                    "printer_route_agent_id": agent.agent_id if candidate.bound_endpoint else None,
                },
                synchronize_session=False,
            )
        )
        if not rows_updated:
            db.expire_all()
            continue
        job = (
            db.query(PrintJob)
            .filter(
                PrintJob.id == candidate[0],
                PrintJob.restaurante_id == agent.restaurante_id,
            )
            .first()
        )
        claimed_jobs.append(_claimed_job_payload(job, now))

    _log_claim_batch(agent, claimed_jobs, role=role)
    if claimed_jobs or maintenance_ran or coalesced_reprints:
        queue_print_monitor_update(db, agent.restaurante_id)
        db.commit()
    return claimed_jobs


async def _prefilter_agent_token_hash(
    request: Request = None,
    x_agent_token: Optional[str] = Header(None, alias="X-Agent-Token"),
    authorization: Optional[str] = Header(None),
) -> str:
    """Rejeita tokens ausentes ou inválidos em cache antes de abrir sessão DB."""
    client_ip, user_agent = _extract_client_info(request)
    raw_token = x_agent_token
    if not raw_token and authorization:
        parts = authorization.split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            raw_token = parts[1]

    if not raw_token:
        log.warning(
            "print_agent_auth_rejected reason=missing_token client_ip=%s user_agent=%s",
            client_ip,
            user_agent,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de agente não fornecido no cabeçalho X-Agent-Token",
            headers={"Retry-After": "60"},
        )

    computed_hash = hash_token(raw_token.strip())
    if _invalid_agent_token_is_cached(computed_hash):
        _log_cached_invalid_agent_token()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de agente inválido ou revogado",
            headers={"Retry-After": "60"},
        )
    return computed_hash


def get_current_agent(
    request: Request = None,
    x_agent_token: Optional[str] = Header(None, alias="X-Agent-Token"),
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> PrintAgentToken:
    """
    Dependency de autenticação do Agent Token.
    Extrai o token do cabeçalho 'X-Agent-Token' ou 'Authorization: Bearer <token>'.
    Valida o hash no banco e vincula a sessão ao restaurante do agente.

    O ``last_seen_at`` é atualizado apenas no heartbeat explícito; consultas de
    fila ociosa não precisam gerar uma escrita no banco a cada polling.
    """
    client_ip, user_agent = _extract_client_info(request)
    raw_token = x_agent_token
    if not raw_token and authorization:
        parts = authorization.split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            raw_token = parts[1]

    if not raw_token:
        log.warning(
            "print_agent_auth_rejected reason=missing_token client_ip=%s user_agent=%s",
            client_ip,
            user_agent,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de agente não fornecido no cabeçalho X-Agent-Token",
            headers={"Retry-After": "60"},
        )

    computed_hash = hash_token(raw_token.strip())
    token_prefix = computed_hash[:8]
    if _invalid_agent_token_is_cached(computed_hash):
        _log_cached_invalid_agent_token()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de agente inválido ou revogado",
            headers={"Retry-After": "60"},
        )

    # Lock only heartbeat's already-required identity read. It may deliver a
    # local command, so a retirement must win or observe the new heartbeat;
    # read-only endpoints and idle claims keep their existing query shape.
    locks_for_heartbeat = bool(
        request is not None
        and getattr(request.scope.get("route"), "name", None) == "agent_heartbeat"
    )

    def load_identity(token_id: str) -> PrintAgentToken | None:
        query = db.query(PrintAgentToken).filter(
            PrintAgentToken.id == token_id,
            PrintAgentToken.token_hash == computed_hash,
            PrintAgentToken.ativo == True,
        )
        return (query.with_for_update() if locks_for_heartbeat else query).first()

    cached_identity = _get_cached_agent_token_tenant(computed_hash)
    if cached_identity is not None:
        cached_token_id, cached_restaurante_id = cached_identity
        bind_session_to_tenant(db, cached_restaurante_id)
        current_restaurante_id.set(cached_restaurante_id)
        agent_record = load_identity(cached_token_id)
        if agent_record is not None:
            try:
                _ensure_agent_device_not_revoked(
                    db, agent_record, computed_hash, load_full_device=locks_for_heartbeat,
                )
                yield agent_record
            finally:
                current_restaurante_id.set(None)
            return

        # Cache miss (token revogado, rotacionado ou recriado): limpa hint e
        # revalida pelo caminho frio antes de concluir 401.
        _forget_agent_token_tenant(computed_hash)
        if db.in_transaction():
            db.rollback()
        db.restaurante_id = None
        current_restaurante_id.set(None)

    if db.get_bind().dialect.name == "postgresql":
        identity = db.execute(
            text(
                "SELECT id, restaurante_id "
                "FROM koma_internal.auth_print_agent(:token_hash)"
            ),
            {"token_hash": computed_hash},
        ).mappings().first()
    else:
        # O hash do agente é a credencial que descobre o tenant. Uma consulta
        # ORM aqui herdaria o tenant da requisição anterior nos ambientes de
        # teste/local e poderia rejeitar um agente válido de outro restaurante.
        identity = db.execute(
            text(
                "SELECT id, restaurante_id "
                "FROM print_agent_tokens "
                "WHERE token_hash = :token_hash AND ativo = 1 "
                "LIMIT 1"
            ),
            {"token_hash": computed_hash},
        ).mappings().first()

    if not identity:
        log.warning(
            "print_agent_auth_rejected reason=unknown_or_revoked_token token_prefix=%s client_ip=%s user_agent=%s",
            token_prefix,
            client_ip,
            user_agent,
        )
        _forget_agent_token_tenant(computed_hash)
        _remember_invalid_agent_token(computed_hash)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de agente inválido ou revogado",
            headers={"Retry-After": "60"},
        )

    _forget_invalid_agent_token(computed_hash)
    token_id = str(identity["id"])
    restaurante_id = int(identity["restaurante_id"])
    bind_session_to_tenant(db, restaurante_id)
    current_restaurante_id.set(restaurante_id)
    try:
        agent_record = load_identity(token_id)
        if not agent_record:
            # A lookup SECURITY DEFINER encontrou uma credencial ativa, mas
            # a segunda verificação tenant-scoped não conseguiu validá-la.
            # Pode ser uma corrida com revogação ou uma inconsistência de RLS;
            # não declarar o token inválido nem causar perda do arquivo local.
            # Na próxima tentativa, a lookup autoritativa decide novamente.
            log.warning(
                "print_agent_auth_rejected reason=tenant_validation_failed token_prefix=%s client_ip=%s user_agent=%s",
                token_prefix,
                client_ip,
                user_agent,
            )
            _forget_agent_token_tenant(computed_hash)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Autenticação do agente temporariamente indisponível",
                headers={"Retry-After": "5"},
            )

        _ensure_agent_device_not_revoked(
            db, agent_record, computed_hash, load_full_device=locks_for_heartbeat,
        )
        _remember_agent_token_tenant(computed_hash, token_id, restaurante_id)
        yield agent_record
    finally:
        # Dependencies sync com ``yield`` podem entrar/sair em contextos AnyIO
        # distintos; Token.reset() não é válido entre esses contextos.
        current_restaurante_id.set(None)

# --- SCHEMAS ---
class PrintDestinationRouteRequest(BaseModel):
    destination: Literal["COZINHA", "BAR", "FECHAMENTO", "ENTREGA"]
    agent_id: str = Field(min_length=1, max_length=200)
    printer_endpoint_id: str = Field(min_length=1, max_length=120)


class PrintDestinationRoutesRequest(BaseModel):
    revision: int = Field(ge=0)
    routes: list[PrintDestinationRouteRequest] = Field(max_length=len(AVAILABLE_PRINT_DESTINATIONS))


class RegisterAgentRequest(BaseModel):
    agent_id: str
    is_primary: Optional[bool] = None

class SetPrimaryAgentRequest(BaseModel):
    agent_id: str = Field(min_length=1, max_length=200)

class TransferPrimaryAgentRequest(SetPrimaryAgentRequest):
    previous_agent_id: str = Field(min_length=1, max_length=200)
    old_agent_stopped_and_queue_checked: Literal[True]
    no_other_print_routes_on_previous_agent: Literal[True]


class ClaimJobResponse(BaseModel):
    id: str
    restaurante_id: int
    document_type: str
    destination: str
    source_type: str
    source_id: str
    payload_text: str
    idempotency_key: str

class CompleteJobRequest(BaseModel):
    printer_name: Optional[str] = "Padrão"


class CompleteJobItem(BaseModel):
    job_id: str = Field(min_length=1, max_length=100)
    printer_name: Optional[str] = Field(
        default="Padrão",
        max_length=200,
    )


class CompleteJobsRequest(BaseModel):
    jobs: List[CompleteJobItem] = Field(
        min_length=1,
        max_length=MAX_CLAIM_BATCH_SIZE,
    )


class ReleaseJobsRequest(BaseModel):
    job_ids: List[str] = Field(
        min_length=1,
        max_length=MAX_CLAIM_BATCH_SIZE,
    )


class DetectedPrinterReport(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    connection: Literal["usb", "bluetooth", "network", "unknown"] = "unknown"
    uri: Optional[str] = Field(default=None, max_length=300)
    address: Optional[str] = Field(default=None, max_length=80)
    cups_queue: Optional[str] = Field(default=None, max_length=200)
    is_default: bool = False
    available: bool = False
    present: bool = False
    configured: bool = False
    paired: bool = False
    trusted: bool = False
    connected: bool = False
    spp: bool = False
    dispatchable: Optional[bool] = None
    detected_paper_width_mm: Optional[Literal[58, 80]] = None
    paper_detection_source: Optional[Literal["model_hint", "unknown"]] = None


class PrinterEndpointReport(BaseModel):
    id: str = Field(min_length=1, max_length=120)
    name: str = Field(min_length=1, max_length=200)
    display_name: Optional[str] = Field(default=None, max_length=200)
    transport: str = Field(default="unknown", max_length=50)
    address: Optional[str] = Field(default=None, max_length=300)
    protocol: Optional[str] = Field(default="escpos", max_length=50)
    dispatchable: Optional[bool] = None
    options: Optional[dict] = Field(default_factory=dict)


class PrinterDiagnosticsReport(BaseModel):
    agent_version: Optional[str] = Field(default=None, max_length=40)
    adapter: str = Field(default="unknown", max_length=80)
    platform: str = Field(default="unknown", max_length=40)
    printers: List[DetectedPrinterReport] = Field(
        default_factory=list,
        max_length=10,
    )
    endpoints: List[PrinterEndpointReport] = Field(
        default_factory=list,
        max_length=20,
    )
    destinations: Optional[dict] = Field(default_factory=dict)
    default_printer: Optional[str] = Field(default=None, max_length=200)
    error: Optional[str] = Field(default=None, max_length=300)
    capabilities: List[Literal["connect_usb", "test_bluetooth", "explicit_print_endpoint"]] = Field(
        default_factory=list,
        max_length=10,
    )


class HeartbeatRequest(BaseModel):
    diagnostics: Optional[PrinterDiagnosticsReport] = None
    app_name: Optional[str] = Field(default=None, max_length=64)
    app_version: Optional[str] = Field(default=None, max_length=64)
    os_family: Optional[str] = Field(default=None, max_length=32)
    os_version: Optional[str] = Field(default=None, max_length=64)
    protocol_version: Optional[int] = Field(default=None, ge=1, le=20)
    device_uid: Optional[str] = Field(default=None, max_length=128)
    capabilities: Optional[List[str]] = Field(default=None, max_length=32)
    applied_config_rev: Optional[int] = Field(default=None, ge=0)
    applied_config_hash: Optional[str] = Field(default=None, max_length=64)


class RemoteCommandCompleteRequest(BaseModel):
    success: bool
    result_code: str = Field(min_length=1, max_length=64)
    result_message: str = Field(min_length=1, max_length=1000)
    evidence: Optional[dict] = Field(default_factory=dict)
    requires_local_confirmation: bool = False
    diagnostics: Optional[PrinterDiagnosticsReport] = None


class ConnectUsbPrinterRequest(BaseModel):
    agent_id: str = Field(min_length=1, max_length=200)
    printer_name: Optional[str] = Field(default=None, max_length=200)
    printer_uri: Optional[str] = Field(default=None, max_length=300)


class TestBluetoothPrinterRequest(BaseModel):
    agent_id: str = Field(min_length=1, max_length=200)
    printer_name: Optional[str] = Field(default=None, max_length=200)
    printer_uri: Optional[str] = Field(default=None, max_length=300)


class CompleteAgentCommandRequest(BaseModel):
    success: bool
    code: str = Field(min_length=1, max_length=80)
    message: str = Field(min_length=1, max_length=300)
    printer_name: Optional[str] = Field(default=None, max_length=200)
    diagnostics: Optional[PrinterDiagnosticsReport] = None


class FailJobRequest(BaseModel):
    error: str
    failure_kind: Literal["legacy", "transport_uncertain"] = "legacy"


class RetryJobsRequest(BaseModel):
    job_ids: List[str] = Field(min_length=1, max_length=50)

class InjectJobRequest(BaseModel):
    """Injeção manual de PrintJob — disponível apenas para admin/gerente (JWT)."""
    restaurante_id: Optional[int] = None  # compatibilidade; deve coincidir com o tenant autenticado
    document_type: str = "producao"
    destination: str = "COZINHA"
    source_type: str = "pedido"
    source_id: str = "manual"
    payload_text: str
    idempotency_key: Optional[str] = None

# --- ENDPOINTS ---


@router.get("/monitor", summary="Monitorar agentes e fila de impressão")
def get_print_monitor(
    limit: int = Query(
        default=PRINT_HISTORY_VISIBLE_LIMIT,
        ge=1,
        le=PRINT_HISTORY_VISIBLE_LIMIT,
    ),
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    """
    Retorna a saúde da impressão do restaurante autenticado.

    O status ``printed`` confirma que o sistema operacional aceitou o trabalho
    no CUPS/Spooler. Impressoras térmicas genéricas não fornecem confirmação
    confiável de que o papel saiu fisicamente; o painel deixa essa limitação
    explícita em vez de apresentar uma garantia inexistente.
    """
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(
            status_code=400,
            detail="Restaurante não selecionado",
        )

    now = datetime.datetime.now(datetime.timezone.utc)
    expired_jobs = _expire_stale_unresolved_jobs(db, rest_id, now)
    if expired_jobs:
        db.commit()
    day_start, day_end, history_date = _print_history_day_bounds(now)
    delay_cutoff = now - datetime.timedelta(
        seconds=PRINT_DELAY_THRESHOLD_SECONDS
    )
    retry_cutoff = print_retry_cutoff(now)

    agents = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == rest_id,
            PrintAgentToken.ativo == True,
        )
        .order_by(PrintAgentToken.last_seen_at.desc())
        .all()
    )

    unresolved_rows = (
        db.query(
            PrintJob.status,
            PrintJob.source_type,
            PrintJob.idempotency_key,
            PrintJob.created_at,
        )
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
        )
        .all()
    )
    status_counts: dict[str, int] = {}
    queue_origins = {
        "automatic": 0,
        "manual": 0,
        "manual_reprint": 0,
        "test": 0,
    }
    delayed_count = 0
    oldest_unresolved: Optional[datetime.datetime] = None
    for job_status, source_type, idempotency_key, created_at in unresolved_rows:
        status_counts[job_status] = status_counts.get(job_status, 0) + 1
        origin = _print_job_origin(
            {
                "source_type": source_type,
                "idempotency_key": idempotency_key,
            }
        )
        queue_origins[origin["kind"]] += 1
        created_utc = _as_utc(created_at)
        if created_utc is not None:
            if created_utc <= delay_cutoff:
                delayed_count += 1
            if oldest_unresolved is None or created_utc < oldest_unresolved:
                oldest_unresolved = created_utc

    actionable_failure = actionable_print_failure(retry_cutoff)
    failed_on_history_day = and_(
        PrintJob.created_at >= day_start,
        PrintJob.created_at < day_end,
    )
    active_failures, failed_today = (
        db.query(
            func.count(case((actionable_failure, PrintJob.id))),
            func.count(case((failed_on_history_day, PrintJob.id))),
        )
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.status == "failed",
            or_(actionable_failure, failed_on_history_day),
        )
        .one()
    )

    history_jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.created_at >= day_start,
            PrintJob.created_at < day_end,
            PrintJob.status.in_(TERMINAL_JOB_STATUSES),
        )
        .order_by(PrintJob.created_at.desc())
        .limit(limit)
        .all()
    )
    if unresolved_rows:
        compatibility_jobs = (
            db.query(PrintJob)
            .filter(
                PrintJob.restaurante_id == rest_id,
                PrintJob.created_at >= day_start,
                PrintJob.created_at < day_end,
            )
            .order_by(PrintJob.created_at.desc())
            .limit(limit)
            .all()
        )
    else:
        compatibility_jobs = history_jobs
    queue_jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            or_(
                PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
                actionable_failure,
            ),
        )
        .order_by(
            case((PrintJob.status == "failed", 1), else_=0),
            PrintJob.created_at.asc(),
            PrintJob.id.asc(),
        )
        .limit(PRINT_QUEUE_VISIBLE_LIMIT)
        .all()
    )
    latest_spooler_success = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.status == "printed",
            PrintJob.created_at >= day_start,
            PrintJob.created_at < day_end,
        )
        .order_by(
            PrintJob.printed_at.desc().nullslast(),
            PrintJob.created_at.desc(),
        )
        .first()
    )

    active_agents_count = len(agents)
    primary_agent_ids = {
        agent.id for agent in agents if bool(getattr(agent, "is_primary", False))
    }
    agent_payload = []
    expired_command = False
    for agent in agents:
        expired_command = (
            _expire_stale_agent_command(agent, now)
            or expired_command
        )
        last_seen = _as_utc(agent.last_seen_at)
        printer_state = _agent_printer_state(agent, now)
        is_online = printer_state["online"]
        is_primary = bool(getattr(agent, "is_primary", False))
        has_other_primary = any(
            pid != agent.id for pid in primary_agent_ids
        )
        _, agent_role = _resolve_agent_claim_role(
            is_primary=is_primary,
            has_other_primary=has_other_primary,
            active_agents_count=active_agents_count,
            restaurante_id=rest_id,
            agent_id=agent.agent_id,
            log_warning_on_unassigned=False,
        )
        agent_payload.append(
            {
                "agent_id": agent.agent_id,
                "is_primary": is_primary,
                "role": agent_role,
                "online": is_online,
                "last_seen_at": last_seen.isoformat() if last_seen else None,
                "seconds_since_heartbeat": _age_seconds(last_seen, now),
                "diagnostics_fresh": printer_state["diagnostics_fresh"],
                "diagnostics_age_seconds": printer_state[
                    "diagnostics_age_seconds"
                ],
                "physical_printer_present": printer_state[
                    "physical_printer_present"
                ],
                "printer_ready": printer_state["printer_ready"],
                "ready_printer_count": printer_state[
                    "ready_printer_count"
                ],
                "supports_usb_commands": printer_state[
                    "supports_usb_commands"
                ],
                "supports_bluetooth_test": printer_state[
                    "supports_bluetooth_test"
                ],
                "has_multiple_print_queues": _agent_has_multiple_print_queues(agent),
                "printer_diagnostics": agent.printer_diagnostics,
                "diagnostics_updated_at": (
                    _as_utc(agent.diagnostics_updated_at).isoformat()
                    if agent.diagnostics_updated_at
                    else None
                ),
                "pending_command": agent.pending_command,
                "command_requested_at": (
                    _as_utc(agent.command_requested_at).isoformat()
                    if agent.command_requested_at
                    else None
                ),
                "last_command_result": agent.last_command_result,
                "command_completed_at": (
                    _as_utc(agent.command_completed_at).isoformat()
                    if agent.command_completed_at
                    else None
                ),
            }
        )
    if expired_command:
        db.commit()

    targeted_history_agents = {
        job.agent_id for job in (*compatibility_jobs, *history_jobs, *queue_jobs)
        if job.status == "failed" and job.source_type in TARGETED_TEST_PRINT_SOURCE_TYPES
        and job.agent_id
    }
    retired_agent_ids = {row[0] for row in db.query(PrintAgentToken.agent_id).filter(
        PrintAgentToken.restaurante_id == rest_id, PrintAgentToken.ativo == False,
        PrintAgentToken.agent_id.in_(targeted_history_agents),
    )} if targeted_history_agents else set()

    def serialize_job(job: PrintJob) -> dict:
        created_at = _as_utc(job.created_at)
        claimed_at = _as_utc(job.claimed_at)
        printed_at = _as_utc(job.printed_at)
        age_seconds = _age_seconds(created_at, now)
        is_delayed = bool(
            job.status in UNRESOLVED_JOB_STATUSES
            and age_seconds is not None
            and age_seconds >= PRINT_DELAY_THRESHOLD_SECONDS
        )
        accepted_by_spooler = job.status == "printed"
        reference = _print_job_reference(job)
        origin = _print_job_origin(job)
        recovery_window_open = created_at is not None and created_at >= retry_cutoff

        return {
                "id": job.id,
                "document_type": job.document_type,
                "destination": job.destination,
                "source_type": job.source_type,
                "source_id": job.source_id,
                "origin_kind": origin["kind"],
                "origin_label": origin["label"],
                "reference": reference["label"],
                "order_number": reference["order_number"],
                "table_number": reference["table_number"],
                "status": job.status,
                "display_status": (
                    "spooler_accepted"
                    if accepted_by_spooler
                    else "failed_archived"
                    if job.status == "failed" and (not recovery_window_open or not job.payload_text)
                    else "expired"
                    if (
                        job.status == "cancelled"
                        and (job.last_error or "").startswith("Expirado")
                    )
                    else job.status
                ),
                "accepted_by_spooler": accepted_by_spooler,
                "physical_confirmation": (
                    "not_available" if accepted_by_spooler else None
                ),
                "attempts": job.attempts,
                "agent_id": job.agent_id,
                "printer_name": job.printer_name,
                "last_error": job.last_error,
                "created_at": created_at.isoformat() if created_at else None,
                "claimed_at": claimed_at.isoformat() if claimed_at else None,
                "printed_at": printed_at.isoformat() if printed_at else None,
                "age_seconds": age_seconds,
                "delayed": is_delayed,
                "is_reprint": origin["kind"] == "manual_reprint",
                "can_reprint": (
                    job.status in {"printed", "spooler_accepted", "failed", "cancelled"}
                    and bool(job.payload_text)
                    and (job.status != "failed" or recovery_window_open)
                    and job.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES
                ),
                "can_retry": (
                    job.status == "failed"
                    and recovery_window_open
                    and bool(job.payload_text)
                    and job.source_type not in RETIRED_TEST_PRINT_SOURCE_TYPES
                    and (job.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES
                         or job.agent_id not in retired_agent_ids)
                ),
            }

    job_payload = [serialize_job(job) for job in compatibility_jobs]
    history_payload = [serialize_job(job) for job in history_jobs]
    queue_payload = [serialize_job(job) for job in queue_jobs]

    latest_success_payload = None
    if latest_spooler_success:
        latest_printed_at = _as_utc(latest_spooler_success.printed_at)
        latest_reference = _print_job_reference(latest_spooler_success)
        latest_success_payload = {
            "job_id": latest_spooler_success.id,
            "reference": latest_reference["label"],
            "printer_name": latest_spooler_success.printer_name,
            "printed_at": (
                latest_printed_at.isoformat()
                if latest_printed_at
                else None
            ),
            "age_seconds": _age_seconds(latest_printed_at, now),
        }

    return {
        "restaurante_id": int(rest_id),
        "generated_at": now.isoformat(),
        "history_date": history_date,
        "history_limit": PRINT_HISTORY_VISIBLE_LIMIT,
        "queue_limit": PRINT_QUEUE_VISIBLE_LIMIT,
        "history_timezone": str(PRINT_HISTORY_TIMEZONE),
        "online_threshold_seconds": AGENT_ONLINE_THRESHOLD_SECONDS,
        "command_timeout_seconds": AGENT_COMMAND_TIMEOUT_SECONDS,
        "delay_threshold_seconds": PRINT_DELAY_THRESHOLD_SECONDS,
        "max_unresolved_age_seconds": PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS,
        "failed_retry_window_seconds": PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS,
        "expired_jobs": expired_jobs,
        "physical_completion_tracking": False,
        "agents": agent_payload,
        "latest_spooler_success": latest_success_payload,
        "summary": {
            "online_agents": sum(
                1 for agent in agent_payload if agent["online"]
            ),
            "active_agents": len(agent_payload),
            "has_primary_agent": any(
                agent["is_primary"] for agent in agent_payload
            ),
            "primary_agent_id": next(
                (agent["agent_id"] for agent in agent_payload if agent["is_primary"]),
                None,
            ),
            "ready_printers": sum(
                agent["ready_printer_count"]
                for agent in agent_payload
            ),
            "queue_origins": queue_origins,
            "printer_ready": any(
                agent["printer_ready"]
                for agent in agent_payload
            ),
            "pending": status_counts.get("pending", 0),
            "claimed": status_counts.get("claimed", 0),
            "printing": status_counts.get("printing", 0),
            "failed": active_failures,
            "failed_today": failed_today,
            "delayed": delayed_count,
            "oldest_unresolved_seconds": _age_seconds(
                oldest_unresolved,
                now,
            ),
        },
        "jobs": job_payload,
        "history_jobs": history_payload,
        "queue_jobs": queue_payload,
    }


@router.get("/simulator/sources", summary="Listar payloads recentes para o simulador")
def list_print_simulator_sources(
    limit: int = Query(default=10, ge=1, le=20),
    current_user = Depends(require_internal_print_simulator_user),
    db: Session = Depends(get_db),
):
    """Expõe somente metadados de jobs recentes que ainda conservam payload.

    É uma leitura tenant-scoped para a bancada de simulação. Não reserva,
    reabre, reimprime ou altera PrintJob.
    """
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(status_code=400, detail="Restaurante não selecionado")

    jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.payload_text != "",
        )
        .order_by(PrintJob.created_at.desc(), PrintJob.id.desc())
        .limit(limit)
        .all()
    )

    return {
        "items": [
            {
                "id": job.id,
                "reference": _print_job_reference(job)["label"],
                "document_type": job.document_type,
                "destination": job.destination,
                "source_type": job.source_type,
                "source_id": job.source_id,
                "origin_kind": _print_job_origin(job)["kind"],
                "origin_label": _print_job_origin(job)["label"],
                "status": job.status,
                "created_at": (
                    _as_utc(job.created_at).isoformat()
                    if job.created_at
                    else None
                ),
            }
            for job in jobs
        ]
    }


@router.get(
    "/simulator/agent-feed",
    summary="Observar novos PrintJobs sem reservá-los",
)
def get_print_simulator_agent_feed(
    after_created_at: Optional[str] = Query(default=None, max_length=64),
    after_id: str = Query(default="", max_length=100),
    limit: int = Query(default=10, ge=1, le=20),
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Feed read-only para a simulação sombra do agente local.

    A primeira chamada sem cursor apenas ancora o relógio do servidor. Chamadas
    seguintes devolvem PrintJobs criados depois do cursor, sem claim, sem mudar
    status e sem tocar no spooler. O agente já é tenant-scoped pela credencial.
    """
    observed_at = datetime.datetime.now(datetime.timezone.utc)

    if not after_created_at:
        return {
            "observed_at": observed_at.isoformat(),
            "cursor": {
                "created_at": observed_at.isoformat(),
                "id": "",
            },
            "items": [],
        }

    try:
        cursor_at = datetime.datetime.fromisoformat(
            after_created_at.replace("Z", "+00:00")
        )
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cursor temporal do simulador inválido.",
        ) from exc
    cursor_at = _as_utc(cursor_at)
    cursor_id = str(after_id or "")

    jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == agent.restaurante_id,
            PrintJob.payload_text != "",
            or_(
                PrintJob.created_at > cursor_at,
                and_(
                    PrintJob.created_at == cursor_at,
                    PrintJob.id > cursor_id,
                ),
            ),
        )
        .order_by(PrintJob.created_at.asc(), PrintJob.id.asc())
        .limit(limit)
        .all()
    )

    items = []
    for job in jobs:
        created_at = _as_utc(job.created_at)
        claimed_at = _as_utc(job.claimed_at)
        printed_at = _as_utc(job.printed_at)
        reference = _print_job_reference(job)
        items.append(
            {
                "id": job.id,
                "reference": reference["label"],
                "document_type": job.document_type,
                "destination": job.destination,
                "source_type": job.source_type,
                "source_id": job.source_id,
                "status": job.status,
                "payload_text": job.payload_text,
                "created_at": created_at.isoformat() if created_at else None,
                "claimed_at": claimed_at.isoformat() if claimed_at else None,
                "printed_at": printed_at.isoformat() if printed_at else None,
                "queue_latency_ms": (
                    _queue_latency_ms(created_at, claimed_at)
                    if created_at and claimed_at
                    else None
                ),
                "server_observed_latency_ms": (
                    max(
                        0,
                        round(
                            (observed_at - created_at).total_seconds() * 1000
                        ),
                    )
                    if created_at
                    else None
                ),
                "physical_completion_tracking": False,
            }
        )

    if jobs:
        last_job = jobs[-1]
        last_created_at = _as_utc(last_job.created_at) or observed_at
        next_cursor = {
            "created_at": last_created_at.isoformat(),
            "id": str(last_job.id),
        }
    else:
        next_cursor = {
            "created_at": cursor_at.isoformat(),
            "id": cursor_id,
        }

    return {
        "observed_at": observed_at.isoformat(),
        "cursor": next_cursor,
        "items": items,
    }


@router.get(
    "/simulator/sources/{job_id}",
    summary="Ler payload exato de um PrintJob para simulação",
)
def get_print_simulator_source(
    job_id: str,
    current_user = Depends(require_internal_print_simulator_user),
    db: Session = Depends(get_db),
):
    """Retorna o payload persistido sem produzir efeitos na fila ou no hardware."""
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(status_code=400, detail="Restaurante não selecionado")

    job = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.id == job_id,
        )
        .first()
    )
    if not job or not job.payload_text:
        raise HTTPException(
            status_code=404,
            detail="PrintJob não encontrado ou payload já compactado.",
        )

    claimed_at = _as_utc(job.claimed_at)
    created_at = _as_utc(job.created_at)
    printed_at = _as_utc(job.printed_at)
    return {
        "id": job.id,
        "reference": _print_job_reference(job)["label"],
        "document_type": job.document_type,
        "destination": job.destination,
        "source_type": job.source_type,
        "source_id": job.source_id,
        "origin_kind": _print_job_origin(job)["kind"],
        "origin_label": _print_job_origin(job)["label"],
        "status": job.status,
        "payload_text": job.payload_text,
        "created_at": created_at.isoformat() if created_at else None,
        "claimed_at": claimed_at.isoformat() if claimed_at else None,
        "printed_at": printed_at.isoformat() if printed_at else None,
        "queue_latency_ms": (
            _queue_latency_ms(created_at, claimed_at)
            if created_at and claimed_at
            else None
        ),
        "physical_completion_tracking": False,
    }


@router.post(
    "/actions/connect-usb",
    summary="Pedir ao agente local para conectar uma impressora USB",
)
def request_usb_printer_connection(
    req: ConnectUsbPrinterRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(
        require_permission("impressao:administrar")
    ),
    db: Session = Depends(get_db),
):
    """
    Enfileira um comando curto para o serviço local já pareado.

    O navegador não toca no USB nem no Spooler. O Kôma Print recebe o comando
    no heartbeat, procura somente hardware USB físico e executa a configuração
    local com o adaptador da plataforma.
    """
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(
            status_code=400,
            detail="Restaurante não selecionado",
        )

    agent = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == rest_id,
            PrintAgentToken.ativo == True,
            PrintAgentToken.agent_id == req.agent_id.strip(),
        )
        .with_for_update()
        .first()
    )
    if not agent:
        raise HTTPException(
            status_code=404,
            detail=(
                "A impressão não está configurada neste computador. "
                "Contate o suporte para concluir a preparação inicial."
            ),
        )

    now = datetime.datetime.now(datetime.timezone.utc)
    printer_state = _agent_printer_state(agent, now)
    if not printer_state["online"]:
        raise HTTPException(
            status_code=409,
            detail=(
                "A impressão está temporariamente indisponível neste "
                "computador. Tente novamente."
            ),
        )
    if not printer_state["supports_usb_commands"]:
        raise HTTPException(
            status_code=409,
            detail=(
                "Não foi possível preparar a conexão USB neste computador. "
                "Tente novamente; se continuar, contate o suporte."
            ),
        )

    _expire_stale_agent_command(agent, now)
    pending_age = _age_seconds(agent.command_requested_at, now)
    if (
        isinstance(agent.pending_command, Mapping)
        and pending_age is not None
        and pending_age <= AGENT_COMMAND_TIMEOUT_SECONDS
    ):
        raise HTTPException(
            status_code=409,
            detail="Este computador já está procurando uma impressora USB.",
        )

    command_id = f"usb_{secrets.token_urlsafe(12)}"
    command = {
        "id": command_id,
        "action": "connect_usb",
        "printer_name": (req.printer_name or "").strip() or None,
        "printer_uri": (req.printer_uri or "").strip() or None,
        "requested_at": now.isoformat(),
    }
    agent.pending_command = command
    agent.command_requested_at = now
    agent.last_command_result = None
    agent.command_completed_at = None
    db.commit()
    _schedule_print_monitor_refresh(background_tasks, rest_id)

    return {
        "status": "queued",
        "agent_id": agent.agent_id,
        "command": command,
    }


@router.post(
    "/actions/test-bluetooth",
    summary="Pedir ao agente local um teste explícito em impressora Bluetooth",
)
def request_bluetooth_printer_test(
    req: TestBluetoothPrinterRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(
        require_permission("impressao:administrar")
    ),
    db: Session = Depends(get_db),
):
    """
    Enfileira um teste local isolado para uma impressora Bluetooth SPP.

    Esta ação não torna Bluetooth o transporte padrão e não libera PrintJobs
    Bluetooth. USB/CUPS continua sendo o caminho operacional principal.
    """
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(
            status_code=400,
            detail="Restaurante não selecionado",
        )

    agent = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == rest_id,
            PrintAgentToken.ativo == True,
            PrintAgentToken.agent_id == req.agent_id.strip(),
        )
        .with_for_update()
        .first()
    )
    if not agent:
        raise HTTPException(
            status_code=404,
            detail=(
                "A impressão não está configurada neste computador. "
                "Contate o suporte para concluir a preparação inicial."
            ),
        )

    now = datetime.datetime.now(datetime.timezone.utc)
    printer_state = _agent_printer_state(agent, now)
    if not printer_state["online"]:
        raise HTTPException(
            status_code=409,
            detail=(
                "A impressão está temporariamente indisponível neste "
                "computador. Tente novamente."
            ),
        )
    if not printer_state["supports_bluetooth_test"]:
        raise HTTPException(
            status_code=409,
            detail=(
                "Este computador ainda não está preparado para testar "
                "impressoras Bluetooth pelo Kôma."
            ),
        )

    _expire_stale_agent_command(agent, now)
    pending_age = _age_seconds(agent.command_requested_at, now)
    if (
        isinstance(agent.pending_command, Mapping)
        and pending_age is not None
        and pending_age <= AGENT_COMMAND_TIMEOUT_SECONDS
    ):
        raise HTTPException(
            status_code=409,
            detail="Este computador já está executando uma ação de impressão.",
        )

    command_id = f"bt_{secrets.token_urlsafe(12)}"
    command = {
        "id": command_id,
        "action": "test_bluetooth",
        "printer_name": (req.printer_name or "").strip() or None,
        "printer_uri": (req.printer_uri or "").strip() or None,
        "requested_at": now.isoformat(),
    }
    agent.pending_command = command
    agent.command_requested_at = now
    agent.last_command_result = None
    agent.command_completed_at = None
    db.commit()
    _schedule_print_monitor_refresh(background_tasks, rest_id)

    return {
        "status": "queued",
        "agent_id": agent.agent_id,
        "command": command,
    }


@router.post("/jobs/inject", summary="Injetar PrintJob manualmente (admin)")
def inject_print_job(
    req: InjectJobRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db)
):
    """
    Enfileira um PrintJob manualmente para testes ou reimpressões administrativas.
    Requer autenticação de usuário (JWT). Apenas admin/gerente.

    O restaurante_id vem exclusivamente da sessão autenticada. O campo legado
    no body é aceito apenas quando coincide com o tenant do usuário.
    """
    from ..database import current_restaurante_id as _ctx_rid

    rest_id = (
        _ctx_rid.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id or not isinstance(rest_id, int) or rest_id <= 0:
        raise HTTPException(
            status_code=400,
            detail=(
                "restaurante_id não pôde ser determinado a partir da sessão autenticada."
            )
        )
    if req.restaurante_id is not None and req.restaurante_id != rest_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Não é permitido injetar impressão em outro restaurante."
        )

    is_test_print = (
        req.source_type.strip().casefold().startswith("teste")
        or "TESTE REAL DO KÔMA PRINT" in req.payload_text.upper()
    )
    if is_test_print and not _restaurant_has_dispatchable_printer(
        db,
        rest_id,
        datetime.datetime.now(datetime.timezone.utc),
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Teste não enviado: nenhuma impressora física está "
                "conectada e pronta."
            ),
        )

    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S%f")
    ikey = req.idempotency_key or f"inject:{req.source_type}:{req.source_id}:{ts}"

    # PostgreSQL TEXT columns reject null bytes (\x00). Encode them as the
    # literal two-character sequence \x00 so the agent can decode them back.
    safe_payload = req.payload_text.replace("\x00", "\\x00")

    job = PrintJob(
        restaurante_id=rest_id,
        document_type=req.document_type.lower(),
        destination=req.destination.upper(),
        source_type=req.source_type.lower(),
        source_id=str(req.source_id),
        payload_text=safe_payload,
        status="pending",
        idempotency_key=ikey,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    _schedule_print_monitor_refresh(background_tasks, rest_id)

    return {
        "status": "enqueued",
        "job_id": job.id,
        "idempotency_key": ikey,
        "restaurante_id": rest_id,
    }

def _lock_print_agent_admin(db: Session, restaurante_id: int) -> None:
    # Registration, role changes and transfers serialize only within the tenant.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(14806515, :restaurante_id)"),
            {"restaurante_id": int(restaurante_id)},
        )


def _destination_routing_snapshot(db: Session, rest_id: int, config: dict) -> dict:
    agents = db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == rest_id,
        PrintAgentToken.ativo == True,
    ).order_by(PrintAgentToken.agent_id).all()
    now = datetime.datetime.now(datetime.timezone.utc)
    records = config.get("routes", {})
    return {
        "revision": config.get("revision", 0),
        "available_destinations": list(AVAILABLE_PRINT_DESTINATIONS),
        "routes": [
            {"destination": destination, **records[destination]}
            for destination in AVAILABLE_PRINT_DESTINATIONS if destination in records
        ],
        "endpoints": [endpoint for agent in agents for endpoint in _endpoint_options(agent, now)],
    }


@router.get("/destination-routes")
def get_destination_routes(
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    rest_id = current_restaurante_id.get() or current_user.restaurante_id
    return _destination_routing_snapshot(db, rest_id, _routing_config(db, rest_id))


@router.put("/destination-routes")
def replace_destination_routes(
    req: PrintDestinationRoutesRequest,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    rest_id = current_restaurante_id.get() or current_user.restaurante_id
    _lock_print_agent_admin(db, rest_id)
    restaurant = db.query(Restaurante).filter(Restaurante.id == rest_id).with_for_update().one_or_none()
    if restaurant is None:
        raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
    config = restaurant.print_destination_routing or {}
    if req.revision != config.get("revision", 0):
        raise HTTPException(status_code=409, detail="Os destinos foram alterados. Atualize a lista antes de salvar.")
    new_routes = {
        row.destination: {"agent_id": row.agent_id, "printer_endpoint_id": row.printer_endpoint_id}
        for row in req.routes
    }
    if len(new_routes) != len(req.routes):
        raise HTTPException(status_code=422, detail="Configure somente uma impressora de destino por setor.")
    old_routes = config.get("routes", {})
    changed = {d for d in new_routes.keys() | old_routes.keys() if old_routes.get(d) != new_routes.get(d)}
    if not changed:
        result = _destination_routing_snapshot(db, rest_id, config)
        db.rollback()
        return result

    current = _destination_routing_snapshot(db, rest_id, config)
    eligible_pairs = {
        (endpoint["agent_id"], endpoint["printer_endpoint_id"])
        for endpoint in current["endpoints"] if endpoint["eligible"]
    }
    if any(
        (new_routes[d]["agent_id"], new_routes[d]["printer_endpoint_id"]) not in eligible_pairs
        for d in changed & new_routes.keys()
    ):
        raise HTTPException(status_code=422, detail="Escolha um aparelho deste restaurante com a impressora identificada e disponível.")

    # A reserva segura o mesmo registro do restaurante em modo compartilhado.
    # Depois de obter o lock exclusivo, a política não pode ultrapassar um
    # claim concorrente nem mudar o destino de trabalho ainda não conciliado.
    backlog = db.query(PrintJob.id).filter(
        PrintJob.restaurante_id == rest_id,
        PrintJob.destination.in_(changed),
        ~PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
        or_(
            PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
            and_(
                actionable_print_failure(print_retry_cutoff(datetime.datetime.now(datetime.timezone.utc))),
                PrintJob.printer_endpoint_id.is_not(None), PrintJob.claimed_at.is_not(None),
            ),
        ),
    ).first()
    if backlog:
        raise HTTPException(status_code=409, detail="Resolva as impressões pendentes ou sem confirmação desses destinos antes de alterar a rota.")

    config = {"revision": req.revision + 1, "routes": new_routes}
    restaurant.print_destination_routing = config
    queue_print_monitor_update(db, rest_id)
    result = _destination_routing_snapshot(db, rest_id, config)
    db.commit()
    return result


@router.post("/register")
def register_agent(
    req: RegisterAgentRequest,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db)
):
    """
    Registra uma nova instalação no tenant autenticado.

    Em colisões de agent_id, gera uma identidade distinta em vez de revogar
    credenciais de instalações existentes. Token bruto é retornado uma única vez.
    """
    rest_id = current_restaurante_id.get()
    if not rest_id:
        raise HTTPException(status_code=400, detail="Restaurante não selecionado")

    return _register_print_agent(db, rest_id, req.agent_id, requested_primary=req.is_primary)


class AndroidPairingCodeRequest(BaseModel):
    restaurante_id: int = Field(strict=True, ge=1, le=2147483647)
    code: SecretStr = Field(repr=False)


class RedeemAndroidPairingRequest(AndroidPairingCodeRequest):
    device_proof: SecretStr = Field(repr=False)


def _invalid_android_pairing():
    return HTTPException(status_code=410, detail="Vínculo expirou ou não está disponível. Volte ao Caixa.")


def _verified_android_pairing(req: AndroidPairingCodeRequest):
    code = req.code.get_secret_value()
    context_id = current_restaurante_id.get()
    if not 40 <= len(code) <= 1500 or (context_id is not None and context_id != req.restaurante_id):
        raise _invalid_android_pairing()
    grant = print_android_pairing.decode_grant(code, req.restaurante_id)
    if grant is None:
        raise _invalid_android_pairing()
    return grant


@router.post("/android-pairing")
def issue_android_pairing(
    response: Response,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    rest_id = current_restaurante_id.get()
    # Do not delegate privileged access from virtual support or another tenant.
    if not rest_id or current_user.restaurante_id != rest_id or current_user.removed_at is not None:
        raise HTTPException(status_code=403, detail="Vincule pelo Caixa da própria loja.")
    name = db.query(Restaurante.nome).filter(Restaurante.id == rest_id).scalar()
    if name is None:
        raise HTTPException(status_code=404, detail="Loja não encontrada.")
    code, agent_id = print_android_pairing.issue_grant(rest_id, str(current_user.id))
    response.headers["Cache-Control"] = "no-store"
    return {"code": code, "agent_id": agent_id, "restaurante_id": rest_id,
            "restaurant_name": name, "expires_in": print_android_pairing.TTL_SECONDS}


@router.post("/android-pairing/inspect")
def inspect_android_pairing(req: AndroidPairingCodeRequest, response: Response, db: Session = Depends(get_db)):
    _verified_android_pairing(req)
    with tenant_session_scope(db, req.restaurante_id):
        name = db.query(Restaurante.nome).filter(Restaurante.id == req.restaurante_id).scalar()
        if name is None:
            raise _invalid_android_pairing()
        response.headers["Cache-Control"] = "no-store"
        return {"restaurante_id": req.restaurante_id, "restaurant_name": name}


@router.post("/android-pairing/redeem")
def redeem_android_pairing(req: RedeemAndroidPairingRequest, response: Response, db: Session = Depends(get_db)):
    code, proof = req.code.get_secret_value(), req.device_proof.get_secret_value()
    if not print_android_pairing.PROOF.fullmatch(proof):
        raise _invalid_android_pairing()
    user_id, agent_id = _verified_android_pairing(req)
    response.headers["Cache-Control"] = "no-store"
    # Verify signature before selecting any tenant or querying the database.
    with tenant_session_scope(db, req.restaurante_id):
        actor = db.query(Usuario).filter(
            Usuario.id == user_id, Usuario.restaurante_id == req.restaurante_id,
            Usuario.removed_at.is_(None),
        ).one_or_none()
        try:
            ensure_permission(actor, "impressao:administrar")
        except HTTPException:
            raise _invalid_android_pairing() from None

        _lock_print_agent_admin(db, req.restaurante_id)
        # A grant might expire while waiting for the database lock.
        if print_android_pairing.decode_grant(code, req.restaurante_id) is None:
            raise _invalid_android_pairing()
        raw_token = print_android_pairing.device_token(code, proof)
        existing = db.query(PrintAgentToken).filter_by(restaurante_id=req.restaurante_id, agent_id=agent_id).one_or_none()
        if existing is not None:
            if not existing.ativo or not hmac.compare_digest(existing.token_hash, hash_token(raw_token)):
                raise _invalid_android_pairing()
            # The same device can recover a lost response, not create another agent.
            return _print_agent_registration_result(db, req.restaurante_id, agent_id, raw_token, bool(existing.is_primary))
        return _register_print_agent(db, req.restaurante_id, agent_id, pairing_token=raw_token)


def _print_agent_registration_result(db: Session, rest_id: int, agent_id: str, raw_token: str, primary: bool) -> dict:
    name = db.query(Restaurante.nome).filter(Restaurante.id == rest_id).scalar()
    return {"status": "registered", "agent_id": agent_id, "restaurante_id": rest_id,
            "agent_token": raw_token, "is_primary": primary, "restaurant_name": (name or "").strip() or "Restaurante KÔMA"}


def _register_print_agent(
    db: Session, rest_id: int, requested_agent_id: str, *, requested_primary: bool = False, pairing_token: str | None = None,
) -> dict:
    requested_agent_id = requested_agent_id.strip()
    if not requested_agent_id:
        raise HTTPException(status_code=400, detail="agent_id é obrigatório")

    # Serializa somente novos pareamentos do mesmo restaurante. Sem isso,
    # registros simultâneos poderiam escolher o mesmo agent_id e ambos
    # se declarar principais. Não bloqueia heartbeat/claim nem outros tenants.
    if pairing_token is None:
        _lock_print_agent_admin(db, rest_id)

    existing = db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == rest_id,
        PrintAgentToken.agent_id == requested_agent_id,
    ).first()

    # Registros antigos podiam reutilizar 'agent-local' ou o nome da máquina.
    # NUNCA rotacionar o token de outra instalação só porque seu agent_id
    # coincide. Criar uma identidade distinta e devolver o ID canônico para
    # o pareamento local, preservando o token/hash e o papel da instalação antiga.
    agent_id_clean = requested_agent_id
    if existing is not None:
        if pairing_token is not None:
            raise HTTPException(status_code=409, detail="Vínculo já utilizado.")
        for _ in range(8):
            suffix = secrets.token_urlsafe(9)
            candidate = f"{requested_agent_id[:200 - len(suffix) - 1]}-{suffix}"
            collision = db.query(PrintAgentToken.id).filter(
                PrintAgentToken.restaurante_id == rest_id,
                PrintAgentToken.agent_id == candidate,
            ).first()
            if collision is None:
                agent_id_clean = candidate
                break
        else:
            raise HTTPException(
                status_code=503,
                detail="Não foi possível reservar uma identidade de impressão.",
            )
        log.warning("print_agent_registration_collision_preserved")

    # A priority belongs to the restaurant installation, not the session
    # registering another device. An offline principal remains the principal.
    # Automatic promotion is only safe for a truly first installation. For
    # legacy tenants with one active unassigned agent, promote that incumbent
    # rather than letting a newly connected support computer steal its queue.
    active_agents = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == rest_id,
            PrintAgentToken.ativo == True,
        )
        .all()
    )
    has_primary = any(bool(agent.is_primary) for agent in active_agents)
    if not has_primary and len(active_agents) == 1:
        active_agents[0].is_primary = True

    make_primary = len(active_agents) == 0
    if requested_primary and not make_primary:
        log.info(
            "print_agent_registration_primary_request_ignored restaurante=%s "
            "agent=%s; use explicit /set-primary to switch",
            rest_id,
            agent_id_clean,
        )

    raw_token = pairing_token or f"koma_ag_{secrets.token_urlsafe(32)}"
    token_h = hash_token(raw_token)
    new_token = PrintAgentToken(
        restaurante_id=rest_id,
        agent_id=agent_id_clean,
        token_hash=token_h,
        ativo=True,
        is_primary=make_primary,
    )
    db.add(new_token)
    db.flush()
    issued_token_id = str(new_token.id)
    db.commit()
    _forget_invalid_agent_token(token_h)
    _remember_agent_token_tenant(
        token_h,
        token_id=issued_token_id,
        restaurante_id=int(rest_id),
    )

    return _print_agent_registration_result(db, rest_id, agent_id_clean, raw_token, make_primary)


@router.post("/set-primary", summary="Definir agente de impressão principal")
def set_primary_agent(
    req: SetPrimaryAgentRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    """
    Define um agente específico como o principal do restaurante.
    Apenas um agente ativo por restaurante pode ser o principal.
    """
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    if not rest_id:
        raise HTTPException(status_code=400, detail="Restaurante não selecionado")

    _lock_print_agent_admin(db, rest_id)
    agent_id_clean = req.agent_id.strip()
    target_agent = db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == rest_id,
        PrintAgentToken.agent_id == agent_id_clean,
        PrintAgentToken.ativo == True,
    ).first()
    if not target_agent:
        raise HTTPException(
            status_code=404,
            detail="Agente não encontrado ou inativo neste restaurante.",
        )

    db.query(PrintAgentToken).filter(
        PrintAgentToken.restaurante_id == rest_id,
        PrintAgentToken.id != target_agent.id,
        PrintAgentToken.is_primary == True,
    ).update({"is_primary": False}, synchronize_session=False)

    primary_agent_id = target_agent.agent_id
    target_agent.is_primary = True
    db.commit()
    _schedule_print_monitor_refresh(background_tasks, rest_id)
    return {
        "status": "updated",
        "primary_agent_id": primary_agent_id,
        "restaurante_id": rest_id,
    }


@router.post("/transfer-primary", summary="Transferir impressão para outro computador")
def transfer_primary_agent(
    req: TransferPrimaryAgentRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
):
    rest_id = current_restaurante_id.get() or getattr(current_user, "restaurante_id", None)
    if not rest_id:
        raise HTTPException(status_code=400, detail="Restaurante não selecionado")
    previous_id, target_id = req.previous_agent_id.strip(), req.agent_id.strip()
    if not previous_id or not target_id or previous_id == target_id:
        raise HTTPException(status_code=400, detail="Escolha dois computadores diferentes.")

    _lock_print_agent_admin(db, rest_id)
    candidates = (
        db.query(PrintAgentToken)
        .filter(
            PrintAgentToken.restaurante_id == rest_id,
            or_(
                PrintAgentToken.agent_id.in_((previous_id, target_id)),
                and_(PrintAgentToken.is_primary == True, PrintAgentToken.ativo == True),
            ),
        )
        .order_by(PrintAgentToken.agent_id)
        .with_for_update()
        .all()
    )
    by_name = {candidate.agent_id: candidate for candidate in candidates}
    previous, target = by_name.get(previous_id), by_name.get(target_id)
    active_primary = [candidate for candidate in candidates if candidate.ativo and candidate.is_primary]
    if not previous or not target or not target.ativo:
        raise HTTPException(status_code=404, detail="Computador não encontrado neste restaurante.")

    response = {"status": "transferred", "primary_agent_id": target_id, "restaurante_id": rest_id}
    # Safe replay after a timeout; do not retire or change a different primary.
    if not previous.ativo and active_primary == [target]:
        return response
    if not previous.ativo or active_primary != [previous]:
        raise HTTPException(status_code=409, detail="O computador principal mudou. Confira a lista antes de tentar de novo.")

    routes = _routing_config(db, rest_id).get("routes", {})
    if any(pair["agent_id"] == previous_id for pair in routes.values()):
        raise HTTPException(status_code=409, detail="O computador antigo possui destinos de impressão configurados. Preserve suas rotas antes da troca completa.")

    if _agent_has_multiple_print_queues(previous):
        raise HTTPException(status_code=409, detail="O computador antigo tem mais de uma fila de impressão. A troca completa foi bloqueada para preservar as outras impressoras.")

    now = datetime.datetime.now(datetime.timezone.utc)
    if _agent_printer_state(previous, now)["online"]:
        raise HTTPException(status_code=409, detail="O computador antigo ainda aparece conectado. Desligue o agente e aguarde o painel indicar que ele está sem comunicação.")
    if previous.pending_command or target.pending_command:
        raise HTTPException(status_code=409, detail="Há uma ação de impressora sem confirmação. Confira o resultado antes de transferir.")
    if not _agent_printer_state(target, now)["printer_dispatchable"]:
        raise HTTPException(status_code=409, detail="Conecte e confira a impressora neste computador antes de transferir.")

    # Do not move, retry or guess the outcome of jobs already assigned to the
    # previous installation. Generic pending jobs remain queued with original IDs.
    assigned = db.query(PrintJob.id).filter(
        PrintJob.restaurante_id == rest_id,
        or_(PrintJob.agent_id == previous_id, PrintJob.printer_route_agent_id == previous_id),
        or_(
            PrintJob.status.in_(UNRESOLVED_JOB_STATUSES),
            and_(
                actionable_print_failure(print_retry_cutoff(now)),
                PrintJob.printer_endpoint_id.is_not(None), PrintJob.claimed_at.is_not(None),
            ),
        ),
    ).first()
    if assigned:
        raise HTTPException(status_code=409, detail="Ainda há impressão pendente ou reservada no computador antigo. Resolva a fila antes de trocar.")

    previous_hash = previous.token_hash
    previous.is_primary = False
    previous.ativo = False
    # Retire the origin before promoting the destination in this transaction.
    db.flush()
    target.is_primary = True
    db.commit()
    _forget_agent_token_tenant(previous_hash)
    _schedule_print_monitor_refresh(background_tasks, rest_id)
    log.info("print_primary_transferred restaurante_id=%s previous=%s new=%s", rest_id, previous.id, target.id)
    return response


def _normalize_device_os_family(raw_os: Optional[str], diagnostics: Optional[Mapping[str, Any]]) -> str:
    candidate = str(raw_os or (diagnostics.get("platform") if isinstance(diagnostics, Mapping) else "") or "").strip().lower()
    if candidate in ("windows", "win32", "win64"):
        return "windows"
    if candidate.startswith("linux"):
        return "linux"
    if candidate == "android":
        return "android"
    if candidate in ("web", "browser"):
        return "web"
    return candidate if candidate in OS_FAMILIES else "unknown"


def _infer_print_device_type(
    agent: PrintAgentToken,
    os_family: str,
    diagnostics: Optional[Mapping[str, Any]],
) -> str:
    adapter = str(diagnostics.get("adapter") or "").strip().lower() if isinstance(diagnostics, Mapping) else ""
    if os_family == "android" or agent.agent_id.startswith("android-") or "android" in adapter:
        return "print_agent_android"
    return "print_agent_pc"


def _compute_print_device_observed_state(
    agent: PrintAgentToken,
    now: datetime.datetime,
) -> str:
    diagnostics = agent.printer_diagnostics if isinstance(agent.printer_diagnostics, Mapping) else None
    if not diagnostics:
        return "unverified"
    if diagnostics.get("error"):
        return "degraded"
    state = _agent_printer_state(agent, now)
    if state["printer_ready"] or state["printer_dispatchable"]:
        return "working"
    return "degraded"


def _find_managed_device_for_agent(
    db: Session,
    agent: PrintAgentToken,
    device_uid: Optional[str] = None,
    *,
    preloaded_device: Any = _DEVICE_NOT_QUERIED,
) -> Optional[ManagedDevice]:
    if preloaded_device is _DEVICE_NOT_QUERIED:
        device = (
            db.query(ManagedDevice)
            .filter(
                ManagedDevice.restaurante_id == agent.restaurante_id,
                ManagedDevice.print_agent_token_id == agent.id,
            )
            .first()
        )
    else:
        device = preloaded_device
    if device is not None or not device_uid:
        return device
    return (
        db.query(ManagedDevice)
        .filter(
            ManagedDevice.restaurante_id == agent.restaurante_id,
            ManagedDevice.device_uid == device_uid,
        )
        .first()
    )


def _upsert_managed_device_for_print_agent(
    db: Session,
    agent: PrintAgentToken,
    req: Optional[HeartbeatRequest],
    now: datetime.datetime,
    *,
    existing_device: Any = _DEVICE_NOT_QUERIED,
) -> ManagedDevice:
    diagnostics = agent.printer_diagnostics if isinstance(agent.printer_diagnostics, Mapping) else None
    os_family = _normalize_device_os_family(req.os_family if req else None, diagnostics)
    device_type = _infer_print_device_type(agent, os_family, diagnostics)
    resolved_uid = (
        req.device_uid.strip()
        if req and req.device_uid and req.device_uid.strip()
        else f"print-agent:{agent.agent_id}"
    )[:128]
    device = _find_managed_device_for_agent(
        db, agent, resolved_uid, preloaded_device=existing_device,
    )

    if device is not None and device.link_state in {"revoked", "disabled"}:
        invalidate_print_agent_token_cache(agent.token_hash)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Dispositivo revogado pelo administrador.",
            headers={"Retry-After": "60"},
        )

    observed_state = _compute_print_device_observed_state(agent, now)
    raw_caps = (
        req.capabilities
        if req and req.capabilities is not None
        else (diagnostics.get("capabilities") if isinstance(diagnostics, Mapping) else [])
    )
    clean_caps = [str(item).strip()[:64] for item in (raw_caps or []) if str(item).strip()][:32]
    resolved_app_name = (
        req.app_name.strip()[:64]
        if req and req.app_name and req.app_name.strip()
        else ("koma-print-android" if device_type == "print_agent_android" else "koma-print-agent")
    )
    resolved_app_version = (
        req.app_version.strip()[:64]
        if req and req.app_version and req.app_version.strip()
        else (
            str(diagnostics.get("agent_version")).strip()[:64]
            if isinstance(diagnostics, Mapping) and diagnostics.get("agent_version")
            else None
        )
    )
    resolved_os_version = (
        req.os_version.strip()[:64]
        if req and req.os_version and req.os_version.strip()
        else None
    )
    resolved_proto = int(req.protocol_version) if req and req.protocol_version is not None else 1

    if device is None:
        applied_rev = int(req.applied_config_rev or 0) if req else 0
        applied_cfg = (
            {"hash": req.applied_config_hash.strip()[:64]}
            if req and req.applied_config_hash and req.applied_config_hash.strip()
            else {}
        )
        device = ManagedDevice(
            restaurante_id=agent.restaurante_id,
            device_uid=resolved_uid,
            friendly_name=agent.agent_id[:160],
            device_type=device_type,
            os_family=os_family,
            os_version=resolved_os_version,
            app_name=resolved_app_name,
            app_version=resolved_app_version,
            protocol_version=resolved_proto,
            capabilities_json=clean_caps,
            link_state="active",
            observed_state=observed_state,
            is_primary=bool(agent.is_primary),
            last_seen_at=now,
            last_working_at=now if observed_state == "working" else None,
            desired_config_json={},
            desired_config_rev=0,
            applied_config_json=applied_cfg,
            applied_config_rev=applied_rev,
            diagnostics_json=dict(diagnostics) if diagnostics else None,
            print_agent_token_id=agent.id,
        )
        db.add(device)
        db.flush()
        return device

    device.print_agent_token_id = agent.id
    device.friendly_name = agent.agent_id[:160]
    device.device_type = device_type
    if os_family != "unknown" or not device.os_family:
        device.os_family = os_family
    if resolved_os_version is not None:
        device.os_version = resolved_os_version
    if req and req.app_name:
        device.app_name = resolved_app_name
    if resolved_app_version is not None:
        device.app_version = resolved_app_version
    if req and req.protocol_version is not None:
        device.protocol_version = resolved_proto
    if clean_caps:
        device.capabilities_json = clean_caps
    device.observed_state = observed_state
    device.is_primary = bool(agent.is_primary)
    device.last_seen_at = now
    if observed_state == "working":
        device.last_working_at = now
    if diagnostics is not None:
        device.diagnostics_json = dict(diagnostics)
    if req and req.applied_config_rev is not None:
        device.applied_config_rev = max(int(device.applied_config_rev or 0), int(req.applied_config_rev))
    if req and req.applied_config_hash and req.applied_config_hash.strip():
        applied_map = dict(device.applied_config_json) if isinstance(device.applied_config_json, Mapping) else {}
        applied_map["hash"] = req.applied_config_hash.strip()[:64]
        device.applied_config_json = applied_map

    if _central_table_exists(db, "remote_device_commands"):
        from ..services.remote_command_engine import reconcile_update_confirmation_on_heartbeat

        rollback_hint = bool(
            isinstance(diagnostics, Mapping) and diagnostics.get("last_update_rollback") is True
        )
        reconcile_update_confirmation_on_heartbeat(
            db,
            restaurante_id=agent.restaurante_id,
            device=device,
            reported_version=resolved_app_version or device.app_version,
            now=now,
            rollback_detected_hint=rollback_hint,
        )
    return device


def _serialize_remote_command(cmd: RemoteDeviceCommand) -> dict[str, Any]:
    expires = _as_utc(cmd.expires_at)
    expires_iso = expires.replace(microsecond=0).isoformat() if expires is not None else None
    return {
        "id": cmd.id,
        "command_id": cmd.id,
        "restaurante_id": cmd.restaurante_id,
        "device_id": cmd.device_id,
        "command_type": cmd.command_type,
        "params": dict(cmd.params_json) if isinstance(cmd.params_json, Mapping) else {},
        "nonce": cmd.nonce,
        "signature_hmac": cmd.signature_hmac,
        "min_protocol_version": int(cmd.min_protocol_version or 1),
        "priority": int(cmd.priority or 50),
        "expires_at": expires_iso,
        "correlation_id": cmd.correlation_id,
        "status": cmd.status,
    }


def _reconcile_v2_commands_for_device(
    db: Session,
    device: ManagedDevice,
    protocol_version: int,
    now: datetime.datetime,
    token_hash: Optional[str] = None,
    *,
    commit_changes: bool = True,
) -> dict[str, Any]:
    from ..services.remote_command_engine import reconcile_device_poll

    result = reconcile_device_poll(
        db,
        restaurante_id=device.restaurante_id,
        device=device,
        token_hash=token_hash,
        mark_delivered=True,
        limit=10,
    )
    if commit_changes and (result.get("remote_commands") or result.get("expired_command_ids")):
        db.commit()
    return result


@router.post("/heartbeat", dependencies=[Depends(_prefilter_agent_token_hash)])
def agent_heartbeat(
    background_tasks: BackgroundTasks,
    req: Optional[HeartbeatRequest] = None,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Heartbeat enviado periodicamente pelo agente local."""
    ctx_token = current_restaurante_id.set(int(agent.restaurante_id))
    try:
        return _agent_heartbeat_impl(background_tasks, req, agent, db)
    finally:
        current_restaurante_id.reset(ctx_token)


def _agent_heartbeat_impl(
    background_tasks: BackgroundTasks,
    req: Optional[HeartbeatRequest],
    agent: PrintAgentToken,
    db: Session,
):
    now = datetime.datetime.now(datetime.timezone.utc)
    agent_id = agent.agent_id
    restaurante_id = agent.restaurante_id
    previous_heartbeat_age = _age_seconds(agent.last_seen_at, now)
    presence_changed = (
        previous_heartbeat_age is None
        or previous_heartbeat_age > AGENT_ONLINE_THRESHOLD_SECONDS
    )
    diagnostics_changed = False
    if req and req.diagnostics:
        diagnostics = req.diagnostics.model_dump()
        previous_diagnostics = (
            dict(agent.printer_diagnostics)
            if isinstance(agent.printer_diagnostics, Mapping)
            else None
        )
        diagnostics_changed = previous_diagnostics != diagnostics
        if diagnostics_changed:
            agent.printer_diagnostics = diagnostics
            agent.diagnostics_updated_at = now

    command = (
        dict(agent.pending_command)
        if isinstance(agent.pending_command, Mapping)
        else None
    )
    command_expired = _expire_stale_agent_command(agent, now)
    if command_expired:
        command = None

    diagnostics_age = _age_seconds(agent.diagnostics_updated_at, now)
    diagnostics_refresh_due = bool(
        req and req.diagnostics
        and (diagnostics_age is None or diagnostics_age >= 20.0)
    )

    has_v2_fields = bool(
        req
        and (
            req.protocol_version is not None
            or req.device_uid is not None
            or req.applied_config_rev is not None
            or req.app_version is not None
        )
    )
    has_managed_table = _central_table_exists(db, "managed_devices")
    cached_devices = db.info.get("_koma_agent_managed_device")
    if isinstance(cached_devices, dict) and agent.id in cached_devices:
        preloaded_device = cached_devices[agent.id]
    else:
        preloaded_device = _DEVICE_NOT_QUERIED
    existing_device = (
        _find_managed_device_for_agent(
            db,
            agent,
            req.device_uid.strip() if req and req.device_uid else None,
            preloaded_device=preloaded_device,
        )
        if has_managed_table
        else None
    )
    if existing_device is not None and existing_device.link_state in {"revoked", "disabled"}:
        invalidate_print_agent_token_cache(agent.token_hash)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Dispositivo revogado pelo administrador.",
            headers={"Retry-After": "60"},
        )

    v2_metadata_changed = bool(
        has_v2_fields
        and (
            existing_device is None
            or (req.protocol_version is not None and int(existing_device.protocol_version or 1) != int(req.protocol_version))
            or (req.applied_config_rev is not None and int(existing_device.applied_config_rev or 0) != int(req.applied_config_rev))
            or (req.app_version is not None and existing_device.app_version != req.app_version.strip()[:64])
        )
    )

    # Economia de infraestrutura: coalescer persistência no banco.
    # O limite de agente online é 90s; persistir a cada 20s (ou quando a presença,
    # diagnósticos ou comandos mudarem) poupa ~75% de escritas e commits inúteis
    # no PostgreSQL sem afetar a detecção em tempo real de hardware/online.
    should_persist = (
        previous_heartbeat_age is None
        or previous_heartbeat_age >= 20.0
        or diagnostics_changed
        or diagnostics_refresh_due
        or presence_changed
        or command is not None
        or command_expired
        or v2_metadata_changed
    )
    managed_device = existing_device
    pending_commit = False
    if should_persist:
        agent.last_seen_at = now
        # An identical report still confirms the printer was observed recently.
        # Renew freshness in the same coalesced transaction, not on every ping.
        if req and req.diagnostics:
            agent.diagnostics_updated_at = now
        if has_managed_table:
            db.flush([agent])  # Match administrative token -> device -> command lock order.
            managed_device = _upsert_managed_device_for_print_agent(
                db, agent, req, now, existing_device=existing_device,
            )
        if presence_changed or diagnostics_changed:
            bind = db.get_bind()
            if bind is not None and bind.dialect.name == "postgresql" and manager.bus is not None:
                queue_print_monitor_update(db, restaurante_id)
                manager.queue_committed_super_admin_sync(
                    db, "devices", reason="agent_presence_or_diagnostics",
                )
            else:
                _schedule_print_monitor_refresh(background_tasks, restaurante_id)
                background_tasks.add_task(
                    manager.broadcast_super_admin,
                    "devices",
                    reason="agent_presence_or_diagnostics",
                )
        pending_commit = True

    response_payload: dict[str, Any] = {
        "status": "ok",
        "agent_id": agent_id,
        "restaurante_id": restaurante_id,
        "timestamp": now.isoformat(),
        "command": command,
    }

    effective_protocol_version = (
        int(req.protocol_version)
        if req and req.protocol_version is not None
        else (int(managed_device.protocol_version or 1) if managed_device is not None else 1)
    )
    if (
        effective_protocol_version >= 2
        and managed_device is not None
        and _central_table_exists(db, "remote_device_commands")
    ):
        reconciled = _reconcile_v2_commands_for_device(
            db,
            managed_device,
            effective_protocol_version,
            now,
            token_hash=agent.token_hash,
            commit_changes=False,
        )
        if reconciled.get("remote_commands") or reconciled.get("expired_command_ids"):
            pending_commit = True
        response_payload.update(
            {
                "device_id": managed_device.id,
                "protocol_version": effective_protocol_version,
                "remote_commands": reconciled.get("remote_commands", []),
                "desired_config_rev": reconciled.get("desired_config_rev", 0),
                "applied_config_rev": reconciled.get("applied_config_rev", 0),
                "config_sync_needed": bool(reconciled.get("config_sync_needed", False)),
                "desired_config": reconciled.get("desired_config"),
            }
        )

    if pending_commit:
        db.commit()

    return response_payload


@router.post(
    "/v2/commands/{command_id}/ack",
    dependencies=[Depends(_prefilter_agent_token_hash)],
    summary="Confirmar recebimento de comando remoto v2",
)
def ack_remote_device_command(
    command_id: str,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Confirma que o agente autenticado recebeu e iniciou o comando remoto v2."""
    ctx_token = current_restaurante_id.set(int(agent.restaurante_id))
    try:
        return _ack_remote_device_command_impl(command_id, agent, db)
    finally:
        current_restaurante_id.reset(ctx_token)


def _ack_remote_device_command_impl(
    command_id: str,
    agent: PrintAgentToken,
    db: Session,
):
    if not _central_table_exists(db, "managed_devices") or not _central_table_exists(db, "remote_device_commands"):
        raise HTTPException(status_code=404, detail="Comandos remotos v2 indisponíveis.")

    now = datetime.datetime.now(datetime.timezone.utc)
    device = _find_managed_device_for_agent(db, agent)
    if device is None:
        raise HTTPException(status_code=404, detail="Dispositivo não encontrado para este agente.")

    from ..services.remote_command_engine import RemoteCommandError, ack_command

    try:
        cmd = ack_command(
            db,
            restaurante_id=agent.restaurante_id,
            device_id=device.id,
            command_id=command_id,
        )
        db.commit()
    except RemoteCommandError as exc:
        db.commit() if exc.code == "command_expired" else db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    return {
        "status": cmd.status,
        "command_id": cmd.id,
        "acked_at": _as_utc(cmd.acked_at).isoformat() if cmd.acked_at else now.isoformat(),
    }


@router.post(
    "/v2/commands/{command_id}/complete",
    dependencies=[Depends(_prefilter_agent_token_hash)],
    summary="Concluir comando remoto v2 com evidência",
)
def complete_remote_device_command(
    command_id: str,
    req: RemoteCommandCompleteRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Registra conclusão idempotente de comando remoto v2 e atualiza estado observado."""
    ctx_token = current_restaurante_id.set(int(agent.restaurante_id))
    try:
        return _complete_remote_device_command_impl(
            command_id,
            req,
            background_tasks,
            agent,
            db,
        )
    finally:
        current_restaurante_id.reset(ctx_token)


def _complete_remote_device_command_impl(
    command_id: str,
    req: RemoteCommandCompleteRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken,
    db: Session,
):
    if not _central_table_exists(db, "managed_devices") or not _central_table_exists(db, "remote_device_commands"):
        raise HTTPException(status_code=404, detail="Comandos remotos v2 indisponíveis.")

    now = datetime.datetime.now(datetime.timezone.utc)
    device = _find_managed_device_for_agent(db, agent)
    if device is None:
        raise HTTPException(status_code=404, detail="Dispositivo não encontrado para este agente.")

    if req.diagnostics is not None:
        diag_payload = req.diagnostics.model_dump()
        agent.printer_diagnostics = diag_payload
        agent.diagnostics_updated_at = now
        agent.last_seen_at = now
        device.diagnostics_json = diag_payload
        device.observed_state = _compute_print_device_observed_state(agent, now)
        if device.observed_state == "working":
            device.last_working_at = now

    evidence_payload = dict(req.evidence) if isinstance(req.evidence, Mapping) else {}
    if req.requires_local_confirmation:
        evidence_payload.setdefault("requires_local_confirmation", True)

    applied_rev = evidence_payload.get("applied_config_rev")
    applied_rev_int = applied_rev if isinstance(applied_rev, int) else None
    applied_hash = evidence_payload.get("applied_config_hash")
    applied_cfg = {"hash": applied_hash.strip()[:64]} if isinstance(applied_hash, str) and applied_hash.strip() else None

    from ..services.remote_command_engine import RemoteCommandError, complete_command

    try:
        if req.diagnostics is not None:
            db.flush([agent])
        cmd = complete_command(
            db,
            restaurante_id=agent.restaurante_id,
            device_id=device.id,
            command_id=command_id,
            succeeded=req.success,
            result_code=req.result_code,
            result_message=req.result_message,
            evidence=evidence_payload,
            applied_config_rev=applied_rev_int,
            applied_config=applied_cfg,
        )
        if req.diagnostics is not None:
            device.observed_state = _compute_print_device_observed_state(agent, now)
        db.commit()
    except RemoteCommandError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    _schedule_print_monitor_refresh(background_tasks, agent.restaurante_id)
    return {
        "status": "completed",
        "command_id": cmd.id,
        "command_status": cmd.status,
        "result_code": cmd.result_code,
    }


@router.post(
    "/actions/{command_id}/complete",
    summary="Confirmar comando local do agente de impressão",
)
def complete_agent_command(
    command_id: str,
    req: CompleteAgentCommandRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Registra o resultado idempotente da tentativa de conexão USB."""
    now = datetime.datetime.now(datetime.timezone.utc)
    restaurante_id = agent.restaurante_id
    pending = (
        dict(agent.pending_command)
        if isinstance(agent.pending_command, Mapping)
        else None
    )
    previous = (
        dict(agent.last_command_result)
        if isinstance(agent.last_command_result, Mapping)
        else None
    )
    if not pending or pending.get("id") != command_id:
        if previous and previous.get("id") == command_id:
            return {
                "status": "already_completed",
                "command_id": command_id,
            }
        raise HTTPException(
            status_code=409,
            detail="O comando não está mais pendente para este computador.",
        )

    result = {
        "id": command_id,
        "success": req.success,
        "code": req.code,
        "message": req.message,
        "printer_name": req.printer_name,
        "completed_at": now.isoformat(),
    }
    agent.last_command_result = result
    agent.command_completed_at = now
    agent.pending_command = None
    agent.command_requested_at = None
    agent.last_seen_at = now
    if req.diagnostics:
        agent.printer_diagnostics = req.diagnostics.model_dump()
        agent.diagnostics_updated_at = now
    db.commit()
    _schedule_print_monitor_refresh(
        background_tasks,
        restaurante_id,
    )
    return {
        "status": "completed",
        "command_id": command_id,
        "result": result,
    }


@router.get("/jobs/next")
def get_next_job(
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db)
):
    """
    Retorna o próximo job pendente na fila do restaurante do agente.
    Libera automaticamente jobs travados em 'claimed' há mais de 5 minutos.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    if not _agent_printer_state(agent, now)["printer_dispatchable"]:
        return None

    # Compatibilidade com agentes antigos. Agentes novos usam /jobs/claim-next,
    # que busca e reserva o trabalho na mesma chamada.
    expired_jobs = _expire_stale_unresolved_jobs(
        db,
        agent.restaurante_id,
        now,
    )
    released_jobs = _release_stuck_jobs(db, agent.restaurante_id, now)
    coalesced_reprints = _coalesce_pending_reprints(db, agent.restaurante_id)
    if expired_jobs or released_jobs or coalesced_reprints:
        queue_print_monitor_update(db, agent.restaurante_id)
        db.commit()

    agent = _lock_active_claimant(db, agent)
    can_claim_generic, _ = _can_agent_claim_generic_jobs(db, agent)
    routes = _routing_config(db, agent.restaurante_id, share_lock=True).get("routes", {})
    next_filter = [
        PrintJob.restaurante_id == agent.restaurante_id,
        PrintJob.status == "pending",
        _legacy_claim_filter(routes),
    ]
    if can_claim_generic:
        next_filter.append(
            or_(
                PrintJob.agent_id.is_(None),
                PrintJob.agent_id == agent.agent_id,
            )
        )
    else:
        next_filter.append(PrintJob.agent_id == agent.agent_id)

    job = db.query(PrintJob).filter(*next_filter).order_by(PrintJob.created_at.asc()).first()

    if not job:
        return None

    return {
        "id": job.id,
        "restaurante_id": job.restaurante_id,
        "document_type": job.document_type,
        "destination": job.destination,
        "source_type": job.source_type,
        "source_id": job.source_id,
        "payload_text": job.payload_text,
        "attempts": job.attempts,
        "idempotency_key": job.idempotency_key,
        "created_at": job.created_at.isoformat() if job.created_at else None
    }


@router.post("/jobs/claim-next", dependencies=[Depends(_prefilter_agent_token_hash)])
def claim_next_job(
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
    explicit_endpoint: bool = False,
):
    """
    Busca e reserva o próximo job em uma única chamada.

    No PostgreSQL, ``FOR UPDATE SKIP LOCKED`` garante que agentes concorrentes
    nunca recebam o mesmo trabalho. O endpoint antigo em duas etapas permanece
    disponível para instalações que ainda não atualizaram o agente.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    if not _agent_printer_state(agent, now)["printer_dispatchable"]:
        return None

    claimed_jobs = _claim_pending_jobs(db, agent, now, limit=1, explicit_endpoint=explicit_endpoint)
    return claimed_jobs[0] if claimed_jobs else None


@router.post("/jobs/claim-batch", dependencies=[Depends(_prefilter_agent_token_hash)])
def claim_job_batch(
    limit: int = Query(default=10, ge=1, le=MAX_CLAIM_BATCH_SIZE),
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
    explicit_endpoint: bool = False,
):
    """
    Reserva um pequeno lote FIFO em uma única ida à nuvem.

    Os cupons continuam sendo enviados sequencialmente ao CUPS para manter a
    ordem da impressora; o lote elimina apenas a espera de rede entre eles.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    if not _agent_printer_state(agent, now)["printer_dispatchable"]:
        return []
    return _claim_pending_jobs(db, agent, now, limit=limit, explicit_endpoint=explicit_endpoint)


@router.post("/jobs/{job_id}/claim")
def claim_job(
    job_id: str,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db)
):
    """
    Realiza o claim 100% atômico de um job pendente pelo agente logado.
    Garante que dois agentes concorrentes NUNCA assumam o mesmo job.
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    if not _agent_printer_state(agent, now)["printer_dispatchable"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Impressora física indisponível; o trabalho permanecerá "
                "na fila."
            ),
        )

    expired_jobs = _expire_stale_unresolved_jobs(
        db,
        agent.restaurante_id,
        now,
    )
    coalesced_reprints = _coalesce_pending_reprints(db, agent.restaurante_id)
    if expired_jobs or coalesced_reprints:
        queue_print_monitor_update(db, agent.restaurante_id)
        db.commit()

    agent = _lock_active_claimant(db, agent)
    can_claim_generic, _ = _can_agent_claim_generic_jobs(db, agent)
    routes = _routing_config(db, agent.restaurante_id, share_lock=True).get("routes", {})
    claim_filter = [
        PrintJob.id == job_id,
        PrintJob.restaurante_id == agent.restaurante_id,
        PrintJob.status == "pending",
        _legacy_claim_filter(routes),
    ]
    if can_claim_generic:
        claim_filter.append(
            or_(
                PrintJob.agent_id.is_(None),
                PrintJob.agent_id == agent.agent_id,
            )
        )
    else:
        claim_filter.append(PrintJob.agent_id == agent.agent_id)

    # UPDATE atômico condicional — retorna o número de linhas realmente alteradas
    rows_updated = db.query(PrintJob).filter(*claim_filter).update({
        "status": "claimed",
        "claimed_at": now,
        "agent_id": agent.agent_id
    }, synchronize_session=False)
    if rows_updated:
        queue_print_monitor_update(db, agent.restaurante_id)
    db.commit()

    if rows_updated == 0:
        existing = db.query(PrintJob).filter(
            PrintJob.id == job_id,
            PrintJob.restaurante_id == agent.restaurante_id
        ).first()

        if not existing:
            raise HTTPException(status_code=404, detail="Job de impressão não encontrado")
        
        # Se o job já foi reservado por ESTE MESMO AGENTE, aceita o claim como sucesso (200 OK)
        if existing.printer_endpoint_id or (
            existing.destination in routes and existing.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES
        ):
            raise HTTPException(status_code=409, detail="Este trabalho exige reserva com destino de impressora explícito.")
        if existing.agent_id == agent.agent_id and existing.status in ("claimed", "printing"):
            return {
                "id": existing.id,
                "restaurante_id": existing.restaurante_id,
                "document_type": existing.document_type,
                "destination": existing.destination,
                "source_type": existing.source_type,
                "source_id": existing.source_id,
                "payload_text": existing.payload_text,
                "idempotency_key": existing.idempotency_key
            }

        if not can_claim_generic and existing.agent_id is None:
            raise HTTPException(
                status_code=409,
                detail="Este computador está registrado como secundário e não pode assumir trabalhos normais do restaurante."
            )

        raise HTTPException(
            status_code=409,
            detail=f"Job já foi assumido por outro agente ('{existing.agent_id}') ou não está pendente (status: '{existing.status}')"
        )

    job = db.query(PrintJob).filter(
        PrintJob.id == job_id,
        PrintJob.restaurante_id == agent.restaurante_id,
    ).first()

    return {
        "id": job.id,
        "restaurante_id": job.restaurante_id,
        "document_type": job.document_type,
        "destination": job.destination,
        "source_type": job.source_type,
        "source_id": job.source_id,
        "payload_text": job.payload_text,
        "idempotency_key": job.idempotency_key
    }

@router.post("/jobs/complete-batch", dependencies=[Depends(_prefilter_agent_token_hash)])
def complete_job_batch(
    req: CompleteJobsRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """Confirma vários trabalhos enviados ao spooler em uma única chamada."""
    restaurante_id = agent.restaurante_id
    requested_items = {
        item.job_id: item
        for item in req.jobs
    }
    jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == agent.restaurante_id,
            PrintJob.id.in_(requested_items),
        )
        .order_by(PrintJob.id)
        .with_for_update()
        .all()
    )
    jobs_by_id = {job.id: job for job in jobs}
    now = datetime.datetime.now(datetime.timezone.utc)
    confirmed_job_ids: list[str] = []
    rejected_job_ids: list[str] = []
    changed = False

    for job_id, item in requested_items.items():
        job = jobs_by_id.get(job_id)
        if (
            not job
            or job.agent_id != agent.agent_id
            or job.status not in ("claimed", "printing", "printed")
        ):
            rejected_job_ids.append(job_id)
            continue
        if job.status != "printed":
            job.status = "printed"
            job.printed_at = now
            job.printer_name = item.printer_name or "Padrão"
            changed = True
        confirmed_job_ids.append(job_id)

    if changed:
        manager.queue_committed_broadcast(
            db,
            {"event": "print_monitor_updated"},
            restaurante_id,
            target_audience="internal",
        )
        db.commit()
        _schedule_print_history_maintenance(
            background_tasks,
            restaurante_id,
            now,
        )
    else:
        db.rollback()

    return {
        "status": "processed",
        "confirmed_job_ids": confirmed_job_ids,
        "rejected_job_ids": rejected_job_ids,
    }


@router.post("/jobs/release-batch")
def release_job_batch(
    req: ReleaseJobsRequest,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    """
    Devolve ao estado pendente trabalhos ainda não enviados ao CUPS.

    É usado quando a impressora some no meio de um lote; esses trabalhos não
    consomem tentativa e permanecem íntegros para o próximo ciclo.
    """
    requested_ids = list(dict.fromkeys(req.job_ids))
    jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == agent.restaurante_id,
            PrintJob.id.in_(requested_ids),
            PrintJob.agent_id == agent.agent_id,
            PrintJob.status == "claimed",
        )
        # Serialize against ACK in the same order as complete-batch. If the
        # ACK commits first, PostgreSQL rechecks claimed status after waiting.
        .order_by(PrintJob.id)
        .with_for_update()
        .all()
    )
    released_ids = []
    for job in jobs:
        job.status = "pending"
        job.claimed_at = None
        if job.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES:
            job.agent_id = None
        released_ids.append(job.id)
    if released_ids:
        queue_print_monitor_update(db, agent.restaurante_id)
    db.commit()
    return {
        "status": "released",
        "released_job_ids": released_ids,
    }


@router.post("/jobs/{job_id}/complete")
def complete_job(
    job_id: str,
    req: CompleteJobRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db)
):
    """
    Confirma a impressão bem-sucedida pelo agente que assumiu o job.

    Uma repetição da confirmação pelo mesmo agente é idempotente. Isso cobre o
    caso em que o servidor gravou o sucesso, mas a resposta HTTP se perdeu.
    """
    restaurante_id = agent.restaurante_id
    job = db.query(PrintJob).filter(
        PrintJob.id == job_id,
        PrintJob.restaurante_id == agent.restaurante_id
    ).with_for_update().first()

    if not job:
        raise HTTPException(status_code=404, detail="Job de impressão não encontrado")

    if job.agent_id != agent.agent_id:
        # 409, não 403: a credencial do agente é válida; o conflito é de
        # posse do job. Agentes instalados tratam 401/403 como revogação e
        # apagariam a credencial local por causa de uma corrida de fila.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Operação negada: o job foi assumido por outro agente"
        )

    if job.status == "printed":
        response = {"status": "printed", "job_id": job.id}
        db.rollback()
        return response

    if job.status not in ("claimed", "printing"):
        raise HTTPException(
            status_code=400,
            detail=f"Job não está em estado para ser completado (status atual: '{job.status}')"
        )

    now = datetime.datetime.now(datetime.timezone.utc)
    job.status = "printed"
    job.printed_at = now
    job.printer_name = req.printer_name or "Padrão"
    response = {"status": "printed", "job_id": job.id}
    db.commit()
    _schedule_print_monitor_refresh(
        background_tasks,
        restaurante_id,
    )
    _schedule_print_history_maintenance(
        background_tasks,
        restaurante_id,
        now,
    )

    return response

@router.post("/jobs/{job_id}/fail")
def fail_job(
    job_id: str,
    req: FailJobRequest,
    background_tasks: BackgroundTasks,
    agent: PrintAgentToken = Depends(get_current_agent),
    db: Session = Depends(get_db)
):
    """
    Registra falha de impressão enviada pelo agente.
    Se o limite de tentativas for atingido, marca como 'failed'. Caso contrário, volta a 'pending'.
    """
    restaurante_id = agent.restaurante_id
    job = db.query(PrintJob).filter(
        PrintJob.id == job_id,
        PrintJob.restaurante_id == agent.restaurante_id
    ).with_for_update().first()

    if not job:
        raise HTTPException(status_code=404, detail="Job de impressão não encontrado")

    if job.agent_id != agent.agent_id:
        # 409, não 403: a credencial do agente é válida; o conflito é de
        # posse do job. Agentes instalados tratam 401/403 como revogação e
        # apagariam a credencial local por causa de uma corrida de fila.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Operação negada: o job pertence a outro agente"
        )

    # Um callback atrasado/repetido nunca reabre um terminal nem consome
    # uma nova tentativa sem nova reserva. Preserve o primeiro diagnóstico.
    if job.status not in ("claimed", "printing"):
        response = {
            "status": job.status,
            "job_id": job.id,
            "attempts": job.attempts,
            "max_attempts": MAX_ATTEMPTS,
        }
        db.rollback()
        return response

    job.attempts += 1
    job.last_error = req.error[:500] if req.error else "Erro desconhecido"


    now = datetime.datetime.now(datetime.timezone.utc)
    created_at = _as_utc(job.created_at)
    if (
        req.failure_kind == "transport_uncertain"
        or created_at is None
        or created_at < print_retry_cutoff(now)
        or job.status == "printing"
        or job.printer_endpoint_id
        or job.attempts >= MAX_ATTEMPTS
    ):
        job.status = "failed"
    else:
        # Libera para tentativa futura
        job.status = "pending"
        job.claimed_at = None
        if job.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES:
            job.agent_id = None

    response = {
        "status": job.status,
        "job_id": job.id,
        "attempts": job.attempts,
        "max_attempts": MAX_ATTEMPTS,
    }
    db.commit()
    _schedule_print_monitor_refresh(
        background_tasks,
        restaurante_id,
    )
    if response["status"] == "failed":
        _schedule_print_history_maintenance(background_tasks, restaurante_id, now)

    return response

@router.post("/jobs/retry-batch")
def retry_failed_jobs(
    req: RetryJobsRequest,
    background_tasks: BackgroundTasks,
    current_user: Usuario = Depends(
        require_permission("impressao:administrar")
    ),
    db: Session = Depends(get_db),
):
    """Recupera falhas usando os jobs originais, sem duplicar payloads."""
    rest_id = (
        current_restaurante_id.get()
        or getattr(current_user, "restaurante_id", None)
    )
    _lock_print_agent_admin(db, rest_id)
    retired_test_agents = db.query(PrintAgentToken.agent_id).filter(
        PrintAgentToken.restaurante_id == rest_id,
        PrintAgentToken.ativo == False,
    )
    unique_ids = list(dict.fromkeys(req.job_ids))
    failed_jobs = (
        db.query(PrintJob)
        .filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.id.in_(unique_ids),
            actionable_print_failure(print_retry_cutoff(datetime.datetime.now(datetime.timezone.utc))),
            ~PrintJob.source_type.in_(RETIRED_TEST_PRINT_SOURCE_TYPES),
            or_(
                ~PrintJob.source_type.in_(TARGETED_TEST_PRINT_SOURCE_TYPES),
                PrintJob.agent_id.is_(None),
                ~PrintJob.agent_id.in_(retired_test_agents),
            ),
            or_(
                PrintJob.printer_route_agent_id.is_(None),
                ~PrintJob.printer_route_agent_id.in_(retired_test_agents),
            ),
        )
        .order_by(PrintJob.id)
        .with_for_update()
        .all()
    )
    for job in failed_jobs:
        job.status = "pending"
        job.attempts = 0
        if job.source_type not in TARGETED_TEST_PRINT_SOURCE_TYPES:
            job.agent_id = None
        job.printer_name = None
        job.claimed_at = None
        job.printed_at = None
        job.last_error = None
    db.commit()
    if failed_jobs:
        _schedule_print_monitor_refresh(background_tasks, rest_id)
    retried_ids = [job.id for job in failed_jobs]
    return {
        "status": "queued",
        "retried_job_ids": retried_ids,
        "ignored_job_ids": [
            job_id for job_id in unique_ids if job_id not in retried_ids
        ],
    }


@router.post("/jobs/{job_id}/reprint")
def request_reprint(
    job_id: str,
    current_user: Usuario = Depends(require_permission("impressao:administrar")),
    db: Session = Depends(get_db),
    action_key: PrintActionKey = None,
):
    """
    Reenvios da mesma intenção reutilizam o job; clientes antigos sem chave
    continuam reutilizando uma cópia manual em curso ou recente.
    """
    rest_id = current_restaurante_id.get()
    original_job = db.query(PrintJob).filter(
        PrintJob.id == job_id,
        PrintJob.restaurante_id == rest_id
    ).first()

    if not original_job:
        raise HTTPException(status_code=404, detail="Job original não encontrado")
    if original_job.source_type in TARGETED_TEST_PRINT_SOURCE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Para um novo teste, use Imprimir teste no aparelho conectado.",
        )

    if action_key:
        new_idempotency_key = f"{EXPLICIT_MONITOR_REPRINT_KEY_PREFIX}{job_id}:{action_key}"
        lock_explicit_reprint_request(db, rest_id, new_idempotency_key)
        previous = db.query(PrintJob).filter(
            PrintJob.restaurante_id == rest_id,
            PrintJob.idempotency_key == new_idempotency_key,
        ).first()
        if previous:
            response = {
                "status": "already_requested",
                "new_job_id": previous.id,
                "idempotency_key": previous.idempotency_key,
            }
            db.rollback()
            return response
    else:
        timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S%f")
        new_idempotency_key = f"reprint:{original_job.id}:{timestamp}"

    created_at = _as_utc(original_job.created_at)
    if not original_job.payload_text or (
        original_job.status == "failed" and (
            created_at is None or created_at < print_retry_cutoff(datetime.datetime.now(datetime.timezone.utc))
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail=(
                "O conteúdo desta impressão já expirou da janela de "
                "reimpressão de hoje."
            ),
        )

    reprint_job = enqueue_print_job(
        db,
        restaurante_id=rest_id,
        document_type=original_job.document_type,
        destination=original_job.destination,
        source_type=original_job.source_type,
        source_id=original_job.source_id,
        payload_text=original_job.payload_text,
        idempotency_key=new_idempotency_key,
        # Mantém o contrato existente: permissão de administração e uma via
        # retida do próprio tenant, sem reinterpretar a impressão histórica.
        printing_allowed=True,
        monitor_reprint=not action_key,
        explicit_reprint=bool(action_key),
    )
    assert reprint_job is not None
    created = reprint_job.idempotency_key == new_idempotency_key
    response = {
        "status": "created" if created else "already_queued",
        "new_job_id": reprint_job.id,
        "idempotency_key": reprint_job.idempotency_key,
    }
    db.commit()
    return response
