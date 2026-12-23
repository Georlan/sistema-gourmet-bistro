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

@pytest.mark.skipif(
    os.getenv("KOMA_PYTEST_USE_EXTERNAL_DATABASE", "false").lower() != "true",
    reason="A projeção de incidentes exige a migração real em PostgreSQL 17 efêmero.",
)
def test_postgres_asaas_incident_window_preserves_open_tenant_alert():
    from datetime import datetime, timedelta, timezone
    from uuid import uuid4

    from app.central_control_models import SuperAdminIncidentState
    from app.database import SessionLocal
    from app.models import Restaurante
    from app.services.incident_service import _diagnose_tenant_incidents
    from app.super_admin_finance_models import SaaSBillingWebhookEvent

    tenant_a, tenant_b = 93111, 93112
    now = datetime.now(timezone.utc)
    open_id, other_id = str(uuid4()), str(uuid4())
    closed_ids = [str(uuid4()) for _ in range(50)]

    def inbox_row(event_id, tenant, received_at):
        return SaaSBillingWebhookEvent(
            id=event_id, restaurante_id=tenant, provider="asaas", provider_event_id=f"qa-{event_id}",
            event_type="PAYMENT_RECEIVED", processing_status="disputed", received_at=received_at,
        )

    def resolved_row(event_id, tenant):
        key = f"saas_asaas_webhook_{event_id}"
        return SuperAdminIncidentState(restaurante_id=tenant, incident_key=key, group_key=key, state="resolved")

    # The CI database bootstrap role seeds the fixtures, then the read uses the
    # actual app role. The transaction rolls everything back, including fixtures.
    with SessionLocal() as db:
        assert 170000 <= int(db.execute(text("SHOW server_version_num")).scalar_one()) < 180000
        db.add_all([Restaurante(id=tenant, nome=f"QA {tenant}", plano="pro", slug=f"qa-incident-{tenant}")
                    for tenant in (tenant_a, tenant_b)])
        db.flush()
        db.add(inbox_row(open_id, tenant_a, now - timedelta(days=3)))
        db.add(inbox_row(other_id, tenant_b, now))
        db.add(resolved_row(open_id, tenant_b))
        db.add_all(inbox_row(event_id, tenant_a, now) for event_id in closed_ids)
        db.add_all(resolved_row(event_id, tenant_a) for event_id in closed_ids)
        db.flush()

        db.execute(text("SET LOCAL ROLE koma_app"))
        db.execute(text("SELECT set_config('app.current_restaurante_id', :tenant, true)"), {"tenant": str(tenant_a)})
        is_superuser, bypass_rls, inbox_rls, state_rls = db.execute(text("""
            SELECT rolsuper, rolbypassrls,
                   row_security_active('koma_internal.saas_billing_webhook_events'),
                   row_security_active('public.super_admin_incident_states')
            FROM pg_roles WHERE rolname = current_user
        """)).one()
        assert (is_superuser, bypass_rls, inbox_rls, state_rls) == (False, False, True, True)
        incidents = _diagnose_tenant_incidents(db, tenant_id=tenant_a, filter_source="asaas_saas")
        assert len(incidents) == 50
        assert {inc.evidence["inbox_id"] for inc in incidents if inc.state == "open"} == {open_id}
        assert other_id not in {inc.evidence["inbox_id"] for inc in incidents}
