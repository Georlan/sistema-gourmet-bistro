"""Seed only an ephemeral iFood TEST bench database.

Refuses production, non-local databases, databases whose name does not say
test, protected tenants and missing external catalog identity when a link is
requested. It creates a pending binding; activation remains the separate
auditable command in activate_ifood_test_binding.py.
"""

import argparse
import json
import os
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError

from app.config import is_homologation_environment, is_production_environment
from app.database import SessionLocal, engine, validate_postgres_runtime_role
from app.models import (
    CaixaTurno,
    Categoria,
    MarketplaceCatalogLink,
    Produto,
    Restaurante,
    Usuario,
)
from app.services.ifood_channel_settings import (
    ensure_default_payment_mappings,
    save_ifood_connection_request,
)
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig


def _require_ephemeral_test_database() -> None:
    if is_production_environment() or not is_homologation_environment():
        raise IfoodPilotBlocked("homologation_environment_required")
    if engine.dialect.name != "postgresql":
        raise IfoodPilotBlocked("postgresql_required")
    host = (engine.url.host or "").lower()
    database = (engine.url.database or "").lower()
    if host not in {"127.0.0.1", "localhost"} or "test" not in database:
        raise IfoodPilotBlocked("ephemeral_local_test_database_required")


def bootstrap_test_bench(
    cfg: IfoodPilotConfig, *, external_product_id: UUID | None = None
) -> dict:
    _require_ephemeral_test_database()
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

    rid = cfg.restaurant_id
    product_id = "ifood-test-bench-product"
    with SessionLocal(restaurante_id=rid) as db:
        if db.get(Restaurante, rid) is not None:
            raise IfoodPilotBlocked("synthetic_tenant_must_be_new")
        db.add(
            Restaurante(
                id=rid,
                nome="KÔMA iFood TEST bench",
                plano="premium",
                slug=f"ifood-test-bench-{rid}",
                account_type="test",
            )
        )
        db.flush()
        operator = Usuario(
            id=str(uuid4()),
            restaurante_id=rid,
            nome="Operador bancada iFood TEST",
            email=f"ifood-test-bench-{rid}@koma.local",
            senha_hash=None,
            role="admin",
            cargo="admin",
            status="ativo",
        )
        db.add(operator)
        db.flush()
        db.add(
            CaixaTurno(
                restaurante_id=rid,
                aberto_por_id=operator.id,
                status="aberto",
                saldo_inicial=0.0,
            )
        )
        category = Categoria(
            id="ifood-test-bench-category",
            restaurante_id=rid,
            nome="Bancada iFood TEST",
            destino_impressao="COZINHA",
        )
        db.add(category)
        db.flush()
        db.add(
            Produto(
                id=product_id,
                restaurante_id=rid,
                categoria_id=category.id,
                nome="Produto bancada iFood TEST",
                preco=21.0,
                ativo=True,
            )
        )
        ensure_default_payment_mappings(db, rid, provider="ifood")
        binding = save_ifood_connection_request(
            db,
            restaurant_id=rid,
            merchant_id=str(cfg.merchant_id),
            merchant_name="Loja iFood TEST",
            environment="test",
        )
        link_created = False
        if external_product_id is not None:
            db.add(
                MarketplaceCatalogLink(
                    id=str(uuid4()),
                    restaurante_id=rid,
                    provider="ifood",
                    merchant_id=str(cfg.merchant_id),
                    external_path_key=str(external_product_id),
                    item_kind="product",
                    local_id=product_id,
                    external_name="Item iFood TEST informado pelo operador",
                    confirmed_by_operator_id=operator.id,
                )
            )
            link_created = True
        db.commit()
        return {
            "estado": "bootstrap_ok" if link_created else "depara_externo_ausente",
            "restaurante_id": rid,
            "merchant_id": str(cfg.merchant_id),
            "binding_id": binding.id,
            "binding_status": binding.authorization_status,
            "binding_active": binding.active is True,
            "produto_local_id": product_id,
            "depara_criado": link_created,
            "proxima_etapa": None
            if link_created
            else "informar external_product_id do item TEST (ID do item, nao productId)",
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    parser.add_argument("--external-product-id", type=UUID)
    args = parser.parse_args()
    try:
        cfg = IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="test")
        validate_postgres_runtime_role()
        report = bootstrap_test_bench(cfg, external_product_id=args.external_product_id)
    except (RuntimeError, SQLAlchemyError) as exc:
        print(
            json.dumps(
                {
                    "estado": "bloqueado",
                    "motivo": str(exc)
                    if isinstance(exc, IfoodPilotBlocked)
                    else "bootstrap_falhou",
                }
            )
        )
        return 1
    print(json.dumps(report))
    return 0 if report["depara_criado"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
