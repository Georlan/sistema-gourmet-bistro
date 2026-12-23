from __future__ import annotations

import os
import sys
import uuid
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("SECRET_KEY", "test-key")
os.environ.setdefault("ENCRYPTION_KEY", "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=")
os.environ.setdefault("SUPERADMIN_USERNAME", "superadmin-test")
os.environ.setdefault(
    "SUPERADMIN_PASSWORD_HASH",
    "$2b$12$testtesttesttesttestteOqK5Q4Q4Q4Q4Q4Q4Q4Q4Q4Q4Q4Q4Q4Q",
)

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

import app.saas_billing_models  # noqa: E402, F401
from app.contract_models import ContractEvidenceBase  # noqa: E402
from app.database import Base, SessionLocal, engine, tenant_session_scope  # noqa: E402
from app.legal_config import (  # noqa: E402
    LEGAL_SOURCE_BLOB_SHA,
    LEGAL_SOURCE_COMMIT,
    LEGAL_VERSION,
)
from app.main import app  # noqa: E402
from app.models import Categoria, Produto, Restaurante, SuperAdminAuditLog, Usuario  # noqa: E402
from app.routes import universal_provisioning as universal_provisioning_routes  # noqa: E402
from app.security import create_access_token, superadmin_session_generation  # noqa: E402
from app.services.express_provisioning_parser import parse_express_provisioning_input  # noqa: E402
from app.services.restaurant_provisioning import (  # noqa: E402
    get_active_operational_qa_record,
    is_provisional_preparation,
)
from app.signup_models import SignupBase, SignupNotification  # noqa: E402

Base.metadata.create_all(bind=engine)
ContractEvidenceBase.metadata.create_all(bind=engine)
SignupBase.metadata.create_all(bind=engine)
client = TestClient(app)


def _reset_public_rate_limiters():
    Base.metadata.create_all(bind=engine)
    ContractEvidenceBase.metadata.create_all(bind=engine)
    SignupBase.metadata.create_all(bind=engine)
    universal_provisioning_routes._public_preview_limiter.history.clear()
    universal_provisioning_routes._public_start_limiter.history.clear()
    universal_provisioning_routes._public_start_hourly_limiter.history.clear()


def _legal_documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
    }


def _superadmin_headers() -> dict[str, str]:
    token = create_access_token(
        subject=os.getenv("SUPERADMIN_USERNAME", "superadmin-test"),
        restaurante_id=0,
        role="superadmin",
        extra_claims={"sa_gen": superadmin_session_generation()},
    )
    return {"Authorization": f"Bearer {token}"}


def test_deterministic_express_parser_no_invention():
    text_sample = """
    Nome: Pizzaria Don Romano
    Segmento: Pizzaria
    Atendimento: Delivery, Retirada
    Horário: 18h às 23h
    Cardápio:
    Pizzas Tradicionais:
    Calabresa - R$ 49,90
    Marguerita - R$ 47,90
    Portuguesa - R$ 52,90
    Bebidas:
    Refrigerante Lata - R$ 7,50
    """
    parsed = parse_express_provisioning_input(
        structured_text=text_sample,
        require_admin_credentials=True,
    )
    fields = parsed["fields"]
    assert fields["name"] == "Pizzaria Don Romano"
    assert fields["slug"] == "pizzaria-don-romano"
    assert fields["operation_profile"] == "pizzaria"
    assert fields["segment_preset"] == "pizzaria"
    assert fields["order_types"] == ["delivery", "retirada"]
    assert fields["operating_hours"] == [{"days": "Todos os dias", "hours": "18:00 - 23:00"}]
    assert len(parsed["menu_items"]) == 4
    assert parsed["menu_items"][0]["category"] == "Pizzas Tradicionais"
    assert parsed["menu_items"][0]["price"] == 49.90
    assert parsed["menu_items"][3]["print_destination"] == "NENHUM"
    # Campos ausentes não são inventados
    assert fields["admin_name"] == ""
    assert fields["admin_email"] == ""
    assert parsed["missing_required_fields"] == ["admin_name", "admin_email"]


def test_public_autonomous_start_provisions_preparation_tenant_without_superadmin(monkeypatch):
    _reset_public_rate_limiters()
    suffix = uuid.uuid4().hex[:8]
    email = f"dono-{suffix}@exemplo.test"
    idem_key = f"pub-{suffix}"

    res = client.post(
        "/api/provisioning/public/start",
        headers={"Idempotency-Key": idem_key},
        json={
            "name": f"Hamburgueria Autônoma {suffix}",
            "operation_profile": "generic",
            "segment_preset": "hamburgueria",
            "admin_name": "Maria Clara",
            "admin_email": email,
            "admin_password": "SenhaForte123!",
            "phone": "85988887777",
            "order_types": ["delivery", "retirada"],
            "operating_hours": [{"days": "Todos os dias", "hours": "18:00 - 23:00"}],
            "apply_segment_preset": True,
            "menu_text": "Hambúrgueres:\nSmash Clássico - R$ 29,90\nBebidas:\nSuco Natural - R$ 10,00",
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    tenant_id = int(body["id"])
    assert body["origin"] == "public_self_service"
    assert body["preparationMode"] is True
    assert body["trial"]["status"] == "pending_setup"
    assert body["trial"]["startedAt"] is None
    assert body["commercialTermsStatus"] == "not_contracted"
    assert body["access_token"]
    assert body["user"]["restaurante_id"] == tenant_id
    assert body["user"]["role"] == "admin"
    assert body["bootstrap"]["categoriesCreated"] >= 5
    assert body["bootstrap"]["productsCreated"] == 2

    # Replay idempotente não duplica tenant
    replay = client.post(
        "/api/provisioning/public/start",
        headers={"Idempotency-Key": idem_key},
        json={
            "name": f"Hamburgueria Autônoma {suffix}",
            "admin_name": "Maria Clara",
            "admin_email": email,
            "admin_password": "SenhaForte123!",
        },
    )
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == str(tenant_id)
    assert replay.json()["idempotentReplay"] is True

    rejected_replay = client.post(
        "/api/provisioning/public/start",
        headers={"Idempotency-Key": idem_key},
        json={
            "name": f"Hamburgueria Autônoma {suffix}",
            "admin_name": "Maria Clara",
            "admin_email": email,
            "admin_password": "SenhaIncorreta123!",
        },
    )
    assert rejected_replay.status_code == 401
    assert "access_token" not in rejected_replay.json()

    # Verifica isolamento, modo preparação e bloqueio de canal público comercial
    db = SessionLocal()
    try:
        assert is_provisional_preparation(db, tenant_id, allow_qa=True) is False
        assert is_provisional_preparation(db, tenant_id, allow_qa=False) is True
        with tenant_session_scope(db, tenant_id):
            rest = db.query(Restaurante).filter(Restaurante.id == tenant_id).one()
            assert rest.horarios_funcionamento == [{"days": "Todos os dias", "hours": "18:00 - 23:00"}]
            cats = db.query(Categoria).filter(Categoria.restaurante_id == tenant_id).all()
            prods = db.query(Produto).filter(Produto.restaurante_id == tenant_id).all()
            assert len(cats) >= 5
            assert {p.nome for p in prods} == {"Smash Clássico", "Suco Natural"}
            audit = (
                db.query(SuperAdminAuditLog)
                .filter(SuperAdminAuditLog.restaurante_id == tenant_id,
                        SuperAdminAuditLog.action == "UNIVERSAL_TENANT_PROVISION")
                .one()
            )
            assert audit.action == "UNIVERSAL_TENANT_PROVISION"
            assert "SenhaForte" not in str(audit.after_data)
    finally:
        db.close()

    # Admin autônomo consegue consultar /api/onboarding/status com o token retornado
    onboarding_res = client.get(
        "/api/onboarding/status",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert onboarding_res.status_code == 200, onboarding_res.text
    status_data = onboarding_res.json()
    assert status_data["onboarding"]["provisionalPreparation"] is True
    assert status_data["steps"]["hours"] is True
    assert status_data["steps"]["catalog"] is True
    assert status_data["steps"]["operations"] is True

    # Canal público comercial permanece bloqueado enquanto estiver em preparação
    blocked_order = client.post(
        "/cardapio/pedidos",
        json={
            "restaurante_id": tenant_id,
            "cliente_nome": "Cliente Bloqueado",
            "cliente_telefone": "85999990000",
            "tipo_pedido": "retirada",
            "forma_pagamento": "na_entrega",
            "forma_pagamento_detalhe": "dinheiro",
            "itens": [{"produto_id": "qualquer", "quantidade": 1}],
        },
    )
    assert blocked_order.status_code == 403, blocked_order.text
    assert "preparação" in blocked_order.json()["detail"].lower()


    # O administrador encontra o atalho no Caixa e obtém o mesmo link sem token administrativo.
    from app.config import settings
    from app.models import Comanda

    staff = {"Authorization": f"Bearer {body['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=staff).json()["cardapio_teste_disponivel"]
    assert client.post("/api/onboarding/qa-menu").status_code == 401
    menu_link = client.post("/api/onboarding/qa-menu", headers=staff)
    assert menu_link.status_code == 200 and "no-store" in menu_link.headers["cache-control"]
    assert client.post("/api/onboarding/qa-menu", headers=staff).json() == menu_link.json()
    assert client.post("/caixa/turno/abrir", headers=staff, json={"saldo_inicial": 0}).status_code == 201
    qa_headers = {"X-Koma-QA-Token": menu_link.json()["path"].split("#qa_token=", 1)[1]}
    menu_url = f"/api/cardapio-digital/public?slug={body['subdomain']}"
    assert not client.get(menu_url).json()["restaurante"]["aceitando_pedidos"]
    monkeypatch.setattr(settings, "CUSTOMER_ACCOUNT_REQUIRED_FOR_ORDERS", True)
    private_menu = client.get(menu_url, headers=qa_headers).json()
    assert private_menu["modo_homologacao_qa"]
    assert private_menu["restaurante"]["aceitando_pedidos"]
    assert not private_menu["restaurante"]["conta_cliente_obrigatoria"]
    payload = {
        "restaurante_id": tenant_id,
        "cliente_nome": "Pedido de teste",
        "cliente_telefone": "85999990000",
        "tipo_pedido": "retirada",
        "forma_pagamento": "na_entrega",
        "forma_pagamento_detalhe": "dinheiro",
        "itens": [{"produto_id": private_menu["produtos"][0]["id"], "quantidade": 1}],
    }
    assert client.post("/cardapio/pedidos", json=payload).status_code == 403
    order = client.post("/cardapio/pedidos", headers=qa_headers, json=payload)
    assert order.status_code == 201, order.text
    with SessionLocal() as db, tenant_session_scope(db, tenant_id):
        check = db.query(Comanda).filter_by(id=order.json()["comanda_id"]).one()
        assert check.onboarding_test and check.cliente_id is None
    assert not client.get("/api/onboarding/status", headers=staff).json()["readiness"]["trialStarted"]


def test_express_provisioning_scoped_token_dry_run_idempotency_and_qa_lab(monkeypatch):
    monkeypatch.setenv("KOMA_PROVISIONING_API_TOKEN", "scoped-express-secret-token")

    # Sem autenticação -> 401
    unauth = client.post("/api/provisioning/express", json={"name": "Sem Auth"})
    assert unauth.status_code == 401

    # Token errado -> 401/403 (fail-closed)
    wrong = client.post(
        "/api/provisioning/express",
        headers={"Authorization": "Bearer wrong-token"},
        json={"name": "Token Errado"},
    )
    assert wrong.status_code in (401, 403)

    suffix = uuid.uuid4().hex[:8]
    structured = f"""
Nome: Pizzaria Expresso {suffix}
Segmento: Pizzaria
Responsável: Lucas Almeida
Email: lucas-{suffix}@express.test
WhatsApp: 85991234567
Atendimento: Delivery, Retirada
Plano: Premium
Horário: terça a domingo, 18h às 23h
Cardápio:
Pizzas Tradicionais:
Calabresa - R$ 49,90
Marguerita - R$ 47,90
Camarão | 42 | 52 | 62 | 72
""".strip()

    # Dry-run não cria tenant
    db = SessionLocal()
    before_count = db.query(Restaurante).count()
    db.close()

    dry = client.post(
        "/api/provisioning/express",
        headers={
            "Authorization": "Bearer scoped-express-secret-token",
            "X-Provisioning-Actor": "test-cli",
        },
        json={"structured_text": structured, "dry_run": True},
    )
    assert dry.status_code == 200, dry.text
    dry_data = dry.json()
    assert dry_data["dryRun"] is True
    assert dry_data["readyToProvision"] is True
    assert dry_data["bootstrap"]["productsCount"] == 2
    assert dry_data["missingFields"] == []
    assert dry_data["plan"] == "premium"
    assert dry_data["operations"]["operatingHours"] == [{"days": "Terça a Domingo", "hours": "18:00 - 23:00"}]
    assert any("múltiplos tamanhos" in warning for warning in dry_data["warnings"])

    db = SessionLocal()
    assert db.query(Restaurante).count() == before_count
    db.close()

    # QA conflitante deve falhar antes de reservar tenant ou iniciar trial.
    conflict = client.post(
        "/api/provisioning/express",
        headers={"Authorization": "Bearer scoped-express-secret-token"},
        json={"structured_text": structured, "qa_lab": True, "defer_trial": False},
    )
    assert conflict.status_code == 422
    with SessionLocal() as db:
        assert db.query(Restaurante).count() == before_count

    # Execução real com qa_lab=True + idempotência
    idem = f"express-{suffix}"
    created = client.post(
        "/api/provisioning/express",
        headers={
            "Authorization": "Bearer scoped-express-secret-token",
            "X-Provisioning-Actor": "test-cli",
            "Idempotency-Key": idem,
        },
        json={"structured_text": structured, "qa_lab": True, "apply_segment_preset": True},
    )
    assert created.status_code == 201, created.text
    created_data = created.json()
    tid = int(created_data["id"])
    assert created_data["origin"] == "express_api"
    assert created_data["plan"] == "premium"
    assert created_data["qaLab"] is True
    assert created_data["qa"]["active"] is True
    assert created_data["qa"]["qaMenuPath"].startswith(f"/c/{created_data['subdomain']}?qa_token=")
    assert created_data["activation"]["mode"] == "invite_pending"
    assert created_data["activation"]["token"]
    assert created_data["bootstrap"]["productsCreated"] == 2

    # Replay idempotente retorna o mesmo tenant
    replay = client.post(
        "/api/provisioning/express",
        headers={
            "Authorization": "Bearer scoped-express-secret-token",
            "Idempotency-Key": idem,
        },
        json={"structured_text": structured, "qa_lab": True},
    )
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == str(tid)
    assert replay.json()["idempotentReplay"] is True

    db = SessionLocal()
    try:
        with tenant_session_scope(db, tid):
            admin_user = db.query(Usuario).filter(Usuario.restaurante_id == tid, Usuario.cargo == "admin").one()
            assert admin_user.status == "pendente_ativacao"
            restaurant = db.query(Restaurante).filter_by(id=tid).one()
            assert restaurant.account_type == "test"
            qa_rec = get_active_operational_qa_record(db, tid)
            assert qa_rec is not None
    finally:
        db.close()


def test_public_start_blocks_cross_tenant_email_collision_and_rate_limits():
    _reset_public_rate_limiters()
    suffix = uuid.uuid4().hex[:8]
    email = f"colisao-{suffix}@exemplo.test"

    first = client.post(
        "/api/provisioning/public/start",
        headers={"X-Idempotency-Key": f"col-1-{suffix}"},
        json={
            "name": f"Restaurante Um {suffix}",
            "admin_name": "Dono Um",
            "admin_email": email,
            "admin_password": "SenhaForte123!",
        },
    )
    assert first.status_code == 201, first.text

    # Segundo tenant com o mesmo e-mail (e chave diferente) deve falhar 409 sem criar conta duplicada
    second = client.post(
        "/api/provisioning/public/start",
        headers={"X-Idempotency-Key": f"col-2-{suffix}"},
        json={
            "name": f"Restaurante Dois {suffix}",
            "admin_name": "Dono Dois",
            "admin_email": email,
            "admin_password": "OutraSenha123!",
        },
    )
    assert second.status_code == 409, second.text
    assert "e-mail" in second.json()["detail"].lower()

    # Garante que rota pública rejeita/ignora tentativa de selecionar ID ou ativar qa_lab
    escalation = client.post(
        "/api/provisioning/public/start",
        json={
            "name": f"Tentativa Escala {suffix}",
            "admin_name": "Invasor",
            "admin_email": f"escala-{suffix}@exemplo.test",
            "admin_password": "SenhaForte123!",
            "qa_lab": True,
            "restaurant_id": 999,
        },
    )
    assert escalation.status_code == 422

    # Dispara mais criações para confirmar rate limit por minuto (3/min)
    for idx in range(2):
        _ = client.post(
            "/api/provisioning/public/start",
            json={
                "name": f"Loja Limite {idx} {suffix}",
                "admin_name": "Tester",
                "admin_email": f"lim-{idx}-{suffix}@exemplo.test",
                "admin_password": "SenhaForte123!",
            },
        )
    blocked_rate = client.post(
        "/api/provisioning/public/start",
        json={
            "name": f"Loja Quatro {suffix}",
            "admin_name": "Tester",
            "admin_email": f"lim-4-{suffix}@exemplo.test",
            "admin_password": "SenhaForte123!",
        },
    )
    assert blocked_rate.status_code == 429, blocked_rate.text
    _reset_public_rate_limiters()


def test_self_accept_links_contract_to_prepared_tenant_preserves_menu_and_unlocks_orders(monkeypatch):
    _reset_public_rate_limiters()
    from app.config import settings

    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", False)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "Prestador Teste KOMA")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", "52998224725")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Limoeiro do Norte/CE")

    suffix = uuid.uuid4().hex[:8]
    email = f"jornada-{suffix}@exemplo.test"
    started = client.post(
        "/api/provisioning/public/start",
        headers={"X-Idempotency-Key": f"self-{suffix}"},
        json={
            "name": f"Pizzaria Completa {suffix}",
            "operation_profile": "pizzaria",
            "segment_preset": "pizzaria",
            "admin_name": "Roberto Dono",
            "admin_email": email,
            "admin_password": "SenhaCompleta123!",
            "phone": "85988887777",
            "order_types": ["retirada", "delivery"],
            "operating_hours": [{"days": "Todos os dias", "hours": "00:00 - 23:59"}],
            "apply_segment_preset": True,
            "menu_text": "Pizzas Tradicionais:\nCalabresa - R$ 49,90",
        },
    )
    assert started.status_code == 201, started.text
    started_data = started.json()
    tenant_id = int(started_data["id"])
    admin_token = started_data["access_token"]
    slug = started_data["subdomain"]

    # Mesmo ainda incompleto no campo 'profile' ou antes de contratar, o pedido público é bloqueado (403)
    blocked = client.post(
        "/cardapio/pedidos",
        json={
            "restaurante_id": tenant_id,
            "cliente_nome": "Cliente Teste",
            "cliente_telefone": "85999991111",
            "tipo_pedido": "retirada",
            "forma_pagamento": "na_entrega",
            "forma_pagamento_detalhe": "dinheiro",
            "itens": [{"produto_id": "qualquer", "quantidade": 1}],
        },
    )
    assert blocked.status_code == 403

    menu_link_before_contract = client.post(
        "/api/onboarding/qa-menu", headers={"Authorization": f"Bearer {admin_token}"}
    ).json()["path"]
    # Conclui aceite contratual vinculado ao MESMO tenant via /api/contracts/self-accept
    accept_res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Roberto Dono",
            "contracting_party_tax_id": "52998224725",
            "restaurant_name": f"Pizzaria Completa {suffix}",
            "representative_name": "Roberto Dono",
            "representative_tax_id": "52998224725",
            "representative_role": "Titular",
            "email": email,
            "phone": "85988887777",
            "plan": "pro",
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": _legal_documents(),
        },
    )
    assert accept_res.status_code == 201, accept_res.text
    accept_data = accept_res.json()
    assert accept_data["restaurantId"] == str(tenant_id)
    assert accept_data["slug"] == slug
    assert accept_data["trialStarted"] is True
    assert accept_data["status"] == "ready"

    expired_access = {"X-Koma-QA-Token": menu_link_before_contract.split("#qa_token=", 1)[1]}
    expired_menu = client.get(f"/api/cardapio-digital/public?slug={slug}", headers=expired_access).json()
    assert not expired_menu["restaurante"]["aceitando_pedidos"]
    assert expired_menu["restaurante"]["origem_disponibilidade"] == "qa_expired"
    assert client.post("/api/onboarding/qa-menu", headers={"Authorization": f"Bearer {admin_token}"}).status_code == 409

    # Segundo aceite no mesmo tenant deve ser bloqueado com 409
    duplicate_accept = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "request_id": str(uuid.uuid4()),
            "contracting_party_name": "Roberto Dono",
            "contracting_party_tax_id": "52998224725",
            "restaurant_name": f"Pizzaria Completa {suffix}",
            "representative_name": "Roberto Dono",
            "representative_tax_id": "52998224725",
            "representative_role": "Titular",
            "email": email,
            "phone": "85988887777",
            "plan": "pro",
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": _legal_documents(),
        },
    )
    assert duplicate_accept.status_code == 409

    # Confirma prefill de operador no onboarding/status e formas de pagamento padrão no cardápio
    onboarding_res = client.get(
        "/api/onboarding/status",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert onboarding_res.status_code == 200, onboarding_res.text
    assert onboarding_res.json()["operator"] == {
        "name": "Roberto Dono",
        "email": email,
        "phone": "85988887777",
    }

    # Confirma preservação integral de produtos, pagamento apenas presencial padrão e liberação comercial
    db = SessionLocal()
    try:
        assert is_provisional_preparation(db, tenant_id, allow_qa=True) is False
        rest_row = db.query(Restaurante).filter(Restaurante.id == tenant_id).one()
        assert rest_row.formas_pagamento_aceitas == ["Dinheiro"]
        with tenant_session_scope(db, tenant_id):
            prods = db.query(Produto).filter(Produto.restaurante_id == tenant_id).all()
            assert len(prods) == 1
            product_id = prods[0].id
    finally:
        db.close()

    # Abre o turno de caixa como o próprio administrador e envia o primeiro pedido público
    open_shift = client.post(
        "/caixa/turno/abrir",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"saldo_inicial": 0},
    )
    if open_shift.status_code == 422:
        open_shift = client.post(
            "/caixa/turno/abrir",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={"valor_abertura": 0},
        )
    assert open_shift.status_code in (200, 201), open_shift.text

    first_order = client.post(
        "/cardapio/pedidos",
        headers={"X-Idempotency-Key": f"first-order-{suffix}"},
        json={
            "restaurante_id": tenant_id,
            "cliente_nome": "Primeiro Cliente",
            "cliente_telefone": "85999991111",
            "tipo_pedido": "retirada",
            "forma_pagamento": "na_entrega",
            "forma_pagamento_detalhe": "dinheiro",
            "itens": [{"produto_id": product_id, "quantidade": 1}],
        },
    )
    assert first_order.status_code in (200, 201), first_order.text
    _reset_public_rate_limiters()


def test_scoped_agent_least_privilege_rotation_revocation_and_authenticated_multistore(monkeypatch):
    _reset_public_rate_limiters()
    import json as pyjson

    read_token = "scoped-read-secret"
    provision_token = "scoped-prov-secret"
    offboard_token = "scoped-offboard-secret"
    deprov_token = "scoped-deprov-secret"
    komandinha_token = "scoped-komandinha-rot-secret"
    revoked_token = "scoped-revoked-secret"

    monkeypatch.setenv("KOMA_AGENT_READ_TOKEN", read_token)
    monkeypatch.setenv("KOMA_PROVISIONING_API_TOKEN", provision_token)
    monkeypatch.setenv("KOMA_OFFBOARDING_API_TOKEN", offboard_token)
    monkeypatch.setenv("KOMA_DEPROVISIONING_API_TOKEN", deprov_token)
    monkeypatch.setenv(
        "KOMA_AGENT_TOKENS_JSON",
        pyjson.dumps(
            [
                {
                    "id": "komandinha-ops",
                    "token": komandinha_token,
                    "scopes": ["agent:read", "agent:provision"],
                    "revoked": False,
                },
                {
                    "id": "compromised-agent",
                    "token": revoked_token,
                    "scopes": ["agent:read", "agent:provision", "agent:deprovision_qa_purge"],
                    "revoked": True,
                },
            ]
        ),
    )

    # 1. Token revogado é rejeitado com 401
    assert (
        client.get(
            "/api/provisioning/tenants",
            headers={"Authorization": f"Bearer {revoked_token}"},
        ).status_code
        == 401
    )

    # 2. Token read pode consultar e fazer dry-run, mas é bloqueado em criar ou desprovisionar (403)
    assert (
        client.get(
            "/api/provisioning/tenants",
            headers={"Authorization": f"Bearer {read_token}"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/provisioning/express",
            headers={"Authorization": f"Bearer {read_token}"},
            json={
                "name": "Loja Preview",
                "admin_name": "Ana",
                "admin_email": "ana@read.test",
                "dry_run": True,
            },
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/provisioning/express",
            headers={"Authorization": f"Bearer {read_token}"},
            json={
                "name": "Loja Nao Permitida",
                "admin_name": "Ana",
                "admin_email": "ana@read.test",
                "dry_run": False,
            },
        ).status_code
        == 403
    )

    # 3. Provisioning token cria loja, auditoria registra fingerprint verificado (não confia em X-Provisioning-Actor)
    suffix = uuid.uuid4().hex[:8]
    owner_email = f"multiloja-{suffix}@exemplo.test"
    created = client.post(
        "/api/provisioning/express",
        headers={
            "Authorization": f"Bearer {komandinha_token}",
            "X-Provisioning-Actor": "spoofed-superadmin",
            "Idempotency-Key": f"least-priv-{suffix}",
        },
        json={
            "name": f"Loja Principal {suffix}",
            "admin_name": "Dono Multi",
            "admin_email": owner_email,
            "admin_password": "SenhaForte123!",
            "operation_profile": "pizzaria",
            "order_types": ["retirada", "delivery"],
            "operating_hours": [{"days": "Todos os dias", "hours": "18:00 - 23:00"}],
            "menu_text": "Pizzas:\nCalabresa - R$ 45,00",
        },
    )
    assert created.status_code == 201, created.text
    tid = int(created.json()["id"])

    db = SessionLocal()
    try:
        audit = (
            db.query(SuperAdminAuditLog)
            .filter(
                SuperAdminAuditLog.restaurante_id == tid,
                SuperAdminAuditLog.action == "UNIVERSAL_TENANT_PROVISION",
            )
            .one()
        )
        assert audit.actor.startswith("agent:komandinha-ops:fp:")
        assert audit.after_data["verified_actor"] == audit.actor
        assert audit.after_data["declared_actor"] == "spoofed-superadmin"
    finally:
        db.close()

    # Read e readiness autorizados e sem PII
    readiness = client.get(
        f"/api/provisioning/tenants/{tid}/readiness",
        headers={"Authorization": f"Bearer {read_token}"},
    )
    assert readiness.status_code == 200, readiness.text
    assert owner_email not in readiness.text
    assert readiness.json()["operations"]["acceptedPaymentMethods"] == ["Dinheiro"]

    # 4. Token de provisionamento NÃO consegue executar deprovision nem offboarding (403)
    plan_res = client.post(
        f"/api/provisioning/tenants/{tid}/deprovision",
        headers={"Authorization": f"Bearer {provision_token}"},
        json={"mode": "qa_purge", "dry_run": True},
    )
    assert plan_res.status_code == 200
    fp = plan_res.json()["fingerprint"]

    assert (
        client.post(
            f"/api/provisioning/tenants/{tid}/deprovision",
            headers={"Authorization": f"Bearer {provision_token}"},
            json={
                "mode": "qa_purge",
                "dry_run": False,
                "expected_fingerprint": fp,
                "confirmation": f"DEPROVISION_TENANT_{tid}",
                "reason": "Provisioning token nao pode excluir",
            },
        ).status_code
        == 403
    )

    # 5. Token de offboarding é bloqueado em qa_purge (403)
    assert (
        client.post(
            f"/api/provisioning/tenants/{tid}/deprovision",
            headers={"Authorization": f"Bearer {offboard_token}"},
            json={
                "mode": "qa_purge",
                "dry_run": False,
                "expected_fingerprint": fp,
                "confirmation": f"DEPROVISION_TENANT_{tid}",
                "reason": "Offboard token nao pode fazer qa_purge",
            },
        ).status_code
        == 403
    )

    # 6. Dono autenticado provando titularidade consegue cadastrar 2a loja com seu mesmo e-mail via /public/start
    login_res = client.post(
        "/auth/login",
        json={"restaurante_id": tid, "username": owner_email, "password": "SenhaForte123!"},
    )
    assert login_res.status_code == 200, login_res.text
    owner_jwt = login_res.json()["access_token"]

    # Sem Bearer -> 409 bloqueado; com Bearer do titular -> 201 liberado
    assert (
        client.post(
            "/api/provisioning/public/start",
            headers={"Idempotency-Key": f"anon-dup-{suffix}"},
            json={
                "name": f"Filial Bloqueada {suffix}",
                "admin_name": "Dono Multi",
                "admin_email": owner_email,
                "admin_password": "SenhaForte123!",
            },
        ).status_code
        == 409
    )

    second_store = client.post(
        "/api/provisioning/public/start",
        headers={
            "Authorization": f"Bearer {owner_jwt}",
            "Idempotency-Key": f"owner-branch-{suffix}",
        },
        json={
            "name": f"Filial Autorizada {suffix}",
            "admin_name": "Dono Multi",
            "admin_email": owner_email,
            "admin_password": "SenhaForte123!",
        },
    )
    assert second_store.status_code == 201, second_store.text
    second_tid = int(second_store.json()["id"])
    assert second_tid != tid

    # 7. Token dedicado KOMA_DEPROVISIONING_API_TOKEN executa qa_purge limpo nos tenants de teste
    for cleanup_tid in (second_tid, tid):
        p = client.post(
            f"/api/provisioning/tenants/{cleanup_tid}/deprovision",
            headers={"Authorization": f"Bearer {deprov_token}"},
            json={"mode": "qa_purge", "dry_run": True},
        ).json()
        res = client.post(
            f"/api/provisioning/tenants/{cleanup_tid}/deprovision",
            headers={"Authorization": f"Bearer {deprov_token}"},
            json={
                "mode": "qa_purge",
                "dry_run": False,
                "expected_fingerprint": p["fingerprint"],
                "confirmation": p["expectedConfirmation"],
                "reason": "Limpeza final do teste de menor privilegio",
            },
        )
        assert res.status_code == 200, res.text
        assert res.json()["verification"]["clean"] is True
    _reset_public_rate_limiters()


def test_agent_blueprint_provisions_catalog_configuration_and_replays_atomically(monkeypatch):
    monkeypatch.setenv("KOMA_PROVISIONING_API_TOKEN", "briefing-test-token")
    monkeypatch.setenv("KOMA_AGENT_READ_TOKEN", "briefing-read-only")
    admin = {"Authorization": "Bearer briefing-test-token"}
    observer = {"Authorization": "Bearer briefing-read-only"}
    suffix = uuid.uuid4().hex[:8]
    slug = f"briefing-{suffix}"
    payload = {
        "name": f"Forno Expresso {suffix}", "subdomain": slug, "plan": "pocket",
        "operation_profile": "pizzaria", "admin_name": "Proprietário QA",
        "admin_email": f"{slug}@example.test", "apply_segment_preset": False,
        "order_types": ["retirada", "delivery"],
        "operating_hours": [{"days": "Terça a domingo", "hours": "18:00 - 23:00"}],
        "blueprint": {
            "categories": [{"id": "pizzas", "nome": "Pizzas"}],
            "products": [{"id": "grande", "nome": "Pizza Grande", "categoria_id": "pizzas", "preco": 45}],
            "modifier_groups": [{
                "nome": "Sabores", "tipo": "meio_a_meio", "produto_ids": ["grande"],
                "min_selecoes": 1, "max_selecoes": 2,
                "opcoes": [{"nome": "Calabresa", "preco_adicional": 2}, {"nome": "Camarão", "preco_adicional": 17}],
            }],
            "taxa_entrega_fixa": 5, "send_owner_invite": True,
        },
    }
    path = "/api/provisioning/express"
    preview = client.post(path, json={**payload, "dry_run": True}, headers=observer)
    assert preview.status_code == 200, preview.text
    assert preview.json()["readyToProvision"] is True
    assert preview.json()["bootstrap"]["modifierGroupsCount"] == 1
    with SessionLocal() as db:
        assert not db.query(Restaurante.id).filter_by(slug=slug).first()

    assert client.post(path, json=payload, headers=observer).status_code == 403
    assert client.post(path, json=payload, headers=admin).status_code == 422
    headers = {**admin, "Idempotency-Key": slug}
    invalid = {**payload, "blueprint": {**payload["blueprint"], "categories": [{"id": "wrong", "nome": "Errada"}]}}
    assert client.post(path, json=invalid, headers=headers).status_code == 422

    from app.services import universal_provisioning as engine_module

    def fail_before_commit(*args, **kwargs):
        raise HTTPException(422, "Falha simulada na montagem do catálogo.")

    with monkeypatch.context() as rollback:
        rollback.setattr(engine_module, "stage_blueprint_groups", fail_before_commit)
        assert client.post(path, json=payload, headers=headers).status_code == 422
    with SessionLocal() as db:
        assert not db.query(Restaurante.id).filter_by(slug=slug).first()

    created = client.post(path, json=payload, headers=headers)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["preparationMode"] and "qa" not in body
    from app.services.restaurant_provisioning import get_active_operational_qa_record
    with SessionLocal() as db, tenant_session_scope(db, int(body["id"])):
        assert get_active_operational_qa_record(db, int(body["id"])) is not None
        assert db.query(Restaurante).filter_by(id=int(body["id"])).one().account_type == "real"
    assert body["bootstrap"]["modifierGroupsCreated"] == 1
    assert body["activation"]["inviteQueued"] and body["activation"]["token"] is None
    replay = client.post(path, json=payload, headers=headers)
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == body["id"]
    assert replay.json()["idempotentReplay"] is True
    assert replay.json()["bootstrap"]["modifierGroupsCreated"] == 1
    assert replay.json()["activation"]["inviteQueued"] is True
    with SessionLocal() as db:
        prefix = f"provision-{body['id']}-{body['admin']['id']}:"
        notices = db.query(SignupNotification).filter(SignupNotification.id.startswith(prefix)).all()
        assert len(notices) == 1 and notices[0].status == "pending"
    with monkeypatch.context() as rotated:
        rotated.setenv("KOMA_PROVISIONING_API_TOKEN", "other-briefing-token")
        other = {**headers, "Authorization": "Bearer other-briefing-token"}
        assert client.post(path, json=payload, headers=other).status_code == 409
    assert client.post(path, json={**payload, "plan": "pro"}, headers=headers).status_code == 409

    menu = client.get(f"/api/cardapio-digital/public?slug={slug}").json()
    product = next(item for item in menu["produtos"] if item["id"] == "grande")
    assert product["grupos_modificadores"][0]["modo_selecao"] == "tipos"
    readiness = client.get(f"/api/provisioning/tenants/{body['id']}/readiness", headers=observer)
    assert readiness.status_code == 200, readiness.text
    assert readiness.json()["operations"]["deliveryFixedFee"] == 5
    assert body["trial"]["startedAt"] is None


def test_temporary_qa_access_expires_and_owner_handoff_keeps_the_store(monkeypatch):
    import datetime
    from app.services.restaurant_provisioning import validate_operational_qa_token

    monkeypatch.setenv("KOMA_PROVISIONING_API_TOKEN", "temporary-qa-agent")
    monkeypatch.setenv("KOMA_AGENT_READ_TOKEN", "temporary-read-agent")
    provision_headers = {"Authorization": "Bearer temporary-qa-agent", "Idempotency-Key": str(uuid.uuid4())}
    reader = {"Authorization": "Bearer temporary-read-agent"}
    suffix = uuid.uuid4().hex[:8]
    password = uuid.uuid4().hex
    payload = {
        "name": "Forno QA", "subdomain": f"temporary-{suffix}", "operation_profile": "pizzaria",
        "qa_lab": True, "temporary_access": True,
        "blueprint": {
            "categories": [{"id": "pizzas", "nome": "Pizzas"}],
            "products": [{"id": "grande", "nome": "Pizza Grande", "categoria_id": "pizzas", "preco": 45}],
        },
    }
    url = "/api/provisioning/express"
    preview = client.post(url, headers=reader, json={**payload, "dry_run": True})
    assert preview.status_code == 200, preview.text
    assert preview.json()["readyToProvision"] and preview.json()["missingFields"] == []
    assert preview.json()["blueprintVersion"] == 1
    assert preview.json()["bootstrap"]["menuItems"][0]["id"] == "grande"
    assert client.post(url, headers=provision_headers,
                       json={**payload, "qa_lab": False, "admin_password": password}).status_code == 422

    applied = {**payload, "admin_password": password}
    created = client.post(url, headers=provision_headers, json=applied)
    assert created.status_code == 201, created.text
    assert password not in created.text
    data = created.json()
    assert data["admin"]["email"].endswith("@koma.invalid")
    assert data["activation"]["temporaryAccessExpiresAt"]
    assert data["trial"]["startedAt"] is None
    replay = client.post(url, headers=provision_headers, json=applied)
    assert replay.json()["id"] == data["id"] and password not in replay.text
    changed_password = {**applied, "admin_password": uuid.uuid4().hex}
    assert client.post(url, headers=provision_headers, json=changed_password).status_code == 409

    tid = int(data["id"])
    uid = data["admin"]["id"]
    qa_menu_token = data["qa"]["qaMenuPath"].split("qa_token=", 1)[1]
    assert replay.json()["qa"] == {"active": True, "expiresAt": data["qa"]["expiresAt"]}
    recovered = client.post(url, headers=provision_headers, json={**applied, "recover_qa_link": True})
    assert recovered.status_code == 201, recovered.text
    assert recovered.json()["id"] == data["id"]
    assert recovered.json()["qa"]["expiresAt"] == data["qa"]["expiresAt"]
    new_qa_menu_token = recovered.json()["qa"]["qaMenuPath"].split("qa_token=", 1)[1]
    assert new_qa_menu_token != qa_menu_token
    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert not validate_operational_qa_token(db, tid, qa_menu_token)
    qa_menu_token = new_qa_menu_token
    login_payload = {"username": data["admin"]["email"], "password": password}
    logged = client.post("/auth/login", json=login_payload)
    assert logged.status_code == 200, logged.text
    staff = {"Authorization": f"Bearer {logged.json()['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=staff).status_code == 200
    assert client.get("/auth/usuarios", headers=staff).status_code == 403

    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert validate_operational_qa_token(db, tid, qa_menu_token)
        db.query(Usuario).filter_by(id=uid).one().qa_access_expires_at = (
            datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=1)
        )
        db.commit()
    expired_replay = client.post(url, headers=provision_headers, json={**applied, "recover_qa_link": True})
    assert expired_replay.status_code == 201
    assert "qa" not in expired_replay.json()
    assert client.post("/auth/login", json=login_payload).status_code == 401
    assert client.get("/caixa/configuracoes", headers=staff).status_code == 401

    with SessionLocal() as db, tenant_session_scope(db, tid):
        db.query(Usuario).filter_by(id=uid).one().qa_access_expires_at = (
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=1)
        )
        db.commit()
    assert client.get("/caixa/configuracoes", headers=staff).status_code == 200

    handoff_url = f"/api/provisioning/tenants/{tid}/owner-handoff"
    handoff = {"owner_name": "Dono QA", "owner_email": f"{suffix}@forno-qa.example.com"}
    assert client.post(handoff_url, headers=reader, json=handoff).status_code == 403
    with monkeypatch.context() as other:
        other.setenv("KOMA_PROVISIONING_API_TOKEN", "unrelated-agent")
        assert client.post(handoff_url, headers={"Authorization": "Bearer unrelated-agent"}, json=handoff).status_code == 404
    r = client.post(handoff_url, headers=provision_headers, json=handoff)
    assert r.status_code == 200, r.text
    assert r.json()["inviteQueued"]
    r = client.post(handoff_url, headers=provision_headers, json=handoff)
    assert r.json()["idempotentReplay"]
    handed_off_replay = client.post(url, headers=provision_headers, json={**applied, "recover_qa_link": True})
    assert handed_off_replay.status_code == 201
    assert "qa" not in handed_off_replay.json()
    assert "temporaryAccessExpiresAt" not in handed_off_replay.json()["activation"]


    with SessionLocal() as db, tenant_session_scope(db, tid):
        owner = db.query(Usuario).filter_by(id=uid).one()
        assert owner.email == handoff["owner_email"] and owner.senha_hash is None
        assert not validate_operational_qa_token(db, tid, qa_menu_token)
        assert db.query(Produto).filter_by(restaurante_id=tid, id="grande").count() == 1
        queue = db.query(SignupNotification).filter(SignupNotification.id.startswith(f"qa-owner-{tid}-{uid}:"))
        assert queue.count() == 1 and queue.one().status == "pending"
        invite = owner.token_convite

    activate = client.post("/auth/ativar", json={
        "token_convite": invite, "email": handoff["owner_email"], "senha": uuid.uuid4().hex,
    })
    assert activate.status_code == 200, activate.text
    assert activate.json()["usuario"]["id"] == uid
    owner_headers = {"Authorization": f"Bearer {activate.json()['access_token']}"}
    assert client.get("/caixa/configuracoes", headers=owner_headers).status_code == 200
    assert client.get("/caixa/configuracoes", headers=staff).status_code == 401
    assert client.post("/auth/login", json=login_payload).status_code == 401
    assert client.post("/api/onboarding/qa-menu", headers=staff).status_code == 401
    owner_link = client.post("/api/onboarding/qa-menu", headers=owner_headers)
    assert owner_link.status_code == 200
    owner_token = owner_link.json()["path"].split("#qa_token=", 1)[1]
    with SessionLocal() as db, tenant_session_scope(db, tid):
        assert validate_operational_qa_token(db, tid, owner_token)
        assert not validate_operational_qa_token(db, tid, qa_menu_token)
