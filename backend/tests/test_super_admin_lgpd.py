"""Testes focais do painel LGPD do Super Admin com isolamento por tenant."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.database import SessionLocal
from app.models import Restaurante
from app.routes.super_admin import get_current_admin


@pytest.fixture()
def admin_client():
    app.dependency_overrides[get_current_admin] = lambda: {
        "sub": "founder-test",
        "email": "founder@test.local",
        "role": "founder",
        "is_super_admin": True,
    }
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


def test_lgpd_requires_authentication():
    with TestClient(app) as client:
        res = client.get("/api/super-admin/lgpd/overview")
        assert res.status_code in (401, 403)


def test_lgpd_overview_request_and_scoped_export(admin_client: TestClient):
    tenant_a = _ensure_tenant("lgpd-synth-a", "Restaurante Sintético A")
    tenant_b = _ensure_tenant("lgpd-synth-b", "Restaurante Sintético B")

    overview = admin_client.get("/api/super-admin/lgpd/overview")
    assert overview.status_code == 200
    body = overview.json()
    assert body["isolation"]["rlsScopedRuntime"] is True
    assert body["retentionPolicies"]["contractEvidenceYears"] == 5
    assert len(body["suppliersDpa"]) >= 5

    req_res = admin_client.post(
        "/api/super-admin/lgpd/requests",
        json={
            "tenant_id": tenant_a,
            "request_type": "export",
            "subject_type": "owner",
            "reason": "Solicitação sintética de portabilidade art. 18 LGPD",
        },
    )
    assert req_res.status_code == 201
    assert req_res.json()["tenantId"] == tenant_a

    export_res = admin_client.get(f"/api/super-admin/lgpd/export/{tenant_a}")
    assert export_res.status_code == 200
    exp_body = export_res.json()
    assert exp_body["tenant"]["id"] == tenant_a
    assert exp_body["tenant"]["id"] != tenant_b

    missing = admin_client.get("/api/super-admin/lgpd/export/99999999")
    assert missing.status_code == 404
