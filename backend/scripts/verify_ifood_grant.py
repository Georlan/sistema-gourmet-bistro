"""Private operator command after Portal approval. Never requests merchant access.

A token proves the application credential only. The operator independently
checks the merchant and modules in the Portal before confirming this revision.
"""
import argparse
from datetime import datetime, timezone
import json
import os
from uuid import UUID

import httpx
from sqlalchemy.exc import SQLAlchemyError

from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
from app.database import SessionLocal, engine, validate_postgres_runtime_role
from app.models import MarketplaceMerchantBinding
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import pilot_credentials


def _pending(db, cfg, *, lock=False):
    query = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=cfg.restaurant_id, provider="ifood")
    rows = (query.with_for_update() if lock else query).all()
    pending = [r for r in rows if r.authorization_status == "pending"]
    if len(pending) != 1 or any(row.active for row in rows):
        raise IfoodPilotBlocked("single_pending_binding_required")
    row = pending[0]
    if row.environment != "production" or row.merchant_id != str(cfg.merchant_id) or row.auto_accept:
        raise IfoodPilotBlocked("pending_scope_mismatch")
    return row


def verify_grant(cfg, *, approved_revision=None):
    # Both the environment owned by operations and the independent command
    # arguments must identify this pending request. No automatic promotion.
    if (
        cfg.enabled or cfg.environment != "production"
        or os.getenv("KOMA_IFOOD_PILOT_ENABLED") == "1" or os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(cfg.restaurant_id)
        or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != str(cfg.merchant_id)
        or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "production"
    ):
        raise IfoodPilotBlocked("disabled_exact_production_scope_required")
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row = _pending(db, cfg)
        revision = row.updated_at.isoformat()
        binding_id = row.id
        if approved_revision is not None and approved_revision != revision:
            raise IfoodPilotBlocked("stale_portal_approval")
    with httpx.Client() as client:
        IfoodAPI(client, pilot_credentials(cfg)).validate_credentials()
    if approved_revision is None:
        return {"oauth": "ok", "revisao_pendente": revision, "vinculo_alterado": False}

    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row = _pending(db, cfg, lock=True)
        if row.id != binding_id or row.updated_at.isoformat() != revision:
            raise IfoodPilotBlocked("stale_portal_approval")
        row.active = True
        row.authorization_status = "authorized"
        row.authorized_modules = {"events": True, "order": True}
        row.updated_at = datetime.now(timezone.utc)
        row.last_sync_error = None
        db.commit()
    return {"oauth": "ok", "vinculo_alterado": True, "piloto": "desligado"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    parser.add_argument("--confirm-portal-order-events", metavar="REVISAO",
                        help="Grava o aceite já conferido no Portal para esta revisão exata. Sem polling.")
    args = parser.parse_args()
    try:
        cfg = IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="production")
        if engine.dialect.name != "postgresql":
            raise IfoodPilotBlocked("postgresql_required")
        validate_postgres_runtime_role()
        report = verify_grant(cfg, approved_revision=args.confirm_portal_order_events)
    except (RuntimeError, SQLAlchemyError, IfoodAPIError) as exc:
        print(json.dumps({"estado": "bloqueado", "status": getattr(exc, "status", None),
                          "motivo": str(exc) if isinstance(exc, IfoodPilotBlocked) else "verificacao_falhou"}))
        return 1
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
