import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import (
    Categoria,
    Produto,
    Restaurante,
    RestaurantPaymentAccount,
    SuperAdminAuditLog,
)
from app.restaurant_profile_models import RestauranteOperationProfile
from app.routes import super_admin
from app.security import create_access_token, get_password_hash


client = TestClient(app)
SUPERADMIN_USERNAME = "owner-profile-onboarding@example.test"
SUPERADMIN_PASSWORD = "test-password-not-for-production"


@pytest.fixture(autouse=True)
def superadmin_env(monkeypatch):
    super_admin.superadmin_login_rate_limiter.history.clear()
    monkeypatch.setenv("SUPERADMIN_USERNAME", SUPERADMIN_USERNAME)
    monkeypatch.setenv(
        "SUPERADMIN_PASSWORD_HASH",
        get_password_hash(SUPERADMIN_PASSWORD),
    )
    yield
    super_admin.superadmin_login_rate_limiter.history.clear()


def _superadmin_headers() -> dict[str, str]:
    token = create_access_token(
        subject=SUPERADMIN_USERNAME,
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def _payload(profile: str | None = "pizzaria") -> dict[str, str]:
    suffix = uuid.uuid4().hex[:10]
    payload = {
        "name": f"Restaurante Perfil {suffix}",
        "subdomain": f"perfil-{suffix}",
        "plan": "pro",
        "admin_name": "Admin Perfil",
        "admin_email": f"profile-{suffix}@example.test",
        "temporary_password": f"Temp-{suffix}-123!",
    }
    if profile is not None:
        payload["operation_profile"] = profile
    return payload


def _cleanup_tenant(tenant_id: int | None) -> None:
    if not tenant_id:
        return
    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            for table_name in (
                "super_admin_audit_logs",
                "usuarios",
                "configuracoes_restaurante",
                "restaurant_trials",
                "restaurante_operation_profiles",
            ):
                db.execute(
                    text(f"DELETE FROM {table_name} WHERE restaurante_id = :tenant_id"),
                    {"tenant_id": tenant_id},
                )
            db.execute(
                text("DELETE FROM restaurantes WHERE id = :tenant_id"),
                {"tenant_id": tenant_id},
            )
            db.commit()
    finally:
        db.close()


def test_profiled_onboarding_persists_profile_without_catalog_side_effects():
    payload = _payload("pizzaria")
    tenant_id = None
    try:
        response = client.post(
            "/api/super-admin/restaurantes/provisionar",
            headers=_superadmin_headers(),
            json=payload,
        )
        assert response.status_code == 201, response.text
        body = response.json()
        tenant_id = int(body["id"])

        assert body["operationProfile"] == "pizzaria"
        assert body["onlinePaymentStatus"] == "disconnected"
        assert body["commercialTermsStatus"] == "not_contracted"
        assert "sem termos comerciais" in body["message"].lower()

        db = SessionLocal()
        try:
            with tenant_session_scope(db, tenant_id):
                restaurant = db.query(Restaurante).filter(
                    Restaurante.id == tenant_id
                ).one()
                assert restaurant.billing_mode == "subscription"

                profile = db.query(RestauranteOperationProfile).filter(
                    RestauranteOperationProfile.restaurante_id == tenant_id
                ).one()
                assert profile.profile_key == "pizzaria"

                assert db.query(Categoria).filter(
                    Categoria.restaurante_id == tenant_id
                ).count() == 0
                assert db.query(Produto).filter(
                    Produto.restaurante_id == tenant_id
                ).count() == 0
                assert db.query(RestaurantPaymentAccount).filter(
                    RestaurantPaymentAccount.restaurante_id == tenant_id
                ).count() == 0

                audit = db.query(SuperAdminAuditLog).filter(
                    SuperAdminAuditLog.restaurante_id == tenant_id,
                    SuperAdminAuditLog.action == "SUPERADMIN_TENANT_ONBOARD",
                ).one()
                assert audit.after_data["operation_profile"] == "pizzaria"
                assert audit.after_data["commercial_terms_status"] == "not_contracted"
        finally:
            db.close()
    finally:
        _cleanup_tenant(tenant_id)


def test_profiled_onboarding_defaults_to_generic_when_profile_is_absent():
    payload = _payload(None)
    tenant_id = None
    try:
        response = client.post(
            "/api/super-admin/restaurantes/provisionar",
            headers=_superadmin_headers(),
            json=payload,
        )
        assert response.status_code == 201, response.text
        body = response.json()
        tenant_id = int(body["id"])
        assert body["operationProfile"] == "generic"
    finally:
        _cleanup_tenant(tenant_id)


@pytest.mark.parametrize(
    "invalid_profile",
    ["Pizzaria com espaço", "../pizzaria", "pizzaria!", "áçai"],
)
def test_profiled_onboarding_rejects_invalid_profile_keys(invalid_profile: str):
    payload = _payload(invalid_profile)
    response = client.post(
        "/api/super-admin/restaurantes/provisionar",
        headers=_superadmin_headers(),
        json=payload,
    )
    assert response.status_code == 422, response.text


def test_marmitaria_profile_is_supported_without_creating_sizes_or_prices():
    payload = _payload('marmitaria')
    tenant_id = None
    try:
        response = client.post('/api/super-admin/restaurantes/provisionar', headers=_superadmin_headers(), json=payload)
        assert response.status_code == 201, response.text
        body = response.json()
        tenant_id = int(body['id'])
        profile = client.get(f'/api/super-admin/restaurantes/{tenant_id}/operation-profile', headers=_superadmin_headers())
        assert profile.status_code == 200
        assert profile.json()['operationProfile'] == 'marmitaria'
        assert profile.json()['behaviorApplied'] is False
        db = SessionLocal()
        try:
            with tenant_session_scope(db, tenant_id):
                assert db.query(Produto).filter_by(restaurante_id=tenant_id).count() == 0
                assert db.query(Categoria).filter_by(restaurante_id=tenant_id).count() == 0
        finally:
            db.close()
    finally:
        _cleanup_tenant(tenant_id)


def test_administrative_preview_and_modes_preserve_commercial_release_guard():
    tenant_id = None
    try:
        response = client.post("/api/super-admin/restaurantes/provisionar", headers=_superadmin_headers(), json=_payload("pizzaria"))
        assert response.status_code == 201, response.text
        tenant_id = int(response.json()["id"])
        preview = client.get(f"/api/super-admin/onboarding/restaurantes/{tenant_id}/release", headers=_superadmin_headers())
        assert preview.status_code == 200, preview.text
        assert preview.json()["subscription"] is None
        assert preview.json()["onboarding"]["mode"] == "administrative"
        assert preview.json()["restaurant"]["operationProfile"] == "pizzaria"
        updated = client.put(f"/api/super-admin/onboarding/restaurantes/{tenant_id}/operations", headers=_superadmin_headers(), json={"order_types": ["retirada"], "reason": "Ajuste administrativo QA"})
        assert updated.status_code == 200, updated.text
        assert updated.json()["operations"]["orderTypes"] == ["retirada"]
        assert updated.json()["subscription"] is None
        forbidden = client.post(f"/api/super-admin/onboarding/restaurantes/{tenant_id}/release", headers=_superadmin_headers())
        assert forbidden.status_code == 409, forbidden.text
    finally:
        _cleanup_tenant(tenant_id)


def test_manual_dark_kitchen_provisioning_persists_modes_without_salon_or_trial():
    from app.models import ConfiguracaoRestaurante, Mesa, ActivityLog
    from app.saas_billing_models import SaaSSubscription
    from app.services.universal_provisioning import restaurant_trials
    payload = _payload('pizzaria')
    payload.update(order_types=['delivery','retirada'], defer_trial=True)
    tenant_id = None
    try:
        response=client.post('/api/super-admin/restaurantes/provisionar',headers=_superadmin_headers(),json=payload)
        assert response.status_code==201,response.text
        body=response.json()
        tenant_id=int(body['id'])
        assert body['trial']['status']=='pending_setup'
        login=client.post('/auth/login',json={'username':payload['admin_email'],'password':payload['temporary_password'],'restaurante_id':tenant_id})
        assert login.status_code==200,login.text
        headers={'Authorization':'Bearer '+login.json()['access_token']}
        configuration=client.get('/caixa/configuracoes',headers=headers)
        assert configuration.status_code==200,configuration.text
        assert set(configuration.json()['tipos_pedido_ativos'])=={'delivery','retirada'}
        assert configuration.json()['operation_profile']=='pizzaria'
        enabled=client.put('/caixa/configuracoes/atendimento-presencial',headers=headers,json={'enabled':True,'expected_order_types':['delivery','retirada']})
        assert enabled.status_code==200,enabled.text
        with SessionLocal() as db, tenant_session_scope(db,tenant_id):
            cfg=db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=tenant_id).one()
            assert set(cfg.tipos_pedido_ativos)=={'delivery','retirada','consumo_local'}
            assert set(cfg.tipos_pedido_online_ativos)=={'delivery','retirada'}
            assert db.query(Mesa).filter_by(restaurante_id=tenant_id).count()==0
            assert db.query(RestauranteOperationProfile).filter_by(restaurante_id=tenant_id).one().profile_key=='pizzaria'
            assert db.query(Restaurante).filter_by(id=tenant_id).one().plano=='pro'
            assert db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).count()==0
            assert db.execute(restaurant_trials.select().where(restaurant_trials.c.restaurante_id==tenant_id)).first() is None
    finally:
        if tenant_id:
            with SessionLocal() as db, tenant_session_scope(db,tenant_id):
                db.query(ActivityLog).filter_by(restaurante_id=tenant_id).delete(synchronize_session=False)
                db.commit()
        _cleanup_tenant(tenant_id)
