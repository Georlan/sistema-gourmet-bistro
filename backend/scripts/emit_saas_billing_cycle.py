"""Emissão controlada server-side para um restaurante elegível (dry-run por padrão)."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.database import SessionLocal, tenant_session_scope  # noqa: E402
from app.models import SuperAdminAuditLog  # noqa: E402
from app.services.saas_asaas_billing import process_auto_billing_for_tenant  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Emissão server-side controlada para um tenant SaaS.")
    parser.add_argument("--restaurant-id", type=int, required=True)
    parser.add_argument("--actor", help="Identificador de auditoria (obrigatório com --apply).")
    parser.add_argument("--reason", help="Motivo operacional (obrigatório com --apply).")
    parser.add_argument("--apply", action="store_true", help="Efetiva emissão no Asaas; sem esta flag executa dry-run.")
    args = parser.parse_args(argv)

    if args.apply and (not (args.actor or "").strip() or not (args.reason or "").strip()):
        raise SystemExit("--actor e --reason são obrigatórios quando --apply é utilizado.")

    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db, args.restaurant_id):
            result = process_auto_billing_for_tenant(
                db,
                args.restaurant_id,
                now=now,
                dry_run=not bool(args.apply),
            )
            if args.apply:
                db.add(
                    SuperAdminAuditLog(
                        restaurante_id=args.restaurant_id,
                        actor=str(args.actor).strip(),
                        action="SAAS_CONTROLLED_CYCLE_EMISSION",
                        reason=str(args.reason).strip(),
                        before_data=None,
                        after_data=result,
                    )
                )
                db.commit()
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
