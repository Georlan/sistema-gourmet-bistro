"""Clear expired iFood projections for one tenant/merchant without starting ingestion."""

import argparse
from contextlib import redirect_stdout
import json
import sys
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError

from app.database import SessionLocal, engine, validate_postgres_runtime_role
from app.services.ifood_order_recovery import expire_recoveries
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    args = parser.parse_args(argv)
    try:
        # Intentionally independent of runner flags, current grant and credentials:
        # already expired data must remain purgeable if the pilot is disabled.
        config = IfoodPilotConfig(args.restaurant_id, args.merchant_id)
        if engine.dialect.name == "postgresql":
            with redirect_stdout(sys.stderr):
                validate_postgres_runtime_role()
        with SessionLocal(restaurante_id=config.restaurant_id) as db:
            count = expire_recoveries(db, config)
            db.commit()
    except IfoodPilotBlocked as exc:
        print(json.dumps({"error": str(exc)}))
        return 1
    except (SQLAlchemyError, RuntimeError):
        print(json.dumps({"error": "ifood_recovery_purge_failed"}))
        return 1
    print(json.dumps({"expired_projections": count}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
