import datetime
import hashlib
import uuid
import pytest
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, ContractInvite, RestaurantContractAcceptance
from app.database import Base, SessionLocal, engine
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import Categoria, ConfiguracaoRestaurante, Produto, Restaurante, SuperAdminAuditLog, Usuario
from app.restaurant_profile_models import RestauranteOperationProfile
from app.saas_billing_models import SaaSBillingSetup, SaaSSubscription
from app.security import create_access_token
from app.services.restaurant_provisioning import is_provisional_preparation
from app.signup_models import SignupNotification
from app.services.universal_provisioning import restaurant_trials

TEST_TENANT_ID = 9877
VALID_CPF = "52998224725"
VALID_CNPJ = "11222333000181"


def _documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
    }


def _superadmin_headers() -> dict[str, str]:
    token = create_access_token(
        subject="superadmin_test",
        restaurante_id=0,
        role="superadmin",
    )
    return {"Authorization": f"Bearer {token}"}


def _cleanup(db):
    from app.session_models import UserSessionVersion
    from app.domain.orders.types import FulfillmentType, OrderChannel
    from app.models import Comanda, DirectPixFeeInvoice, Item, Lancamento
    comanda_ids = [c.id for c in db.query(Comanda).filter(Comanda.restaurante_id == TEST_TENANT_ID).all()]
    if comanda_ids:
        lanc_ids = [l.id for l in db.query(Lancamento).filter(Lancamento.comanda_id.in_(comanda_ids)).all()]
        if lanc_ids:
            db.query(Item).filter(Item.lancamento_id.in_(lanc_ids)).delete(synchronize_session=False)
        db.query(Lancamento).filter(Lancamento.comanda_id.in_(comanda_ids)).delete(synchronize_session=False)
        db.query(Comanda).filter(Comanda.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
    db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
    db.query(Produto).filter(Produto.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
    db.query(Categoria).filter(Categoria.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
    db.query(SignupNotification).delete()
    db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == TEST_TENANT_ID).delete()
    db.query(ContractInvite).filter(ContractInvite.restaurante_id == TEST_TENANT_ID).delete()
    db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == TEST_TENANT_ID).delete()
    db.query(ContractAcceptance).filter(ContractAcceptance.email == "convite@jelanches.com.br").delete()
    db.query(SaaSBillingSetup).filter(SaaSBillingSetup.restaurante_id == TEST_TENANT_ID).delete()
    db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == TEST_TENANT_ID).delete()
    db.execute(restaurant_trials.delete().where(restaurant_trials.c.restaurante_id == TEST_TENANT_ID))
    db.query(RestauranteOperationProfile).filter(RestauranteOperationProfile.restaurante_id == TEST_TENANT_ID).delete()
    db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == TEST_TENANT_ID).delete()
    db.query(UserSessionVersion).filter(UserSessionVersion.restaurante_id == TEST_TENANT_ID).delete()
    db.query(Usuario).filter(Usuario.restaurante_id == TEST_TENANT_ID).delete()
    db.query(Restaurante).filter(Restaurante.id == TEST_TENANT_ID).delete()
    db.commit()


@pytest.fixture(autouse=True)
def setup_db(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")

    Base.metadata.create_all(bind=engine)
    ContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    RestaurantContractAcceptance.__table__.create(bind=engine, checkfirst=True)
    ContractInvite.__table__.create(bind=engine, checkfirst=True)
    SaaSBillingSetup.__table__.create(bind=engine, checkfirst=True)
    SaaSSubscription.__table__.create(bind=engine, checkfirst=True)
    restaurant_trials.create(bind=engine, checkfirst=True)
    SuperAdminAuditLog.__table__.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)

    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def test_single_use_contract_invite_links_provisional_tenant_and_blocks_reuse():
    client = TestClient(app)
    admin_headers = _superadmin_headers()

    res_provision = client.post(
        "/api/super-admin/restaurantes/provisionar",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "name": "JE Lanches Convite",
            "subdomain": "je-lanches-convite-9877",
            "plan": "pocket",
            "operation_profile": "generic",
            "admin_name": "Admin Convite",
            "admin_email": "admin.convite@koma.test",
            "temporary_password": "SenhaForteConvite123!",
            "defer_trial": True,
        },
    )
    assert res_provision.status_code == 201, res_provision.text

    with SessionLocal() as db:
        # Automatic QA permits internal testing, not an unauthenticated commercial order.
        assert is_provisional_preparation(db, TEST_TENANT_ID, allow_qa=True) is False
        assert is_provisional_preparation(db, TEST_TENANT_ID, allow_qa=False) is True

    # Invalid token format fails with 404
    bad_get = client.get("/api/contracts/invite", params={"token": "invalid-token-format-1234"})
    assert bad_get.status_code == 404

    # Super Admin generates single-use invite link
    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "billing_cycle": "mensal",
            "expires_hours": 72,
            "reason": "Enviar link direto para aceite contratual pelo WhatsApp.",
        },
    )
    assert res_invite.status_code == 201, res_invite.text
    invite_data = res_invite.json()
    token = invite_data["token"]
    assert invite_data["restaurantId"] == str(TEST_TENANT_ID)
    assert invite_data["plan"] == "pocket"
    assert invite_data["billingCycle"] == "mensal"
    assert f"/aceitar-contrato?token={token}" in invite_data["inviteUrl"]

    # Public preview succeeds
    res_preview = client.get("/api/contracts/invite", params={"token": token})
    assert res_preview.status_code == 200, res_preview.text
    preview = res_preview.json()
    assert preview["restaurantName"] == "JE Lanches Convite"
    assert preview["plan"] == "pocket"
    assert preview["billingCycle"] == "mensal"

    # Public acceptance consumes token and links tenant automatically
    accept_payload = {
        "token": token,
        "request_id": str(uuid.uuid4()),
        "contracting_party_name": "JE Lanches Ltda",
        "contracting_party_tax_id": VALID_CNPJ,
        "restaurant_name": "JE Lanches Convite",
        "representative_name": "José Eduardo",
        "representative_tax_id": VALID_CPF,
        "representative_role": "Proprietário",
        "email": "convite@jelanches.com.br",
        "phone": "81999990000",
        "powers_declared": True,
        "legal_version": LEGAL_VERSION,
        "legal_source_commit": LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
        "documents": _documents(),
    }
    res_accept = client.post(
        "/api/contracts/invite/accept",
        json=accept_payload,
        headers={"cf-connecting-ip": "203.0.113.50", "user-agent": "KomaInviteTest/1.0"},
    )
    assert res_accept.status_code == 201, res_accept.text
    accepted = res_accept.json()
    assert accepted["restaurantId"] == str(TEST_TENANT_ID)
    assert accepted["subscriptionStatus"] == "onboarding"
    assert accepted["protocol"].startswith("KOMA-CTR-")

    with SessionLocal() as db:
        assert is_provisional_preparation(db, TEST_TENANT_ID, allow_qa=False) is False
        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == TEST_TENANT_ID).one()
        assert sub.status == "onboarding"
        link = db.query(RestaurantContractAcceptance).filter(
            RestaurantContractAcceptance.restaurante_id == TEST_TENANT_ID
        ).one()
        assert link.acceptance_id is not None

    # Reuse of the same single-use token is rejected (409)
    res_preview_reuse = client.get("/api/contracts/invite", params={"token": token})
    assert res_preview_reuse.status_code == 409

    accept_payload["request_id"] = str(uuid.uuid4())
    res_accept_reuse = client.post("/api/contracts/invite/accept", json=accept_payload)
    assert res_accept_reuse.status_code == 409

    # Generating another invite for an already-contracted tenant is rejected (409)
    res_invite_dup = client.post(
        "/api/super-admin/contracts/invite",
        headers=admin_headers,
        json={"restaurant_id": TEST_TENANT_ID, "billing_cycle": "mensal"},
    )
    assert res_invite_dup.status_code == 409


def test_expired_contract_invite_is_rejected():
    client = TestClient(app)
    admin_headers = _superadmin_headers()

    res_provision = client.post(
        "/api/super-admin/restaurantes/provisionar",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "name": "JE Lanches Expirado",
            "subdomain": "je-lanches-expirado-9877",
            "plan": "pocket",
            "operation_profile": "generic",
            "admin_name": "Admin Expirado",
            "admin_email": "admin.expirado@koma.test",
            "temporary_password": "SenhaForteConvite123!",
            "defer_trial": True,
        },
    )
    assert res_provision.status_code == 201

    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers=admin_headers,
        json={"restaurant_id": TEST_TENANT_ID, "billing_cycle": "mensal", "expires_hours": 1},
    )
    assert res_invite.status_code == 201
    token = res_invite.json()["token"]
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()

    with SessionLocal() as db:
        invite = db.query(ContractInvite).filter(ContractInvite.token_hash == token_hash).one()
        invite.expires_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)
        db.commit()

    res_preview = client.get("/api/contracts/invite", params={"token": token})
    assert res_preview.status_code == 410


def test_contract_invite_accept_then_release_with_post_trial_pix():
    client = TestClient(app)
    admin_headers = _superadmin_headers()

    res_provision = client.post(
        "/api/super-admin/restaurantes/provisionar",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "name": "JE Lanches Link Pix",
            "subdomain": "je-lanches-link-pix-9877",
            "plan": "pocket",
            "operation_profile": "generic",
            "admin_name": "Admin Link Pix",
            "admin_email": "admin.linkpix@koma.test",
            "temporary_password": "SenhaForteConvite123!",
            "defer_trial": True,
        },
    )
    assert res_provision.status_code == 201

    with SessionLocal() as db:
        rest = db.query(Restaurante).filter(Restaurante.id == TEST_TENANT_ID).one()
        rest.socials = None
        rest.horarios_funcionamento = [{"days": "Seg a Dom", "hours": "18:00 - 23:30"}]
        config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == TEST_TENANT_ID).one()
        config.tipos_pedido_ativos = ["retirada"]
        cat = Categoria(id="cat-link-pix", restaurante_id=TEST_TENANT_ID, nome="Lanches")
        db.add(cat)
        db.flush()
        db.add(Produto(id="prod-link-pix-1", restaurante_id=TEST_TENANT_ID, categoria_id="cat-link-pix", nome="X-Tudo", preco=25.0, ativo=True))
        db.commit()

    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers=admin_headers,
        json={"restaurant_id": TEST_TENANT_ID, "billing_cycle": "mensal", "expires_hours": 24},
    )
    assert res_invite.status_code == 201
    token = res_invite.json()["token"]

    res_accept = client.post(
        "/api/contracts/invite/accept",
        json={
            "request_id": str(uuid.uuid4()),
            "token": token,
            "contracting_party_name": "JE Lanches LTDA",
            "contracting_party_tax_id": VALID_CNPJ,
            "restaurant_name": "JE Lanches",
            "representative_name": "Joao",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Sócio",
            "email": "contato.invite.pix@jelanches.test",
            "phone": "85988887777",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": {
                "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
                "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
                "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
                "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
            },
        },
        headers={"cf-connecting-ip": "203.0.113.27", "user-agent": "KomaTest/1.0"},
    )
    assert res_accept.status_code == 201, res_accept.text

    res_rel = client.post(
        f"/api/super-admin/onboarding/restaurantes/{TEST_TENANT_ID}/release",
        headers=admin_headers,
        json={"payment_method_type": "pix"},
    )
    assert res_rel.status_code == 200, res_rel.text
    assert res_rel.json()["trialStarted"] is True
    assert res_rel.json()["subscription"]["paymentMethod"] == "pix"

    with SessionLocal() as db:
        db.query(Produto).filter(Produto.restaurante_id == TEST_TENANT_ID).delete()
        db.query(Categoria).filter(Categoria.restaurante_id == TEST_TENANT_ID).delete()
        db.commit()


def test_full_onboarding_test_order_asaas_invite_sync_and_post_trial_unblock(monkeypatch):
    from decimal import Decimal
    from app.application.orders.commands import CreateOrderCommand, OrderItemInput
    from app.application.orders.service import OrderApplicationService, OrderValidationError
    from app.domain.orders.types import FulfillmentType, OrderChannel
    from app.models import Comanda, DirectPixFeeInvoice, Item, Lancamento
    from app.services.direct_pix_billing import billing_summary, new_sales_allowed
    from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
    from app.services.saas_asaas_billing import _apply_asaas_settlement, asaas_invoice_reference

    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    asaas_calls = []

    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)

    def _fake_ensure_customer(**kwargs):
        asaas_calls.append(kwargs)
        return NormalizedProviderCustomer(
            provider="asaas",
            customer_id="cus_sim_invite_9877",
            external_reference=f"KOMA-TENANT-{kwargs.get('tenant_id')}",
            raw={"id": "cus_sim_invite_9877"},
        )

    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", _fake_ensure_customer)

    client = TestClient(app)
    admin_headers = _superadmin_headers()

    res_provision = client.post(
        "/api/super-admin/restaurantes/provisionar",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "name": "JE Lanches Simulacao",
            "subdomain": "je-lanches-sim-9877",
            "plan": "pocket",
            "operation_profile": "generic",
            "admin_name": "Admin Sim",
            "admin_email": "admin.sim@koma.test",
            "temporary_password": "SenhaForteConvite123!",
            "defer_trial": True,
        },
    )
    assert res_provision.status_code == 201, res_provision.text

    # This test exercises the domain guard outside the automatically opened QA window.
    close_qa = client.post(
        f"/api/super-admin/onboarding/restaurantes/{TEST_TENANT_ID}/operational-qa",
        headers=admin_headers,
        json={"action": "end", "reason": "Validar o bloqueio de pedidos fora da janela de homologação."},
    )
    assert close_qa.status_code == 200, close_qa.text

    with SessionLocal() as db:
        assert is_provisional_preparation(db, TEST_TENANT_ID) is True
        rest = db.query(Restaurante).filter(Restaurante.id == TEST_TENANT_ID).one()
        rest.socials = None
        rest.horarios_funcionamento = [{"days": "Seg a Dom", "hours": "18:00 - 23:30"}]
        config = db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == TEST_TENANT_ID).one()
        config.tipos_pedido_ativos = ["retirada"]
        cat = Categoria(id="cat-sim-9877", restaurante_id=TEST_TENANT_ID, nome="Lanches")
        db.add(cat)
        db.flush()
        db.add(Produto(id="prod-sim-9877", restaurante_id=TEST_TENANT_ID, categoria_id="cat-sim-9877", nome="X-Sim", preco=25.0, ativo=True))
        db.commit()

        # 1) Sem aceite contratual: pedido comercial é bloqueado, mas pedido de teste (onboarding_test=True) funciona
        with pytest.raises(OrderValidationError, match="preparação"):
            OrderApplicationService.create_order(
                db,
                CreateOrderCommand(
                    restaurant_id=TEST_TENANT_ID,
                    channel=OrderChannel.WEB_CARDAPIO,
                    fulfillment=FulfillmentType.PICKUP,
                    items=(OrderItemInput(product_id="prod-sim-9877", quantity=Decimal("1")),),
                    onboarding_test=False,
                ),
            )

        test_order = OrderApplicationService.create_order(
            db,
            CreateOrderCommand(
                restaurant_id=TEST_TENANT_ID,
                channel=OrderChannel.POS,
                fulfillment=FulfillmentType.PICKUP,
                items=(OrderItemInput(product_id="prod-sim-9877", quantity=Decimal("1")),),
                onboarding_test=True,
            ),
        )
        assert test_order.comanda_id is not None

        # Simula assinatura pré-existente manual_pix antes do aceite
        db.add(
            SaaSSubscription(
                restaurante_id=TEST_TENANT_ID,
                provider="manual_pix",
                status="onboarding",
                billing_cycle="mensal",
            )
        )
        db.commit()

    # 2) Aceite contratual com auto_release_on_accept=True sincroniza Asaas e inicia 7 dias
    res_invite = client.post(
        "/api/super-admin/contracts/invite",
        headers=admin_headers,
        json={
            "restaurant_id": TEST_TENANT_ID,
            "billing_cycle": "mensal",
            "payment_method_type": "pix",
            "auto_release_on_accept": True,
            "expires_hours": 24,
        },
    )
    assert res_invite.status_code == 201, res_invite.text
    token = res_invite.json()["token"]

    res_accept = client.post(
        "/api/contracts/invite/accept",
        json={
            "request_id": str(uuid.uuid4()),
            "token": token,
            "contracting_party_name": "Dona Maria Teste",
            "contracting_party_tax_id": VALID_CPF,
            "restaurant_name": "JE Lanches Simulacao",
            "representative_name": "Dona Maria Teste",
            "representative_tax_id": VALID_CPF,
            "representative_role": "Proprietário",
            "email": "convite@jelanches.com.br",
            "phone": "85988887777",
            "powers_declared": True,
            "legal_version": LEGAL_VERSION,
            "legal_source_commit": LEGAL_SOURCE_COMMIT,
            "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
            "documents": _documents(),
        },
        headers={"cf-connecting-ip": "203.0.113.28", "user-agent": "KomaTest/1.0"},
    )
    assert res_accept.status_code == 201, res_accept.text
    accepted = res_accept.json()
    assert accepted["payerSynced"] is True
    assert accepted["subscriptionStatus"] == "trialing"
    assert len(asaas_calls) == 1
    assert asaas_calls[0]["cpf_cnpj"] == VALID_CPF

    with SessionLocal() as db:
        rest = db.query(Restaurante).filter(Restaurante.id == TEST_TENANT_ID).one()
        assert isinstance(rest.socials, dict) and rest.socials.get("whatsapp")
        sub = db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == TEST_TENANT_ID).one()
        assert sub.provider == "asaas"
        assert sub.provider_customer_id == "cus_sim_invite_9877"
        assert sub.payer_name == "Dona Maria Teste"
        assert sub.payer_email == "convite@jelanches.com.br"
        assert sub.payer_tax_id_encrypted is not None
        assert sub.trial_started_at is not None
        assert sub.trial_ends_at is not None

        # 3) Após 7 dias + carência, operação é barrada; confirmação Asaas libera e conta 1 mês
        sub.grace_days = 0
        sub.trial_ends_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)
        sub.current_period_end = sub.trial_ends_at
        db.commit()

        assert new_sales_allowed(db, TEST_TENANT_ID) is False
        assert billing_summary(db, TEST_TENANT_ID)["status"] == "restricted"

        inv = DirectPixFeeInvoice(
            restaurante_id=TEST_TENANT_ID,
            period="2026-12",
            subscription_amount=Decimal("79.90"),
            fees=Decimal("0.00"),
            status="open",
            due_at=sub.trial_ends_at,
            provider="asaas",
            provider_payment_id="pay_sim_9877",
        )
        db.add(inv)
        db.flush()
        inv.external_reference = asaas_invoice_reference(TEST_TENANT_ID, inv.id)
        db.commit()

        paid_date = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
        settled = _apply_asaas_settlement(
            db,
            invoice=inv,
            subscription=sub,
            payment={
                "id": "pay_sim_9877",
                "status": "RECEIVED",
                "value": 79.90,
                "billingType": "PIX",
                "customer": "cus_sim_invite_9877",
                "externalReference": asaas_invoice_reference(TEST_TENANT_ID, inv.id),
                "paymentDate": paid_date,
                "dueDate": sub.trial_ends_at.date().isoformat(),
            },
            event_type="PAYMENT_RECEIVED",
            asaas=default_saas_asaas_service,
        )
        assert settled is True
        db.commit()

        assert sub.status == "active"
        period_end = (
            sub.current_period_end.replace(tzinfo=datetime.timezone.utc)
            if sub.current_period_end.tzinfo is None
            else sub.current_period_end
        )
        assert period_end > datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=25)
        assert new_sales_allowed(db, TEST_TENANT_ID) is True

        # Cleanup específico do teste de simulação
        comanda_ids = [c.id for c in db.query(Comanda).filter(Comanda.restaurante_id == TEST_TENANT_ID).all()]
        if comanda_ids:
            lanc_ids = [l.id for l in db.query(Lancamento).filter(Lancamento.comanda_id.in_(comanda_ids)).all()]
            if lanc_ids:
                db.query(Item).filter(Item.lancamento_id.in_(lanc_ids)).delete(synchronize_session=False)
            db.query(Lancamento).filter(Lancamento.comanda_id.in_(comanda_ids)).delete(synchronize_session=False)
            db.query(Comanda).filter(Comanda.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
        db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
        db.query(Produto).filter(Produto.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
        db.query(Categoria).filter(Categoria.restaurante_id == TEST_TENANT_ID).delete(synchronize_session=False)
        db.commit()


def test_prospective_invite_anchor_at_acceptance_without_four_steps(monkeypatch):
    # Simulate future approved bundle in this process alone; the real configured
    # LEGAL_VERSION and published bundle remain untouched.
    from app.routes import contracts
    from app.config import settings
    from app.services.acceptance_trial_policy import ACCEPTANCE_TRIAL_ANCHOR_ACTION, utc
    monkeypatch.setattr(contracts, "LEGAL_VERSION", "3.8.1")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", False)
    from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(default_saas_asaas_service, "ensure_customer", lambda **kwargs: NormalizedProviderCustomer(
        provider="asaas",customer_id="cus_prospective_synthetic",external_reference=f"KOMA-TENANT-{kwargs.get('tenant_id')}",
        raw={"id":"cus_prospective_synthetic"}))
    client = TestClient(app)
    headers = _superadmin_headers()
    provision = client.post("/api/super-admin/restaurantes/provisionar", headers=headers, json={
        "restaurant_id": TEST_TENANT_ID, "name": "Prospecto sintético",
        "subdomain": "prospecto-sintetico-9877", "plan": "pocket",
        "operation_profile": "generic", "admin_name": "Admin Sintetico",
        "admin_email": "admin.prospectivo@koma.test",
        "temporary_password": "SenhaForteConvite123!", "defer_trial": True,
    })
    assert provision.status_code == 201, provision.text
    with SessionLocal() as db:
        rest=db.query(Restaurante).filter_by(id=TEST_TENANT_ID).one()
        rest.account_type="real"
        db.commit()
    invite=client.post("/api/super-admin/contracts/invite",headers=headers,json={
        "restaurant_id": TEST_TENANT_ID, "billing_cycle":"mensal",
        "expires_hours":1,
    })
    assert invite.status_code==201,invite.text
    import json
    from pathlib import Path
    docs=json.loads((Path(__file__).parent/"fixtures/legal_381_documents.json").read_text())
    from app.legal_config import _PF_BUNDLE_V381
    monkeypatch.setattr(contracts,"LEGAL_SOURCE_COMMIT",_PF_BUNDLE_V381[1])
    monkeypatch.setattr(contracts,"LEGAL_SOURCE_BLOB_SHA",_PF_BUNDLE_V381[2])
    accept = client.post("/api/contracts/invite/accept", json={
        "request_id":str(uuid.uuid4()),"token":invite.json()["token"],
        "contracting_party_name":"Prospecto Ltda","contracting_party_tax_id":VALID_CNPJ,
        "restaurant_name":"Prospecto sintético","representative_name":"Pessoa Teste",
        "representative_tax_id":VALID_CPF,"representative_role":"Sócio",
        "email":"convite@jelanches.com.br","phone":"85988887777",
        "powers_declared":True,"legal_version":"3.8.1",
        "legal_source_commit":_PF_BUNDLE_V381[1],"legal_source_blob_sha":_PF_BUNDLE_V381[2],
        "documents":docs,
    }, headers={"cf-connecting-ip":"203.0.113.50", "user-agent":"KomaTest/1.0"})
    assert accept.status_code==201,accept.text
    result=accept.json()
    assert result["trialStarted"] is True and result["autoReleased"] is False,result
    assert result["trialPolicy"]=="acceptance_anchored_v1"
    with SessionLocal() as db:
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=TEST_TENANT_ID).one()
        assert utc(sub.trial_started_at)==datetime.datetime.fromisoformat(result["acceptedAt"].replace("Z","+00:00"))
        assert utc(sub.trial_ends_at)-utc(sub.trial_started_at)==datetime.timedelta(days=7)
        assert db.query(SuperAdminAuditLog).filter_by(restaurante_id=TEST_TENANT_ID,action=ACCEPTANCE_TRIAL_ANCHOR_ACTION).count()==1
