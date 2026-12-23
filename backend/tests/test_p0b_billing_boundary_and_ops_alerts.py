"""Testes de fronteira P0-B (autorização comercial / allowlist / proteção ID 6) e monitoramento 01.10."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import sys
import threading
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.contract_models import ContractAcceptance, ContractEvidenceBase, ContractInvite, RestaurantContractAcceptance
from app.database import Base, SessionLocal, engine, tenant_session_scope
from app.legal_config import LEGAL_SOURCE_BLOB_SHA, LEGAL_SOURCE_COMMIT, LEGAL_VERSION
from app.main import app
from app.models import (
    Categoria,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    Produto,
    Restaurante,
    SuperAdminAuditLog,
    Usuario,
)
from app.saas_billing_models import SaaSBillingSetup, SaaSCommercialGrant, SaaSSubscription
from app.security import create_access_token
from app.services.saas_asaas import NormalizedProviderCustomer, default_saas_asaas_service
from app.services.saas_asaas_billing import (
    asaas_invoice_reference,
    emit_due_subscription_charges,
    ensure_asaas_invoice_charge,
    process_auto_billing_for_tenant,
    reconcile_asaas_invoice_status,
)
from app.services.saas_subscription_admin import emit_restaurant_eligible_invoice
from app.services.sanitized_ops_notifier import mask_operational_text
from app.services.universal_provisioning import restaurant_trials
from app.signup_models import SignupNotification
from app.super_admin_finance_models import FinanceBase, SaaSBillingWebhookEvent

BACKEND_SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(BACKEND_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_SCRIPTS_DIR))

import emit_saas_billing_cycle  # noqa: E402

SYNTHETIC_ID6_MIRROR = 9770
SYNTHETIC_ASAAS_NOT_ALLOWLISTED = 9771
SYNTHETIC_ASAAS_ALLOWLISTED = 9772
ALL_SYNTHETIC = (SYNTHETIC_ID6_MIRROR, SYNTHETIC_ASAAS_NOT_ALLOWLISTED, SYNTHETIC_ASAAS_ALLOWLISTED)
VALID_CPF = "52998224725"


def _documents() -> dict[str, dict]:
    return {
        "terms": {"slug": "termos", "version": LEGAL_VERSION, "sections": []},
        "commercial": {"slug": "planos", "version": LEGAL_VERSION, "sections": []},
        "dpa": {"slug": "dpa", "version": LEGAL_VERSION, "sections": []},
        "privacy": {"slug": "privacidade", "version": LEGAL_VERSION, "sections": []},
    }


def _cleanup(db) -> None:
    emails = [f"owner{tid}@koma.test.br" for tid in ALL_SYNTHETIC]
    for tid in ALL_SYNTHETIC:
        db.query(SaaSBillingWebhookEvent).filter(SaaSBillingWebhookEvent.restaurante_id == tid).delete(synchronize_session=False)
        db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SuperAdminAuditLog).filter(SuperAdminAuditLog.restaurante_id == tid).delete(synchronize_session=False)
        db.query(ContractInvite).filter(ContractInvite.restaurante_id == tid).delete(synchronize_session=False)
        db.query(RestaurantContractAcceptance).filter(RestaurantContractAcceptance.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSBillingSetup).filter(SaaSBillingSetup.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSCommercialGrant).filter(SaaSCommercialGrant.restaurante_id == tid).delete(synchronize_session=False)
        db.query(SaaSSubscription).filter(SaaSSubscription.restaurante_id == tid).delete(synchronize_session=False)
        db.execute(restaurant_trials.delete().where(restaurant_trials.c.restaurante_id == tid))
        db.query(Produto).filter(Produto.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Categoria).filter(Categoria.restaurante_id == tid).delete(synchronize_session=False)
        db.query(ConfiguracaoRestaurante).filter(ConfiguracaoRestaurante.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Usuario).filter(Usuario.restaurante_id == tid).delete(synchronize_session=False)
        db.query(Restaurante).filter(Restaurante.id == tid).delete(synchronize_session=False)
    db.query(ContractAcceptance).filter(ContractAcceptance.email.in_(emails)).delete(synchronize_session=False)
    db.commit()


@pytest.fixture(autouse=True)
def setup_isolated_db(monkeypatch):
    monkeypatch.setenv("SUPERADMIN_USERNAME", "superadmin_test")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "KÔMA Testes")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", VALID_CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Rua Teste, 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION", "Fortaleza/CE")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", "true")
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "$aact_hmlg_test_key_9770")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "whsec_test_9770")

    Base.metadata.create_all(bind=engine)
    ContractEvidenceBase.metadata.create_all(bind=engine)
    FinanceBase.metadata.create_all(bind=engine)
    restaurant_trials.create(bind=engine, checkfirst=True)
    SignupNotification.__table__.create(bind=engine, checkfirst=True)

    with SessionLocal() as db:
        _cleanup(db)
    yield
    with SessionLocal() as db:
        _cleanup(db)


def _seed_store(
    *,
    tenant_id: int,
    provider: str,
    payment_method_type: str,
    with_contract: bool = False,
    billing_mode: str = "subscription",
) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    due = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db, tenant_id):
            db.add(
                Restaurante(
                    id=tenant_id,
                    nome=f"Loja Sintética {tenant_id}",
                    plano="pocket",
                    billing_mode=billing_mode,
                    saas_status="active",
                    account_type="real",
                    socials={"whatsapp": "85999990001"},
                    horarios_funcionamento=[{"days": "Seg", "hours": "10:00 - 22:00"}],
                )
            )
            db.flush()
            admin = Usuario(
                restaurante_id=tenant_id,
                nome=f"Dona {tenant_id}",
                email=f"owner{tenant_id}@koma.test.br",
                senha_hash="hash",
                cargo="admin",
                status="ativo",
            )
            db.add(admin)
            db.add(ConfiguracaoRestaurante(restaurante_id=tenant_id, tipos_pedido_ativos=["retirada"]))
            db.add(Categoria(id=f"cat-{tenant_id}", restaurante_id=tenant_id, nome="Pratos"))
            db.flush()
            db.add(Produto(id=f"prod-{tenant_id}", restaurante_id=tenant_id, categoria_id=f"cat-{tenant_id}", nome="Marmita", preco=25.0, ativo=True))
            db.add(
                SaaSCommercialGrant(
                    restaurante_id=tenant_id,
                    cohort_code="founders_5",
                    fixed_monthly_price=Decimal("79.90"),
                    free_addon_licenses=True,
                    active=True,
                    granted_by="superadmin_test",
                    reason="Founder sintético",
                )
            )
            db.add(
                SaaSSubscription(
                    restaurante_id=tenant_id,
                    provider=provider,
                    payment_method_type=payment_method_type,
                    status="active",
                    trial_started_at=due - dt.timedelta(days=7),
                    trial_ends_at=due,
                    current_period_start=due,
                    current_period_end=due,
                    next_emission_at=due,
                    billing_due_day=30,
                    grace_days=15,
                    delinquency_block_enabled=False,
                    billing_cycle="monthly",
                )
            )
            if with_contract:
                protocol = f"KOMA-CTR-20261201-{uuid.uuid4().hex[:12].upper()}"
                acc = ContractAcceptance(
                    protocol=protocol,
                    contract_version=LEGAL_VERSION,
                    source_commit=LEGAL_SOURCE_COMMIT,
                    source_blob_sha=LEGAL_SOURCE_BLOB_SHA,
                    contracting_party_name=f"Loja {tenant_id} LTDA",
                    contracting_party_tax_id=VALID_CPF,
                    restaurant_name=f"Loja Sintética {tenant_id}",
                    representative_name=f"Dona {tenant_id}",
                    representative_tax_id=VALID_CPF,
                    representative_role="Proprietária",
                    email=f"owner{tenant_id}@koma.test.br",
                    phone="85999990001",
                    plan="pocket",
                    billing_cycle="monthly",
                    payment_method_type=payment_method_type,
                    billing_amount=Decimal("79.90"),
                    accepted_at=now,
                    ip_address="127.0.0.1",
                    user_agent="pytest",
                    documents_json=_documents(),
                )
                db.add(acc)
                db.flush()
                db.add(
                    RestaurantContractAcceptance(
                        restaurante_id=tenant_id,
                        acceptance_id=acc.id,
                        protocol=protocol,
                    )
                )
            db.commit()
            return str(admin.id)


def _accept_payload(tenant_id: int) -> dict:
    return {
        "request_id": str(uuid.uuid4()),
        "contracting_party_name": f"Loja {tenant_id} LTDA",
        "contracting_party_tax_id": VALID_CPF,
        "restaurant_name": f"Loja Sintética {tenant_id}",
        "representative_name": f"Dona {tenant_id}",
        "representative_tax_id": VALID_CPF,
        "representative_role": "Proprietária",
        "email": f"owner{tenant_id}@koma.test.br",
        "phone": "85999990001",
        "powers_declared": True,
        "legal_version": LEGAL_VERSION,
        "legal_source_commit": LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha": LEGAL_SOURCE_BLOB_SHA,
        "documents": _documents(),
        "plan": "pocket",
        "billing_cycle": "mensal",
        "payment_method_type": "pix",
    }


def test_p0b_id6_mirror_protected_across_all_emission_and_reconciliation_paths(monkeypatch):
    """Espelho sintético do ID 6 (manual_pix, sem contrato, bloqueio off) nunca é cobrado no Asaas."""
    asaas_calls: list[str] = []
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kw: (asaas_calls.append("ensure_customer"), NormalizedProviderCustomer("asaas", "cus_x", "ref", {}))[1],
    )
    monkeypatch.setattr(
        default_saas_asaas_service,
        "create_payment",
        lambda **kw: (asaas_calls.append("create_payment"), {"id": "pay_x", "status": "PENDING"})[1],
    )
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(SYNTHETIC_ID6_MIRROR))

    admin_id = _seed_store(
        tenant_id=SYNTHETIC_ID6_MIRROR,
        provider="manual_pix",
        payment_method_type="pix",
        with_contract=False,
    )
    now = dt.datetime(2026, 12, 8, 12, 0, tzinfo=dt.timezone.utc)

    with SessionLocal() as db:
        with tenant_session_scope(db, SYNTHETIC_ID6_MIRROR):
            # 1. ensure_asaas_invoice_charge bloqueado
            with pytest.raises(Exception) as exc_ensure:
                ensure_asaas_invoice_charge(
                    db,
                    restaurant_id=SYNTHETIC_ID6_MIRROR,
                    payer_email=f"owner{SYNTHETIC_ID6_MIRROR}@koma.test.br",
                    now=now,
                )
            assert getattr(exc_ensure.value, "status_code", None) == 409

            # 2. Super Admin emit_restaurant_eligible_invoice bloqueado
            with pytest.raises(Exception) as exc_sa:
                emit_restaurant_eligible_invoice(
                    db,
                    SYNTHETIC_ID6_MIRROR,
                    actor="superadmin_test",
                    reason="Teste de proteção ID 6",
                    now=now,
                )
            assert getattr(exc_sa.value, "status_code", None) == 409

            # 3. Worker automático bloqueado
            auto_res = process_auto_billing_for_tenant(db, SYNTHETIC_ID6_MIRROR, now=now, dry_run=False)
            assert auto_res["action"] == "skipped"

            # 4. Reconciliação sem fatura não chama Asaas
            rec_res = reconcile_asaas_invoice_status(db, restaurant_id=SYNTHETIC_ID6_MIRROR)
            assert rec_res == {"status": "no_invoice", "reconciled": False}

    # 5. CLI emit_saas_billing_cycle --apply bloqueado
    assert emit_saas_billing_cycle.main(
        ["--restaurant-id", str(SYNTHETIC_ID6_MIRROR), "--apply", "--actor", "qa", "--reason", "protecao_id6"]
    ) == 0

    # 6. Rota self-service /api/subscription/asaas/charge bloqueada
    client = TestClient(app)
    token = create_access_token(subject=str(admin_id), restaurante_id=SYNTHETIC_ID6_MIRROR, role="admin", token_version=1)
    res_charge = client.post(
        "/api/subscription/asaas/charge",
        headers={"Authorization": f"Bearer {token}"},
        json={"billing_type": "PIX"},
    )
    assert res_charge.status_code == 409

    # 7. Aceite contratual com ID 6 fora da allowlist nunca emite cobrança involuntária
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(SYNTHETIC_ASAAS_ALLOWLISTED))
    res_accept = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {token}"},
        json=_accept_payload(SYNTHETIC_ID6_MIRROR),
    )
    assert res_accept.status_code == 201, res_accept.text
    assert res_accept.json()["autoCharge"] == {"action": "skipped", "reason": "tenant_not_in_allowlist"}

    with SessionLocal() as db:
        with tenant_session_scope(db, SYNTHETIC_ID6_MIRROR):
            assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=SYNTHETIC_ID6_MIRROR).count() == 0

    assert "create_payment" not in asaas_calls


def test_p0b_post_accept_and_worker_respect_auto_billing_flag_and_allowlist(monkeypatch):
    """Aceite contratual e worker não emitem sem KOMA_SAAS_AUTO_BILLING_ENABLED=true + allowlist."""
    asaas_calls: list[str] = []
    monkeypatch.setattr(default_saas_asaas_service, "is_configured", lambda: True)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "ensure_customer",
        lambda **kw: (asaas_calls.append("ensure_customer"), NormalizedProviderCustomer("asaas", "cus_y", "ref", {}))[1],
    )
    monkeypatch.setattr(default_saas_asaas_service, "find_payment_by_external_reference", lambda ref: None)
    monkeypatch.setattr(
        default_saas_asaas_service,
        "create_payment",
        lambda **kw: (asaas_calls.append("create_payment"), {"id": "pay_y", "status": "PENDING"})[1],
    )

    admin_id = _seed_store(
        tenant_id=SYNTHETIC_ASAAS_NOT_ALLOWLISTED,
        provider="asaas",
        payment_method_type="pix",
        with_contract=False,
    )
    client = TestClient(app)
    token = create_access_token(subject=str(admin_id), restaurante_id=SYNTHETIC_ASAAS_NOT_ALLOWLISTED, role="admin", token_version=1)

    # Caso A: auto billing desligado
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "false")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(SYNTHETIC_ASAAS_NOT_ALLOWLISTED))
    res = client.post(
        "/api/contracts/self-accept",
        headers={"Authorization": f"Bearer {token}"},
        json=_accept_payload(SYNTHETIC_ASAAS_NOT_ALLOWLISTED),
    )
    assert res.status_code == 201, res.text
    assert res.json()["autoCharge"] == {"action": "skipped", "reason": "auto_billing_disabled"}

    # Caso B: auto billing ligado, mas tenant fora da allowlist
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", str(SYNTHETIC_ASAAS_ALLOWLISTED))
    now = dt.datetime(2026, 12, 8, 12, 0, tzinfo=dt.timezone.utc)
    with SessionLocal() as db:
        with tenant_session_scope(db, SYNTHETIC_ASAAS_NOT_ALLOWLISTED):
            worker_res = process_auto_billing_for_tenant(db, SYNTHETIC_ASAAS_NOT_ALLOWLISTED, now=now, dry_run=False)
            assert worker_res["action"] == "skipped"
            assert worker_res["reason"] == "tenant_not_in_allowlist"
        batch_res = emit_due_subscription_charges(db, now=now, dry_run=False)
        assert SYNTHETIC_ASAAS_NOT_ALLOWLISTED not in batch_res["candidates"]

    assert "create_payment" not in asaas_calls


def test_01_10_controlled_failure_delivers_zero_pii_alert_to_configured_webhook(monkeypatch):
    """Homologação 01.10: falha controlada envia alerta real ao webhook sem PII nem segredos."""
    received: list[dict] = []

    class _Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8")
            received.append(json.loads(raw))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, format, *args):
            return

    server = HTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setenv("KOMA_OPS_SLACK_WEBHOOK_URL", f"http://127.0.0.1:{port}/slack-ops")
        monkeypatch.delenv("KOMA_OPS_AGENT_CENTRAL_WEBHOOK_URL", raising=False)

        from app.routes import saas_asaas_webhook

        saas_asaas_webhook._WEBHOOK_ALERT_LAST_SENT.clear()
        client = TestClient(app)
        # 1. Falha controlada: webhook Asaas rejeitado por token inválido (fora do event loop + rate-limited)
        res = client.post(
            "/api/integrations/saas-billing/asaas/webhook",
            headers={"asaas-access-token": "whsec_attacker_leak_check"},
            json={"id": "evt_invalid_0110", "event": "PAYMENT_RECEIVED"},
        )
        assert res.status_code == 401
        assert len(received) == 1
        res_repeat = client.post(
            "/api/integrations/saas-billing/asaas/webhook",
            headers={"asaas-access-token": "whsec_attacker_leak_check"},
            json={"id": "evt_invalid_0110_repeat", "event": "PAYMENT_RECEIVED"},
        )
        assert res_repeat.status_code == 401
        assert len(received) == 1
        evt = received[0]["koma_event"]
        assert evt["event_type"] == "SAAS_WEBHOOK_INVALID_CREDENTIALS"
        assert evt["pii_sanitized"] is True
        serialized = json.dumps(received[0])
        assert "whsec_attacker_leak_check" not in serialized
        assert VALID_CPF not in serialized

        # 2. Sanitização explícita de chave Asaas/CPF/email no notifier
        masked = mask_operational_text("Falha para $aact_hmlg_secret123 CPF 529.982.247-25 owner@koma.test.br")
        assert "$aact_" not in masked
        assert "529.982.247-25" not in masked
        assert "owner@koma.test.br" not in masked
    finally:
        server.shutdown()
        server.server_close()
