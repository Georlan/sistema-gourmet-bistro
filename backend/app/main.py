import os
import json
import logging
import uuid
import re
import sys
from datetime import datetime, timezone
from contextlib import asynccontextmanager
from time import perf_counter
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import is_production_environment, settings
from .database import Base, current_restaurante_id, engine
from .logging_security import install_sensitive_query_log_filter
from .mcp_edge import install_engineering_mcp
from .routes import (
    atendimento_printing,
    atendimentos,
    auth,
    b8_finance,
    b8_supply,
    caixa,
    cardapio,
    cardapio_clientes,
    cardapio_config_bridge,
    cardapio_digital,
    cupons,
    customer_satisfaction,
    estoque,
    modificadores,
    optimization,
    online_payments,
    online_payment_review,
    pix_receipts,
    pagbank_payments,
    direct_pix,
    orders,
    print_agents,
    printing,
    products,
    relatorios,
    restaurant_features,
    smartpos,
    super_admin,
    super_admin_whatsapp,
    super_admin_onboarding,
    tables,
    tenant_whatsapp,
    whatsapp_opt_out,
    staff_push,
    websocket,
    whatsapp_webhook,
)


install_sensitive_query_log_filter()



@asynccontextmanager
async def lifespan(app: FastAPI):
    run_migrations_override = os.getenv("RUN_MIGRATIONS_ON_STARTUP")
    running_on_railway = bool(
        os.getenv("RAILWAY_PROJECT_ID") or os.getenv("RAILWAY_ENVIRONMENT_ID")
    )
    run_migrations_here = not running_on_railway and (
        run_migrations_override.lower() == "true"
        if run_migrations_override is not None
        else settings.MIGRATION_DATABASE_URL == settings.DATABASE_URL
    )
    if run_migrations_here:
        await run_migrations_on_startup()
    else:
        print("[ALEMBIC] Migração no startup ignorada; usando o pre-deploy.", flush=True)

    from .database import validate_postgres_runtime_role

    validate_postgres_runtime_role()
    if should_create_schema_on_startup():
        Base.metadata.create_all(bind=engine)
        from .signup_models import SignupBase
        SignupBase.metadata.create_all(bind=engine)
        from .contract_models import ContractEvidenceBase
        ContractEvidenceBase.metadata.create_all(bind=engine)
        from .super_admin_finance_models import FinanceBase
        FinanceBase.metadata.create_all(bind=engine)
    else:
        print(
            "[DATABASE] create_all desativado; Alembic é a fonte do esquema.",
            flush=True,
        )

    # Inicializa o worker da Outbox se não estiver em ambiente de teste ou se habilitado explicitamente
    worker_enabled = os.getenv("ENABLE_OUTBOX_WORKER", "true").lower() == "true" and os.getenv("ENVIRONMENT") != "test"
    outbox_task = None
    signup_task = None
    image_gc_task = None
    billing_task = None
    online_reconciliation_task = None
    if worker_enabled:
        from .services.outbox import default_outbox_worker
        outbox_task = default_outbox_worker.start()
        import asyncio
        from .services.signup_notifications import run_worker
        signup_task = asyncio.create_task(run_worker())
        from .services.product_image_worker import run_worker as run_image_gc
        image_gc_task = asyncio.create_task(run_image_gc())
        from .services.direct_pix_billing_worker import run_worker as run_billing
        billing_task = asyncio.create_task(run_billing())
        from .services.online_payments.reconciliation_worker import run_worker as run_online_reconciliation
        online_reconciliation_task = asyncio.create_task(run_online_reconciliation())
        print("[OUTBOX] Worker de integração assíncrona iniciado no lifespan.", flush=True)

    from .services.order_chat_hub import order_chat_hub
    from .services.print_delivery import print_wakeup_hub
    from .websocket_manager import manager
    manager.start()
    # O listener do chat inicia no primeiro assinante SSE, evitando reservar uma
    # conexao de sessao do Supabase quando nenhum chat esta aberto.
    # subscribe_caixa/subscribe_conversation aguardam wait_ready antes do stream.
    try:
        yield
    finally:
        import asyncio
        await asyncio.to_thread(order_chat_hub.stop)
        await asyncio.to_thread(print_wakeup_hub.stop)
        await asyncio.to_thread(manager.stop)
        if online_reconciliation_task:
            import contextlib
            online_reconciliation_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await online_reconciliation_task
        if image_gc_task:
            import contextlib
            image_gc_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await image_gc_task
        if billing_task:
            import contextlib
            billing_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await billing_task
        if signup_task:
            import contextlib
            signup_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await signup_task
        if outbox_task and worker_enabled:
            from .services.outbox import default_outbox_worker
            await default_outbox_worker.stop()
            print("[OUTBOX] Worker de integração finalizado com sucesso.", flush=True)


def _public_api_docs_enabled() -> bool:
    if os.getenv("ENABLE_PUBLIC_API_DOCS", "false").strip().lower() == "true":
        return True
    return not is_production_environment(os.getenv("ENVIRONMENT", "production"))


_DOCS_ENABLED = _public_api_docs_enabled()

app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.PROJECT_VERSION,
    description="Backend API local para o App de Garçons e Caixas do Bistrô",
    lifespan=lifespan,
    docs_url="/docs" if _DOCS_ENABLED else None,
    redoc_url="/redoc" if _DOCS_ENABLED else None,
    openapi_url="/openapi.json" if _DOCS_ENABLED else None,
)

request_logger = logging.getLogger("koma.http")
request_logger.setLevel(logging.INFO)
request_logger.propagate = False
if not request_logger.handlers:
    request_logger.addHandler(logging.StreamHandler(sys.stdout))


def _instance_id() -> str:
    from .websocket_manager import manager
    return manager.bus.instance_id[:8] if manager.bus else "local"


def _route_pattern(request: Request) -> str:
    route = request.scope.get("route")
    return getattr(route, "path", None) or "<unmatched>"


def _validation_diagnostic(exc: Exception) -> dict:
    from pydantic import ValidationError
    if not isinstance(exc, ValidationError):
        return {}
    from .schemas import ConfiguracaoRestauranteResponse
    allowed = ConfiguracaoRestauranteResponse.model_fields if exc.title == "ConfiguracaoRestauranteResponse" else {}
    errors = exc.errors(include_url=False, include_context=False, include_input=False)
    return {"validation_error_count": len(errors), "validation_errors": [
        {"field": str(error["loc"][0]) if error.get("loc") and error["loc"][0] in allowed else "<redacted>",
         "type": error["type"]}
        for error in errors[:10]
    ]}


def _log_auth_rejection(request: Request, reason: str) -> None:
    request_logger.warning(json.dumps({
        "event": "auth_rejected", "timestamp": datetime.now(timezone.utc).isoformat(),
        "request_id": getattr(request.state, "request_id", None),
        "method": request.method, "path": _route_pattern(request),
        "status_code": 401, "reason": reason,
    }, separators=(",", ":")))


def _dbapi_diagnostic(exc: Exception) -> dict:
    """Classifica falhas DBAPI sem registrar SQL, parâmetros, DSN ou mensagem."""
    from sqlalchemy.exc import DBAPIError

    if not isinstance(exc, DBAPIError):
        return {}
    diagnostic = {"db_connection_invalidated": bool(exc.connection_invalidated)}
    for field in ("sqlstate", "pgcode"):  # psycopg 3 / psycopg2
        code = getattr(exc.orig, field, None)
        if isinstance(code, str) and re.fullmatch(r"[A-Z0-9]{5}", code):
            diagnostic["db_sqlstate"] = code
            break
    return diagnostic


def _log_unexpected_error(request: Request, exc: Exception) -> None:
    request_logger.error(json.dumps({
        "event": "http_exception",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "request_id": getattr(request.state, "request_id", None),
        "support_code": (getattr(request.state, "request_id", "") or "")[:12],
        "restaurante_id": getattr(request.state, "restaurante_id", None),
        "instance": _instance_id(),
        "deployment_sha": _deployment_commit(),
        "method": request.method,
        "path": _route_pattern(request),
        "status_code": 500,
        "duration_ms": round((perf_counter() - getattr(request.state, "started_at", perf_counter())) * 1_000, 2),
        "exception_type": type(exc).__name__,
        **_validation_diagnostic(exc),
        **_dbapi_diagnostic(exc),
    }, separators=(",", ":")))


def should_create_schema_on_startup() -> bool:
    """Restringe create_all a SQLite/desenvolvimento ou opt-in explícito."""
    override = os.getenv("CREATE_SCHEMA_ON_STARTUP")
    if override is not None:
        return override.strip().lower() == "true"

    environment = os.getenv("ENVIRONMENT", "").strip().lower()
    return engine.dialect.name == "sqlite" or environment in {"development", "test"}


async def run_migrations_on_startup():
    """Executa as migrações Alembic no ambiente que não usa pre-deploy."""
    migration_engine = None
    try:
        import sqlalchemy as sa
        from alembic import command
        from alembic.config import Config
        from sqlalchemy import inspect as sa_inspect

        backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        alembic_cfg_path = os.path.join(backend_dir, "alembic.ini")
        alembic_cfg = Config(alembic_cfg_path)
        alembic_cfg.set_main_option("sqlalchemy.url", settings.MIGRATION_DATABASE_URL)

        print("[ALEMBIC] Verificando estado do banco de dados...")
        migration_engine = sa.create_engine(settings.MIGRATION_DATABASE_URL)
        with migration_engine.connect() as conn:
            insp = sa_inspect(conn)
            has_alembic_version = insp.has_table("alembic_version")
            has_mesa_origem_id = False
            has_itens_restaurante_id = False
            if insp.has_table("comandas"):
                cmd_cols = {column["name"] for column in insp.get_columns("comandas")}
                has_mesa_origem_id = "mesa_origem_id" in cmd_cols
            if insp.has_table("itens"):
                item_cols = {column["name"] for column in insp.get_columns("itens")}
                has_itens_restaurante_id = "restaurante_id" in item_cols
            migration_ran = has_mesa_origem_id and has_itens_restaurante_id

        if not has_alembic_version:
            print("[ALEMBIC] Banco pré-Alembic detectado. Aplicando stamp em dcbca6699d38...")
            command.stamp(alembic_cfg, "dcbca6699d38")
        elif not migration_ran:
            print("[ALEMBIC] Estado inconsistente detectado; restaurando o marco inicial.")
            with migration_engine.connect() as conn:
                conn.execute(sa.text("UPDATE alembic_version SET version_num = 'dcbca6699d38'"))
                conn.commit()

        print("[ALEMBIC] Rodando upgrade heads...")
        command.upgrade(alembic_cfg, "heads")
        print("[ALEMBIC] Migrações concluídas com sucesso.")
        # Não repare esquema manualmente depois do upgrade. Toda alteração de
        # DDL pertence a uma revisão Alembic versionada e auditável.
    except Exception as exc:
        print(f"[ALEMBIC] Erro ao rodar migrações automáticas: {exc}")
        import traceback

        traceback.print_exc()
        if os.getenv("ENVIRONMENT") != "test":
            raise RuntimeError(
                f"Falha crítica na migração de inicialização do banco: {exc}"
            ) from exc
    finally:
        if migration_engine is not None:
            migration_engine.dispose()


@app.middleware("http")
async def enforce_max_request_body_size(request: Request, call_next):
    from .services.http_limits import DEFAULT_GLOBAL_MAX_BODY_BYTES

    raw_len = (request.headers.get("content-length") or "").strip()
    if raw_len:
        try:
            if int(raw_len) > DEFAULT_GLOBAL_MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Requisição excede o tamanho máximo permitido."},
                )
        except ValueError:
            return JSONResponse(
                status_code=400,
                content={"detail": "Cabeçalho Content-Length inválido."},
            )
    return await call_next(request)


@app.middleware("http")
async def add_request_id_and_structured_log(request: Request, call_next):
    supplied_request_id = (request.headers.get("X-Request-ID") or "").strip()
    request_id = (
        supplied_request_id
        if re.fullmatch(r"[A-Za-z0-9_-]{8,64}", supplied_request_id)
        else uuid.uuid4().hex
    )
    request.state.request_id = request_id
    started_at = perf_counter()
    request.state.started_at = started_at
    try:
        response = await call_next(request)
    except Exception as exc:
        _log_unexpected_error(request, exc)
        response = JSONResponse(status_code=500, content={"detail": "Erro interno do servidor."})
    duration_ms = round((perf_counter() - started_at) * 1_000, 2)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Koma-Instance"] = _instance_id()
    request_logger.info(
        json.dumps(
            {
                "event": "http_request",
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "request_id": request_id,
                "support_code": request_id[:12],
                "restaurante_id": getattr(request.state, "restaurante_id", None),
                "instance": _instance_id(),
                "deployment_sha": _deployment_commit(),
                "method": request.method,
                "path": _route_pattern(request),
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            },
            separators=(",", ":"),
        )
    )
    return response


@app.middleware("http")
async def handle_unhandled_exceptions_middleware(request: Request, call_next):
    try:
        return await call_next(request)
    except Exception as exc:
        request_id = getattr(request.state, "request_id", None) or uuid.uuid4().hex
        request.state.request_id = request_id
        _log_unexpected_error(request, exc)
        is_dev = os.getenv("ENVIRONMENT", "production").lower() == "development"
        body = {"detail": "Erro interno do servidor."}
        if is_dev:
            body["error"] = str(exc)
        return JSONResponse(status_code=500, content=body, headers={
            "X-Request-ID": request_id,
            "X-Koma-Instance": _instance_id(),
        })


@app.middleware("http")
async def add_request_tenant_context(request: Request, call_next):
    if request.method == "OPTIONS":
        return await call_next(request)

    tenant_id = request.headers.get("X-Tenant-ID", "default")
    restaurante_id: int | None = None
    auth_header = request.headers.get("Authorization")

    # Tokens opacos de impressão (koma_ag_*) e de agentes de provisionamento/leitura são autenticados nas próprias rotas
    if (
        request.headers.get("X-Agent-Token")
        or (auth_header and auth_header.startswith("Bearer koma_ag_"))
        or request.url.path == "/api/provisioning/express"
        or request.url.path == "/api/provisioning/tenants"
        or request.url.path.startswith("/api/provisioning/tenants/")
        or request.url.path.startswith("/api/provisioning/agent-coordination/")
    ):
        return await call_next(request)

    if auth_header:
        if not auth_header.startswith("Bearer "):
            _log_auth_rejection(request, "malformed_bearer")
            return JSONResponse(
                status_code=401,
                content={
                    "detail": "Cabeçalho de autorização mal-formatado. Formato esperado: 'Bearer <token>'."
                },
            )
        try:
            parts = auth_header.split(" ")
            if len(parts) < 2:
                import jwt
                raise jwt.DecodeError("Token ausente no cabeçalho Bearer")
            token = parts[1]
            import jwt

            payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
            rid = payload.get("restaurante_id")
            role = payload.get("role", "")
            if isinstance(rid, bool):
                _log_auth_rejection(request, "invalid_tenant_claim")
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Identificação do restaurante inválida ou ausente no token."},
                )
            try:
                parsed_rid = int(rid)
            except (TypeError, ValueError):
                _log_auth_rejection(request, "invalid_tenant_claim")
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Identificação do restaurante inválida ou ausente no token."},
                )
            if parsed_rid < 0 or (parsed_rid == 0 and role != "superadmin"):
                _log_auth_rejection(request, "invalid_tenant_claim")
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Identificação do restaurante inválida ou ausente no token."},
                )
            restaurante_id = parsed_rid
        except jwt.PyJWTError as exc:
            reason = "expired_token" if isinstance(exc, jwt.ExpiredSignatureError) else (
                "invalid_signature" if isinstance(exc, jwt.InvalidSignatureError) else "invalid_token"
            )
            _log_auth_rejection(request, reason)
            return JSONResponse(
                status_code=401,
                content={"detail": f"Token de autenticação inválido ou expirado: {str(exc)}"},
            )
        except Exception:
            _log_auth_rejection(request, "validation_failure")
            return JSONResponse(
                status_code=401,
                content={"detail": "Falha na validação do token de autenticação."},
            )

    request.state.restaurante_id = restaurante_id

    if restaurante_id is None:
        return await call_next(request)

    tenant_context = current_restaurante_id.set(restaurante_id)
    try:
        return await call_next(request)
    finally:
        current_restaurante_id.reset(tenant_context)


add_sentry_context_and_tenant = add_request_tenant_context


@app.middleware("http")
async def add_security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(self)"
    response.headers["X-Frame-Options"] = "DENY"

    env = os.getenv("ENVIRONMENT", "production").lower()
    is_https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    hostname = request.url.hostname or ""
    is_localhost = hostname in ("localhost", "127.0.0.1")
    if env == "production" and is_https and not is_localhost:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

    origin = request.headers.get("origin")
    if origin and (
        origin in settings.get_cors_allowed_origins_set()
        or _KOMA_SUBDOMAIN_ORIGIN_RE.match(origin)
    ):
        response.headers["Timing-Allow-Origin"] = origin
    return response


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", None) or uuid.uuid4().hex
    request.state.request_id = request_id
    _log_unexpected_error(request, exc)
    is_dev = os.getenv("ENVIRONMENT") == "development"
    body = {"detail": "Erro interno do servidor."}
    if is_dev:
        body["error"] = str(exc)
    return JSONResponse(status_code=500, content=body, headers={
        "X-Request-ID": request_id,
        "X-Koma-Instance": _instance_id(),
    })


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail}, headers=exc.headers)


_KOMA_SUBDOMAIN_ORIGIN_RE = re.compile(r"^https://[a-z0-9-]+(?:\.komafood\.com\.br)$")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.get_cors_allowed_origins(),
    allow_origin_regex=r"^https://[a-z0-9-]+(?:\.komafood\.com\.br)$",
    # Per-tenant HttpOnly browser session; only explicit trusted origins are allowed.
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Accept",
        "Origin",
        "X-Requested-With",
        "X-Koma-Customer-Token",
        "X-Koma-QA-Token",
        "X-Koma-Session-Action",
        "X-Koma-Delivery-Token",
        "X-Idempotency-Key",
        "Idempotency-Key",
        "X-Provisioning-Actor",
        "X-Tenant-ID",
        "X-Restaurante-ID",
        "X-Request-ID",
        "X-Signup-Token",
        "X-Resume-Token",
    ],
    expose_headers=["Retry-After", "X-Request-ID", "X-Total-Count", "X-Page-Limit", "X-Page-Offset", "X-Has-More", "X-Products-Included"],
    max_age=7200,
)


# Explicit composition: each HTTP operation has one registered owner.
app.include_router(auth.router)
from .routes import operator_browser
app.include_router(operator_browser.router)
from .routes import password_recovery
app.include_router(password_recovery.router)
app.include_router(products.router)
from .routes import product_families
app.include_router(product_families.router)
app.include_router(atendimentos.router)
app.include_router(atendimento_printing.router)
app.include_router(tables.router)
app.include_router(orders.router)
from .routes import waiter_history
app.include_router(waiter_history.router)
app.include_router(websocket.router)
# Compatibility GET retains its existing payload without shadowing another route.
app.include_router(cardapio_config_bridge.router)
app.include_router(caixa.router)
app.include_router(tenant_whatsapp.router)
app.include_router(whatsapp_opt_out.router)
from .routes import whatsapp_marketing_consent
app.include_router(whatsapp_marketing_consent.router)
app.include_router(staff_push.router)
app.include_router(optimization.router)
app.include_router(customer_satisfaction.router)
app.include_router(online_payments.router)
app.include_router(online_payment_review.router)
app.include_router(pix_receipts.router)
app.include_router(pagbank_payments.router)
app.include_router(direct_pix.router)
app.include_router(estoque.router)
app.include_router(cardapio.router)
from .routes import resend_webhook
app.include_router(resend_webhook.router)
from .routes import ifood_webhook
app.include_router(ifood_webhook.router)
app.include_router(cardapio_clientes.router)
app.include_router(cupons.router)
app.include_router(cupons.public_router)
app.include_router(modificadores.router)
from .routes import marmitaria
app.include_router(marmitaria.router)
app.include_router(print_agents.router)
app.include_router(printing.router)
app.include_router(smartpos.device_router)
app.include_router(cardapio_digital.router)
app.include_router(relatorios.router)
app.include_router(b8_finance.router)
app.include_router(b8_supply.router)
app.include_router(restaurant_features.router)
from .routes import super_admin_finance
app.include_router(super_admin_finance.router)
app.include_router(super_admin.router, prefix="/api")
app.include_router(super_admin_whatsapp.router, prefix="/api")
app.include_router(super_admin_onboarding.router, prefix="/api")
from .routes import super_admin_billing_v5
app.include_router(super_admin_billing_v5.agent_mcp_router)
from .routes import universal_provisioning
app.include_router(universal_provisioning.router, prefix="/api")
from .routes import cearatech_leads
app.include_router(cearatech_leads.router)

if settings.KOMA_WHATSAPP_AUTOMATION_ENABLED:
    app.include_router(whatsapp_webhook.router)


@app.get("/")
def read_root():
    payload = {
        "status": "online",
        "app": settings.PROJECT_NAME,
        "version": settings.PROJECT_VERSION,
        "commit": _deployment_commit(),
    }
    if _public_api_docs_enabled():
        payload["docs"] = "/docs"
    return payload


def _deployment_commit() -> str | None:
    commit = (
        os.getenv("RAILWAY_GIT_COMMIT_SHA")
        or os.getenv("GIT_COMMIT_SHA")
        or ""
    ).strip()
    return commit[:12] or None


def _websocket_connections_count() -> int:
    try:
        from .websocket_manager import manager

        total = 0
        for connections in manager.active_connections.values():
            if isinstance(connections, dict):
                total += sum(len(bucket) for bucket in connections.values())
            else:
                total += len(connections)
        return total
    except Exception:
        return 0


@app.get("/health/live")
def liveness_check():
    """Confirma apenas que o processo HTTP está vivo, sem depender do banco."""
    return {
        "status": "ok",
        "version": settings.PROJECT_VERSION,
        "commit": _deployment_commit(),
    }


def build_health_diagnostics_payload() -> tuple[bool, dict]:
    from .websocket_manager import manager
    from .database_diagnostics import get_pool_metrics_snapshot

    db_status = "healthy"
    started_at = perf_counter()
    try:
        from sqlalchemy import text

        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:
        is_dev = os.getenv("ENVIRONMENT") == "development"
        db_status = f"unhealthy: {exc}" if is_dev else "unhealthy"

    ready = db_status == "healthy"
    payload = {
        "status": "ok" if ready else "unavailable",
        "version": settings.PROJECT_VERSION,
        "commit": _deployment_commit(),
        "database": db_status,
        "database_latency_ms": round((perf_counter() - started_at) * 1_000, 2),
        "db_pool": get_pool_metrics_snapshot(engine),
        "print_queue": {"backend": "postgres", "consumer": "koma-print"},
        "websocket": {
            "active_connections": _websocket_connections_count(),
            "transport_connected": bool(manager.bus and manager.bus.ready.is_set()) if engine.dialect.name == "postgresql" else True,
            "generation": manager.bus.generation if manager.bus else 0,
            "instance": manager.bus.instance_id[:8] if manager.bus else "local",
        },
    }
    return ready, payload


@app.get("/health")
@app.get("/health/ready")
def health_check():
    """Sinaliza prontidão real: sem PostgreSQL, o backend não recebe tráfego."""
    ready, full_payload = build_health_diagnostics_payload()
    expose_details = (
        not is_production_environment(os.getenv("ENVIRONMENT", "production"))
        or os.getenv("ENABLE_PUBLIC_HEALTH_DIAGNOSTICS", "false").strip().lower() == "true"
    )
    if expose_details:
        return JSONResponse(status_code=200 if ready else 503, content=full_payload)
    minimal_payload = {
        "status": full_payload["status"],
        "database": full_payload["database"],
    }
    return JSONResponse(status_code=200 if ready else 503, content=minimal_payload)


install_engineering_mcp(app)
