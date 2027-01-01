"""Read-only proof that the ephemeral TEST bench actually created pending Kanban orders."""
import argparse
from contextlib import redirect_stdout
import sys
import json
from pathlib import Path
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app.config import is_homologation_environment
from app.database import SessionLocal,engine
from app.models import Comanda, ExternalOrderReference, IfoodInboxEvent, Item, Lancamento, Restaurante, Usuario
from app.security import create_access_token
from app.services.ifood_pilot import IfoodPilotBlocked, IfoodPilotConfig
from scripts.ifood_bench_guards import validate_json_cli_runtime_role


def require_successful_poll(result):
    if (not isinstance(result,dict) or not isinstance(result.get("poll"),dict)
            or type(result["poll"].get("received")) is not int or result["poll"]["received"]<=0
            or type(result.get("created")) is not int or result["created"]<=0
            or not isinstance(result.get("queue"),dict) or result["queue"]):
        raise IfoodPilotBlocked("test_order_not_created_or_queue_unresolved")

def verify_result(cfg, result):
    if cfg.environment!="test" or cfg.presence_enabled or not is_homologation_environment():
        raise IfoodPilotBlocked("test_bench_required")
    if engine.dialect.name!="postgresql" or engine.url.host not in {"127.0.0.1","localhost"} or "test" not in (engine.url.database or "").lower():
        raise IfoodPilotBlocked("ephemeral_local_test_database_required")
    require_successful_poll(result)
    rid=cfg.restaurant_id;mid=str(cfg.merchant_id)
    with SessionLocal(restaurante_id=rid) as db:
        restaurant=db.get(Restaurante,rid)
        operator=db.query(Usuario).filter_by(restaurante_id=rid,email=f"ifood-test-bench-{rid}@koma.local",status="ativo",role="admin").one_or_none()
        if not restaurant or restaurant.account_type!="test" or not operator:
            raise IfoodPilotBlocked("synthetic_tenant_operator_required")
        refs=db.query(ExternalOrderReference).filter_by(restaurante_id=rid,provider="ifood",merchant_id=mid).all()
        if len(refs)!=result["created"]:
            raise IfoodPilotBlocked("created_reference_count_mismatch")
        pending_ids=set();snapshot_items=0
        for ref in refs:
            launch=db.query(Lancamento).filter_by(restaurante_id=rid,id=ref.internal_order_id,status="pendente").one_or_none()
            if not launch:
                raise IfoodPilotBlocked("pending_launch_missing")
            order=db.query(Comanda).filter_by(restaurante_id=rid,id=launch.comanda_id,fechada=False,delivery_status="pendente").one_or_none()
            if not order:
                raise IfoodPilotBlocked("pending_order_missing")
            persisted_ack=db.query(IfoodInboxEvent).filter_by(restaurante_id=rid,merchant_id=mid,order_id=ref.external_order_id,
                processing_status="completed").filter(IfoodInboxEvent.acknowledged_at.is_not(None)).first()
            if not persisted_ack:
                raise IfoodPilotBlocked("persisted_ack_missing")
            items=db.query(Item).filter_by(restaurante_id=rid,lancamento_id=launch.id).all()
            if not items or any(item.preco_unit is None or item.preco_unit<0 for item in items):
                raise IfoodPilotBlocked("price_snapshot_missing")
            snapshot_items+=len(items);pending_ids.add(order.id)
        if len(pending_ids)!=len(refs):
            raise IfoodPilotBlocked("duplicate_check_reference")
        token=create_access_token(str(operator.id),rid,role="admin")
    from app.main import app
    # The UI uses this exact authenticated read endpoint; no write/network.
    pending=TestClient(app).get("/comandas/delivery/pendentes",headers={"Authorization":"Bearer "+token})
    entries=pending.json() if pending.status_code==200 else None
    if not isinstance(entries,list) or not pending_ids<={str(row.get("id")) for row in entries if isinstance(row,dict)}:
        raise IfoodPilotBlocked("pending_kanban_readback_missing")
    return {"estado":"kanban_pendente_confirmado","pedidos":len(pending_ids),"acks_persistidos":len(refs),
        "itens_com_snapshot_de_preco":snapshot_items,"kanban_http":200,
        "preco_exato_provedor":"nao_verificado_nesta_releitura","replay_entre_execucoes":"nao_verificado_bancada_efemera"}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id",required=True,type=int);parser.add_argument("--merchant-id",required=True,type=UUID)
    parser.add_argument("--poll-result",required=True,type=Path);args=parser.parse_args()
    try:
        cfg=IfoodPilotConfig(args.restaurant_id,args.merchant_id,environment="test")
        validate_json_cli_runtime_role()
        result=json.loads(args.poll_result.read_text(encoding="utf-8"))
        # The local HTTP request logger is configured during app import. Keep
        # diagnostic stdout separate from the single JSON result.
        with redirect_stdout(sys.stderr):
            verified=verify_result(cfg,result)
    except (RuntimeError,SQLAlchemyError,ValueError,OSError) as exc:
        print(json.dumps({"estado":"bloqueado","motivo":str(exc) if isinstance(exc,IfoodPilotBlocked) else "verificacao_falhou"}));return 1
    print(json.dumps(verified));return 0


if __name__=="__main__":raise SystemExit(main())
