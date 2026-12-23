from app.config import settings
from app.models import Restaurante
from app.saas_billing_models import SaaSBillingSetup
from test_saas_billing_checkout import client_and_session, _contract_payload


def test_legacy_billing_setup_is_retired_and_pix_respects_manual_release(client_and_session, monkeypatch):
    client, Session = client_and_session
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)

    protocol = client.post("/api/contracts/accept", json=_contract_payload()).json()["protocol"]

    retired = client.post(
        f"/api/contracts/{protocol}/billing/setup",
        json={"payment_method_type": "credit_card", "card_token_id": "test-token"},
    )
    assert retired.status_code == 410

    pix_response = client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert pix_response.status_code == 200, pix_response.text
    assert pix_response.json()["status"] == "awaiting_release"

    with Session() as db:
        setup = db.query(SaaSBillingSetup).one()
        assert setup.status == "ready"
        assert setup.payment_method_type == "pix"
        assert setup.provider != "mercado_pago"
        assert setup.restaurante_id is None
        assert db.query(Restaurante).count() == 0
