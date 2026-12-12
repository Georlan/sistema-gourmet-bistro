#!/usr/bin/env python3
"""Verifica somente a parte local da Jornada B (03.11) com FastAPI e PostgreSQL descartável.

Modos: preflight (checagem de configuração, sem chamadas a provedores) e
backend-qa (ativação local com token do banco, sem envio ou vinculação externa).
Para a homologação integrada, siga docs/engineering/saas-asaas-migration.md.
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
        "qa_recipient_configured": bool((os.getenv("KOMA_QA_TEST_EMAIL") or "").strip()),
    }


def _prepare_journey_b(qa_test_email: str, restaurant_name: str, suffix: str) -> tuple[TestClient, int]:
    _assert_safe_environment()
    from app.database import SessionLocal, tenant_session_scope
    from app.main import app
    from app.services.restaurant_provisioning import validate_operational_qa_token

    # Starlette does not run lifespan for a non-context-managed TestClient.
    # main also disables worker/migrations explicitly in case this changes.
    client = TestClient(app)
    prov_token = os.getenv("KOMA_PROVISIONING_API_TOKEN") or f"qa-prov-{suffix}"
    os.environ["KOMA_PROVISIONING_API_TOKEN"] = prov_token
    prov_headers = {"Authorization": f"Bearer {prov_token}", "Idempotency-Key": str(uuid.uuid4())}

    # 1) Criar loja QA isolada (account_type='test', temporary_access=True, blueprint QA)
    qa_password = uuid.uuid4().hex
    create_resp = client.post(
        "/api/provisioning/express",
        headers=prov_headers,
        json={
            "name": restaurant_name,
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
    assert create_resp.status_code == 201, f"Provisionamento QA: HTTP {create_resp.status_code}"
    created = create_resp.json()
    tid = int(created["id"])
    assert tid not in {3, 6}, f"Tenant protegido não pode ser usado em QA: {tid}"

    # Login provisório
    login_prov = client.post(
        "/auth/login",
        json={"username": created["admin"]["email"], "password": qa_password},
    )
    assert login_prov.status_code == 200, f"Login provisório: HTTP {login_prov.status_code}"
    prov_auth = {"Authorization": f"Bearer {login_prov.json()['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=prov_auth).status_code == 200

    # 2) Validar link QA operacional
    qa_info = created.get("qa") or {}
    qa_menu_path = qa_info.get("qaMenuPath") or ""
    assert "qa_token=" in qa_menu_path, "Link operacional de QA ausente."
    qa_token = qa_menu_path.split("qa_token=", 1)[1]
    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert validate_operational_qa_token(db, tid, qa_token)

    # 3) Owner handoff -> revoga acesso provisório e enfileira convite real
    handoff_resp = client.post(
        f"/api/provisioning/tenants/{tid}/owner-handoff",
        headers=prov_headers,
        json={"owner_name": "Dono QA", "owner_email": qa_test_email},
    )
    assert handoff_resp.status_code == 200, f"Handoff QA: HTTP {handoff_resp.status_code}"
    assert handoff_resp.json()["inviteQueued"] is True
    assert client.get("/caixa/configuracoes", headers=prov_auth).status_code == 401

    return client, tid


def _activate(client: TestClient, qa_test_email: str, invite_token: str, tenant_id: int, owner_id: str) -> bool:
    definitive_password = f"DefPass!{uuid.uuid4().hex}99"
    act_resp = client.post(
        "/auth/ativar",
        json={"token_convite": invite_token, "email": qa_test_email, "senha": definitive_password},
    )
    if act_resp.status_code != 200:
        return False
    result = act_resp.json()
    owner = result["usuario"]
    if owner["restaurante_id"] != tenant_id or owner["id"] != owner_id:
        return False
    owner_auth = {"Authorization": f"Bearer {result['access_token']}"}
    return client.get("/caixa/configuracoes", headers=owner_auth).status_code == 200


def _assert_disposable_backend_qa() -> None:
    """Reject other database targets and live provider configuration before writes."""
    from urllib.parse import urlsplit

    if os.getenv("ENVIRONMENT") != "test":
        raise SystemExit("BLOQUEADO: backend-qa exige ENVIRONMENT=test.")
    db_url = os.getenv("DATABASE_URL", "")
    try:
        parsed = urlsplit(db_url)
        port = parsed.port
    except ValueError:
        raise SystemExit("BLOQUEADO: URL PostgreSQL local inválida.") from None
    if not (
        parsed.scheme in {"postgresql", "postgresql+psycopg", "postgresql+psycopg2"}
        and parsed.hostname in {"127.0.0.1", "::1"}
        and port
        and parsed.path == "/koma_jornada_b_test"
        and not parsed.query and not parsed.fragment
    ):
        raise SystemExit("BLOQUEADO: backend-qa exige PostgreSQL descartável koma_jornada_b_test em loopback.")

    from app.config import settings

    if (
        settings.DATABASE_URL != db_url
        or settings.RESEND_API_KEY
        or settings.KOMA_SAAS_ASAAS_API_KEY
        or settings.KOMA_SAAS_ASAAS_ENABLED
        or settings.KOMA_SAAS_AUTO_BILLING_ENABLED
    ):
        raise SystemExit("BLOQUEADO: backend-qa não permite credenciais de provedores ou cobrança habilitada.")


def _run_journey_b_backend() -> dict[str, object]:
    from sqlalchemy import text

    from app.database import SessionLocal, tenant_session_scope
    from app.models import Usuario

    # Same pristine-lab guard used by the historical invite proof. Never
    # clear an existing database or drain its outbox to make a test pass.
    with SessionLocal() as db:
        if db.execute(text("SELECT current_database()")).scalar_one() != "koma_jornada_b_test":
            raise SystemExit("BLOQUEADO: conexão efetiva não aponta para o banco exclusivo de QA.")
        if db.execute(text("SELECT count(*) FROM restaurantes")).scalar_one() > 1:
            raise SystemExit("BLOQUEADO: banco de QA já contém lojas.")
        if db.execute(text("SELECT count(*) FROM koma_internal.signup_delivery_status()")).scalar_one():
            raise SystemExit("BLOQUEADO: banco de QA já contém notificações.")

    suffix = uuid.uuid4().hex[:8]
    qa_test_email = f"owner-{suffix}@forno-qa.example.com"
    client, tid = _prepare_journey_b(qa_test_email, f"Loja QA 0311 {suffix}", suffix)

    # 4) Ler token e estado da fila apenas para o ensaio local (não comprova entrega)
    with SessionLocal() as db, tenant_session_scope(db, tid):
        owner = db.query(Usuario).filter_by(restaurante_id=tid, email=qa_test_email).one()
        invite_token = owner.token_convite
        owner_id = owner.id
        assert invite_token
        notif = db.execute(
            text(
                "SELECT id, status FROM koma_internal.signup_delivery_status() "
                "WHERE id = :id"
            ),
            {"id": f"qa-owner-{tid}-{owner_id}:qa_owner_handoff:email"},
        ).mappings().one_or_none()
        email_status = str(notif["status"]) if notif else "missing"

    assert email_status == "pending", "Convite local não está na fila pendente esperada."
    assert _activate(client, qa_test_email, invite_token, tid, owner_id)

    return {
        "tenant_id": tid,
        "qa_token_valid": True,
        "provisional_revoked_401": True,
        "owner_activated_from_database_token": True,
        "email_queue_status": email_status,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Verificação local Jornada B (03.11) com PostgreSQL descartável")
    parser.add_argument("--mode", choices=["preflight", "backend-qa", "external-invite-qa", "full"], default="preflight")
    args = parser.parse_args()

    if args.mode == "full":
        print(
            "BLOQUEADO: este script não comprova convite recebido nem vínculo Asaas. "
            "Siga o roteiro integrado da Jornada B em docs/engineering/saas-asaas-migration.md.",
            file=sys.stderr,
        )
        return 2

    if args.mode == "external-invite-qa":
        print(
            "BLOQUEADO: convite externo já comprovado no run 48453392778; não reenviar.",
            file=sys.stderr,
        )
        return 2

    if args.mode == "backend-qa":
        os.environ["ENABLE_OUTBOX_WORKER"] = "false"
        os.environ["RUN_MIGRATIONS_ON_STARTUP"] = "false"
        _assert_disposable_backend_qa()

    preflight = _run_preflight()
    if args.mode == "preflight":
        print({"mode": "preflight", "evidence": "configuration_only", "preflight": preflight})
        return 0

    if not preflight["database_postgres"]:
        print("BLOQUEADO: backend-qa exige PostgreSQL descartável.", file=sys.stderr)
        return 2

    result = _run_journey_b_backend()
    print({
        "mode": "backend-qa",
        "evidence": "backend_only",
        "mailbox_delivery_verified": False,
        "asaas_customer_link_verified": False,
        "journey_b": result,
    })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
