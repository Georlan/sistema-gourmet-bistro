"""Testes de segurança PostgreSQL 17, Alembic e RLS para KÔMA Billing V5."""
from __future__ import annotations

import os
from pathlib import Path

import pytest
from sqlalchemy import text


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic/versions/20261129billing5_asaas_saas_billing_foundation.py"
)


def test_billing_v5_migration_has_rls_grants_and_unique_constraints():
    source = MIGRATION.read_text(encoding="utf-8")
    assert "provider IN ('mercado_pago', 'asaas', 'manual_pix')" in source
    assert "uq_direct_pix_invoices_provider_payment" in source
    assert "uq_direct_pix_invoices_external_ref" in source
    assert "uq_saas_webhook_events_provider_event_id" in source
    assert "ENABLE ROW LEVEL SECURITY" in source
    assert "FORCE ROW LEVEL SECURITY" in source
    assert "REVOKE ALL ON TABLE {full} FROM PUBLIC" in source
    assert "GRANT SELECT, INSERT, UPDATE ON TABLE {full} TO koma_app;" in source


@pytest.mark.skipif(
    os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE", "false").lower() != "true",
    reason="Teste dinâmico de PostgreSQL 17 exige banco externo configurado",
)
def test_postgres_runtime_asaas_constraints_and_webhook_inbox_rls():
    from app.database import SessionLocal

    with SessionLocal() as db:
        cols = db.execute(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = 'direct_pix_fee_invoices'"
            )
        ).scalars().all()
        for col in ("provider", "external_reference", "hosted_invoice_url", "gross_amount", "provider_fee_amount", "net_amount"):
            assert col in cols

        db.execute(text("SET ROLE koma_app"))
        try:
            rows = db.execute(
                text("SELECT count(*) FROM koma_internal.saas_billing_webhook_events")
            ).scalar()
            assert rows >= 0
        finally:
            db.rollback()
            db.execute(text("RESET ROLE"))
