"""Private operator command for an isolated iFood TEST binding.

Dry-run is the default. Applying requires the exact revision printed by the
dry-run, after the operator independently checks the test application, store
permission and Order/Events/Merchant/Catalog modules in the iFood Developer Portal.

This command never runs in production, never enables the pilot/presence and
never prints credentials. Deactivation is the rollback path and also requires
the exact current revision.
"""

import argparse
from datetime import datetime, timezone
import json
import os
from uuid import UUID

import httpx
from sqlalchemy.exc import SQLAlchemyError

from scripts.ifood_bench_guards import validate_json_cli_runtime_role, require_verified_test_merchant
from app.adapters.orders.ifood_api import IfoodAPI, IfoodAPIError
from app.config import is_homologation_environment, is_production_environment
from app.database import SessionLocal, engine
from app.models import MarketplaceMerchantBinding, Restaurante
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import _TEST_APP, pilot_credentials

_KNOWN_MODULES = (
    "events",
    "merchant",
    "review",
    "analytics",
    "logistics",
    "order",
    "catalog",
    "financial",
    "shipping",
)


def _snapshot(row: MarketplaceMerchantBinding) -> dict:
    """Auditable state only; never include credentials or provider payloads."""
    modules = row.authorized_modules if isinstance(row.authorized_modules, dict) else {}
    return {
        "binding_id": row.id,
        "restaurante_id": row.restaurante_id,
        "provider": row.provider,
        "merchant_id": row.merchant_id,
        "environment": row.environment,
        "active": row.active is True,
        "authorization_status": row.authorization_status,
        "auto_accept": row.auto_accept is True,
        "authorized_modules": {
            name: modules.get(name) is True for name in _KNOWN_MODULES if name in modules
        },
        "revisao": row.updated_at.isoformat() if row.updated_at else None,
    }


def _planned(row: MarketplaceMerchantBinding, *, deactivate: bool) -> dict:
    planned = _snapshot(row)
    if deactivate:
        planned["active"] = False
        planned["authorization_status"] = "pending"
    else:
        planned["active"] = True
        planned["authorization_status"] = "authorized"
        planned["authorized_modules"] = {
            **planned["authorized_modules"],
            "events": True,
            "order": True,
            "merchant": True,
            "catalog": True,
        }
    planned["auto_accept"] = False
    planned["revisao"] = None
    return planned


def _require_disabled_test_scope(cfg: IfoodPilotConfig) -> None:
    if cfg.environment != "test" or is_production_environment():
        raise IfoodPilotBlocked("test_environment_required")
    if not is_homologation_environment():
        raise IfoodPilotBlocked("homologation_environment_required")
    if (
        cfg.enabled
        or cfg.presence_enabled
        or os.getenv("KOMA_IFOOD_PILOT_ENABLED") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(cfg.restaurant_id)
        or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != str(cfg.merchant_id)
        or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "test"
    ):
        raise IfoodPilotBlocked("disabled_exact_test_scope_required")


def _candidate(db, cfg: IfoodPilotConfig, *, deactivate: bool, lock: bool = False):
    if lock:
        restaurant = db.get(Restaurante, cfg.restaurant_id, with_for_update=True)
    else:
        restaurant = db.get(Restaurante, cfg.restaurant_id)
    if restaurant is None:
        raise IfoodPilotBlocked("test_restaurant_not_found")
    if restaurant.account_type != "test":
        raise IfoodPilotBlocked("synthetic_test_tenant_required")

    bindings = db.query(MarketplaceMerchantBinding).filter(
        MarketplaceMerchantBinding.restaurante_id == cfg.restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True)
        | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
    )
    if lock:
        bindings = bindings.with_for_update()
    rows = bindings.limit(2).all()
    if len(rows) != 1:
        raise IfoodPilotBlocked("single_test_binding_required")
    row = rows[0]

    if row.provider != "ifood" or row.environment != "test":
        raise IfoodPilotBlocked("test_binding_required")
    if row.merchant_id != str(cfg.merchant_id):
        raise IfoodPilotBlocked("merchant_mismatch")
    if row.auto_accept is not False:
        raise IfoodPilotBlocked("manual_acceptance_required")

    modules = row.authorized_modules
    if (
        not isinstance(modules, dict)
        or "events" not in modules
        or "order" not in modules
        or "merchant" not in modules
        or "catalog" not in modules
        or any(not isinstance(modules[name], bool) for name in modules if name in _KNOWN_MODULES)
        or any(name not in _KNOWN_MODULES for name in modules)
    ):
        raise IfoodPilotBlocked("test_modules_required")

    if deactivate:
        if (
            row.active is not True
            or row.authorization_status != "authorized"
            or modules.get("events") is not True
            or modules.get("order") is not True
            or modules.get("merchant") is not True
            or modules.get("catalog") is not True
        ):
            raise IfoodPilotBlocked("active_test_binding_required")
    else:
        if row.active or row.authorization_status != "pending":
            raise IfoodPilotBlocked("pending_test_binding_required")
        other_active = db.query(MarketplaceMerchantBinding.id).filter(
            MarketplaceMerchantBinding.provider == "ifood",
            MarketplaceMerchantBinding.merchant_id == str(cfg.merchant_id),
            MarketplaceMerchantBinding.active.is_(True),
            MarketplaceMerchantBinding.restaurante_id != cfg.restaurant_id,
        )
        if lock:
            other_active = other_active.with_for_update()
        if other_active.first() is not None:
            raise IfoodPilotBlocked("merchant_active_in_another_tenant")
    return row


def activate_test_binding(
    cfg: IfoodPilotConfig,
    *,
    approved_revision: str | None = None,
    deactivate: bool = False,
) -> dict:
    """Preview by default; apply only for the exact approved revision."""
    _require_disabled_test_scope(cfg)
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row = _candidate(db, cfg, deactivate=deactivate)
        before = _snapshot(row)
        revision = before["revisao"]
        binding_id = row.id
        if approved_revision is not None and approved_revision != revision:
            raise IfoodPilotBlocked("stale_test_binding_revision")

    credentials = pilot_credentials(cfg)
    if credentials.client_id != str(_TEST_APP):
        raise IfoodPilotBlocked("sandbox_client_required")
    with httpx.Client() as client:
        api = IfoodAPI(client, credentials)
        api.validate_credentials()
        if not deactivate:
            require_verified_test_merchant(api, cfg)

    # No open transaction during HTTP. Recheck scope, credential pinning and
    # the exact binding revision before either preview or write is returned.
    _require_disabled_test_scope(cfg)
    if credentials != pilot_credentials(cfg):
        raise IfoodPilotBlocked("credencial_divergente")
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        row = _candidate(
            db, cfg, deactivate=deactivate, lock=approved_revision is not None
        )
        current = _snapshot(row)
        if row.id != binding_id or current != before:
            raise IfoodPilotBlocked("stale_test_binding_revision")
        planned = _planned(row, deactivate=deactivate)
        if approved_revision is None:
            return {
                "estado": "dry_run",
                "acao": "desativar" if deactivate else "ativar",
                "oauth": "ok",
                "revisao": revision,
                "antes": before,
                "depois_previsto": planned,
                "vinculo_alterado": False,
                "piloto": "desligado",
            }
        if deactivate:
            row.active = False
            row.authorization_status = "pending"
        else:
            modules = dict(row.authorized_modules)
            modules["events"] = True
            modules["order"] = True
            modules["merchant"] = True
            modules["catalog"] = True
            row.authorized_modules = modules
            row.active = True
            row.authorization_status = "authorized"
        row.auto_accept = False
        row.last_sync_error = None
        row.updated_at = datetime.now(timezone.utc)
        db.commit()
        after = _snapshot(row)
    return {
        "estado": "aplicado",
        "acao": "desativar" if deactivate else "ativar",
        "oauth": "ok",
        "revisao_anterior": revision,
        "antes": before,
        "depois": after,
        "vinculo_alterado": True,
        "piloto": "desligado",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    action = parser.add_mutually_exclusive_group()
    action.add_argument(
        "--confirm-test-order-events-merchant-catalog",
        metavar="REVISAO",
        help="Ativa somente a revisão exata do dry-run. Mantém piloto/presença desligados.",
    )
    action.add_argument(
        "--deactivate",
        action="store_true",
        help="Dry-run de rollback/desativação do vínculo TEST ativo.",
    )
    action.add_argument(
        "--confirm-deactivate",
        metavar="REVISAO",
        help="Desativa somente a revisão exata do dry-run de rollback.",
    )
    args = parser.parse_args()
    deactivate = args.deactivate or args.confirm_deactivate is not None
    approved_revision = args.confirm_test_order_events_merchant_catalog or args.confirm_deactivate
    try:
        cfg = IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="test")
        if engine.dialect.name != "postgresql":
            raise IfoodPilotBlocked("postgresql_required")
        if (engine.url.host or "").lower() not in {"127.0.0.1","localhost"} or "test" not in (engine.url.database or "").lower():
            raise IfoodPilotBlocked("ephemeral_local_test_database_required")
        validate_json_cli_runtime_role()
        report = activate_test_binding(
            cfg, approved_revision=approved_revision, deactivate=deactivate
        )
    except (RuntimeError, SQLAlchemyError, IfoodAPIError) as exc:
        print(
            json.dumps(
                {
                    "estado": "bloqueado",
                    "status": getattr(exc, "status", None),
                    "motivo": str(exc)
                    if isinstance(exc, IfoodPilotBlocked)
                    else "verificacao_falhou",
                }
            )
        )
        return 1
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
