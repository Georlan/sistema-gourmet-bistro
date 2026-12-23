import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import ContextVar
import os
import select
import threading
from time import monotonic

from anyio.lowlevel import RunVar
from anyio.to_thread import current_default_thread_limiter
from fastapi import HTTPException, Request
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, declarative_base, sessionmaker, with_loader_criteria
from sqlalchemy.pool import QueuePool

from .config import settings

# Dedicated executor for Session.close() so DB cleanup never blocks the asyncio
# event loop AND can never starve behind AnyIO's request worker threadpool.
_DB_CLOSE_EXECUTOR = ThreadPoolExecutor(
    max_workers=4,
    thread_name_prefix="koma-db-close",
)

# AJUSTADO: connect_args agora é condicional para não travar no PostgreSQL (Supabase)
connect_args = {"connect_timeout": 10}
if settings.DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False, "timeout": 30.0}

Base = declarative_base()


@event.listens_for(Session, "after_commit")
def _close_revoked_websockets(session):
    if session.in_nested_transaction():
        return  # Releasing a savepoint does not make its writes durable.
    if session.info.pop("outbox_pending_notification", False):
        from .services.outbox import default_outbox_worker
        default_outbox_worker.wake()
    revoked = session.info.pop("revoked_websocket_sessions", set())
    if revoked:
        from .websocket_manager import manager
        for restaurante_id, user_id in revoked:
            manager.revoke(restaurante_id, user_id)
    revoked_sa = session.info.pop("revoked_super_admin_websocket_sessions", set())
    if revoked_sa:
        from .websocket_manager import manager
        for operator_id, username in revoked_sa:
            manager.revoke_super_admin(operator_id=operator_id, username=username)
    session.info.pop("print_monitor_commit_tenants", None)
    pending = session.info.pop("operational_realtime_after_commit", [])
    if pending:
        from .websocket_manager import manager
        for envelope in pending:
            if envelope.get("action") == "super_admin_broadcast":
                msg = envelope.get("message") or {}
                manager.broadcast_super_admin_sync(
                    msg.get("scope", "all"),
                    reason=msg.get("reason"),
                )
            else:
                manager.broadcast_sync(
                    envelope["message"], envelope["restaurante_id"],
                    target_audience=envelope["audience"],
                )


@event.listens_for(Session, "before_commit")
def _flush_batched_pg_notify(session):
    if session.in_nested_transaction():
        return
    payloads = session.info.pop("_koma_pg_notify_batch", None)
    if not payloads:
        return
    bind = session.get_bind()
    if bind is None or bind.dialect.name != "postgresql":
        return
    from .services.operational_realtime_bus import OperationalRealtimeBus
    OperationalRealtimeBus.flush_batch(session, payloads)


@event.listens_for(Session, "after_rollback")
def _discard_websocket_revocations(session):
    nested = session.get_nested_transaction()
    snapshots = session.info.get("commit_notification_savepoints", {})
    if nested in snapshots:
        outbox, revocations, sa_revocations, broadcasts, print_monitors, pg_notify_batch = snapshots[nested]
        session.info["outbox_pending_notification"] = outbox
        session.info["revoked_websocket_sessions"] = set(revocations)
        session.info["revoked_super_admin_websocket_sessions"] = set(sa_revocations)
        session.info["operational_realtime_after_commit"] = list(broadcasts)
        session.info["print_monitor_commit_tenants"] = set(print_monitors)
        session.info["_koma_pg_notify_batch"] = list(pg_notify_batch)
        return
    session.info.pop("outbox_pending_notification", None)
    session.info.pop("revoked_websocket_sessions", None)
    session.info.pop("revoked_super_admin_websocket_sessions", None)
    session.info.pop("operational_realtime_after_commit", None)
    session.info.pop("print_monitor_commit_tenants", None)
    session.info.pop("_koma_pg_notify_batch", None)


@event.listens_for(Session, "after_transaction_create")
def _snapshot_commit_notifications(session, transaction):
    if transaction.nested:
        session.info.setdefault("commit_notification_savepoints", {})[transaction] = (
            session.info.get("outbox_pending_notification", False),
            set(session.info.get("revoked_websocket_sessions", set())),
            set(session.info.get("revoked_super_admin_websocket_sessions", set())),
            list(session.info.get("operational_realtime_after_commit", [])),
            set(session.info.get("print_monitor_commit_tenants", set())),
            list(session.info.get("_koma_pg_notify_batch", [])),
        )


@event.listens_for(Session, "after_transaction_end")
def _clean_commit_notifications(session, transaction):
    session.info.get("commit_notification_savepoints", {}).pop(transaction, None)
    if transaction.parent is None:
        # Session.close() can end a transaction without after_rollback.
        session.info.pop("outbox_pending_notification", None)
        session.info.pop("revoked_websocket_sessions", None)
        session.info.pop("revoked_super_admin_websocket_sessions", None)
        session.info.pop("operational_realtime_after_commit", None)
        session.info.pop("print_monitor_commit_tenants", None)
        session.info.pop("_koma_pg_notify_batch", None)
        session.info.pop("commit_notification_savepoints", None)

# ContextVar to track the logical restaurante_id for the current request context
current_restaurante_id: ContextVar[int | None] = ContextVar(
    "current_restaurante_id", default=None
)
_UNSET_TENANT = object()


class TenantScopeError(RuntimeError):
    """Indica divergência ou tentativa de escrita fora do tenant da sessão."""


def _valid_tenant_id(restaurante_id: object) -> bool:
    return (
        isinstance(restaurante_id, int)
        and not isinstance(restaurante_id, bool)
        and restaurante_id > 0
    )


def require_tenant_id() -> int:
    """
    Retorna o restaurante_id do contexto autenticado atual.
    Lança HTTP 401 se o contexto não estiver preenchido.
    Nunca retorna fallback como 1 — cada rota deve ter tenant explícito.
    """
    from fastapi import HTTPException

    rid = current_restaurante_id.get()
    if not _valid_tenant_id(rid):
        raise HTTPException(
            status_code=401,
            detail="Sessão sem tenant identificado. Faça login novamente.",
        )
    return int(rid)


class TenantSession(Session):
    def __init__(self, *args, **kwargs):
        # Uma sessão só fica permanentemente vinculada quando o chamador passa
        # restaurante_id explicitamente. SessionLocal() puro acompanha o
        # ContextVar vigente em cada operação, o que permite jobs/contextos
        # controlados mudarem de escopo antes de iniciar a transação sem manter
        # uma identidade antiga capturada no construtor.
        restaurante_id = kwargs.pop("restaurante_id", _UNSET_TENANT)
        super().__init__(*args, **kwargs)
        self.restaurante_id: int | None = (
            int(restaurante_id)
            if restaurante_id is not _UNSET_TENANT and _valid_tenant_id(restaurante_id)
            else None
        )


def _effective_tenant_id(session: Session | None = None) -> int | None:
    """Resolve uma única identidade de tenant para ORM e RLS.

    Sessões explicitamente vinculadas têm precedência. Se também existir um
    ContextVar válido, ambos precisam concordar; a aplicação falha fechada em
    vez de executar ORM sob um tenant e PostgreSQL RLS sob outro. Sessões não
    vinculadas acompanham o ContextVar atual.
    """
    session_tenant = getattr(session, "restaurante_id", None) if session else None
    context_tenant = current_restaurante_id.get()
    session_valid = _valid_tenant_id(session_tenant)
    context_valid = _valid_tenant_id(context_tenant)

    if session_valid and context_valid and int(session_tenant) != int(context_tenant):
        raise TenantScopeError(
            "Escopo multi-tenant inconsistente entre sessão e contexto da requisição."
        )
    if session_valid:
        return int(session_tenant)
    if context_valid:
        return int(context_tenant)
    return None


def bind_session_to_tenant(db: TenantSession, restaurante_id: int) -> None:
    """Vincula uma sessão a um tenant antes da próxima transação.

    Uma transação já iniciada pode ter recebido o sentinela RLS ``0``. Nesse
    caso ela é descartada antes de trocar o tenant, impedindo que a mesma
    transação mude de identidade no meio do caminho.
    """
    if not _valid_tenant_id(restaurante_id):
        raise ValueError("restaurante_id deve ser um inteiro positivo")
    if db.in_transaction():
        db.rollback()
    db.restaurante_id = int(restaurante_id)


@contextmanager
def tenant_session_scope(db: TenantSession, restaurante_id: int):
    """Troca temporariamente ContextVar + sessão e restaura ambos ao sair.

    O helper é destinado a fluxos públicos que primeiro resolvem o restaurante
    e só então podem consultar tabelas protegidas. Qualquer transação ainda
    aberta é revertida ao sair para impedir que uma conexão continue carregando
    o tenant temporário. Rotas que escrevem dentro do escopo devem fazer commit
    antes do fim do bloco, como já ocorre nos fluxos de OTP e rate limit.
    """
    if not _valid_tenant_id(restaurante_id):
        raise ValueError("restaurante_id deve ser um inteiro positivo")

    previous_session_tenant = getattr(db, "restaurante_id", None)
    context_token = current_restaurante_id.set(int(restaurante_id))
    try:
        bind_session_to_tenant(db, int(restaurante_id))
        yield int(restaurante_id)
    finally:
        if db.in_transaction():
            db.rollback()
        db.restaurante_id = (
            int(previous_session_tenant)
            if _valid_tenant_id(previous_session_tenant)
            else None
        )
        current_restaurante_id.reset(context_token)


@event.listens_for(TenantSession, "after_begin")
def _set_postgres_tenant_for_transaction(session, transaction, connection):
    """Aplica o mesmo tenant efetivo do ORM a toda transação PostgreSQL."""
    if connection.dialect.name != "postgresql":
        return
    if getattr(transaction, "nested", False):
        # Savepoint runs on the parent transaction's connection where is_local=true is already bound.
        return

    restaurante_id = _effective_tenant_id(session)
    connection.execute(
        text("SELECT set_config('app.current_restaurante_id', :id, true)"),
        {"id": get_tenant_id_str(restaurante_id)},
    )


@event.listens_for(TenantSession, "before_flush")
def _guard_tenant_writes(session, flush_context, instances):
    """Bloqueia escrita cross-tenant antes de SQL/RLS e cobre também SQLite."""
    tenant_id = _effective_tenant_id(session)
    if tenant_id is None:
        return

    seen: set[int] = set()
    for obj in list(session.new) + list(session.dirty) + list(session.deleted):
        marker = id(obj)
        if marker in seen:
            continue
        seen.add(marker)
        if not hasattr(type(obj), "restaurante_id"):
            continue

        object_tenant = getattr(obj, "restaurante_id", None)
        if obj in session.new and object_tenant is None:
            setattr(obj, "restaurante_id", tenant_id)
            object_tenant = tenant_id

        if not _valid_tenant_id(object_tenant) or int(object_tenant) != tenant_id:
            raise TenantScopeError(
                f"Escrita cross-tenant bloqueada para {type(obj).__name__}: "
                f"sessão={tenant_id}, objeto={object_tenant!r}."
            )


@event.listens_for(Session, "before_flush")
def _track_sqlite_product_images(session, flush_context, instances):
    from .services.product_image_lifecycle import sqlite_track_changes
    with session.no_autoflush:
        sqlite_track_changes(session)


_TENANT_FILTERED_MAPPERS_COUNT = -1
_TENANT_FILTERED_MODELS: tuple[type, ...] = ()
_TENANT_FILTERED_LOCK = threading.Lock()


def _tenant_filtered_models() -> tuple[type, ...]:
    global _TENANT_FILTERED_MAPPERS_COUNT, _TENANT_FILTERED_MODELS
    mappers = tuple(Base.registry.mappers)
    count = len(mappers)
    if count != _TENANT_FILTERED_MAPPERS_COUNT:
        with _TENANT_FILTERED_LOCK:
            mappers = tuple(Base.registry.mappers)
            count = len(mappers)
            if count != _TENANT_FILTERED_MAPPERS_COUNT:
                _TENANT_FILTERED_MODELS = tuple(
                    mapper.class_
                    for mapper in mappers
                    if hasattr(mapper.class_, "restaurante_id")
                )
                _TENANT_FILTERED_MAPPERS_COUNT = count
    return _TENANT_FILTERED_MODELS


@event.listens_for(Session, "do_orm_execute")
def _add_tenant_id_filtering_criteria(execute_state):
    # Garante que a filtragem se aplica apenas a consultas SELECT comuns de entidades.
    if (
        execute_state.is_select
        and not execute_state.is_column_load
        and not execute_state.is_relationship_load
    ):
        tenant_id = _effective_tenant_id(execute_state.session)
        if tenant_id is not None:
            # Aplica recursivamente o filtro usando a tupla em cache dos modelos tenant-scoped.
            for cls in _tenant_filtered_models():
                execute_state.statement = execute_state.statement.options(
                    with_loader_criteria(
                        cls,
                        lambda target_cls: target_cls.restaurante_id == tenant_id,
                        track_closure_variables=True,
                    )
                )


def _is_dbapi_socket_cleanly_idle(dbapi_conn) -> bool:
    """Verifica sem roundtrip de rede se o socket TCP continua ocioso e íntegro.

    Em conexões PostgreSQL (psycopg2), uma conexão ociosa no pool não deve ter
    bytes pendentes de leitura no buffer do kernel. Se o Supavisor/PostgreSQL
    reiniciar ou encerrar a conexão (enviando ``FATAL``, ``FIN`` ou ``RST``),
    o descritor ``fileno()`` torna-se imediatamente legível no ``select(..., 0)``,
    permitindo detectar desconexões em sub-milissegundos mesmo dentro da janela
    de frescor do ``smart_pre_ping``.
    """
    fileno_fn = getattr(dbapi_conn, "fileno", None)
    if not callable(fileno_fn):
        return True
    try:
        fd = fileno_fn()
        if not isinstance(fd, int) or fd < 0:
            return False
        readable, _, exceptional = select.select([fd], [], [fd], 0.0)
        return not readable and not exceptional
    except Exception:
        return False


def install_smart_pre_ping(
    target_engine,
    *,
    fresh_seconds: float | None = None,
    clock=monotonic,
) -> None:
    """Evita ``SELECT 1`` redundante em conexões recém-devolvidas ao pool LIFO.

    Mantém ``pool_pre_ping=True`` ativo para qualquer conexão que tenha ficado
    ociosa por ``fresh_seconds`` ou mais, que apresente EOF/erro no socket TCP
    (reinício do pooler/servidor) ou quando qualquer conexão do pool sofrer
    invalidação, preservando integralmente a proteção contra conexões mortas.
    """
    pool = getattr(target_engine, "pool", None)
    if not isinstance(pool, QueuePool) or not getattr(pool, "_pre_ping", False):
        return

    ttl = (
        float(settings.DB_PRE_PING_FRESH_SECONDS)
        if fresh_seconds is None
        else max(0.0, float(fresh_seconds))
    )
    lock = threading.Lock()
    last_validated_at: dict[int, float] = {}
    original_do_ping = target_engine.dialect.do_ping

    def _mark_fresh(dbapi_conn) -> None:
        if dbapi_conn is None or getattr(dbapi_conn, "closed", 0):
            return
        with lock:
            last_validated_at[id(dbapi_conn)] = float(clock())

    def _evict(dbapi_conn) -> None:
        if dbapi_conn is None:
            return
        with lock:
            last_validated_at.pop(id(dbapi_conn), None)

    def _evict_all() -> None:
        with lock:
            last_validated_at.clear()

    @event.listens_for(pool, "connect")
    def _on_connect(dbapi_conn, _connection_record):
        _mark_fresh(dbapi_conn)

    @event.listens_for(pool, "checkin")
    def _on_checkin(dbapi_conn, _connection_record):
        _mark_fresh(dbapi_conn)

    @event.listens_for(pool, "close")
    def _on_close(dbapi_conn, _connection_record):
        _evict(dbapi_conn)

    @event.listens_for(pool, "invalidate")
    def _on_invalidate(dbapi_conn, _connection_record, _exception):
        _evict_all()

    @event.listens_for(pool, "soft_invalidate")
    def _on_soft_invalidate(dbapi_conn, _connection_record, _exception):
        _evict_all()

    def _smart_do_ping(dbapi_conn) -> bool:
        if dbapi_conn is None or getattr(dbapi_conn, "closed", 0):
            _evict_all()
            return original_do_ping(dbapi_conn)

        conn_id = id(dbapi_conn)
        now = float(clock())
        if ttl > 0.0:
            with lock:
                last_ok = last_validated_at.get(conn_id)
            if (
                last_ok is not None
                and (now - last_ok) < ttl
                and _is_dbapi_socket_cleanly_idle(dbapi_conn)
            ):
                return True

        try:
            alive = bool(original_do_ping(dbapi_conn))
        except Exception:
            _evict_all()
            raise

        if alive:
            with lock:
                last_validated_at[conn_id] = float(clock())
        else:
            _evict_all()
        return alive

    target_engine.dialect.do_ping = _smart_do_ping


# Connection pool tuning for PostgreSQL (Supabase/Railway)
# SQLite uses StaticPool internally and doesn't accept these args
if settings.DATABASE_URL.startswith("sqlite"):
    engine = create_engine(settings.DATABASE_URL, connect_args=connect_args)
else:
    engine = create_engine(
        settings.DATABASE_URL,
        pool_size=settings.DB_POOL_SIZE,
        max_overflow=settings.DB_MAX_OVERFLOW,
        pool_timeout=settings.DB_POOL_TIMEOUT,
        pool_recycle=settings.DB_POOL_RECYCLE,
        pool_use_lifo=True,
        pool_pre_ping=True,
        connect_args=connect_args,
    )
    install_smart_pre_ping(engine)
from .database_diagnostics import install_pool_diagnostics

install_pool_diagnostics(engine, current_restaurante_id.get)

SessionLocal = sessionmaker(
    class_=TenantSession,
    autocommit=False,
    autoflush=False,
    bind=engine,
)


@event.listens_for(engine, "connect")
def set_default_sqlite_pragma(dbapi_connection, connection_record):
    if settings.DATABASE_URL.startswith("sqlite"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=30000")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


# Pre-populate registry cache
engines = {"default": engine}
sessionmakers = {"default": SessionLocal}


@event.listens_for(Base.metadata, "after_create")
def insert_default_restaurant(target, connection, **kw):
    connection.execute(
        text(
            "INSERT INTO restaurantes (id, nome, plano) VALUES "
            "(1, 'Kôma Bistrô', 'pocket') ON CONFLICT (id) DO NOTHING"
        )
    )


def get_tenant_id_str(restaurante_id: int | None) -> str:
    if _valid_tenant_id(restaurante_id):
        return str(restaurante_id)
    return "0"


# DB Session dependency generator supporting dynamic tenant databases
_sync_admission: RunVar[asyncio.BoundedSemaphore] = RunVar("koma_sync_db_admission")


async def _admit_sync_request(request: Request | None) -> asyncio.BoundedSemaphore | None:
    # A sync dependency can hold a checkout while FastAPI queues the endpoint
    # (or response validation) on the same workers as QueuePool waiters.
    # Queue *before* dispatch. Leave workers for these continuations. Long-lived
    # async streams and workers outside the HTTP lifecycle do not take a slot.
    if (request is None or engine.dialect.name != "postgresql"
            or not isinstance(engine.pool, QueuePool)
            or asyncio.iscoroutinefunction(request.scope.get("endpoint"))):
        return None
    slots = _sync_admission.get(None)
    if slots is None:
        workers = int(current_default_thread_limiter().total_tokens)
        capacity = max(1, min(workers // 2, 2 * engine.pool.size()))
        slots = asyncio.BoundedSemaphore(capacity)
        _sync_admission.set(slots)
    try:
        await asyncio.wait_for(slots.acquire(), timeout=engine.pool.timeout())
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=503, detail="Servidor ocupado. Tente novamente.") from exc
    return slots


async def get_db(request: Request = None):
    """Uma sessão por requisição, com fila assíncrona antes do pool síncrono."""
    from .database_diagnostics import db_operation_scope

    op_label = None
    if request is not None:
        route = request.scope.get("route")
        route_path = getattr(route, "path", None)
        if route_path:
            op_label = f"{request.method} {route_path}"

    slots = await _admit_sync_request(request)
    try:
        with db_operation_scope(op_label):
            db = SessionLocal(restaurante_id=current_restaurante_id.get())
            try:
                yield db
            finally:
                loop = asyncio.get_running_loop()
                await loop.run_in_executor(_DB_CLOSE_EXECUTOR, db.close)
    finally:
        if slots is not None:
            slots.release()


def validate_postgres_runtime_role() -> None:
    """Falha cedo quando DATABASE_URL usa uma identidade capaz de ignorar RLS."""
    if engine.dialect.name != "postgresql":
        return

    print("[DATABASE] Validando role PostgreSQL de runtime...", flush=True)
    with engine.connect() as connection:
        role = connection.execute(
            text(
                """
            SELECT
                current_user AS role_name,
                rol.rolsuper AS is_superuser,
                rol.rolbypassrls AS bypass_rls,
                pg_has_role(current_user, 'koma_app', 'member') AS is_koma_app,
                EXISTS (
                    SELECT 1
                    FROM pg_class cls
                    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
                    WHERE ns.nspname = 'public'
                      AND cls.relkind = 'r'
                      AND pg_get_userbyid(cls.relowner) = current_user
                      AND (
                          cls.relname = 'restaurantes'
                          OR EXISTS (
                              SELECT 1
                              FROM information_schema.columns col
                              WHERE col.table_schema = 'public'
                                AND col.table_name = cls.relname
                                AND col.column_name = 'restaurante_id'
                          )
                      )
                ) AS owns_tenant_table
            FROM pg_roles rol
            WHERE rol.rolname = current_user
            """
            )
        ).mappings().one()

    failures = []
    if role["is_superuser"]:
        failures.append("é superuser")
    if role["bypass_rls"]:
        failures.append("possui BYPASSRLS")
    if role["owns_tenant_table"]:
        failures.append("é proprietário de tabela tenant")
    if not role["is_koma_app"]:
        failures.append("não é membro da role koma_app")
    if failures:
        from .config import is_homologation_environment
        environment = os.getenv("ENVIRONMENT", "production").strip().lower()
        unsafe_override_requested = os.getenv("STRICT_RLS_ROLE_CHECK", "true").strip().lower() == "false"
        if not (is_homologation_environment(environment) and unsafe_override_requested):
            raise RuntimeError(
                "DATABASE_URL insegura para o runtime PostgreSQL: "
                f"role {role['role_name']!r} " + ", ".join(failures) + ". "
                "Em produção esta trava não pode ser desabilitada. Use uma role "
                "LOGIN dedicada, sem SUPERUSER/BYPASSRLS, sem ownership de tabelas "
                "tenant e membro de koma_app."
            )
        print(
            f"[DATABASE] Aviso: Role PostgreSQL {role['role_name']!r} "
            f"({', '.join(failures)}). Override inseguro aceito somente em {environment!r}.",
            flush=True,
        )
    else:
        print(
            f"[DATABASE] Role de runtime {role['role_name']!r} validada com segurança.",
            flush=True,
        )
