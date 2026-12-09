"""Testes focais do painel LGPD do Super Admin: RBAC específico, isolamento real e rastreamento."""

from __future__ import annotations

import uuid
import pytest
from fastapi.testclient import TestClient

from app.contract_models import ContractAcceptance, RestaurantContractAcceptance
from app.database import SessionLocal, tenant_session_scope
from app.main import app
from app.models import Cliente, Comanda, Lancamento, Restaurante, Usuario
from app.routes.super_admin import get_current_admin


def _set_admin(role: str, *, use_user_key: bool = False):
    if use_user_key:
        app.dependency_overrides[get_current_admin] = lambda: {
            "user": "georlan-env-founder",
            "role": role,
            "sa_role": role,
            "is_super_admin": True,
        }
        return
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


def _seed_synthetic_tenant_data(tenant_id: int, tag: str, orders_count: int) -> str:
    db = SessionLocal()
    protocol = f"PROT-{tag}-{uuid.uuid4().hex[:8]}"
    try:
        with tenant_session_scope(db, tenant_id):
            c = Cliente(restaurante_id=tenant_id, nome=f"Cliente {tag}", telefone=f"8899999{tenant_id:04d}")
            user = Usuario(
                id=f"user-{tag}-{uuid.uuid4().hex[:6]}",
                restaurante_id=tenant_id,
                nome=f"Garçom {tag}",
                cargo="garcom",
                email=f"garcom-{tag}-{uuid.uuid4().hex[:6]}@example.com",
                status="ativo",
            )
            db.add(c)
            db.add(user)
            db.flush()
            comanda = Comanda(
                id=f"cmd-{tag}-{uuid.uuid4().hex[:6]}",
                restaurante_id=tenant_id,
                garcom_id=user.id,
                numero_pedido=1,
            )
            db.add(comanda)
            db.flush()
            for idx in range(orders_count):
                db.add(
                    Lancamento(
                        id=f"lanc-{tag}-{idx}-{uuid.uuid4().hex[:6]}",
                        restaurante_id=tenant_id,
                        comanda_id=comanda.id,
                        garcom_id=user.id,
                        origem="caixa",
                        status="pendente",
                    )
                )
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
    tenant_a = _ensure_tenant(f"lgpd-iso-a-{uuid.uuid4().hex[:6]}", "Restaurante Isolamento A")
    tenant_b = _ensure_tenant(f"lgpd-iso-b-{uuid.uuid4().hex[:6]}", "Restaurante Isolamento B")
    prot_a = _seed_synthetic_tenant_data(tenant_a, "isoA", orders_count=2)
    prot_b = _seed_synthetic_tenant_data(tenant_b, "isoB", orders_count=3)

    # 1. Export tenant A and tenant B must be strictly isolated
    export_a = founder_client.get(f"/api/super-admin/lgpd/export/{tenant_a}")
    assert export_a.status_code == 200
    body_a = export_a.json()
    assert body_a["exportScope"] == "partial_administrative_summary"
    assert body_a["isCompleteDataSubjectDump"] is False
    assert body_a["tenant"]["id"] == tenant_a
    protocols_a = [item["protocol"] for item in body_a["legalAcceptances"]]
    assert prot_a in protocols_a
    assert prot_b not in protocols_a
    assert body_a["counts"]["customers"] == 1
    assert body_a["counts"]["orders"] == 2

    export_b = founder_client.get(f"/api/super-admin/lgpd/export/{tenant_b}")
    assert export_b.status_code == 200
    body_b = export_b.json()
    protocols_b = [item["protocol"] for item in body_b["legalAcceptances"]]
    assert prot_b in protocols_b
    assert prot_a not in protocols_b
    assert body_b["counts"]["customers"] == 1
    assert body_b["counts"]["orders"] == 3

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


@pytest.mark.parametrize(
    ("role", "can_manage", "can_export"),
    [("ai_agent", False, False), ("support", True, False),
     ("engineering", True, False), ("founder", True, True)],
)
def test_lgpd_overview_reports_effective_permissions(role, can_manage, can_export):
    _set_admin(role)
    try:
        with TestClient(app) as client:
            overview = client.get("/api/super-admin/lgpd/overview")
            assert overview.status_code == 200
            assert overview.json()["permissions"] == {
                "manageRequests": can_manage,
                "exportSummary": can_export,
            }
    finally:
        app.dependency_overrides.pop(get_current_admin, None)
