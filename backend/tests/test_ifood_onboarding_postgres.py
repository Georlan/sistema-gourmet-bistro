"""Dois caminhos iFood em banco local migrado, como a role da aplicação."""

from concurrent.futures import ThreadPoolExecutor
from secrets import token_urlsafe
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.central_control_models import SuperAdminOperator
from app.database import SessionLocal, engine
from app.main import app
from app.models import MarketplaceMerchantBinding, Restaurante, Usuario
from app.security import create_access_token, get_password_hash
from app.services import ifood_onboarding as service
from app.services.marketplace_inbox_consumer import _resolve_active_binding

pytestmark = pytest.mark.skipif(
    engine.dialect.name != "postgresql" or engine.url.database != "koma_ifood_test",
    reason="Requer clone local migrado koma_ifood_test e role restrita",
)

PUBLIC = "/api/ifood-onboarding/requests"
QUEUE = "/api/super-admin/ifood-onboarding"
TENANT = "/api/integracoes/canais/ifood/onboarding"
CNPJ = "11222333000181"
MODULES = {"events": True, "order": True}


@pytest.fixture(scope="module")
def client():
    with engine.connect() as conn:
        assert conn.scalar(text("""
            SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user, 'koma_app', 'member')
            FROM pg_roles WHERE rolname = current_user
        """))
        assert conn.scalar(text("""
            SELECT relrowsecurity AND relforcerowsecurity
            FROM pg_class WHERE oid = 'public.ifood_onboarding_requests'::regclass
        """))
        assert not conn.scalar(text("""
            SELECT EXISTS (
                SELECT 1 FROM pg_roles
                WHERE rolname IN ('anon', 'authenticated', 'service_role')
                  AND (has_table_privilege(rolname, 'ifood_onboarding_requests', 'SELECT,INSERT,UPDATE,DELETE')
                       OR has_function_privilege(rolname, 'koma_internal.ifood_active_binding_owner(text)', 'EXECUTE')
                       OR has_function_privilege(rolname, 'koma_internal.ifood_provision_receipt(text)', 'EXECUTE'))
            )
        """))
    return TestClient(app)


def _login(client, role):
    username = f"qa-{role}-{uuid4().hex[:10]}"
    password = token_urlsafe(22)
    with SessionLocal() as db:
        db.add(SuperAdminOperator(
            username=username, display_name=username, role=role, active=True,
            password_hash=get_password_hash(password), created_by="qa",
            session_generation=uuid4().hex,
        ))
        db.commit()
    response = client.post("/api/super-admin/token", json={"username": username, "password": password})
    assert response.status_code == 200
    return {"Authorization": "Bearer " + response.json()["access_token"]}


@pytest.fixture(scope="module")
def operator(client):
    return _login(client, "engineering")


def _create_store():
    rid = 840_000 + int(uuid4().hex[:6], 16)
    uid = uuid4().hex
    with SessionLocal(restaurante_id=rid) as db:
        db.add(Restaurante(id=rid, nome=f"Loja QA {rid}", slug=f"qa-{uid}", plano="pro"))
        db.flush()
        db.add(Usuario(id=uid, restaurante_id=rid, nome="QA", email=f"{uid}@example.test",
                       telefone="85999990000", cargo="admin", status="ativo"))
        db.commit()
    return rid, {"Authorization": f"Bearer {create_access_token(uid, rid, role='admin')}"}


def _race(submit, inputs=(None, None)):
    barrier = Barrier(2)

    def run(item):
        barrier.wait(timeout=10)
        return submit(item)

    with ThreadPoolExecutor(max_workers=2) as executor:
        return list(executor.map(run, inputs))


def _register_approval(client, operator, request_id, merchant):
    url = f"{QUEUE}/{request_id}/transitions"
    for action, status in (("mark_requested", "awaiting_store_approval"), ("record_approval", "verifying")):
        response = client.post(url, headers=operator, json={
            "action": action, "merchant_id": merchant, "evidence": "Cenário sintético QA",
        })
        assert response.status_code == 200, response.text
        assert response.json()["status"] == status
        assert response.json()["provisioned_restaurante_id"] is None
    return url


def _verify(client, operator, url, merchant):
    return client.post(url, headers=operator, json={
        "action": "verify", "merchant_id": merchant, "modules": MODULES, "evidence": "Cenário sintético QA",
    })


def _assert_inactive(tenant, merchant):
    with SessionLocal(restaurante_id=tenant) as db:
        binding = db.query(MarketplaceMerchantBinding).filter_by(provider="ifood", merchant_id=merchant).one()
        assert not binding.active and not binding.auto_accept
        assert binding.authorization_status == "authorized"
        assert _resolve_active_binding(db, restaurant_id=tenant, provider="ifood", merchant_id=merchant) is None
        assert not db.scalar(text("""
            SELECT has_table_privilege(current_user, 'saas_billing_setups', 'INSERT')
        """))
        for table in ("restaurant_trials", "restaurant_contract_acceptances", "saas_subscriptions"):
            assert not db.scalar(text(f"SELECT count(*) FROM {table} WHERE restaurante_id = :rid"), {"rid": tenant})


def test_existing_restaurant_concurrent_request_and_tenant_isolation(client, operator):
    tenant_a, login_a = _create_store()
    tenant_b, login_b = _create_store()
    merchant = str(uuid4())
    payload = {"cnpj": CNPJ, "merchant_id": merchant}
    responses = _race(lambda _: client.post(TENANT, headers=login_a, json=payload))
    assert [r.status_code for r in responses] == [201, 201]
    request_a = responses[0].json()["id"]
    assert responses[1].json()["id"] == request_a
    request_b = client.post(TENANT, headers=login_b, json={"cnpj": CNPJ}).json()["id"]
    # Sem contexto não deve haver fallback para o operador (sentinela explícita 0).
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT count(*) FROM ifood_onboarding_requests")) == 0
    for tenant, own, other in ((tenant_a, request_a, request_b), (tenant_b, request_b, request_a)):
        with SessionLocal(restaurante_id=tenant) as db:
            assert db.scalars(text("""
                SELECT id FROM ifood_onboarding_requests WHERE id IN (:a, :b)
            """), {"a": own, "b": other}).all() == [own]
            assert db.execute(text("""
                UPDATE ifood_onboarding_requests SET status='cancelled' WHERE id=:id
            """), {"id": other}).rowcount == 0
            assert not db.scalar(text("""
                SELECT has_table_privilege(current_user, 'ifood_onboarding_requests', 'DELETE')
            """))
            with pytest.raises(DBAPIError) as error:
                db.execute(text("""
                    UPDATE ifood_onboarding_requests SET restaurante_id=:other WHERE id=:id
                """), {"other": tenant_b if tenant == tenant_a else tenant_a, "id": own})
            assert error.value.orig.pgcode == "42501"
    url = _register_approval(client, operator, request_a, merchant)
    response = _verify(client, operator, url, merchant)
    assert response.status_code == 200, response.text
    assert response.json()["restaurante_id"] == tenant_a
    assert response.json()["provisioned_restaurante_id"] is None
    _assert_inactive(tenant_a, merchant)


def test_public_request_operator_rbac_retry_and_concurrent_verification(client, operator, monkeypatch):
    merchant = str(uuid4())
    response = client.post(PUBLIC, json={
        "restaurant_name": f"Loja QA {uuid4().hex[:8]}", "contact_name": "Operador QA",
        "contact_email": f"{uuid4().hex}@example.test", "contact_phone": "85999990000",
        "cnpj": CNPJ, "merchant_id": merchant, "password": token_urlsafe(22),
    })
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    request_id = response.json()["id"]
    assert client.get(f"{PUBLIC}/current").status_code == 404
    assert client.patch(f"{PUBLIC}/current", json={"merchant_id": merchant}).status_code == 404
    resume = client.get(f"{PUBLIC}/current", headers={"X-Resume-Token": response.json()["resume_token"]})
    assert resume.status_code == 200 and resume.json()["id"] == request_id
    assert resume.headers["cache-control"] == "no-store"
    assert client.get(QUEUE).status_code == 401
    support = _login(client, "support")
    assert client.get(QUEUE, headers=support).status_code == 403
    assert client.post(f"{QUEUE}/{request_id}/transitions", headers=support, json={
        "action": "mark_requested", "merchant_id": merchant, "evidence": "QA sem permissão",
    }).status_code == 403
    queue = client.get(QUEUE, headers=operator)
    assert queue.status_code == 200
    assert any(item["id"] == request_id for item in queue.json()["items"])
    url = _register_approval(client, operator, request_id, merchant)
    receipt = text("SELECT restaurante_id FROM koma_internal.ifood_provision_receipt(:id)")
    with SessionLocal() as db:
        assert db.scalar(receipt, {"id": request_id}) is None

    provision = service._provision_new_restaurant

    def fail_after_commit(*args, **kwargs):
        provision(*args, **kwargs)
        raise RuntimeError("Falha simulada após o commit do motor")

    with monkeypatch.context() as patch:
        patch.setattr(service, "_provision_new_restaurant", fail_after_commit)
        failed = _verify(client, operator, url, merchant)
        assert failed.status_code == 409
    with SessionLocal() as db:
        tenant = db.execute(receipt, {"id": request_id}).scalar_one()
        assert tenant >= 820_000
    with SessionLocal(restaurante_id=tenant) as db:
        assert db.scalar(receipt, {"id": request_id}) is None

    responses = _race(lambda _: _verify(client, operator, url, merchant))
    assert [r.status_code for r in responses] == [200, 200]
    assert {r.json()["status"] for r in responses} == {"verified_ready_for_test"}
    assert {r.json()["provisioned_restaurante_id"] for r in responses} == {tenant}
    assert len({r.json()["binding_id"] for r in responses}) == 1
    with SessionLocal() as db:
        assert db.execute(receipt, {"id": request_id}).scalar_one() == tenant
    _assert_inactive(tenant, merchant)


def test_legacy_binding_lookup_is_operator_only_and_unique_across_stores(client):
    owner, _ = _create_store()
    other, _ = _create_store()
    merchant = str(uuid4())
    with SessionLocal(restaurante_id=owner) as db:
        db.add(MarketplaceMerchantBinding(
            restaurante_id=owner, provider="ifood", merchant_id=merchant, active=True, auto_accept=False,
        ))
        db.commit()
    for tenant in (owner, other):
        with SessionLocal(restaurante_id=tenant) as db:
            assert service._active_binding_owner(db, merchant) is None
    with SessionLocal() as db:
        assert service._active_binding_owner(db, merchant)[0] == owner
    with SessionLocal(restaurante_id=other) as db:
        db.add(MarketplaceMerchantBinding(
            restaurante_id=other, provider="ifood", merchant_id=merchant, active=True, auto_accept=False,
        ))
        with pytest.raises(IntegrityError) as error:
            db.flush()
        assert error.value.orig.diag.constraint_name == "uq_marketplace_bindings_active_merchant"


def test_concurrent_distinct_requests_same_email_never_share_a_tenant(client, operator):
    email = f"{uuid4().hex}@example.test"
    requests = []
    for _ in range(2):
        merchant = str(uuid4())
        response = client.post(PUBLIC, json={
            "restaurant_name": f"Unidade QA {uuid4().hex[:8]}", "contact_name": "QA",
            "contact_email": email, "contact_phone": "85999990000", "cnpj": CNPJ,
            "merchant_id": merchant, "password": token_urlsafe(22),
        })
        assert response.status_code == 201
        request_id = response.json()["id"]
        url = _register_approval(client, operator, request_id, merchant)
        requests.append((url, merchant))

    results = _race(lambda args: _verify(client, operator, *args), requests)
    assert sorted(r.status_code for r in results) == [200, 409]
    success = next(r.json() for r in results if r.status_code == 200)
    rejected = next(r for r in results if r.status_code == 409)
    assert success["restaurant_name"] not in rejected.text
    assert str(success["restaurante_id"]) not in rejected.text
    with SessionLocal() as db:
        rows = db.execute(text("""
            SELECT status, restaurante_id FROM ifood_onboarding_requests
            WHERE contact_email = :email ORDER BY status
        """), {"email": email}).all()
        assert rows == [("conflict", None), ("verified_ready_for_test", success["restaurante_id"])]
        assert db.scalar(text("""
            SELECT count(*) FROM koma_internal.auth_user_candidates(:email, NULL)
        """), {"email": email}) == 1


def test_assisted_existing_operator_concurrent_and_tenant_boundary(client, operator):
    tenant, login = _create_store()
    other, other_login = _create_store()
    merchant = str(uuid4())
    payload = {
        "restaurante_id": tenant, "cnpj": CNPJ, "merchant_id": merchant,
        "owner_authorized": True, "evidence": "Responsável autorizou preparação sintética QA.",
    }
    responses = _race(lambda _: client.post(f"{QUEUE}/existing", headers=operator, json=payload))
    assert [response.status_code for response in responses] == [201, 201]
    first, second = [response.json() for response in responses]
    assert first["id"] == second["id"]
    assert first["evidence"] == second["evidence"]
    assert first["status"] == "received" and first["binding_id"] is None
    assert client.get(TENANT, headers=login).json()["id"] == first["id"]
    assert client.get(TENANT, headers=other_login).json()["status"] == "not_started"
    with SessionLocal(restaurante_id=tenant) as db:
        assert not db.query(MarketplaceMerchantBinding).filter_by(merchant_id=merchant).count()
    with SessionLocal(restaurante_id=other) as db:
        assert db.scalar(text("SELECT count(*) FROM ifood_onboarding_requests WHERE id=:id"), {"id": first["id"]}) == 0
