"""Commercial preflight with no HTTP, writes, polling, ACK or presence."""
import argparse
from contextlib import redirect_stdout
import json
import sys
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError

from app.database import SessionLocal, engine, validate_postgres_runtime_role
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import diagnose_pilot


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    args = parser.parse_args()
    try:
        IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="production")
        if engine.dialect.name != "postgresql":
            raise IfoodPilotBlocked("postgresql_required")
        with redirect_stdout(sys.stderr):
            validate_postgres_runtime_role()
        with SessionLocal(restaurante_id=args.restaurant_id) as db:
            report = diagnose_pilot(db, restaurant_id=args.restaurant_id, merchant_id=args.merchant_id)
    except IfoodPilotBlocked as exc:
        report = {"estado": "bloqueado", "bloqueios": [str(exc)]}
    except (RuntimeError, SQLAlchemyError):
        report = {"estado": "bloqueado", "bloqueios": ["falha_de_verificacao"]}
    print(json.dumps(report))
    return 1 if report["bloqueios"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
