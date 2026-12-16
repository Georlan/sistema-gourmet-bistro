"""Worker assíncrono e contínuo para processamento e despacho da IntegrationOutbox."""

from __future__ import annotations

import asyncio
import datetime
import logging
import os
import signal
import uuid
import time
from typing import Optional
import httpx
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from ...database import TenantSession, engine, tenant_session_scope
from ..scheduled_orders import release_due_scheduled_orders_in_session
from ..operator_browser_registry import purge_expired_operator_browser_grants
from ..order_chat_retention import purge_expired_order_chat_content
from ..worker_telemetry import record_worker_cycle_async
from .dispatcher import DEFAULT_STALE_TIMEOUT_SECONDS, dispatch_pending_outbox_events

logger = logging.getLogger("koma.outbox.worker")
OPERATOR_BROWSER_RETENTION_INTERVAL_SECONDS = 6 * 3600

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, class_=TenantSession)


def discover_active_restaurant_ids(db: Session) -> list[int]:
    """Descobre IDs de restaurantes disponíveis para varredura do worker multi-tenant.

    No PostgreSQL, utiliza a função SECURITY DEFINER `koma_internal.list_public_restaurants()`
    autorizada para o papel `koma_app` sem depender de tenant contextual prévio.
    No SQLite (testes/local), consulta diretamente a tabela `restaurantes`.

    Fail-closed: Qualquer erro de banco, permissão ou migração ausente é propagado
    (não engolido como lista vazia), garantindo que o worker trate o erro no loop,
    faça retry e o incidente seja observável em métricas/logs.
    """
    bind = db.get_bind()
    if bind and bind.dialect.name == "postgresql":
        result = db.execute(
            text("SELECT id FROM koma_internal.list_public_restaurants()")
        ).scalars().all()
    else:
        result = db.execute(
            text("SELECT id FROM restaurantes")
        ).scalars().all()

    return [int(rid) for rid in result if rid is not None]


def discover_due_restaurant_ids(db: Session, *, stale_timeout_seconds: int) -> list[int]:
    """Return only tenant IDs with durable due work; payload processing stays RLS-scoped."""
    now = datetime.datetime.now(datetime.timezone.utc)
    cutoff = now - datetime.timedelta(seconds=stale_timeout_seconds)
    if db.get_bind().dialect.name == "postgresql":
        query = "SELECT id FROM koma_internal.worker_due_restaurants(:now, :cutoff)"
    else:
        query = """
            SELECT restaurante_id FROM integration_outbox
            WHERE status IN ('pending', 'failed')
              AND (next_retry_at IS NULL OR next_retry_at <= :now)
            UNION
            SELECT restaurante_id FROM integration_outbox
            WHERE status = 'processing' AND (locked_at IS NULL OR locked_at <= :cutoff)
            UNION
            SELECT restaurante_id FROM scheduled_orders
            WHERE released_at IS NULL AND scheduled_for <= :now
        """
    return sorted(int(rid) for rid in db.execute(
        text(query), {"now": now, "cutoff": cutoff},
    ).scalars().all())


class OutboxWorker:
    """Worker de execução em segundo plano para envio contínuo da Outbox."""

    def __init__(
        self,
        *,
        poll_interval_seconds: float = 2.0,
        batch_size: int = 20,
        worker_id: Optional[str] = None,
        stale_timeout_seconds: int = DEFAULT_STALE_TIMEOUT_SECONDS,
        max_idle_seconds: float = 60.0,
        restaurant_cache_ttl_seconds: float = 60.0,
    ):
        self.poll_interval_seconds = poll_interval_seconds
        self.max_idle_seconds = max(float(max_idle_seconds), float(poll_interval_seconds))
        self.restaurant_cache_ttl_seconds = max(float(restaurant_cache_ttl_seconds), 0.0)
        self.batch_size = batch_size
        self.worker_id = worker_id or f"worker-{uuid.uuid4().hex[:8]}"
        self.stale_timeout_seconds = stale_timeout_seconds
        self.is_running = False
        self._stop_event: Optional[asyncio.Event] = None
        self._task: Optional[asyncio.Task] = None
        self._wake_event: Optional[asyncio.Event] = None
        self._loop = None
        self._last_chat_retention_at = 0.0
        self._next_operator_browser_retention_at = 0.0
        self._cached_restaurant_ids: Optional[list[int]] = None
        self._restaurant_cache_expires_at = 0.0

    def _active_restaurant_ids(self, db: Session) -> list[int]:
        """Evita redescobrir a mesma lista de tenants em todo ciclo ocioso."""
        now = time.monotonic()
        if (
            self._cached_restaurant_ids is not None
            and now < self._restaurant_cache_expires_at
        ):
            return list(self._cached_restaurant_ids)

        restaurant_ids = discover_active_restaurant_ids(db)
        self._cached_restaurant_ids = list(restaurant_ids)
        self._restaurant_cache_expires_at = now + self.restaurant_cache_ttl_seconds
        return restaurant_ids

    def wake(self):
        """Commit notification is a hint; periodic reconciliation stays durable."""
        if self._loop and not self._loop.is_closed() and self._wake_event:
            self._loop.call_soon_threadsafe(self._wake_event.set)

    def run_once(
        self,
        *,
        restaurant_id: Optional[int] = None,
        client: Optional[httpx.Client] = None,
    ) -> dict[str, int]:
        """Executa um ciclo único de despacho de forma síncrona sob isolamento RLS para cada tenant."""
        db: TenantSession = SessionLocal()
        aggregated_stats: dict[str, object] = {
            "claimed": 0,
            "delivered": 0,
            "failed": 0,
            "dead_letter": 0,
            "recovered_stale": 0,
            "total": 0,
            "scheduled_released": 0,
            "chat_conversations_purged": 0,
            "tenant_errors": 0,
            "handled_error_codes": [],
        }
        # Cleanup requires an explicit operational opt-in after a restore drill.
        # Normal dispatch stays non-destructive and does not fan out to idle tenants.
        maintenance_due = (
            os.getenv("ORDER_CHAT_RETENTION_ENABLED", "false").strip().lower() == "true"
            and time.monotonic() - self._last_chat_retention_at >= 21600
        )
        maintenance_failed = False
        try:
            if restaurant_id is not None:
                target_tenant_ids = [restaurant_id]
            else:
                target_tenant_ids = discover_due_restaurant_ids(
                    db, stale_timeout_seconds=self.stale_timeout_seconds,
                )
                # Preserve the existing maintenance cadence and scoped retention path.
                if maintenance_due:
                    target_tenant_ids = sorted(set(target_tenant_ids).union(
                        self._active_restaurant_ids(db),
                    ))

            for rid in target_tenant_ids:
                try:
                    with tenant_session_scope(db, rid):
                        released = release_due_scheduled_orders_in_session(
                            db,
                            restaurante_id=rid,
                        )
                        if released:
                            db.commit()
                            aggregated_stats["scheduled_released"] += released
                            logger.info(
                                "[SCHEDULED ORDERS] %d pedido(s) liberado(s) para o tenant %s.",
                                released,
                                rid,
                            )

                        if maintenance_due:
                            try:
                                purged = purge_expired_order_chat_content(
                                    db, restaurante_id=rid,
                                    retention_days=int(os.getenv("ORDER_CHAT_RETENTION_DAYS", "30")),
                                )
                                if purged:
                                    db.commit()
                                    aggregated_stats["chat_conversations_purged"] += purged
                            except Exception:
                                # Retention is housekeeping, not a delivery prerequisite.
                                # Roll back partial cleanup and keep this tenant's durable
                                # work flowing; the global maintenance deadline stays due.
                                maintenance_failed = True
                                db.rollback()
                                logger.exception(
                                    "[OUTBOX WORKER] Falha na retenção do tenant %s; despacho preservado.",
                                    rid,
                                )

                        stats = dispatch_pending_outbox_events(
                            db,
                            batch_size=self.batch_size,
                            worker_id=self.worker_id,
                            stale_timeout_seconds=self.stale_timeout_seconds,
                            restaurant_id=rid,
                            client=client,
                        )
                        for key in (
                            "claimed",
                            "delivered",
                            "failed",
                            "dead_letter",
                            "recovered_stale",
                            "total",
                        ):
                            aggregated_stats[key] = int(aggregated_stats[key]) + int(stats.get(key, 0) or 0)
                        if int(stats.get("dead_letter", 0) or 0) > 0:
                            codes = aggregated_stats["handled_error_codes"]
                            if isinstance(codes, list) and "outbox_dead_letter" not in codes and len(codes) < 5:
                                codes.append("outbox_dead_letter")
                        elif int(stats.get("failed", 0) or 0) > 0:
                            codes = aggregated_stats["handled_error_codes"]
                            if isinstance(codes, list) and "outbox_dispatch_failed" not in codes and len(codes) < 5:
                                codes.append("outbox_dispatch_failed")
                except Exception as tenant_exc:
                    maintenance_failed = True
                    aggregated_stats["tenant_errors"] = int(aggregated_stats["tenant_errors"]) + 1
                    codes = aggregated_stats["handled_error_codes"]
                    err_code = type(tenant_exc).__name__
                    if isinstance(codes, list) and err_code not in codes and len(codes) < 5:
                        codes.append(err_code)
                    db.rollback()
                    logger.error(
                        "[OUTBOX WORKER] Erro ao processar outbox do tenant %s: %s",
                        rid,
                        tenant_exc,
                        exc_info=True,
                    )

            # Idle dispatch must not postpone the six-hour retention deadline.
            # A tenant failure leaves maintenance due for a safe retry.
            # Targeted dispatch must not mark global maintenance as complete.
            if maintenance_due and not maintenance_failed and restaurant_id is None:
                self._last_chat_retention_at = time.monotonic()
            return aggregated_stats
        finally:
            db.close()

    @staticmethod
    def _purge_operator_browser_grants() -> None:
        try:
            purged = purge_expired_operator_browser_grants(engine)
            if purged:
                logger.info("[OUTBOX WORKER] Grants de navegador expirados removidos: %d.", purged)
        except Exception:
            # Não vincular a retenção ao despacho, nem logar identificadores.
            logger.warning("[OUTBOX WORKER] Limpeza de grants de navegador falhou; despacho preservado.")

    async def run_loop(self) -> None:
        """Loop contínuo de varredura assíncrona com tratamento de paradas graciosas."""
        logger.info("[OUTBOX WORKER] Iniciando worker %s (intervalo=%0.1fs, lote=%d)", self.worker_id, self.poll_interval_seconds, self.batch_size)
        self.is_running = True
        if self._stop_event is None:
            self._stop_event = asyncio.Event()
        self._loop = asyncio.get_running_loop()
        self._wake_event = asyncio.Event()
        idle_delay = self.poll_interval_seconds

        while self.is_running and not self._stop_event.is_set():
            cycle_started = time.monotonic()
            try:
                loop = asyncio.get_running_loop()
                self._wake_event.clear()
                stats = await loop.run_in_executor(None, self.run_once)
                handled_failures = (
                    int(stats.get("tenant_errors", 0) or 0)
                    + int(stats.get("failed", 0) or 0)
                    + int(stats.get("dead_letter", 0) or 0)
                )
                error_codes = stats.get("handled_error_codes") or []
                cycle_error = (
                    str(error_codes[0])
                    if error_codes
                    else ("outbox_dead_letter" if int(stats.get("dead_letter", 0) or 0) > 0 else "outbox_dispatch_failed")
                )
                await record_worker_cycle_async(
                    "outbox_worker",
                    ok=handled_failures == 0,
                    duration_ms=(time.monotonic() - cycle_started) * 1000.0,
                    error_code=cycle_error if handled_failures > 0 else None,
                )
                now = time.monotonic()
                if (
                    now >= self._next_operator_browser_retention_at
                    and os.getenv("KOMA_BROWSER_SESSION_ENABLED") == "true"
                    and engine.dialect.name == "postgresql"
                ):
                    # Independent, bounded maintenance must not delay dispatch
                    # even if the database pool is temporarily exhausted.
                    self._next_operator_browser_retention_at = now + OPERATOR_BROWSER_RETENTION_INTERVAL_SECONDS
                    loop.run_in_executor(None, self._purge_operator_browser_grants)

                if stats["total"] > 0 or stats["recovered_stale"] > 0 or stats["scheduled_released"] > 0:
                    logger.debug("[OUTBOX WORKER] Ciclo concluído: %s", stats)
                    await asyncio.sleep(0.1)
                    idle_delay = self.poll_interval_seconds
                else:
                    try:
                        await asyncio.wait_for(self._wake_event.wait(), timeout=idle_delay)
                        idle_delay = self.poll_interval_seconds
                    except asyncio.TimeoutError:
                        idle_delay = min(self.max_idle_seconds, idle_delay * 2)

            except asyncio.CancelledError:
                logger.info("[OUTBOX WORKER] Recebido cancelamento no worker %s.", self.worker_id)
                break
            except Exception as exc:
                await record_worker_cycle_async(
                    "outbox_worker",
                    ok=False,
                    duration_ms=(time.monotonic() - cycle_started) * 1000.0,
                    error_code=type(exc).__name__,
                )
                logger.error("[OUTBOX WORKER] Erro não tratado no ciclo do worker %s: %s", self.worker_id, exc, exc_info=True)
                await asyncio.sleep(2.0)

        self.is_running = False
        logger.info("[OUTBOX WORKER] Worker %s finalizado.", self.worker_id)

    def start(self) -> asyncio.Task:
        """Inicia a execução do worker como uma tarefa asyncio em segundo plano."""
        if self.is_running and self._task and not self._task.done():
            return self._task

        self.is_running = True
        self._stop_event = asyncio.Event()
        self._task = asyncio.create_task(self.run_loop())
        return self._task

    async def stop(self, timeout_seconds: float = 5.0) -> None:
        """Sinaliza parada graciosa para o worker e aguarda encerramento."""
        self.is_running = False
        if self._stop_event:
            self._stop_event.set()
        self.wake()

        if self._task:
            try:
                await asyncio.wait_for(asyncio.shield(self._task), timeout=timeout_seconds)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                self._task.cancel()
                try:
                    await self._task
                except asyncio.CancelledError:
                    pass
            self._task = None


# Instância singleton padrão da aplicação. Os defaults reduzem polling vazio sem
# sacrificar wake imediato após commits de Outbox.
default_outbox_worker = OutboxWorker(
    poll_interval_seconds=float(os.getenv("OUTBOX_POLL_INTERVAL", "2.0")),
    batch_size=int(os.getenv("OUTBOX_BATCH_SIZE", "20")),
    max_idle_seconds=float(os.getenv("OUTBOX_MAX_IDLE_SECONDS", "60")),
    restaurant_cache_ttl_seconds=float(
        os.getenv("OUTBOX_RESTAURANT_CACHE_TTL_SECONDS", "60")
    ),
)


async def _run_standalone_cli():
    """Função de entrada para rodar como processo daemon CLI independente."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    worker = OutboxWorker(
        poll_interval_seconds=float(os.getenv("OUTBOX_POLL_INTERVAL", "2.0")),
        batch_size=int(os.getenv("OUTBOX_BATCH_SIZE", "20")),
        max_idle_seconds=float(os.getenv("OUTBOX_MAX_IDLE_SECONDS", "60")),
        restaurant_cache_ttl_seconds=float(
            os.getenv("OUTBOX_RESTAURANT_CACHE_TTL_SECONDS", "60")
        ),
    )

    loop = asyncio.get_running_loop()
    stop_event = asyncio.Event()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    task = worker.start()
    await stop_event.wait()
    await worker.stop()


if __name__ == "__main__":
    asyncio.run(_run_standalone_cli())
