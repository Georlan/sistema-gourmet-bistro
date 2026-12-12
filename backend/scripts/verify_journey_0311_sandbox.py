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
        json={"owner_name": "Dono QA", "owner_email": qa_test_email},
    )
    assert handoff_resp.status_code == 200, handoff_resp.text
    assert handoff_resp.json()["inviteQueued"] is True
    assert client.get("/caixa/configuracoes", headers=prov_auth).status_code == 401

    return client, tid


def _activate(client: TestClient, qa_test_email: str, invite_token: str) -> bool:
    definitive_password = f"DefPass!{uuid.uuid4().hex}99"
    act_resp = client.post(
        "/auth/ativar",
        json={"token_convite": invite_token, "email": qa_test_email, "senha": definitive_password},
    )
    if act_resp.status_code != 200:
        return False
    owner_auth = {"Authorization": f"Bearer {act_resp.json()['access_token']}"}
    return client.get("/caixa/configuracoes", headers=owner_auth).status_code == 200


def _run_journey_b_backend() -> dict[str, object]:
    from sqlalchemy import text

    from app.database import SessionLocal, tenant_session_scope
    from app.models import Usuario

    suffix = uuid.uuid4().hex[:8]
    qa_test_email = f"owner-{suffix}@forno-qa.example.com"
    client, tid = _prepare_journey_b(qa_test_email, f"Loja QA 0311 {suffix}", suffix)

    # 4) Ler token e estado da fila apenas para o ensaio local (não comprova entrega)
    with SessionLocal() as db, tenant_session_scope(db, tid):
        owner = db.query(Usuario).filter_by(restaurante_id=tid, email=qa_test_email).one()
        invite_token = owner.token_convite
        assert invite_token
        notif = db.execute(
            text(
                "SELECT id, status FROM koma_internal.signup_delivery_status() "
                "WHERE id LIKE :prefix LIMIT 1"
            ),
            {"prefix": f"qa-owner-{tid}-{owner.id}:%"},
        ).mappings().first()
        email_status = str(notif["status"]) if notif else "missing"

    assert _activate(client, qa_test_email, invite_token)

    return {
        "tenant_id": tid,
        "qa_token_valid": True,
        "provisional_revoked_401": True,
        "owner_activated_from_database_token": True,
        "email_queue_status": email_status,
    }


# Only this activation page is exposed by the temporary QA tunnel. The KÔMA
# backend/TestClient and its administrative routes are never on that listener.
_QA_ACTIVATION_PAGE = b"""<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>KOMA QA</title>
<h1>Ativar acesso de teste</h1><p>Loja ficticia. Sem contrato real nem cobranca.</p>
<button id="activate">Ativar acesso de QA</button><p id="result" role="status"></p>
<script>
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const button = document.getElementById('activate');
const result = document.getElementById('result');
button.disabled = !token;
button.onclick = async () => {
  button.disabled = true;
  try {
    const response = await fetch('/ativar', {
      method: 'POST', headers: {'Content-Type': 'text/plain'}, body: token
    });
    result.textContent = response.ok ? 'Acesso de teste ativado.' : 'Convite invalido ou ja usado.';
  } catch (_) { result.textContent = 'Bancada indisponivel.'; }
};
</script></html>"""


def _serve_invite_activation(client: TestClient, qa_email: str, port: int):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Event, Lock, Thread

    activated, lock = Event(), Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status: int, body: bytes, content_type: str = "text/plain; charset=utf-8"):
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path != "/ativar":
                return self.reply(404, b"")
            return self.reply(200, _QA_ACTIVATION_PAGE, "text/html; charset=utf-8")

        def do_POST(self):
            if self.path != "/ativar":
                return self.reply(404, b"")
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size != 36:
                    return self.reply(400, b"")
                token = self.rfile.read(size).decode("ascii")
                if str(uuid.UUID(token, version=4)) != token:
                    return self.reply(400, b"")
            except (ValueError, UnicodeError):
                return self.reply(400, b"")
            with lock:
                if activated.is_set():
                    return self.reply(409, b"")
                if not _activate(client, qa_email, token):
                    return self.reply(403, b"")
                activated.set()
            return self.reply(200, b"ok")

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    return server, activated


def _run_external_invite() -> int:
    import re
    from email.utils import parseaddr
    from urllib.parse import urlsplit
    from urllib.request import urlopen

    from sqlalchemy import text

    from app.config import settings
    from app.database import SessionLocal, tenant_session_scope
    from app.models import Usuario
    from app.services.signup_notifications import dispatch_batch

    qa_email = (os.getenv("KOMA_QA_TEST_EMAIL") or "").strip().lower()
    host = urlsplit(settings.KOMA_PUBLIC_APP_URL)
    if not (
        os.getenv("KOMA_JORNADA_B_SINGLE_INVITE") == "yes"
        and os.getenv("ENVIRONMENT") == "test"
        and re.fullmatch(r"postgresql(?:\+psycopg2)?://[^/]+@127\.0\.0\.1:\d+/koma_jornada_b_test", os.getenv("DATABASE_URL", ""))
        and settings.RESEND_API_KEY.startswith("re_")
        and parseaddr(settings.EMAIL_FROM)[1].lower() == "noreply@mail.komafood.com.br"
        and qa_email == parseaddr(qa_email)[1]
        and "@" in qa_email
        and host.scheme == "https"
        and re.fullmatch(r"[a-z0-9-]+\.trycloudflare\.com", host.netloc)
        and host.path in ("", "/")
        and not host.query and not host.fragment
    ):
        raise SystemExit("BLOCKED: isolated database, approved QA recipient, temporary origin and sender required")

    # Assert a brand-new proposal, not a copy of any database holding customers.
    with SessionLocal() as db:
        if db.execute(text("SELECT count(*) FROM restaurantes")).scalar_one() > 1:
            raise SystemExit("BLOCKED: database is not empty QA")
        if db.execute(text("SELECT count(*) FROM koma_internal.signup_delivery_status()")).scalar_one():
            raise SystemExit("BLOCKED: database already holds notifications")

    suffix = uuid.uuid4().hex[:8]
    client, tid = _prepare_journey_b(qa_email, "Loja QA Jornada B", suffix)
    server, activated = _serve_invite_activation(client, qa_email, 48136)
    try:
        from time import sleep
        from urllib.error import URLError

        ready = False
        for _ in range(5):
            try:
                with urlopen(f"{settings.KOMA_PUBLIC_APP_URL}/ativar", timeout=5) as response:
                    ready = response.status == 200 and response.read() == _QA_ACTIVATION_PAGE
            except URLError:
                pass
            if ready:
                break
            sleep(2)
        if not ready:
            raise SystemExit("BLOCKED: QA link unavailable; no invitation sent")
        with SessionLocal() as db:
            pending = db.execute(text(
                "SELECT id FROM koma_internal.signup_delivery_status() WHERE status='pending'"
            )).scalars().all()
        with SessionLocal() as db, tenant_session_scope(db, tid):
            owner_id = db.query(Usuario.id).filter_by(restaurante_id=tid, email=qa_email).scalar()
        expected = f"qa-owner-{tid}-{owner_id}:qa_owner_handoff:email"
        if not owner_id or pending != [expected]:
            raise SystemExit("BLOCKED: expected exactly one owner email; none sent")
        dispatch_batch()
        with SessionLocal() as db:
            state = db.execute(text(
                "SELECT status FROM koma_internal.signup_delivery_status() WHERE id=:id"
            ), {"id": pending[0]}).scalar_one()
        if state != "sent":
            raise SystemExit("BLOCKED: notification not confirmed sent; do not retry automatically")
        print("ONE_QA_INVITE_ACCEPTED_BY_RESEND; waiting for activation from the email link", flush=True)
        if not activated.wait(timeout=360):
            print("PARTIAL: provider accepted email; link activation not verified", flush=True)
            return 2
        print("QA_OWNER_ACTIVATED_FROM_INVITE_LINK; no billing; no complete homologation", flush=True)
        return 0
    finally:
        server.shutdown()
        server.server_close()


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

    preflight = _run_preflight()
    if args.mode == "preflight":
        print({"mode": "preflight", "evidence": "configuration_only", "preflight": preflight})
        return 0

    if not preflight["database_postgres"]:
        print("BLOQUEADO: backend-qa exige PostgreSQL descartável.", file=sys.stderr)
        return 2

    if args.mode == "external-invite-qa":
        return _run_external_invite()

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
