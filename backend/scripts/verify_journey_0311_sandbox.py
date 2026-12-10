#!/usr/bin/env python3
"""Homologação real (backend FastAPI + PostgreSQL isolado + Resend + Asaas Sandbox) das Jornadas 03.11 A e B.

Uso seguro:
  DATABASE_URL=postgresql+psycopg://postgres:...@127.0.0.1:5432/koma_qa \
  ENVIRONMENT=development \
  KOMA_SAAS_ASAAS_ENABLED=true \
  KOMA_SAAS_ASAAS_ENV=sandbox \
  KOMA_SAAS_ASAAS_API_KEY=$aact_hmlg_... \
  RESEND_API_KEY=re_... \
  EMAIL_FROM="KÔMA <noreply@komafood.com.br>" \
  KOMA_QA_TEST_EMAIL="georlanjunior+koma-qa@gmail.com" \
  python backend/scripts/verify_journey_0311_sandbox.py --mode full

Nunca altera o tenant ID 6 nem emite cobrança real na Forno 27 (ID 3).
"""
from __future__ import annotations

import argparse
import os
import sys
import uuid
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def _assert_safe_environment() -> None:
    from urllib.parse import urlsplit

    env_name = (os.getenv("ENVIRONMENT") or "development").strip().lower()
    if env_name == "production":
        raise SystemExit("BLOQUEADO: verify_journey_0311_sandbox.py não pode rodar com ENVIRONMENT=production.")
    asaas_env = (os.getenv("KOMA_SAAS_ASAAS_ENV") or "sandbox").strip().lower()
    if asaas_env != "sandbox":
        raise SystemExit(f"BLOQUEADO: KOMA_SAAS_ASAAS_ENV={asaas_env!r} deve ser 'sandbox'.")

    db_url = (os.getenv("DATABASE_URL") or "").strip()
    if not db_url:
        raise SystemExit("BLOQUEADO: defina DATABASE_URL apontando para um banco local/descartável isolado.")
    if not db_url.startswith("sqlite"):
        parsed = urlsplit(db_url)
        host = (parsed.hostname or "").strip().lower()
        allowed_hosts = {"localhost", "127.0.0.1", "::1", "postgres", "db"}
        if host not in allowed_hosts:
            raise SystemExit(
                f"BLOQUEADO: host de banco {host!r} não é explicitamente local/descartável ({sorted(allowed_hosts)})."
            )


def _run_preflight() -> dict[str, object]:
    _assert_safe_environment()
    from app.config import settings
    from app.services.saas_asaas import ASAAS_SANDBOX_BASE_URL, SaasAsaasService

    db_url = os.getenv("DATABASE_URL", "")
    resend_ok = bool((os.getenv("RESEND_API_KEY") or settings.RESEND_API_KEY or "").strip())
    email_from_ok = bool((os.getenv("EMAIL_FROM") or settings.EMAIL_FROM or "").strip())
    asaas = SaasAsaasService()
    return {
        "database_postgres": db_url.startswith("postgresql"),
        "asaas_env": asaas.asaas_env,
        "asaas_base_url_ok": asaas.base_url == ASAAS_SANDBOX_BASE_URL,
        "asaas_key_configured": bool(asaas.api_key),
        "resend_configured": resend_ok and email_from_ok,
        "qa_test_email": os.getenv("KOMA_QA_TEST_EMAIL", "georlanjunior+koma-qa@gmail.com"),
    }


def _run_journey_b_backend(
    *,
    send_real_email: bool,
    sync_real_asaas: bool,
    qa_test_email: str,
) -> dict[str, object]:
    _assert_safe_environment()
    from sqlalchemy import text

    from app.database import SessionLocal, tenant_session_scope
    from app.main import app
    from app.models import Usuario
    from app.services.restaurant_provisioning import validate_operational_qa_token
    from app.services.saas_asaas import SaasAsaasService
    from app.services.signup_notifications import dispatch_batch

    client = TestClient(app)
    suffix = uuid.uuid4().hex[:8]
    prov_token = os.getenv("KOMA_PROVISIONING_API_TOKEN") or f"qa-prov-{suffix}"
    os.environ["KOMA_PROVISIONING_API_TOKEN"] = prov_token
    prov_headers = {"Authorization": f"Bearer {prov_token}", "Idempotency-Key": str(uuid.uuid4())}

    # 1) Criar loja QA isolada (account_type='test', temporary_access=True, blueprint QA)
    qa_password = uuid.uuid4().hex
    create_resp = client.post(
        "/api/provisioning/express",
        headers=prov_headers,
        json={
            "name": f"Loja QA 0311 {suffix}",
            "subdomain": f"loja-qa-0311-{suffix}",
            "plan": "pro",
            "operation_profile": "pizzaria",
            "qa_lab": True,
            "temporary_access": True,
            "admin_name": "Operador QA",
            "admin_password": qa_password,
            "blueprint": {
                "categories": [{"id": "pizzas", "nome": "Pizzas"}],
                "products": [{"id": "margherita-qa", "nome": "Pizza Margherita QA", "categoria_id": "pizzas", "preco": 49.9}],
            },
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()
    tid = int(created["id"])
    assert tid not in {3, 6}, f"Tenant protegido não pode ser usado em QA: {tid}"

    # Login provisório
    login_prov = client.post(
        "/auth/login",
        json={"username": created["admin"]["email"], "password": qa_password},
    )
    assert login_prov.status_code == 200, login_prov.text
    prov_auth = {"Authorization": f"Bearer {login_prov.json()['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=prov_auth).status_code == 200

    # 2) Validar link QA operacional
    qa_info = created.get("qa") or {}
    qa_menu_path = qa_info.get("qaMenuPath") or ""
    assert "qa_token=" in qa_menu_path, f"QA link ausente: {created}"
    qa_token = qa_menu_path.split("qa_token=", 1)[1]
    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert validate_operational_qa_token(db, tid, qa_token)

    # 3) Owner handoff -> revoga acesso provisório e enfileira convite real
    handoff_resp = client.post(
        f"/api/provisioning/tenants/{tid}/owner-handoff",
        headers=prov_headers,
        json={"owner_name": "Dono QA 0311", "owner_email": qa_test_email},
    )
    assert handoff_resp.status_code == 200, handoff_resp.text
    assert handoff_resp.json()["inviteQueued"] is True
    assert client.get("/caixa/configuracoes", headers=prov_auth).status_code == 401

    # 4) Recuperar token de ativação e opcionalmente disparar Resend real
    with SessionLocal() as db, tenant_session_scope(db, tid):
        owner = db.query(Usuario).filter_by(restaurante_id=tid, email=qa_test_email).one()
        invite_token = owner.token_convite
        assert invite_token
        if send_real_email:
            dispatch_batch()
        notif = db.execute(
            text(
                "SELECT id, status FROM koma_internal.signup_delivery_status() "
                "WHERE id LIKE :prefix LIMIT 1"
            ),
            {"prefix": f"qa-owner-{tid}-{owner.id}:%"},
        ).mappings().first()
        email_status = str(notif["status"]) if notif else "missing"

    # 5) Ativar conta com senha definitiva
    definitive_password = f"DefPass!{suffix}99"
    act_resp = client.post(
        "/auth/ativar",
        json={"token_convite": invite_token, "email": qa_test_email, "senha": definitive_password},
    )
    assert act_resp.status_code == 200, act_resp.text
    owner_auth = {"Authorization": f"Bearer {act_resp.json()['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=owner_auth).status_code == 200

    # 6) Sincronização Asaas Sandbox real (se habilitado)
    asaas_customer_id = None
    if sync_real_asaas:
        asaas = SaasAsaasService()
        asaas_customer_id = asaas.ensure_customer(
            name=f"Loja QA 0311 {suffix}",
            email=qa_test_email,
            cpf_cnpj="52998224725",
            external_reference=f"koma-qa-0311-{tid}",
        )

    return {
        "tenant_id": tid,
        "qa_token_valid": True,
        "provisional_revoked_401": True,
        "owner_activated": True,
        "email_queue_status": email_status,
        "asaas_sandbox_customer_id": asaas_customer_id,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Homologação 03.11 com backend real + PG + Resend + Asaas Sandbox")
    parser.add_argument("--mode", choices=["preflight", "backend-qa", "full"], default="preflight")
    args = parser.parse_args()

    preflight = _run_preflight()
    if args.mode == "preflight":
        print({"mode": "preflight", "preflight": preflight})
        return 0

    qa_email = str(preflight["qa_test_email"])
    send_real_email = args.mode == "full" and bool(preflight["resend_configured"])
    sync_real_asaas = args.mode == "full" and bool(preflight["asaas_key_configured"])
    result = _run_journey_b_backend(
        send_real_email=send_real_email,
        sync_real_asaas=sync_real_asaas,
        qa_test_email=qa_email,
    )
    print({"mode": args.mode, "preflight": preflight, "journey_b": result})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
