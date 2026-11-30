"""Internal approval is append-only and never opens a customer payment method."""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.database import SessionLocal, engine
from app.routes import super_admin_billing_v5 as routes
from app.services.saas_pricing_catalog import build_checkout_payment_options
from app.super_admin_finance_models import FinanceBase


ENDPOINT = "/api/super-admin/billing/tariff-revisions"


@pytest.fixture
def admin_api():
    if engine.dialect.name == "sqlite":
        FinanceBase.metadata.create_all(bind=engine)
    app = FastAPI()
    app.include_router(routes.router, prefix="/api/super-admin")
    return app


def test_tariff_revision_requires_admin_and_never_modifies_public_quotes(admin_api, monkeypatch):
    today = date(2026, 11, 30)
    monkeypatch.setattr(routes, "tariff_today", lambda: today)
    version = "tariffs-" + uuid4().hex
    draft = {"version": version, "effective_from": today.isoformat(), "reason": "Referência padrão"}
    public_before = build_checkout_payment_options(plan_id="pocket", as_of=today)
    with TestClient(admin_api) as client:
        assert client.get(ENDPOINT).status_code == 401
        assert client.post(ENDPOINT, json=draft).status_code == 401
        assert client.post(f"{ENDPOINT}/{version}/approve", json={"reason": "Revisão"}).status_code == 401
        admin_api.dependency_overrides[routes.get_current_admin] = lambda: {"user": "draft@example.invalid"}
        assert client.post(ENDPOINT, json={**draft, "effective_from": "2026-11-29"}).status_code == 422
        assert client.post(ENDPOINT, json={**draft, "fee": "0"}).status_code == 422
        created = client.post(ENDPOINT, json=draft)
        assert created.status_code == 201
        snapshot = created.json()
        assert snapshot["approval"] is None
        assert snapshot["actor"] == "draft@example.invalid"
        assert snapshot["publication"] == "disabled"
        assert snapshot["offerSnapshot"]["publishable"] is False
        assert client.post(ENDPOINT, json={**draft, "reason": "Sobrescrever"}).status_code == 409

        refs = {rule["id"]: rule for rule in snapshot["tariffSnapshot"]["standard"]}
        assert [(Decimal(refs[rule]["fixed_fee"]), Decimal(refs[rule]["percent_fee"])) for rule in (
            "asaas-pix-dynamic-standard", "asaas-boleto-standard", "asaas-card-1x-standard",
            "asaas-card-2to6x-standard", "asaas-card-7to12x-standard",
        )] == [(Decimal(fixed), Decimal(percent)) for fixed, percent in (
            ("1.59", "0"), ("1.59", "0"), ("0.49", "0.0299"), ("0.49", "0.0349"), ("0.49", "0.0399"),
        )]
        forecasts = snapshot["tariffSnapshot"]["costForecastOnly"]
        assert forecasts and all(rule["is_promotional"] for rule in forecasts)
        quotes = snapshot["offerSnapshot"]["quotes"]
        assert not any(opt["isPromotionalFee"] or "available" in opt for quote in quotes for opt in quote["options"])
        founder = next(quote for quote in quotes if quote["isFounder"])
        assert all(option["totalAmount"] == "79.90" for option in founder["options"])

        admin_api.dependency_overrides[routes.get_current_admin] = lambda: {"user": "approver@example.invalid"}
        review = {"reason": "Validação interna, sem vigência comercial"}
        approved = client.post(f"{ENDPOINT}/{version}/approve", json=review)
        assert approved.status_code == 201
        assert approved.json()["approval"]["actor"] == "approver@example.invalid"
        assert approved.json()["offerSnapshot"] == snapshot["offerSnapshot"]
        assert approved.json()["tariffSnapshot"] == snapshot["tariffSnapshot"]
        assert client.post(f"{ENDPOINT}/{version}/approve", json=review).status_code == 409
        assert client.get(f"{ENDPOINT}/{version}").json() == approved.json()
        assert any(row["version"] == version for row in client.get(ENDPOINT).json()["revisions"])
        assert client.put(f"{ENDPOINT}/{version}", json=draft).status_code == 405
        assert client.delete(f"{ENDPOINT}/{version}").status_code == 405
    assert build_checkout_payment_options(plan_id="pocket", as_of=today) == public_before


def test_only_one_decision_per_effective_date_and_no_backdating(admin_api, monkeypatch):
    today = date(2028, 1, 1)
    monkeypatch.setattr(routes, "tariff_today", lambda: today)
    admin_api.dependency_overrides[routes.get_current_admin] = lambda: {"user": "admin@example.invalid"}
    with TestClient(admin_api) as client:
        for i in range(3):
            effective = today + timedelta(days=int(i == 2))
            response = client.post(ENDPOINT, json={
                "version": f"candidate-{i}", "effective_from": effective.isoformat(), "reason": "Candidata",
            })
            assert response.status_code == 201
        assert client.post(f"{ENDPOINT}/candidate-0/approve", json={"reason": "Primeira"}).status_code == 201
        assert client.post(f"{ENDPOINT}/candidate-1/approve", json={"reason": "Mesmo dia"}).status_code == 409
        assert client.get(f"{ENDPOINT}/candidate-1").json()["approval"] is None
        monkeypatch.setattr(routes, "tariff_today", lambda: today + timedelta(days=2))
        assert client.post(f"{ENDPOINT}/candidate-2/approve", json={"reason": "Retroativa"}).status_code == 409


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="PostgreSQL obrigatório para validar grants e RLS")
def test_postgres_runtime_tariff_grants_are_append_only():
    with SessionLocal() as db:
        for table in ("saas_tariff_revisions", "saas_tariff_approvals"):
            assert db.execute(text(
                "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = CAST(:table AS regclass)"
            ), {"table": f"koma_internal.{table}"}).scalar_one()
            for privilege, granted in (("SELECT", True), ("INSERT", True), ("UPDATE", False), ("DELETE", False)):
                assert db.execute(text("SELECT has_table_privilege('koma_app', :table, :privilege)"),
                                  {"table": f"koma_internal.{table}", "privilege": privilege}).scalar_one() is granted


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="PostgreSQL obrigatório para testar decisões concorrentes")
def test_concurrent_admin_approvals_cannot_double_approve_same_date(admin_api, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    today = date(2029, 1, 1)
    effective = today + timedelta(days=1)
    monkeypatch.setattr(routes, "tariff_today", lambda: today)
    admin_api.dependency_overrides[routes.get_current_admin] = lambda: {"user": "qa@example.invalid"}
    versions = [f"competing-{uuid4().hex}" for _ in range(2)]
    with TestClient(admin_api) as client:
        for version in versions:
            r = client.post(ENDPOINT, json={
                "version": version, "effective_from": effective.isoformat(), "reason": "Teste de decisão",
            })
            assert r.status_code == 201

    barrier = Barrier(2)

    def approve(version):
        with TestClient(admin_api) as client:
            barrier.wait(timeout=5)
            return client.post(f"{ENDPOINT}/{version}/approve", json={"reason": "Aprovação concorrente"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(approve, versions))
    assert sorted(r.status_code for r in results) == [201, 409]
    winner = next(r.json()["version"] for r in results if r.status_code == 201)
    with TestClient(admin_api) as client:
        before = client.get(ENDPOINT, params={"effective_on": today.isoformat()}).json()
        assert before["referenceVersion"] not in versions
        on_date = client.get(ENDPOINT, params={"effective_on": effective.isoformat()}).json()
        assert on_date["referenceVersion"] == winner
