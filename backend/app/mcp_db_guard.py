"""Pool protection, bounded caching, singleflight coalescing, and read-only transaction guardrails."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, TypeVar
from weakref import WeakKeyDictionary

import anyio
from sqlalchemy import event, text
from sqlalchemy.orm import Session

from .database import SessionLocal
from .mcp_profiles import MCPPrincipal, current_mcp_principal

T = TypeVar("T")

DEFAULT_CONCURRENCY_LIMIT = 1
DEFAULT_WAIT_TIMEOUT_SECONDS = 0.5
DEFAULT_TOTAL_TIMEOUT_SECONDS = 3.0
DEFAULT_STATEMENT_TIMEOUT_MS = 2000
DEFAULT_CACHE_TTL_SECONDS = 20.0
DEFAULT_CACHE_MAX_ENTRIES = 64
DEFAULT_QUERY_BUDGET = 60
MAX_RESPONSE_BYTES = 65_536


@dataclass(frozen=True)
class MCPReadMeta:
    cache_used: bool
    cache_age_seconds: float
    ttl_seconds: float
    db_queries_executed: int
    query_budget: int
    duration_ms: float


last_mcp_read_meta: ContextVar[MCPReadMeta | None] = ContextVar(
    "last_mcp_read_meta", default=None
)

_SEMAPHORES: WeakKeyDictionary[object, anyio.Semaphore] = WeakKeyDictionary()
_FALLBACK_SEMAPHORE: anyio.Semaphore | None = None
_SEMAPHORE_LOCK = threading.Lock()
_CACHE_LOCK = threading.Lock()
_RESULT_CACHE: OrderedDict[str, tuple[float, float, Any]] = OrderedDict()
_INFLIGHT_LOCK = threading.Lock()
_INFLIGHT_READS: dict[tuple[int, str], dict[str, Any]] = {}


class MCPBusyError(RuntimeError):
    """Raised when the MCP database slot is already occupied beyond fail-fast wait budget."""


class MCPQueryTimeoutError(TimeoutError):
    """Raised when a protected MCP database read exceeds the allowed time budget."""


def build_scoped_cache_key(
    cache_key: str | None,
    principal: MCPPrincipal | None = None,
) -> str | None:
    """Segregate cache keys by authenticated operator identity, role, and tenant scope."""
    if cache_key is None:
        return None
    resolved = principal if principal is not None else current_mcp_principal.get()
    if resolved is None:
        return cache_key
    sub_hash = hashlib.sha256(resolved.sub.encode("utf-8")).hexdigest()[:12]
    tenants_sig = (
        "*"
        if resolved.allowed_tenants is None
        else ",".join(str(t) for t in sorted(resolved.allowed_tenants))
    )
    return f"p:{resolved.role}:{sub_hash}:{tenants_sig}:{cache_key}"


def _current_loop_id() -> int:
    try:
        return id(asyncio.get_running_loop())
    except RuntimeError:
        return 0


def _current_loop_semaphore() -> anyio.Semaphore:
    global _FALLBACK_SEMAPHORE
    try:
        loop: object = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    with _SEMAPHORE_LOCK:
        if loop is None:
            if _FALLBACK_SEMAPHORE is None:
                _FALLBACK_SEMAPHORE = anyio.Semaphore(DEFAULT_CONCURRENCY_LIMIT)
            return _FALLBACK_SEMAPHORE
        sem = _SEMAPHORES.get(loop)
        if sem is None:
            sem = anyio.Semaphore(DEFAULT_CONCURRENCY_LIMIT)
            _SEMAPHORES[loop] = sem
        return sem


def clear_mcp_cache() -> None:
    """Clear the bounded in-memory MCP read cache (primarily for deterministic tests)."""
    with _CACHE_LOCK:
        _RESULT_CACHE.clear()


def _get_cached_entry(cache_key: str) -> tuple[Any, float, float] | None:
    now = time.monotonic()
    with _CACHE_LOCK:
        entry = _RESULT_CACHE.get(cache_key)
        if entry is None:
            return None
        stored_at, expires_at, payload = entry
        if now >= expires_at:
            _RESULT_CACHE.pop(cache_key, None)
            return None
        _RESULT_CACHE.move_to_end(cache_key)
        age = max(0.0, round(now - stored_at, 3))
        ttl = max(0.0, round(expires_at - stored_at, 3))
        return copy.deepcopy(payload), age, ttl


def _store_cached_result(cache_key: str, payload: Any, ttl_seconds: float) -> None:
    if ttl_seconds <= 0:
        return
    now = time.monotonic()
    expires_at = now + ttl_seconds
    with _CACHE_LOCK:
        _RESULT_CACHE[cache_key] = (now, expires_at, copy.deepcopy(payload))
        _RESULT_CACHE.move_to_end(cache_key)
        while len(_RESULT_CACHE) > DEFAULT_CACHE_MAX_ENTRIES:
            _RESULT_CACHE.popitem(last=False)


def configure_readonly_tx(db: Session, *, statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS) -> None:
    """Enforce read-only transaction and statement timeout on PostgreSQL sessions."""
    bind = db.get_bind()
    if bind is None or bind.dialect.name != "postgresql":
        return
    timeout_ms = max(100, int(statement_timeout_ms))
    db.execute(text("SET LOCAL TRANSACTION READ ONLY"))
    db.execute(text("SET LOCAL statement_timeout = :ms"), {"ms": str(timeout_ms)})


async def run_protected_db_read(
    cache_key: str | None,
    query_fn: Callable[[Session], T],
    *,
    ttl_seconds: float = DEFAULT_CACHE_TTL_SECONDS,
    wait_timeout_seconds: float = DEFAULT_WAIT_TIMEOUT_SECONDS,
    total_timeout_seconds: float = DEFAULT_TOTAL_TIMEOUT_SECONDS,
    statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
    query_budget: int = DEFAULT_QUERY_BUDGET,
    session_factory: Callable[[], Session] | None = None,
) -> T:
    """Execute a bounded, fail-fast, read-only DB query preserving the main operational pool."""
    scoped_key = build_scoped_cache_key(cache_key)
    cached = _get_cached_entry(scoped_key) if scoped_key is not None else None
    if cached is not None:
        payload, age, ttl = cached
        last_mcp_read_meta.set(
            MCPReadMeta(
                cache_used=True,
                cache_age_seconds=age,
                ttl_seconds=ttl,
                db_queries_executed=0,
                query_budget=query_budget,
                duration_ms=0.0,
            )
        )
        return payload

    inflight_key: tuple[int, str] | None = (
        (_current_loop_id(), scoped_key)
        if scoped_key is not None and ttl_seconds > 0
        else None
    )
    is_leader = True
    leader_holder: dict[str, Any] | None = None

    if inflight_key is not None:
        with _INFLIGHT_LOCK:
            existing = _INFLIGHT_READS.get(inflight_key)
            if existing is not None:
                is_leader = False
                leader_holder = existing
            else:
                leader_holder = {"event": anyio.Event(), "result": None, "exc": None}
                _INFLIGHT_READS[inflight_key] = leader_holder

    if not is_leader and leader_holder is not None:
        await leader_holder["event"].wait()
        if leader_holder["exc"] is not None:
            raise leader_holder["exc"]
        last_mcp_read_meta.set(
            MCPReadMeta(
                cache_used=True,
                cache_age_seconds=0.0,
                ttl_seconds=ttl_seconds,
                db_queries_executed=0,
                query_budget=query_budget,
                duration_ms=0.0,
            )
        )
        return copy.deepcopy(leader_holder["result"])

    try:
        sem = _current_loop_semaphore()
        try:
            with anyio.fail_after(wait_timeout_seconds):
                await sem.acquire()
        except TimeoutError as exc:
            raise MCPBusyError("MCP database read slot is busy; try again shortly.") from exc

        query_count_holder = [0]

        def _run_sync() -> T:
            factory = session_factory or SessionLocal
            db = factory()
            bind = db.get_bind()
            worker_tid = threading.get_ident()
            listener_target = getattr(bind, "engine", bind) if bind is not None else None
            can_listen = hasattr(listener_target, "dispatch")

            def _count_query(conn, cursor, statement, parameters, context, executemany):
                if threading.get_ident() == worker_tid:
                    query_count_holder[0] += 1

            if can_listen:
                event.listen(listener_target, "before_cursor_execute", _count_query)
            try:
                configure_readonly_tx(db, statement_timeout_ms=statement_timeout_ms)
                return query_fn(db)
            finally:
                if can_listen and event.contains(listener_target, "before_cursor_execute", _count_query):
                    event.remove(listener_target, "before_cursor_execute", _count_query)
                try:
                    if db.in_transaction():
                        db.rollback()
                finally:
                    db.close()

        try:
            # Another caller may have populated the result while this one waited.
            cached = _get_cached_entry(scoped_key) if scoped_key is not None else None
            if cached is not None:
                payload, age, ttl = cached
                last_mcp_read_meta.set(
                    MCPReadMeta(
                        cache_used=True,
                        cache_age_seconds=age,
                        ttl_seconds=ttl,
                        db_queries_executed=0,
                        query_budget=query_budget,
                        duration_ms=0.0,
                    )
                )
                if leader_holder is not None:
                    leader_holder["result"] = payload
                return payload
            started_at = time.monotonic()
            with anyio.move_on_after(total_timeout_seconds) as timeout_scope:
                # abandon_on_cancel=False keeps the semaphore held until the worker thread
                # finishes its rollback/close and returns the connection to QueuePool.
                result = await anyio.to_thread.run_sync(
                    _run_sync,
                    abandon_on_cancel=False,
                )
            elapsed_ms = round((time.monotonic() - started_at) * 1000, 2)
            if timeout_scope.cancel_called or (time.monotonic() - started_at) > total_timeout_seconds:
                raise MCPQueryTimeoutError("MCP database read exceeded total timeout budget.")
        finally:
            sem.release()

        if scoped_key is not None:
            _store_cached_result(scoped_key, result, ttl_seconds)
        last_mcp_read_meta.set(
            MCPReadMeta(
                cache_used=False,
                cache_age_seconds=0.0,
                ttl_seconds=ttl_seconds if scoped_key is not None else 0.0,
                db_queries_executed=query_count_holder[0],
                query_budget=query_budget,
                duration_ms=elapsed_ms,
            )
        )
        if leader_holder is not None:
            leader_holder["result"] = result
        return copy.deepcopy(result)
    except BaseException as exc:
        if leader_holder is not None:
            leader_holder["exc"] = exc
        raise
    finally:
        if inflight_key is not None and is_leader and leader_holder is not None:
            with _INFLIGHT_LOCK:
                _INFLIGHT_READS.pop(inflight_key, None)
            leader_holder["event"].set()
