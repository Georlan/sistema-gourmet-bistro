"""Testes focais do painel LGPD do Super Admin: RBAC específico, isolamento real e rastreamento."""

from __future__ import annotations

import uuid
import pytest
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, RestaurantContractAcceptance
from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import Cliente, Lancamento, Restaurante
from app.routes.super_admin import get_current_admin


def _set_admin(role: str):
    app.dependency_overrides[get_current_admin] = lambda: {
        "sub": f"{role}-test",
        "email": f"{role}@test.local",
        "role": role,
        "sa_role": role,
        "is_super_admin": True,
    }


@pytest.fixture()
def founder_client():
    _set_admin("founder")
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.pop(get_current_admin, None)


def _ensure_tenant(slug: str, nome: str) -> int:
    db = SessionLocal()
    try:
        row = db.query(Restaurante).filter(Restaurante.slug == slug).first()
        if row:
            return int(row.id)
        row = Restaurante(nome=nome, slug=slug)
        db.add(row)
        db.commit()
        db.refresh(row)
        return int(row.id)
    finally:
        db.close()


def _seed_synthetic_tenant_data(tenant_id: int, tag: str) -> str:
    db = SessionLocal()
    protocol = f"PROT-{tag}-{uuid.uuid4().hex[:8]}"
    try:
        with tenant_session_scope(db, tenant_id):
            c = Cliente(restaurante_id=tenant_id, nome=f"Cliente {tag}", telefone=f"8899999{tenant_id:04d}")
            db.add(c)
            db.commit()

        acc = ContractAcceptance(
            id=str(uuid.uuid4()),
            protocol=protocol,
            request_id=str(uuid.uuid4()),
            contracting_party_name=f"Empresa {tag}",
            contracting_party_tax_id_encrypted="enc",
            contracting_party_tax_id_last4="0001",
            restaurant_name=f"Restaurante {tag}",
            representative_name=f"Rep {tag}",
            representative_tax_id_encrypted="enc",
            representative_tax_id_last4="0001",
            representative_role="Sócio",
            email=f"{tag}@example.com",
            phone="88999990000",
            plan="pocket",
            billing_cycle="mensal",
            fixed_monthly_price=99.90,
            billing_amount=99.90,
            marketplace_rate=0,
            legal_version="3.8",
            terms_hash="a" * 64,
            commercial_hash="b" * 64,
            dpa_hash="c" * 64,
            privacy_hash="d" * 64,
            terms_snapshot="t",
            commercial_snapshot="c",
            dpa_snapshot="d",
            privacy_snapshot="p",
            legal_source_commit="0" * 40,
            legal_source_blob_sha="1" * 40,
            source_ip_encrypted="enc",
            source_ip_hash="e" * 64,
            user_agent="pytest",
            user_agent_hash="f" * 64,
            receipt_snapshot_encrypted="enc",
        )
        db.add(acc)
        db.flush()
        db.add(RestaurantContractAcceptance(restaurante_id=tenant_id, acceptance_id=acc.id))
        db.commit()
        return protocol
    finally:
        db.close()


def test_lgpd_requires_authentication():
    with TestClient(app) as client:
        res = client.get("/api/super-admin/lgpd/overview")
        assert res.status_code in (401, 403)


def test_lgpd_export_requires_specific_export_permission():
    tenant_a = _ensure_tenant("lgpd-rbac-a", "Restaurante RBAC A")
    _set_admin("support")
    try:
        with TestClient(app) as client:
            overview = client.get("/api/super-admin/lgpd/overview")
            assert overview.status_code == 200
            denied = client.get(f"/api/super-admin/lgpd/export/{tenant_a}")
            assert denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_admin, None)


def test_lgpd_real_isolation_tracking_and_proven_vs_pending(founder_client: TestClient):
    tenant_a = _ensure_tenant("lgpd-iso-a", "Restaurante Isolamento A")
    tenant_b = _ensure_tenant("lgpd-iso-b", "Restaurante Isolamento B")
    prot_a = _seed_synthetic_tenant_data(tenant_a, "isoA")
    prot_b = _seed_synthetic_tenant_data(tenant_b, "isoB")

    # 1. Export tenant A must NOT include tenant B's protocol or data, and must state partial scope
    export_a = founder_client.get(f"/api/super-admin/lgpd/export/{tenant_a}")
    assert export_a.status_code == 200
    body_a = export_a.json()
    assert body_a["exportScope"] == "partial_administrative_summary"
    assert body_a["isCompleteDataSubjectDump"] is False
    assert body_a["tenant"]["id"] == tenant_a
    protocols_a = [item["protocol"] for item in body_a["legalAcceptances"]]
    assert prot_a in protocols_a
    assert prot_b not in protocols_a
    assert body_a["counts"]["customers"] >= 1
    assert body_a["counts"]["orders"] == 0

    # 2. Request lifecycle tracking: register -> in_review -> completed
    created = founder_client.post(
        "/api/super-admin/lgpd/requests",
        json={
            "tenant_id": tenant_a,
            "request_type": "export",
            "subject_type": "owner",
            "reason": "Solicitação sintética art. 18 LGPD",
        },
    )
    assert created.status_code == 201
    req_id = created.json()["id"]
    assert created.json()["status"] == "registered"

    step1 = founder_client.patch(
        f"/api/super-admin/lgpd/requests/{req_id}",
        json={"status": "in_review", "note": "Conferindo titularidade"},
    )
    assert step1.status_code == 200
    assert step1.json()["status"] == "in_review"

    step2 = founder_client.patch(
        f"/api/super-admin/lgpd/requests/{req_id}",
        json={"status": "completed", "note": "Resumo enviado ao titular"},
    )
    assert step2.status_code == 200
    assert step2.json()["status"] == "completed"

    # 3. Overview distinguishes proven vs pending controls and reflects updated request status
    overview = founder_client.get("/api/super-admin/lgpd/overview")
    assert overview.status_code == 200
    ov = overview.json()
    assert len(ov["controlsStatus"]["proven"]) >= 4
    assert len(ov["controlsStatus"]["pending"]) >= 4
    matched = [r for r in ov["recentRequests"] if r["id"] == req_id]
    assert len(matched) == 1
    assert matched[0]["status"] == "completed"
    assert matched[0]["historyCount"] == 3
