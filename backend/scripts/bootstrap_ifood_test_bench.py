"""Seed only an ephemeral iFood TEST bench database.

Creates the synthetic tenant/operator/cashier/menu and a pending TEST binding.
Catalog products and external links are imported remotely in the next step;
nothing is registered manually here.
"""

import argparse
import json
import os
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError

from scripts.ifood_bench_guards import validate_json_cli_runtime_role
from app.config import is_homologation_environment, is_production_environment
from app.database import SessionLocal, engine
from app.models import CaixaTurno, Cardapio, Restaurante, Usuario
from app.services.ifood_channel_settings import (
    ensure_default_payment_mappings,
    save_ifood_connection_request,
)
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig

CARDAPIO_IDENTIFICADOR = "ifood-test-bench"


def _require_ephemeral_test_database() -> None:
    if is_production_environment() or not is_homologation_environment():
        raise IfoodPilotBlocked("homologation_environment_required")
    if engine.dialect.name != "postgresql":
        raise IfoodPilotBlocked("postgresql_required")
    host = (engine.url.host or "").lower()
    database = (engine.url.database or "").lower()
    if host not in {"127.0.0.1", "localhost"} or "test" not in database:
        raise IfoodPilotBlocked("ephemeral_local_test_database_required")


def _require_disabled_test_scope(cfg: IfoodPilotConfig) -> None:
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


def bootstrap_test_bench(cfg: IfoodPilotConfig) -> dict:
    _require_ephemeral_test_database()
    _require_disabled_test_scope(cfg)
    rid = cfg.restaurant_id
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
        cardapio = Cardapio(
            id=str(uuid4()),
            restaurante_id=rid,
            nome="Cardápio sintético iFood TEST",
            identificador=CARDAPIO_IDENTIFICADOR,
            descricao="Somente bancada efêmera; nunca vitrine de loja real.",
            ordem_exibicao=0,
        )
        db.add(cardapio)
        ensure_default_payment_mappings(db, rid, provider="ifood")
        binding = save_ifood_connection_request(
            db,
            restaurant_id=rid,
            merchant_id=str(cfg.merchant_id),
            merchant_name="Loja iFood TEST",
            environment="test",
        )
        db.commit()
        return {
            "estado": "bootstrap_ok",
            "restaurante_id": rid,
            "merchant_id": str(cfg.merchant_id),
            "operator_id": operator.id,
            "cardapio_id": cardapio.id,
            "binding_id": binding.id,
            "binding_status": binding.authorization_status,
            "binding_active": binding.active is True,
            "proxima_etapa": "ativar binding TEST e importar catalogo remoto",
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id", required=True, type=int)
    parser.add_argument("--merchant-id", required=True, type=UUID)
    args = parser.parse_args()
    try:
        cfg = IfoodPilotConfig(args.restaurant_id, args.merchant_id, environment="test")
        validate_json_cli_runtime_role()
        report = bootstrap_test_bench(cfg)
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
