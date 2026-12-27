"""Onboarding iFood em dois caminhos: pré-cadastro e restaurante existente."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.database import SessionLocal
from app.main import app
from app.models import (
    IfoodOnboardingRequest,
    MarketplaceMerchantBinding,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.routes import ifood_onboarding as onboarding_routes
from app.routes.super_admin import get_current_admin
from app.security import create_access_token, verify_password
from app.services import ifood_onboarding as service

VALID_CNPJ = "11222333000181"
OTHER_VALID_CNPJ = "04252011000110"


@pytest.fixture()
def client():
    onboarding_routes._public_create_rate_limiter.history.clear()
    onboarding_routes._public_resume_rate_limiter.history.clear()
    app.dependency_overrides[get_current_admin] = lambda: {
        "user": "operador@koma.test",
        "role": "superadmin",
    }
    yield TestClient(app)
    app.dependency_overrides.pop(get_current_admin, None)


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


def _public_payload(suffix: str, **overrides):
    payload = {
        "contact_name": f"Dona Loja {suffix}",
        "contact_email": f"dona-{suffix}@loja.test",
        "contact_phone": "85999990000",
        "restaurant_name": f"Restaurante Onboarding {suffix}",
        "cnpj": VALID_CNPJ,
        "password": uuid.uuid4().hex,
    }
    payload.update(overrides)
    return payload


def _create_public(client, suffix: str, **overrides):
    response = client.post(
        "/api/ifood-onboarding/requests", json=_public_payload(suffix, **overrides)
    )
    assert response.status_code == 201, response.text
    return response.json()


def _transition(client, request_id: str, **payload):
    if payload.get("action") == "verify":
        payload.setdefault("modules", {"events": True, "order": True})
    payload.setdefault("evidence", "Conferido no Portal do Parceiro em 22/12/2026.")
    return client.post(
        f"/api/super-admin/ifood-onboarding/{request_id}/transitions", json=payload
    )


def _approve(client, request_id, merchant):
    marked = _transition(client, request_id, action="mark_requested", merchant_id=merchant)
    assert marked.status_code == 200, marked.text
    assert marked.json()["status"] == "awaiting_store_approval"
    approval = _transition(client, request_id, action="record_approval", merchant_id=merchant)
    assert approval.status_code == 200, approval.text
    assert approval.json()["status"] == "verifying"


def _make_tenant(suffix: str, label: str = "A"):
    rid = 70_000 + 2 * int(uuid.uuid4().hex[:6], 16)
    with SessionLocal() as db:
        db.add(
            Restaurante(
                id=rid, nome=f"Existente {label} {suffix}", plano="premium"
            )
        )
        db.flush()
        user = Usuario(
            restaurante_id=rid,
            nome=f"Admin {label} {suffix}",
            email=f"admin-{label.lower()}-{suffix}@koma.test",
            telefone="85988880000",
            senha_hash="x",
            cargo="admin",
            status="ativo",
        )
        db.add(user)
        db.commit()
        user_id = user.id
    headers = {
        "Authorization": f"Bearer {create_access_token(str(user_id), rid, role='admin')}"
    }
    return rid, headers


def _bindings_for_merchant(merchant_id: str):
    with SessionLocal() as db:
        return (
            db.query(MarketplaceMerchantBinding)
            .filter(MarketplaceMerchantBinding.merchant_id == merchant_id)
            .all()
        )


def test_cnpj_invalido_e_merchant_invalido(client):
    suffix = _suffix()
    bad_checksum = client.post(
        "/api/ifood-onboarding/requests",
        json=_public_payload(suffix, cnpj="11222333000182"),
    )
    assert bad_checksum.status_code == 422
    assert "CNPJ inválido" in bad_checksum.text

    bad_merchant = client.post(
        "/api/ifood-onboarding/requests",
        json=_public_payload(suffix, merchant_id="nao-e-uuid"),
    )
    assert bad_merchant.status_code == 422

    with pytest.raises(service.OnboardingError):
        service.validate_cnpj("11.222.333/0001-82")
    assert service.validate_cnpj("11.222.333/0001-81") == VALID_CNPJ


def test_pre_cadastro_nao_reserva_cnpj_nem_merchant(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    first = _create_public(client, suffix, merchant_id=merchant)
    second = _create_public(
        client,
        suffix + "b",
        merchant_id=merchant,
        restaurant_name=f"Outra Unidade {suffix}",
    )
    assert first["id"] != second["id"]
    assert first["status"] == second["status"] == "received"
    assert first["next_step"]


def test_resume_token_retoma_atualiza_e_nao_expoe_hash(client):
    suffix = _suffix()
    created = _create_public(client, suffix)
    token = created["resume_token"]
    assert token not in created["id"]

    current = client.get(
        "/api/ifood-onboarding/requests/current",
        headers={"X-Resume-Token": token},
    )
    assert current.status_code == 200, current.text
    body = current.json()
    assert body["id"] == created["id"]
    assert "resume_token_hash" not in body
    assert body["cnpj_masked"].endswith("-81")

    merchant = str(uuid.uuid4())
    updated = client.patch(
        "/api/ifood-onboarding/requests/current",
        json={"merchant_id": merchant, "merchant_name": "Loja Retomada"},
        headers={"X-Resume-Token": token},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["merchant_id"] == merchant

    wrong = client.get(
        "/api/ifood-onboarding/requests/current",
        headers={"X-Resume-Token": "token-errado-com-tamanho-suficiente-123"},
    )
    assert wrong.status_code == 404

    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        assert row.resume_token_hash != token
        assert row.resume_token_hash == service.hash_resume_token(token)


def test_expiracao_preguicosa(client):
    suffix = _suffix()
    created = _create_public(client, suffix)
    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        row.expires_at = datetime.now(timezone.utc) - timedelta(days=1)
        db.commit()

    current = client.get(
        "/api/ifood-onboarding/requests/current",
        headers={"X-Resume-Token": created["resume_token"]},
    )
    assert current.status_code == 404
    assert suffix not in current.text
    with SessionLocal() as db:
        assert db.get(IfoodOnboardingRequest, created["id"]).status == "expired"

    patch = client.patch(
        "/api/ifood-onboarding/requests/current",
        json={"merchant_id": str(uuid.uuid4())},
        headers={"X-Resume-Token": created["resume_token"]},
    )
    assert patch.status_code == 404


def test_existente_nao_duplica_restaurante_e_reusa_solicitacao(client):
    suffix = _suffix()
    rid, headers = _make_tenant(suffix)
    merchant = str(uuid.uuid4())

    before = client.get("/api/integracoes/canais/ifood/onboarding", headers=headers)
    assert before.status_code == 200, before.text
    assert before.json()["status"] == "not_started"
    assert before.headers["cache-control"] == "no-store"

    with SessionLocal() as db:
        count_before = db.query(Restaurante).count()

    created = client.post(
        "/api/integracoes/canais/ifood/onboarding",
        json={"cnpj": VALID_CNPJ, "merchant_id": merchant, "merchant_name": "Loja Existente"},
        headers=headers,
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["status"] == "received"
    assert body["restaurante_id"] == rid
    assert body["binding"] is None

    again = client.post(
        "/api/integracoes/canais/ifood/onboarding",
        json={"cnpj": VALID_CNPJ, "merchant_id": merchant},
        headers=headers,
    )
    assert again.status_code == 201, again.text
    assert again.json()["id"] == body["id"]

    with SessionLocal() as db:
        assert db.query(Restaurante).count() == count_before
        bindings = _bindings_for_merchant(merchant)
        assert not bindings

    unauthenticated = client.get("/api/integracoes/canais/ifood/onboarding")
    assert unauthenticated.status_code == 401


def test_verify_provisiona_uma_vez_binding_inativo_autorizado(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)
    request_id = created["id"]

    marked = _transition(client, request_id, action="mark_requested")
    assert marked.status_code == 200, marked.text
    assert marked.json()["status"] == "awaiting_store_approval"

    _approve(client, request_id, merchant)
    verified = _transition(
        client, request_id, action="verify", merchant_id=merchant,
        merchant_name="Loja Verificada",
    )
    assert verified.status_code == 200, verified.text
    body = verified.json()
    assert body["status"] == "verified_ready_for_test"
    assert body["provisioned_restaurante_id"] is not None
    assert body["restaurante_id"] == body["provisioned_restaurante_id"]
    assert body["binding_id"]
    assert "resume_token_hash" not in body

    bindings = _bindings_for_merchant(merchant)
    assert len(bindings) == 1
    binding = bindings[0]
    assert binding.active is False  # pronto para teste, NÃO recebendo
    assert binding.auto_accept is False
    assert binding.authorization_status == "authorized"
    assert binding.authorized_modules["events"] is True
    assert binding.authorized_modules["order"] is True
    assert binding.authorized_modules["catalog"] is False

    with SessionLocal() as db:
        restaurants = (
            db.query(Restaurante)
            .filter(Restaurante.nome == f"Restaurante Onboarding {suffix}")
            .all()
        )
        assert len(restaurants) == 1
        audit = (
            db.query(SuperAdminAuditLog)
            .filter(
                SuperAdminAuditLog.restaurante_id == body["provisioned_restaurante_id"],
                SuperAdminAuditLog.action == "UNIVERSAL_TENANT_PROVISION",
            )
            .one()
        )
        # Preparação: trial não iniciado, sem contrato/cobrança nova.
        assert audit.after_data["trial_status"] == "pending_setup"
        assert audit.after_data["commercial_terms_status"] == "not_contracted"

    # Replay idempotente: não provisiona de novo nem duplica binding.
    replay = _transition(client, request_id, action="verify", merchant_id=merchant)
    assert replay.status_code == 200, replay.text
    assert replay.json()["provisioned_restaurante_id"] == body["provisioned_restaurante_id"]
    assert replay.json()["binding_id"] == body["binding_id"]
    with SessionLocal() as db:
        assert (
            db.query(Restaurante)
            .filter(Restaurante.nome == f"Restaurante Onboarding {suffix}")
            .count()
            == 1
        )
    assert len(_bindings_for_merchant(merchant)) == 1


def test_sem_evidencia_ou_merchant_divergente_nao_verifica(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)

    no_evidence = client.post(
        f"/api/super-admin/ifood-onboarding/{created['id']}/transitions",
        json={"action": "verify", "merchant_id": merchant, "evidence": ""},
    )
    assert no_evidence.status_code == 422

    mismatch = _transition(
        client, created["id"], action="verify", merchant_id=str(uuid.uuid4())
    )
    assert mismatch.status_code == 409
    assert "não confere" in mismatch.text

    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        assert row.status == "received"
        assert row.provisioned_restaurante_id is None


def test_conflito_merchant_ativo_em_outro_tenant(client):
    suffix = _suffix()
    rid_other, _ = _make_tenant(suffix, label="X")
    merchant = str(uuid.uuid4())
    with SessionLocal(restaurante_id=rid_other) as db:
        db.add(
            MarketplaceMerchantBinding(
                restaurante_id=rid_other,
                provider="ifood",
                merchant_id=merchant,
                active=True,
                auto_accept=False,
                environment="production",
                authorization_status="authorized",
                authorized_modules={"events": True, "order": True},
            )
        )
        db.commit()

    created = _create_public(client, suffix + "c", merchant_id=merchant)
    _approve(client, created["id"], merchant)
    conflict = _transition(
        client, created["id"], action="verify", merchant_id=merchant
    )
    assert conflict.status_code == 409, conflict.text
    # Erro claro sem expor a outra loja.
    assert str(rid_other) not in conflict.text
    assert f"Existente X {suffix}" not in conflict.text

    queue = client.get("/api/super-admin/ifood-onboarding")
    assert queue.status_code == 200, queue.text
    item = next(i for i in queue.json()["items"] if i["id"] == created["id"])
    assert item["status"] == "conflict"
    assert "resume_token_hash" not in item


def test_email_existente_vira_conflito_sem_adotar_tenant(client):
    suffix = _suffix()
    rid, _ = _make_tenant(suffix, label="E")
    merchant = str(uuid.uuid4())
    created = _create_public(
        client,
        suffix + "e",
        contact_email=f"admin-e-{suffix}@koma.test",
        merchant_id=merchant,
    )
    _approve(client, created["id"], merchant)
    conflict = _transition(client, created["id"], action="verify", merchant_id=merchant)
    assert conflict.status_code == 409, conflict.text
    assert "já existe uma conta" in conflict.text.lower()

    with SessionLocal() as db:
        count_before = db.query(Restaurante).count()

    verified = _transition(
        client, created["id"], action="verify", merchant_id=merchant,
        target_restaurante_id=rid,
    )
    assert verified.status_code == 422
    assert not _bindings_for_merchant(merchant)
    resume = client.get("/api/ifood-onboarding/requests/current", headers={"X-Resume-Token": created["resume_token"]})
    assert resume.json()["restaurante_id"] is None
    assert resume.json()["status"] == "conflict"
    with SessionLocal() as db:
        assert db.query(Restaurante).count() == count_before


def test_unidades_mesmo_cnpj_nao_cruzam(client):
    suffix = _suffix()
    rid_a, headers_a = _make_tenant(suffix, label="A")
    rid_b, headers_b = _make_tenant(suffix, label="B")
    merchant_a, merchant_b = str(uuid.uuid4()), str(uuid.uuid4())

    created_a = client.post(
        "/api/integracoes/canais/ifood/onboarding",
        json={"cnpj": VALID_CNPJ, "merchant_id": merchant_a},
        headers=headers_a,
    )
    created_b = client.post(
        "/api/integracoes/canais/ifood/onboarding",
        json={"cnpj": VALID_CNPJ, "merchant_id": merchant_b},
        headers=headers_b,
    )
    assert created_a.status_code == created_b.status_code == 201
    assert created_a.json()["id"] != created_b.json()["id"]

    view_a = client.get(
        "/api/integracoes/canais/ifood/onboarding", headers=headers_a
    ).json()
    view_b = client.get(
        "/api/integracoes/canais/ifood/onboarding", headers=headers_b
    ).json()
    assert view_a["merchant_id"] == merchant_a
    assert view_b["merchant_id"] == merchant_b

    _approve(client, created_a.json()["id"], merchant_a)
    verified_a = _transition(
        client, created_a.json()["id"], action="verify", merchant_id=merchant_a
    )
    assert verified_a.status_code == 200, verified_a.text
    assert verified_a.json()["restaurante_id"] == rid_a

    view_b_after = client.get(
        "/api/integracoes/canais/ifood/onboarding", headers=headers_b
    ).json()
    assert view_b_after["status"] == "received"
    assert view_b_after["binding"] is None
    assert not _bindings_for_merchant(merchant_b)


def test_rejeitada_nao_verifica_depois(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)
    rejected = _transition(client, created["id"], action="reject")
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "rejected"

    verify_after = _transition(
        client, created["id"], action="verify", merchant_id=merchant
    )
    assert verify_after.status_code == 409


def test_release_bloqueado_antes_e_depois_de_verify_e_revoke_inativa(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)

    early_release = _transition(client, created["id"], action="release_operational")
    assert early_release.status_code == 409

    _approve(client, created["id"], merchant)
    verified = _transition(client, created["id"], action="verify", merchant_id=merchant)
    assert verified.status_code == 200, verified.text
    assert _bindings_for_merchant(merchant)[0].active is False

    released = _transition(client, created["id"], action="release_operational")
    assert released.status_code == 409, released.text
    binding = _bindings_for_merchant(merchant)[0]
    assert binding.active is False
    assert binding.auto_accept is False

    revoked = _transition(client, created["id"], action="revoke")
    assert revoked.status_code == 200, revoked.text
    assert revoked.json()["status"] == "cancelled"
    binding = _bindings_for_merchant(merchant)[0]
    assert binding.active is False
    assert binding.authorization_status == "not_connected"


def test_senha_fraca_recusada_sem_ecoar(client):
    suffix = _suffix()
    for weak in ("curta1", "x" * 73, "é" * 40):  # <8, >72 chars, >72 bytes
        response = client.post(
            "/api/ifood-onboarding/requests",
            json=_public_payload(suffix, password=weak),
        )
        assert response.status_code == 422, response.text
        assert weak not in response.text
    with SessionLocal() as db:
        assert (
            db.query(IfoodOnboardingRequest)
            .filter(IfoodOnboardingRequest.contact_email == f"dona-{suffix}@loja.test")
            .count()
            == 0
        )


def test_com_senha_admin_nasce_ativo_hash_limpo_e_nao_exposto(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    password = f" {uuid.uuid4().hex} "
    created = _create_public(
        client, suffix, merchant_id=merchant, password=password
    )
    assert password not in str(created)
    assert "password" not in created
    assert "admin_password_hash" not in created

    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        stored_hash = row.admin_password_hash
        assert stored_hash
        assert stored_hash != password
        assert verify_password(password, stored_hash)

    resumed = client.get(
        "/api/ifood-onboarding/requests/current",
        headers={"X-Resume-Token": created["resume_token"]},
    )
    assert resumed.status_code == 200, resumed.text
    assert password not in resumed.text
    assert stored_hash not in resumed.text
    assert "admin_password_hash" not in resumed.text

    queue = client.get("/api/super-admin/ifood-onboarding")
    assert queue.status_code == 200, queue.text
    assert password not in queue.text
    assert stored_hash not in queue.text
    assert "admin_password_hash" not in queue.text

    _approve(client, created["id"], merchant)
    verified = _transition(client, created["id"], action="verify", merchant_id=merchant)
    assert verified.status_code == 200, verified.text
    assert password not in verified.text
    assert stored_hash not in verified.text
    restaurante_id = verified.json()["provisioned_restaurante_id"]
    assert restaurante_id

    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        assert row.admin_password_hash is None  # limpo após provisionar
        admin = (
            db.query(Usuario)
            .filter(
                Usuario.restaurante_id == restaurante_id,
                Usuario.email == f"dona-{suffix}@loja.test",
            )
            .one()
        )
        assert admin.cargo == "admin"
        assert admin.status == "ativo"
        assert admin.token_convite is None
        assert verify_password(password, admin.senha_hash)
    login = client.post("/auth/login", json={"username": admin.email, "password": password})
    assert login.status_code == 200, login.status_code
    access = login.json()["access_token"]
    status = client.get(
        "/api/integracoes/canais/ifood/onboarding",
        headers={"Authorization": f"Bearer {access}"},
    )
    assert status.status_code == 200, status.text
    assert status.json()["status"] == "verified_ready_for_test"
    assert not status.json()["binding"]["active"]


def test_sem_senha_nao_cria_solicitacao_sem_acesso(client):
    payload = _public_payload(_suffix())
    payload.pop("password")
    response = client.post("/api/ifood-onboarding/requests", json=payload)
    assert response.status_code == 422
    with SessionLocal() as db:
        assert db.query(IfoodOnboardingRequest).filter_by(contact_email=payload["contact_email"]).count() == 0


def test_aprovacao_sem_vinculo_e_sem_atalho_para_verificar(client):
    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)
    request_id = created["id"]
    for action in ("verify", "record_approval"):
        early = _transition(client, request_id, action=action, merchant_id=merchant)
        assert early.status_code == 409
    marked = _transition(client, request_id, action="mark_requested")
    assert marked.status_code == 200
    assert _transition(client, request_id, action="verify", merchant_id=merchant).status_code == 409
    wrong = _transition(client, request_id, action="record_approval", merchant_id=str(uuid.uuid4()))
    assert wrong.status_code == 409
    _approve(client, request_id, merchant)
    _approve_again = _transition(client, request_id, action="record_approval", merchant_id=merchant)
    assert [item["action"] for item in _approve_again.json()["evidence"]] == [
        "mark_requested", "record_approval",
    ]
    assert _approve_again.json()["binding_id"] is None
    assert _approve_again.json()["restaurante_id"] is None
    changed = client.patch(
        "/api/ifood-onboarding/requests/current",
        headers={"X-Resume-Token": created["resume_token"]},
        json={"merchant_id": str(uuid.uuid4())},
    )
    assert changed.status_code == 409
    for modules in (None, {"events": True}, {"events": True, "order": "false"}):
        response = _transition(client, request_id, action="verify", merchant_id=merchant, modules=modules)
        assert response.status_code == 422
    assert not _bindings_for_merchant(merchant)
    with SessionLocal() as db:
        assert db.query(Restaurante).filter_by(nome=f"Restaurante Onboarding {suffix}").count() == 0


def test_ativo_legado_do_mesmo_par_permanece_intacto(client):
    rid, headers = _make_tenant(_suffix())
    merchant = str(uuid.uuid4())
    payload = {"merchant_id": merchant, "cnpj": VALID_CNPJ}
    path = "/api/integracoes/canais/ifood/onboarding"
    created = client.post(path, headers=headers, json=payload).json()
    _approve(client, created["id"], merchant)
    # Estado legado pré-existente quando o operador confirma a unidade.
    with SessionLocal(restaurante_id=rid) as db:
        binding = MarketplaceMerchantBinding(
            restaurante_id=rid, provider="ifood", merchant_id=merchant,
            merchant_name="Legado QA", active=True, auto_accept=False,
            environment="test", authorization_status="authorized",
            authorized_modules={"events": True, "order": True, "catalog": False},
            last_sync_error="Estado de teste preexistente",
        )
        db.add(binding)
        db.commit()
        binding_id = binding.id
    verify = _transition(client, created["id"], action="verify", merchant_id=merchant)
    assert verify.status_code == 409
    assert _transition(client, created["id"], action="revoke").status_code == 200
    assert client.post(path, headers=headers, json=payload).status_code == 409
    [saved] = _bindings_for_merchant(merchant)
    assert saved.id == binding_id and saved.active and not saved.auto_accept
    assert saved.environment == "test"
    assert saved.merchant_name == "Legado QA"
    assert saved.last_sync_error == "Estado de teste preexistente"
    assert saved.authorization_status == "authorized"


def test_cnpj_do_perfil_fiscal_e_merchant_sao_revalidados(client):
    from app.fiscal_models import RestaurantFiscalProfile

    rid, headers = _make_tenant(_suffix())
    with SessionLocal(restaurante_id=rid) as db:
        db.add(RestaurantFiscalProfile(restaurante_id=rid, cnpj=VALID_CNPJ))
        db.commit()
    merchant = str(uuid.uuid4())
    path = "/api/integracoes/canais/ifood/onboarding"
    assert client.get(path, headers=headers).json()["cnpj"] == VALID_CNPJ
    assert client.post(path, json={"cnpj": OTHER_VALID_CNPJ}, headers=headers).status_code == 409
    created = client.post(path, json={"merchant_id": merchant}, headers=headers)
    assert created.status_code == 201, created.text
    request_id = created.json()["id"]
    _approve(client, request_id, merchant)
    attempted = client.post(path, json={"merchant_id": str(uuid.uuid4())}, headers=headers)
    assert attempted.status_code == 409
    with SessionLocal(restaurante_id=rid) as db:
        db.query(RestaurantFiscalProfile).filter_by(restaurante_id=rid).one().cnpj = OTHER_VALID_CNPJ
        db.commit()
    verify = _transition(client, request_id, action="verify", merchant_id=merchant)
    assert verify.status_code == 409
    assert not _bindings_for_merchant(merchant)


@pytest.mark.parametrize("changed_email", [False, True])
def test_falha_apos_commit_do_motor_usa_recibo_exato(client, monkeypatch, changed_email):
    from app.contract_models import RestaurantContractAcceptance
    from app.saas_billing_models import SaaSSubscription
    from app.services.restaurant_provisioning import is_provisional_preparation
    from app.services.universal_provisioning import restaurant_trials

    suffix = _suffix()
    merchant = str(uuid.uuid4())
    created = _create_public(client, suffix, merchant_id=merchant)
    request_id = created["id"]
    _approve(client, request_id, merchant)
    provision = service._provision_new_restaurant
    receipts = []

    def fail_after_commit(*args, **kwargs):
        receipts.append(provision(*args, **kwargs))
        raise RuntimeError("Detalhe interno do motor")

    monkeypatch.setattr(service, "_provision_new_restaurant", fail_after_commit)
    failed = _transition(client, request_id, action="verify", merchant_id=merchant)
    assert failed.status_code == 409
    assert "Detalhe interno" not in failed.text
    assert len(receipts) == 1
    assert not _bindings_for_merchant(merchant)
    rid = receipts[0]
    with SessionLocal(restaurante_id=rid) as db:
        assert is_provisional_preparation(db, rid)
        assert db.query(SaaSSubscription).filter_by(restaurante_id=rid).count() == 0
        assert db.query(RestaurantContractAcceptance).filter_by(restaurante_id=rid).count() == 0
        assert db.query(restaurant_trials).filter_by(restaurante_id=rid).count() == 0
        db.get(Restaurante, rid).slug = f"outro-{suffix}"
        if changed_email:
            db.query(Usuario).filter_by(restaurante_id=rid).one().email = f"outra-{suffix}@example.test"
        db.commit()
    retry = _transition(client, request_id, action="verify", merchant_id=merchant)
    assert receipts == [rid]
    if changed_email:
        assert retry.status_code == 409 and str(rid) not in retry.text
        assert not _bindings_for_merchant(merchant)
    else:
        assert retry.status_code == 200, retry.text
        assert retry.json()["provisioned_restaurante_id"] == rid
        [binding] = _bindings_for_merchant(merchant)
        assert binding.restaurante_id == rid and not binding.active


def test_falha_apos_flush_do_vinculo_nao_deixa_orfao(client, monkeypatch):
    merchant = str(uuid.uuid4())
    created = _create_public(client, _suffix(), merchant_id=merchant)
    request_id = created["id"]
    _approve(client, request_id, merchant)
    create_binding = service._upsert_authorized_binding

    def fail_after_flush(*args, **kwargs):
        create_binding(*args, **kwargs)
        raise service.OnboardingError("Falha de teste", status_code=409)

    with monkeypatch.context() as patch:
        patch.setattr(service, "_upsert_authorized_binding", fail_after_flush)
        failure = _transition(client, request_id, action="verify", merchant_id=merchant)
        assert failure.status_code == 409
    assert not _bindings_for_merchant(merchant)
    with SessionLocal() as db:
        pending = db.get(IfoodOnboardingRequest, request_id)
        assert pending.status == "verifying" and not pending.binding_id
        assert not pending.admin_password_hash
        original_tenant = pending.provisioned_restaurante_id
    replay = _transition(client, request_id, action="verify", merchant_id=merchant)
    assert replay.status_code == 200, replay.text
    assert replay.json()["restaurante_id"] == original_tenant
    assert len(_bindings_for_merchant(merchant)) == 1


def test_token_expirado_apos_verificacao_nao_expoe_dados(client):
    merchant = str(uuid.uuid4())
    created = _create_public(client, _suffix(), merchant_id=merchant)
    _approve(client, created["id"], merchant)
    assert _transition(client, created["id"], action="verify", merchant_id=merchant).status_code == 200
    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, created["id"])
        row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=2)
        db.commit()
    current = "/api/ifood-onboarding/requests/current"
    headers = {"X-Resume-Token": created["resume_token"]}
    assert client.get(current, headers=headers).status_code == 404
    assert client.patch(current, headers=headers, json={"merchant_id": merchant}).status_code == 404
    with SessionLocal() as db:
        assert db.get(IfoodOnboardingRequest, created["id"]).status == "verified_ready_for_test"


def test_publico_nao_herda_tenant_e_nao_ecoa_credencial_em_validacao(client):
    _, headers = _make_tenant(_suffix())
    payload = _public_payload(_suffix())
    path = "/api/ifood-onboarding/requests"
    refused = client.post(path, headers=headers, json=payload)
    assert refused.status_code == 409
    payload.pop("cnpj")
    invalid = client.post(path, json=payload)
    assert invalid.status_code == 422
    assert payload["password"] not in invalid.text
    assert payload["contact_email"] not in invalid.text
    assert invalid.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("scenario", ["exata", "outra", "ambigua"])
def test_pendencia_legada_so_e_reutilizada_quando_unica_e_exata(client, scenario):
    rid, headers = _make_tenant(_suffix())
    merchant, other_merchant = str(uuid.uuid4()), str(uuid.uuid4())
    units = {
        "exata": [merchant],
        "outra": [other_merchant],
        "ambigua": [merchant, other_merchant],
    }[scenario]
    with SessionLocal(restaurante_id=rid) as db:
        for unit in units:
            db.add(MarketplaceMerchantBinding(
                restaurante_id=rid, provider="ifood", merchant_id=unit,
                active=False, authorization_status="pending", merchant_name="Unidade legada QA",
            ))
        db.commit()
        ids = {row.id for row in db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid)}
    submitted = client.post(
        "/api/integracoes/canais/ifood/onboarding",
        json={"merchant_id": merchant, "cnpj": VALID_CNPJ}, headers=headers,
    )
    if scenario == "exata":
        assert submitted.status_code == 201
        request_id = submitted.json()["id"]
        _approve(client, request_id, merchant)
        verify = _transition(client, request_id, action="verify", merchant_id=merchant)
        assert verify.status_code == 200, verify.text
        assert verify.json()["binding_id"] in ids
    else:
        assert submitted.status_code == 409
        assert other_merchant not in submitted.text
    with SessionLocal(restaurante_id=rid) as db:
        rows = db.query(MarketplaceMerchantBinding).filter_by(restaurante_id=rid).all()
        assert {row.id for row in rows} == ids
        assert all(not row.active and row.merchant_name == "Unidade legada QA" for row in rows)
        expected = "authorized" if scenario == "exata" else "pending"
        assert all(row.authorization_status == expected for row in rows)


def test_post_perdido_so_retoma_mesma_tentativa_e_nao_desfaz_patch(client):
    path = "/api/ifood-onboarding/requests"
    payload = _public_payload(_suffix())
    key = str(uuid.uuid4())
    headers = {"X-Idempotency-Key": key}
    first = client.post(path, json=payload, headers=headers)
    assert first.status_code == 201
    receipt = first.json()
    retry = client.post(path, json=payload, headers=headers)
    assert retry.status_code == 201 and retry.json() == receipt
    assert retry.headers["cache-control"] == "no-store"
    resume = {"X-Resume-Token": receipt["resume_token"]}
    merchant = str(uuid.uuid4())
    assert client.patch(path + "/current", headers=resume, json={"merchant_id": merchant}).status_code == 200
    assert client.post(path, json=payload, headers=headers).json() == receipt
    assert client.get(path + "/current", headers=resume).json()["merchant_id"] == merchant
    for changed in (
        {"password": uuid.uuid4().hex},
        {"merchant_id": merchant},
        {"contact_email": f"{_suffix()}@example.test"},
        {"cnpj": OTHER_VALID_CNPJ},
    ):
        conflict = client.post(path, json={**payload, **changed}, headers=headers)
        assert conflict.status_code == 409
        for secret in (key, receipt["id"], receipt["resume_token"], payload["contact_email"], payload["password"]):
            assert secret not in conflict.text
    with SessionLocal() as db:
        [row] = db.query(IfoodOnboardingRequest).filter_by(contact_email=payload["contact_email"]).all()
        assert row.id == receipt["id"] and row.restaurante_id is None
        assert row.resume_token_hash == service.hash_resume_token(receipt["resume_token"])
        assert key not in str(row.__dict__)
    fresh = client.post(path, json=payload, headers={"X-Idempotency-Key": str(uuid.uuid4())})
    assert fresh.status_code == 201 and fresh.json()["id"] != receipt["id"]


def test_idempotencia_publica_recusa_chave_invalida_ou_expirada(client):
    path = "/api/ifood-onboarding/requests"
    payload = _public_payload(_suffix())
    for invalid in ("", "invalida", str(uuid.uuid5(uuid.NAMESPACE_DNS, _suffix()))):
        assert client.post(path, json=payload, headers={"X-Idempotency-Key": invalid}).status_code == 422
    headers = {"X-Idempotency-Key": str(uuid.uuid4())}
    receipt = client.post(path, json=payload, headers=headers).json()
    with SessionLocal() as db:
        row = db.get(IfoodOnboardingRequest, receipt["id"])
        row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=2)
        db.commit()
    assert client.post(path, json=payload, headers=headers).status_code == 409
    with SessionLocal() as db:
        assert db.query(IfoodOnboardingRequest).filter_by(contact_email=payload["contact_email"]).count() == 1


def test_replay_publico_revalida_colisao_no_insert(client, monkeypatch):
    path = "/api/ifood-onboarding/requests"
    payload = _public_payload(_suffix())
    headers = {"X-Idempotency-Key": str(uuid.uuid4())}
    receipt = client.post(path, json=payload, headers=headers).json()
    replay = service._public_replay
    attempts = []

    def miss_first_lookup(*args, **kwargs):
        attempts.append(True)
        return replay(*args, **kwargs) if len(attempts) > 1 else None

    monkeypatch.setattr(service, "_public_replay", miss_first_lookup)
    assert client.post(path, json=payload, headers=headers).json() == receipt
    assert len(attempts) == 2


def test_operador_prepara_restaurante_existente_sem_ativar_ou_duplicar(client):
    rid, _ = _make_tenant(_suffix(), label="Assistido")
    merchant = str(uuid.uuid4())
    with SessionLocal() as db:
        db.query(Usuario).filter(Usuario.restaurante_id == rid).update({"status": "pendente_ativacao"})
        db.commit()
        restaurants_before = db.query(Restaurante).count()
    payload = {
        "restaurante_id": rid,
        "cnpj": VALID_CNPJ,
        "merchant_id": merchant,
        "merchant_name": "Unidade conferida",
        "owner_authorized": True,
        "evidence": "Responsável autorizou preparar a conexão, sem operar pedidos.",
    }
    path = "/api/super-admin/ifood-onboarding/existing"
    created = client.post(path, json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["restaurante_id"] == rid
    assert body["status"] == "received"
    assert body["binding_id"] is None
    assert body["source"] == "existing"
    assert body["evidence"][-1]["action"] == "prepare_existing"
    assert body["evidence"][-1]["actor"] == "operador@koma.test"
    repeated = client.post(path, json=payload)
    assert repeated.status_code == 201
    assert repeated.json()["id"] == body["id"]
    assert repeated.json()["evidence"] == body["evidence"]
    assert client.post(path, json={**payload, "merchant_id": str(uuid.uuid4())}).status_code == 409
    assert client.post(path, json={**payload, "owner_authorized": False}).status_code == 422
    assert client.post(path, json={**payload, "owner_authorized": 1}).status_code == 422
    assert client.post(path, json={**payload, "restaurante_id": True}).status_code == 422
    assert client.post(path, json={**payload, "restaurante_id": 6}).status_code == 409
    with SessionLocal() as db:
        assert db.query(Restaurante).count() == restaurants_before
        assert db.query(Usuario).filter(Usuario.restaurante_id == rid, Usuario.status == "ativo").count() == 0
    assert not _bindings_for_merchant(merchant)


def test_preparacao_assistida_exige_rbac_de_integracoes(client):
    rid, _ = _make_tenant(_suffix(), label="SemPermissao")
    app.dependency_overrides[get_current_admin] = lambda: {
        "user": "leitor@koma.test", "role": "superadmin", "permissions": ["audit:read"]
    }
    response = client.post("/api/super-admin/ifood-onboarding/existing", json={
        "restaurante_id": rid,
        "cnpj": VALID_CNPJ,
        "merchant_id": str(uuid.uuid4()),
        "owner_authorized": True,
        "evidence": "Responsável autorizou apenas preparação.",
    })
    assert response.status_code == 403, response.text
