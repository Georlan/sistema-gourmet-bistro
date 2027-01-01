"""Bounded single-store iFood pilot. Nothing runs when imported or on API startup."""

import argparse
from collections import Counter
from contextlib import closing, redirect_stdout
from datetime import datetime, timezone
import fcntl
import json
import sys
from pathlib import Path
from time import monotonic, sleep
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from scripts.ifood_bench_guards import validate_json_cli_runtime_role, require_verified_test_merchant
from app.adapters.orders.ifood_api import IfoodAPIError
from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogLink, IfoodCatalogMapping
from app.database import SessionLocal, engine
from app.models import ExternalOrderReference, IfoodInboxEvent, Restaurante
from app.config import is_homologation_environment
from app.services.ifood_readiness import _TEST_APP, pilot_credentials
from app.services.ifood_cancellation import application_api
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, run_ifood_pilot_cycle, _require_only_binding
from app.services.ifood_pilot_lock import exclusive_ifood_poller
from app.services.ifood_readiness import verify_preflight, _operation_blocker


def load_mapping(path: Path, config: IfoodPilotConfig) -> IfoodCatalogMapping:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data["restaurant_id"] != config.restaurant_id or UUID(data["merchant_id"]) != config.merchant_id:
            raise ValueError()
        links = tuple(IfoodCatalogLink(tuple(UUID(p) for p in item["path"]), item["local_id"])
                      for item in data["links"])
        paths = {link.path for link in links}
        if not links or len(paths) != len(links) or any(
            len(link.path) not in {1, 2, 3} or not isinstance(link.local_id, str) or not link.local_id.strip()
            for link in links
        ):
            raise ValueError()
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise IfoodPilotBlocked("invalid_catalog_mapping_file") from None
    return IfoodCatalogMapping(config.restaurant_id, config.merchant_id, links)


def queue_snapshot(config: IfoodPilotConfig) -> dict:
    """Unresolved events only, including old reviews that fall outside the metrics window."""
    event = IfoodInboxEvent
    with SessionLocal(restaurante_id=config.restaurant_id) as db:
        rows = db.execute(
            select(event.processing_status, func.count(), func.now() - func.min(event.received_at))
            .where(
                event.restaurante_id == config.restaurant_id,
                event.merchant_id == str(config.merchant_id),
                event.processing_status != "completed",
            )
            .group_by(event.processing_status)
        )
        return {
            state: {"count": count, "oldest_seconds": max(0, int(age.total_seconds()))}
            for state, count, age in rows
        }


def require_test_bench_scope(cfg):
    if cfg.environment != "test" or not is_homologation_environment() or cfg.presence_enabled:
        raise IfoodPilotBlocked("disabled_presence_test_bench_required")
    if engine.dialect.name != "postgresql" or engine.url.host not in {"127.0.0.1","localhost"} or "test" not in (engine.url.database or "").lower():
        raise IfoodPilotBlocked("ephemeral_local_test_database_required")
    if pilot_credentials(cfg).client_id != str(_TEST_APP):
        raise IfoodPilotBlocked("sandbox_client_required")
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row=db.get(Restaurante,cfg.restaurant_id)
        if row is None or row.account_type!="test":
            raise IfoodPilotBlocked("synthetic_test_tenant_required")


def main() -> int:
    parser = argparse.ArgumentParser()
    catalog = parser.add_mutually_exclusive_group(required=True)
    catalog.add_argument("--catalog", type=Path, help="Arquivo local, exclusivo da bancada de teste.")
    catalog.add_argument("--catalogo-da-bancada", action="store_true",
                         help="Usa somente vínculos do banco de uma loja de teste previamente verificada.")
    catalog.add_argument("--catalogo-do-piloto", action="store_true",
                         help="Usa vínculos do banco de uma única loja de produção com Events/Order autorizados.")
    parser.add_argument("--lock-file", type=Path, required=True,
                        help="Lock local adicional. Todos os hosts precisam compartilhar o mesmo PostgreSQL.")
    parser.add_argument("--cycles", type=int, default=1, choices=range(1, 61), metavar="1..60")
    parser.add_argument("--aguardar-pedido-teste", action="store_true", help="Janela TEST limitada; para ao provar pedido no Kanban.")
    args = parser.parse_args()
    if args.aguardar_pedido_teste and (not args.catalogo_da_bancada or not 2 <= args.cycles <= 10):
        parser.error("--aguardar-pedido-teste exige --catalogo-da-bancada e 2..10 ciclos")
    try:
        cfg = IfoodPilotConfig.from_environment()
        if cfg is None:
            raise IfoodPilotBlocked("pilot_not_enabled")
        if args.aguardar_pedido_teste:
            from scripts.validate_ifood_test_bench_config import require_authorized_merchant
            try:
                require_authorized_merchant(cfg.merchant_id)
            except ValueError:
                raise IfoodPilotBlocked("test_merchant_outside_authorized_scope") from None
        if cfg.environment == "production" and not args.catalogo_do_piloto:
            raise IfoodPilotBlocked("production_database_catalog_required")
        mapping = load_mapping(args.catalog, cfg) if args.catalog else None
        validate_json_cli_runtime_role()
        if args.catalogo_da_bancada:
            require_test_bench_scope(cfg)
        with args.lock_file.open("a") as lock_file:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if args.catalogo_do_piloto:
                with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
                    verify_preflight(db, cfg)
            worker_id = f"ifood-pilot-{uuid4().hex}"
            with (
                exclusive_ifood_poller(engine, cfg.merchant_id) as check_lock,
                closing(application_api(before_request=check_lock)) as api,
            ):
                first_marker_verified = False
                cycle_api = api

                def poll_once():
                    nonlocal first_marker_verified
                    started = monotonic()
                    if args.catalogo_da_bancada and not first_marker_verified:
                        require_verified_test_merchant(api,cfg)
                    first_marker_verified = False
                    poll, outcomes = run_ifood_pilot_cycle(
                        SessionLocal, config=cfg, mapping=mapping, api=cycle_api, worker_id=worker_id,
                        production_database_catalog=args.catalogo_do_piloto, check_lock=check_lock,
                    )
                    return {
                        "poll": vars(poll), "outcomes": Counter(r.status for r in outcomes),
                        "created": sum(r.created for r in outcomes),
                        "deduplicated_orders": sum(r.deduplicated for r in outcomes),
                        "elapsed_ms": round((monotonic() - started) * 1000, 2),
                        "queue": queue_snapshot(cfg),
                    }
                if args.aguardar_pedido_teste:
                    from scripts.ifood_test_order_window import ProviderOrderAgeRecorder, await_test_order
                    from scripts.verify_ifood_test_bench import verify_result
                    # READY is valid only for an empty, verified ephemeral TEST bench.
                    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
                        _require_only_binding(db, cfg, verified_environment="test")
                        if blocker := _operation_blocker(db, cfg):
                            raise IfoodPilotBlocked(blocker)
                        if db.query(ExternalOrderReference).filter_by(
                            restaurante_id=cfg.restaurant_id, provider="ifood", merchant_id=str(cfg.merchant_id)
                        ).first() is not None:
                            raise IfoodPilotBlocked("fresh_test_bench_required")
                    if queue_snapshot(cfg):
                        raise IfoodPilotBlocked("fresh_test_bench_queue_required")
                    require_verified_test_merchant(api,cfg)
                    first_marker_verified = True
                    check_lock()
                    # Capture the conservative threshold immediately before READY. No
                    # extra order-detail fetch and no provider payload persisted here.
                    ready_at = datetime.now(timezone.utc)
                    cycle_api = ProviderOrderAgeRecorder(api, cfg.merchant_id, ready_at)

                    def verify(result):
                        with redirect_stdout(sys.stderr):
                            proof = verify_result(cfg,result)
                            with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
                                order_ids = [row.external_order_id for row in db.query(ExternalOrderReference).filter_by(
                                    restaurante_id=cfg.restaurant_id,provider="ifood",merchant_id=str(cfg.merchant_id)
                                ).all()]
                            proof.update(cycle_api.classify(order_ids))
                            proof["ready_at_utc"] = ready_at.isoformat()
                            return proof

                    try:
                        final = await_test_order(poll_once, verify,
                            lambda msg: print(msg, file=sys.stderr, flush=True), cycles=args.cycles)
                    except (IfoodPilotBlocked, IfoodAPIError, SQLAlchemyError, OSError):
                        raise
                    except Exception:
                        # Never leak unexpected details from HTTP readback or provider payload.
                        raise IfoodPilotBlocked("test_window_proof_invalid") from None
                    print(json.dumps(final), flush=True)
                    return 0 if final["estado"] == "pedido_test_comprovado" else 1
                for idx in range(args.cycles):
                    started = monotonic()
                    print(json.dumps(poll_once()), flush=True)
                    if idx + 1 < args.cycles:
                        sleep(max(0, 30 - (monotonic() - started)))
    except (IfoodPilotBlocked, IfoodAPIError, OSError, SQLAlchemyError) as exc:
        # Never emit database parameters, client configuration or response bodies.
        print(json.dumps({"stopped": type(exc).__name__, "status": getattr(exc, "status", None),
                          "reason": str(exc) if isinstance(exc, IfoodPilotBlocked) else None,
                          "retry_after": getattr(exc, "retry_after", None)}), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
