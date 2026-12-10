"""Bounded single-host iFood pilot. Nothing runs when imported or on API startup."""

import argparse
from collections import Counter
import fcntl
import json
from pathlib import Path
from time import monotonic, sleep
from uuid import UUID

from app.adapters.orders.ifood_api import IfoodAPIError
from app.adapters.orders.ifood_catalog_mapping import IfoodCatalogLink, IfoodCatalogMapping
from app.database import SessionLocal, validate_postgres_runtime_role
from app.services.ifood_cancellation import application_api
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig, run_ifood_pilot_cycle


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


def main() -> int:
    parser = argparse.ArgumentParser()
    catalog = parser.add_mutually_exclusive_group(required=True)
    catalog.add_argument("--catalog", type=Path)
    catalog.add_argument("--catalogo-da-bancada", action="store_true",
                         help="Usa somente vínculos do banco de uma loja de teste previamente verificada.")
    catalog.add_argument("--catalogo-do-piloto", action="store_true",
                         help="Usa vínculos do banco de uma única loja de produção com Events/Order autorizados.")
    parser.add_argument("--lock-file", type=Path, required=True,
                        help="Path on the only authorized worker host; share among local invocations.")
    parser.add_argument("--cycles", type=int, default=1, choices=range(1, 61), metavar="1..60")
    args = parser.parse_args()
    try:
        cfg = IfoodPilotConfig.from_environment()
        if cfg is None:
            raise IfoodPilotBlocked("pilot_not_enabled")
        mapping = load_mapping(args.catalog, cfg) if args.catalog else None
        validate_postgres_runtime_role()
        with args.lock_file.open("a") as lock_file:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            api = application_api()
            for idx in range(args.cycles):
                started = monotonic()
                poll, outcomes = run_ifood_pilot_cycle(
                    SessionLocal, config=cfg, mapping=mapping, api=api, worker_id="ifood-pilot",
                    production_database_catalog=args.catalogo_do_piloto,
                )
                print(json.dumps({"poll": vars(poll), "outcomes": Counter(r.status for r in outcomes)}),
                      flush=True)
                if idx + 1 < args.cycles:
                    sleep(max(0, 30 - (monotonic() - started)))
    except (IfoodPilotBlocked, IfoodAPIError, BlockingIOError) as exc:
        # Abort on any provider rejection, including rate limiting, rather than retrying early.
        print(json.dumps({"stopped": type(exc).__name__, "status": getattr(exc, "status", None),
                          "retry_after": getattr(exc, "retry_after", None)}), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
