"""Candidate supervised C1 TEST CLI. Default is read-only, explicit controls required.

No production HTTP route integration. Never resends a rejected or ambiguous
receipt. Do not run against official credentials without separate authorization.
"""
import argparse
import json
import os
from pathlib import Path
from uuid import UUID
import httpx

from app.adapters.orders.ifood_api import IfoodAPI,IfoodAPIError
from app.services.ifood_readiness import pilot_credentials
from app.services.ifood_pilot import IfoodPilotConfig
from scripts.ifood_bench_guards import validate_json_cli_runtime_role
from scripts.ifood_catalog_c1_trusted_test import run_command,MERCHANT,require_local_scope


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restaurant-id",type=int,required=True)
    parser.add_argument("--merchant-id",type=UUID,required=True)
    parser.add_argument("--operator-id",required=True)
    parser.add_argument("--plan",type=Path,required=True,help="Arquivo privado de intenção C1.")
    parser.add_argument("--official-test",action="store_true")
    parser.add_argument("--allow-test-write",action="store_true")
    parser.add_argument("--generation",type=int)
    parser.add_argument("--confirm-revision")
    parser.add_argument("--phrase")
    parser.add_argument("--run-id",help="Identificador da autorização externa única.")
    args=parser.parse_args()
    try:
        if not args.official_test or os.getenv("KOMA_IFOOD_C1_OFFICIAL_TEST")!="1" or args.merchant_id!=MERCHANT:
            raise PermissionError("Modo TEST oficial explicitamente autorizado e merchant exato exigidos.")
        if args.plan.is_symlink() or not args.plan.is_file() or args.plan.stat().st_mode & 0o077 or args.plan.stat().st_size>7_000_000:
            raise ValueError("Arquivo de plano privado obrigatório.")
        payload=json.loads(args.plan.read_text(encoding="utf-8"))
        require_local_scope(args.restaurant_id,args.merchant_id,official=True)
        validate_json_cli_runtime_role()
        credentials=pilot_credentials(IfoodPilotConfig(args.restaurant_id,args.merchant_id,environment="test"))
        with httpx.Client(trust_env=False,follow_redirects=False) as client:
            result=run_command(IfoodAPI(client,credentials),restaurant_id=args.restaurant_id,merchant_id=args.merchant_id,
                payload=payload,generation=args.generation,confirmation=args.confirm_revision,
                official=True,allow_write=args.allow_test_write,phrase=args.phrase,operator_id=args.operator_id,run_id=args.run_id)
    except Exception as exc:  # CLI boundary: never expose DB parameters, token or raw payload.
        print(json.dumps({"estado":"bloqueado","tipo":type(exc).__name__,"status":getattr(exc,"status",None)}))
        return 1
    print(json.dumps(result,ensure_ascii=False))
    return 0


if __name__=="__main__":
    raise SystemExit(main())
