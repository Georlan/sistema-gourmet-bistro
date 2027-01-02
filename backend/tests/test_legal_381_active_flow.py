"""Actual prospective bundle enabled only in isolated test environment."""
import datetime as dt
import json
from pathlib import Path
from types import SimpleNamespace
import uuid

import pytest
from fastapi.testclient import TestClient

from app import legal_config
from app.config import settings
from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import DirectPixFeeInvoice
from app.routes import contracts
from app.saas_billing_models import SaaSSubscription
from app.services.acceptance_trial_policy import utc
from app.services.saas_asaas import default_saas_asaas_service
from app.services.saas_asaas_billing import advance_paid_period_preserving_anchor

pytestmark=pytest.mark.skipif(not legal_config.LEGAL_PF_381_ENABLED,reason="run with prospective bundle explicitly selected in synthetic process")
DOCS=json.loads((Path(__file__).parent/"fixtures/legal_381_documents.json").read_text())


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME","Prestador sintético")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID","52998224725")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS","Rua sintética 100")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_LOCATION","Fortaleza/CE")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED","true")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER","asaas")
    monkeypatch.setattr(default_saas_asaas_service,"is_configured",lambda:True)
    def no_provider(*a,**k):
        pytest.fail("No real provider operation is allowed in this proof")
    monkeypatch.setattr(default_saas_asaas_service,"ensure_customer",no_provider)
    monkeypatch.setattr(default_saas_asaas_service,"create_payment",no_provider)


def signup(client):
    email=f"new-{uuid.uuid4().hex}@koma.test"
    result=client.post("/api/signups", json={
        "restaurant_name":"Restaurante sintético","responsible_name":"Gestor teste",
        "email":email,"phone":"85988887777","plan":"pocket","billing_cycle":"mensal"
    })
    assert result.status_code==201,result.text
    data=result.json()
    payload={
        "request_id":data["id"],"signup_token":data["token"],
        "contracting_party_name":"Empresa teste","contracting_party_tax_id":"11222333000181",
        "restaurant_name":"Restaurante sintético","representative_name":"Gestor teste",
        "representative_tax_id":"52998224725","representative_role":"Sócio",
        "email":email,"phone":"85988887777","plan":"pocket","billing_cycle":"mensal","powers_declared":True,
        "legal_version":legal_config.LEGAL_VERSION,"legal_source_commit":legal_config.LEGAL_SOURCE_COMMIT,
        "legal_source_blob_sha":legal_config.LEGAL_SOURCE_BLOB_SHA,"documents":DOCS,
    }
    return payload, {"X-Signup-Token": data["token"]}


def test_actual_bundle_skew_and_cancel_before_activation(monkeypatch):
    monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",True)
    client=TestClient(app)
    payload,headers=signup(client)
    assert legal_config.LEGAL_VERSION=="3.8.1"
    old=dict(payload,legal_version="3.8",legal_source_commit=legal_config._PF_BUNDLE_V38[1],legal_source_blob_sha=legal_config._PF_BUNDLE_V38[2])
    assert client.post("/api/contracts/accept",json=old).status_code==409
    tampered=json.loads(json.dumps(payload));tampered["documents"]["terms"]["sections"][0]["paragraphs"]=["Texto adulterado"]
    assert client.post("/api/contracts/accept",json=tampered).status_code==409
    assert client.get("/api/signups/current",headers=headers).json()["receipt"] is None
    accepted=client.post("/api/contracts/accept",json=payload)
    assert accepted.status_code==201,accepted.text
    receipt=accepted.json()["receipt"];protocol=receipt["protocol"]
    assert receipt["documents"]["version"]=="3.8.1"
    assert receipt["commercial"]["trialPolicy"]=="acceptance_anchored_v1"
    selected=client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert selected.status_code==200,selected.text
    assert selected.json()["trialStartsAfterSetup"] is False
    wrong=client.post("/api/signups/current/cancel",headers={"X-Signup-Token":"x"*43})
    assert wrong.status_code==404
    cancelled=client.post("/api/signups/current/cancel",headers=headers)
    assert cancelled.status_code==200,cancelled.text
    assert client.post("/api/signups/current/cancel",headers=headers).json()["cancelled"] is True
    assert client.get("/api/signups/current",headers=headers).json()["preActivationCancelled"] is True
    assert client.post(f"/api/contracts/{protocol}/billing/pix/select").status_code==409
    replay=client.post("/api/contracts/accept",json=payload)
    assert replay.status_code in {200,201}
    assert replay.json()["receipt"]["protocol"]==protocol


def test_delayed_real_public_accept_then_pix_anchors_original_date(monkeypatch):
    monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",False)
    client=TestClient(app)
    payload,headers=signup(client)
    accepted_at=dt.datetime.now(dt.timezone.utc)-dt.timedelta(days=9)
    class FixedDateTime(dt.datetime):
        @classmethod
        def now(cls,tz=None):
            return accepted_at if tz else accepted_at.replace(tzinfo=None)
    with monkeypatch.context() as patch:
        patch.setattr(contracts,"datetime",SimpleNamespace(datetime=FixedDateTime,timezone=dt.timezone,timedelta=dt.timedelta))
        response=client.post("/api/contracts/accept",json=payload)
    assert response.status_code==201,response.text
    protocol=response.json()["receipt"]["protocol"]
    selected=client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert selected.status_code==200,selected.text
    result=selected.json()
    tenant_id=int(result["restaurantId"])
    due=accepted_at+dt.timedelta(days=7)
    assert dt.datetime.fromisoformat(result["trialEndsAt"].replace("Z","+00:00"))==due
    with SessionLocal() as db, tenant_session_scope(db,tenant_id):
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one()
        assert utc(sub.trial_started_at)==accepted_at and utc(sub.trial_ends_at)==due
        assert sub.status=="past_due" and utc(sub.grace_until)==due+dt.timedelta(days=5)
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tenant_id).count()==0
    assert client.post("/api/signups/current/cancel",headers=headers).status_code==409
    replay=client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert replay.status_code==200 and replay.json()["restaurantId"]==str(tenant_id)
    # Synthetic uncertain provider receipt: no manual acknowledgement of a
    # prospective Asaas invoice even before the provider payment ID is known.
    from decimal import Decimal
    from fastapi import HTTPException
    from app.routes.super_admin import confirm_invoice_manual_pix, ManualPixPaymentRequest
    with SessionLocal() as db,tenant_session_scope(db,tenant_id):
        invoice=DirectPixFeeInvoice(restaurante_id=tenant_id,period=due.strftime("%Y-%m"),
            fees=Decimal("0"),subscription_amount=Decimal("99.90"),status="open",
            subscription_due_at=due,due_at=due,provider="asaas",provider_status="CREATING")
        db.add(invoice);db.commit();invoice_id=invoice.id
    with pytest.raises(HTTPException) as failure:
        confirm_invoice_manual_pix(tenant_id,invoice_id,ManualPixPaymentRequest(
            amount=Decimal("99.90"),bank_reference="SYNTHETIC-UNCERTAIN",reason="Prova sintética"),
            admin={"user":"qa"})
    assert failure.value.status_code==409
    with SessionLocal() as db,tenant_session_scope(db,tenant_id):
        assert db.query(DirectPixFeeInvoice).filter_by(id=invoice_id).one().status=="open"
        assert utc(db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).one().current_period_end)==due


def test_annual_prospective_late_payment_preserves_billed_cycle():
    due=dt.datetime(2024,2,29,15,tzinfo=dt.timezone.utc)
    sub=SaaSSubscription(restaurante_id=999999,provider="asaas",billing_cycle="annual",status="past_due",
        trial_ends_at=due,current_period_end=due,billing_due_day=29,grace_days=5)
    paid=dt.datetime(2026,4,2,15,tzinfo=dt.timezone.utc)
    advance_paid_period_preserving_anchor(sub,due_at=due,paid_at=paid,preserve_annual_cycle=True,now=paid)
    assert utc(sub.current_period_start)==due
    assert utc(sub.current_period_end)==dt.datetime(2025,2,28,15,tzinfo=dt.timezone.utc)
    assert sub.status=="past_due"


def test_signup_capability_can_cancel_linked_but_unused_before_due(monkeypatch):
    monkeypatch.setattr(settings,"KOMA_SAAS_MANUAL_RELEASE_REQUIRED",False)
    client=TestClient(app)
    payload,headers=signup(client)
    accepted=client.post("/api/contracts/accept",json=payload)
    assert accepted.status_code==201,accepted.text
    protocol=accepted.json()["receipt"]["protocol"]
    selected=client.post(f"/api/contracts/{protocol}/billing/pix/select")
    assert selected.status_code==200,selected.text
    tid=int(selected.json()["restaurantId"])
    cancelled=client.post("/api/signups/current/cancel",headers=headers)
    assert cancelled.status_code==200,cancelled.text
    assert client.get("/api/signups/current",headers=headers).json()["preActivationCancelled"] is True
    assert client.post(f"/api/contracts/{protocol}/billing/pix/select").status_code==409
    with SessionLocal() as db,tenant_session_scope(db,tid):
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=tid).one()
        assert sub.status=="canceled"
        assert db.query(DirectPixFeeInvoice).filter_by(restaurante_id=tid).count()==0
