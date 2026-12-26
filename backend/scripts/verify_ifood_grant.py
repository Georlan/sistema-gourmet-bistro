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
from app.models import IfoodOnboardingRequest, MarketplaceMerchantBinding, Restaurante
from app.services.ifood_onboarding import STATUS_VERIFIED
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import pilot_credentials


def _candidate(db, cfg, *, lock=False):
    # Same lock order as onboarding. A legacy intention cannot stand in for an
    # unfinished, conflicting or revoked process in the operator queue.
    if lock:
        db.get(Restaurante, cfg.restaurant_id, with_for_update=True)
    request = IfoodOnboardingRequest
    requests = db.query(
        request.id, request.binding_id, request.merchant_id, request.status, request.verified_at,
    ).filter_by(restaurante_id=cfg.restaurant_id).order_by(request.created_at.desc(), request.id.desc())
    bindings = db.query(MarketplaceMerchantBinding).filter(
        MarketplaceMerchantBinding.restaurante_id == cfg.restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True)
        | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
    )
    if lock:
        requests = requests.with_for_update()
        bindings = bindings.with_for_update()
    latest = requests.first()
    rows = bindings.limit(2).all()
    if len(rows) != 1 or rows[0].active:
        raise IfoodPilotBlocked("single_pending_binding_required")
    row = rows[0]
    if row.environment != "production" or row.merchant_id != str(cfg.merchant_id) or row.auto_accept:
        raise IfoodPilotBlocked("pending_scope_mismatch")
    if latest is None and row.authorization_status == "pending":
        return row, None
    modules = row.authorized_modules
    if (
        row.authorization_status != "authorized"
        or not latest or latest.status != STATUS_VERIFIED or not latest.verified_at
        or latest.binding_id != row.id or latest.merchant_id != row.merchant_id
        or not isinstance(modules, dict)
        or modules.get("order") is not True or modules.get("events") is not True
    ):
        raise IfoodPilotBlocked("verified_onboarding_required")
    return row, latest.id


def _require_disabled_scope(cfg):
    # Both the environment owned by operations and the independent command
    # arguments must identify this pending request. No automatic promotion.
    if (
        cfg.enabled or cfg.presence_enabled or cfg.environment != "production"
        or os.getenv("KOMA_IFOOD_PILOT_ENABLED") == "1" or os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(cfg.restaurant_id)
        or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != str(cfg.merchant_id)
        or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "production"
    ):
        raise IfoodPilotBlocked("disabled_exact_production_scope_required")


def verify_grant(cfg, *, approved_revision=None):
    _require_disabled_scope(cfg)
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row, request_id = _candidate(db, cfg)
        revision = row.updated_at.isoformat()
        binding_id = row.id
        if approved_revision is not None and approved_revision != revision:
            raise IfoodPilotBlocked("stale_portal_approval")
    credentials = pilot_credentials(cfg)
    with httpx.Client() as client:
        IfoodAPI(client, credentials).validate_credentials()

    # No open transaction during HTTP. Never certify a superseded intent,
    # including in a read-only preview.
    _require_disabled_scope(cfg)
    if credentials != pilot_credentials(cfg):
        raise IfoodPilotBlocked("credencial_divergente")
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row, current_request = _candidate(db, cfg, lock=approved_revision is not None)
        if row.id != binding_id or row.updated_at.isoformat() != revision or current_request != request_id:
            raise IfoodPilotBlocked("stale_portal_approval")
        if approved_revision is None:
            return {"oauth": "ok", "revisao_pendente": revision, "vinculo_alterado": False}
        row.active = True
        if request_id is None:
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
                        help="Ativa o vínculo da revisão exata após autorização específica. Mantém o piloto desligado.")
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
