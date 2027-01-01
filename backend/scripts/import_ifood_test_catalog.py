"""Import the remote iFood TEST catalog into the ephemeral bench tenant.

Selects only preview items classified as new. Any conflict, unavailable,
unlinked or update item fails closed before applying a partial batch. After
import, only products linked to this TEST merchant in the synthetic tenant are
activated and assigned to the synthetic menu. Local prices are never changed
by this activation step; order prices remain the iFood snapshot.
"""

import argparse
import json
import os
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError

from scripts.ifood_bench_guards import validate_json_cli_runtime_role
from app.config import is_homologation_environment, is_production_environment
from app.database import SessionLocal, engine
from app.models import (
    Cardapio,
    MarketplaceCatalogLink,
    MarketplaceCatalogPendingItem,
    MarketplaceMerchantBinding,
    OpcaoModificador,
    Produto,
    Restaurante,
    Usuario,
)
from app.services.ifood_catalog_linking import load_catalog_mapping_for_merchant
from app.services.ifood_catalog_remote import StalePreview, import_food
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from app.services.ifood_readiness import _operation_blocker
from scripts.bootstrap_ifood_test_bench import CARDAPIO_IDENTIFICADOR

_BLOCKER_BUCKETS = ("conflicts", "unavailable", "unlinked", "updates")
_REQUIRED_MODULES = ("order", "events", "merchant", "catalog")


def _require_bench_scope(cfg: IfoodPilotConfig) -> None:
    if is_production_environment() or not is_homologation_environment():
        raise IfoodPilotBlocked("homologation_environment_required")
    if engine.dialect.name != "postgresql":
        raise IfoodPilotBlocked("postgresql_required")
    host = (engine.url.host or "").lower()
    database = (engine.url.database or "").lower()
    if host not in {"127.0.0.1", "localhost"} or "test" not in database:
        raise IfoodPilotBlocked("ephemeral_local_test_database_required")
    if cfg.environment != "test" or cfg.enabled or cfg.presence_enabled:
        raise IfoodPilotBlocked("disabled_exact_test_scope_required")
    if (
        os.getenv("KOMA_IFOOD_PILOT_ENABLED") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_PRESENCE") == "1"
        or os.getenv("KOMA_IFOOD_PILOT_RESTAURANT_ID") != str(cfg.restaurant_id)
        or os.getenv("KOMA_IFOOD_PILOT_MERCHANT_ID") != str(cfg.merchant_id)
        or os.getenv("KOMA_IFOOD_PILOT_ENVIRONMENT") != "test"
    ):
        raise IfoodPilotBlocked("disabled_exact_test_scope_required")


def _bench_context(db, cfg: IfoodPilotConfig):
    restaurant = db.get(Restaurante, cfg.restaurant_id)
    if restaurant is None or restaurant.account_type != "test":
        raise IfoodPilotBlocked("synthetic_test_tenant_required")
    bindings = (
        db.query(MarketplaceMerchantBinding)
        .filter(
            MarketplaceMerchantBinding.restaurante_id == cfg.restaurant_id,
            MarketplaceMerchantBinding.provider == "ifood",
            MarketplaceMerchantBinding.active.is_(True)
            | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
        )
        .limit(2)
        .all()
    )
    if len(bindings) != 1:
        raise IfoodPilotBlocked("single_test_binding_required")
    binding = bindings[0]
    modules = binding.authorized_modules
    if (
        binding.merchant_id != str(cfg.merchant_id)
        or binding.environment != "test"
        or binding.active is not True
        or binding.authorization_status != "authorized"
        or binding.auto_accept is not False
        or not isinstance(modules, dict)
        or any(modules.get(name) is not True for name in _REQUIRED_MODULES)
    ):
        raise IfoodPilotBlocked("authorized_test_binding_modules_required")
    cardapio = (
        db.query(Cardapio)
        .filter_by(
            restaurante_id=cfg.restaurant_id,
            identificador=CARDAPIO_IDENTIFICADOR,
        )
        .one_or_none()
    )
    operator = (
        db.query(Usuario)
        .filter_by(
            restaurante_id=cfg.restaurant_id,
            email=f"ifood-test-bench-{cfg.restaurant_id}@koma.local",
            status="ativo",
        )
        .one_or_none()
    )
    if cardapio is None or operator is None:
        raise IfoodPilotBlocked("synthetic_menu_operator_required")
    return binding, cardapio, operator


def _sanitized_blockers(preview: dict) -> list[dict]:
    rows = []
    for bucket in _BLOCKER_BUCKETS:
        for item in preview.get(bucket, []):
            rows.append(
                {
                    "bucket": bucket,
                    "name": str(item.get("name") or "")[:200],
                    "reason": str(item.get("reason") or "requires_review")[:120],
                    "external_path_key": str(item.get("external_path_key") or ""),
                }
            )
    return rows


def import_test_catalog(cfg: IfoodPilotConfig) -> dict:
    _require_bench_scope(cfg)
    with SessionLocal(restaurante_id=cfg.restaurant_id) as db:
        _, cardapio, operator = _bench_context(db, cfg)
        preview = import_food(db, cfg.restaurant_id, str(cfg.merchant_id))
        blockers = _sanitized_blockers(preview)
        counts = {
            bucket: len(preview.get(bucket, []))
            for bucket in ("new", "existing", *_BLOCKER_BUCKETS)
        }
        if blockers:
            db.rollback()
            return {
                "estado": "bloqueado_catalogo",
                "catalog_id": preview.get("catalog_id"),
                "contagens": counts,
                "bloqueios": blockers,
                "aplicado": False,
            }
        created = 0
        if preview.get("new"):
            selection = SimpleNamespace(
                catalog_id=preview["catalog_id"],
                preview_id=preview["preview_id"],
                external_path_keys=[
                    item["external_path_key"] for item in preview["new"]
                ],
            )
            result = import_food(
                db,
                cfg.restaurant_id,
                str(cfg.merchant_id),
                selection=selection,
                operator_id=operator.id,
            )
            created = int(result.get("created") or 0)
        links = (
            db.query(MarketplaceCatalogLink)
            .filter_by(
                restaurante_id=cfg.restaurant_id,
                provider="ifood",
                merchant_id=str(cfg.merchant_id),
            )
            .all()
        )
        product_ids = {
            link.local_id for link in links if link.item_kind == "product"
        }
        option_ids = {
            link.local_id for link in links if link.item_kind != "product"
        }
        products = (
            db.query(Produto)
            .filter(
                Produto.restaurante_id == cfg.restaurant_id,
                Produto.id.in_(product_ids),
            )
            .all()
            if product_ids
            else []
        )
        if len(products) != len(product_ids):
            db.rollback()
            raise IfoodPilotBlocked("linked_local_product_missing")
        for product in products:
            product.ativo = True
            product.cardapio_id = cardapio.id
        options = (
            db.query(OpcaoModificador)
            .filter(
                OpcaoModificador.restaurante_id == cfg.restaurant_id,
                OpcaoModificador.id.in_(option_ids),
            )
            .all()
            if option_ids
            else []
        )
        if len(options) != len(option_ids):
            db.rollback()
            raise IfoodPilotBlocked("linked_local_option_missing")
        for option in options:
            option.ativo = True
        db.flush()
        pending = (
            db.query(MarketplaceCatalogPendingItem.id)
            .filter(
                MarketplaceCatalogPendingItem.restaurante_id == cfg.restaurant_id,
                MarketplaceCatalogPendingItem.provider == "ifood",
                MarketplaceCatalogPendingItem.merchant_id == str(cfg.merchant_id),
                MarketplaceCatalogPendingItem.status != "resolved",
            )
            .count()
        )
        mapping = load_catalog_mapping_for_merchant(
            db,
            restaurant_id=cfg.restaurant_id,
            merchant_id=str(cfg.merchant_id),
        )
        blocker = _operation_blocker(db, cfg)
        if pending or blocker or not mapping.links:
            db.rollback()
            return {
                "estado": "bloqueado_readiness",
                "catalog_id": preview.get("catalog_id"),
                "contagens": counts,
                "criados": created,
                "links": len(links),
                "pendencias": pending,
                "readiness_blocker": blocker or "catalogo_pendente",
                "aplicado": False,
            }
        db.commit()
        return {
            "estado": "catalogo_importado",
            "catalog_id": preview.get("catalog_id"),
            "contagens": counts,
            "criados": created,
            "produtos_vinculados_ativos": len(products),
            "opcoes_vinculadas_ativas": len(options),
            "links": len(links),
            "pendencias": 0,
            "readiness": "ok",
            "aplicado": True,
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    args = parser.parse_args()
    try:
        cfg = IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="test")
        validate_json_cli_runtime_role()
        report = import_test_catalog(cfg)
    except (RuntimeError, SQLAlchemyError, StalePreview, PermissionError, ValueError) as exc:
        print(
            json.dumps(
                {
                    "estado": "bloqueado",
                    "motivo": str(exc)
                    if isinstance(exc, IfoodPilotBlocked)
                    else "importacao_catalogo_falhou",
                }
            )
        )
        return 1
    print(json.dumps(report))
    return 0 if report.get("aplicado") else 2


if __name__ == "__main__":
    raise SystemExit(main())
