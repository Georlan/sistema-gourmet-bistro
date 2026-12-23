"""Rolling back new issuance must not abandon preexisting provider invoices."""
from contextlib import nullcontext

import pytest

from app import database
from app.services import direct_pix_billing_worker as worker, saas_asaas_billing


@pytest.mark.parametrize("cutover,auto,enabled,issue_scope,expected_reconcile,expected_issue", [
    ("false", "true", "true", "900001", [900001, 900002], []),
    ("true", "false", "true", "", [900002], []),
    ("true", "true", "true", "900001", [900001, 900002], [900001]),
    ("true", "true", "false", "900001", [], []),
])
def test_reconciliation_is_independent_of_emission_cutover(
    monkeypatch, cutover, auto, enabled, issue_scope, expected_reconcile, expected_issue,
):
    monkeypatch.setenv("DIRECT_PIX_BILLING_TENANT_IDS", "")
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_TENANT_IDS", issue_scope)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_RECONCILIATION_TENANT_IDS", "900002,invalid,0")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_CUTOVER_ENABLED", cutover)
    monkeypatch.setenv("KOMA_SAAS_AUTO_BILLING_ENABLED", auto)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENABLED", enabled)
    monkeypatch.setattr(database, "SessionLocal", lambda: nullcontext(object()))
    monkeypatch.setattr(database, "tenant_session_scope", lambda db, tenant: nullcontext())

    reconciled, issued = [], []
    monkeypatch.setattr(worker, "reconcile_tenant_invoices", lambda db, tenant, **kw: reconciled.append(tenant))

    def issue(db, tenant, *, dry_run, **kw):
        assert not dry_run
        issued.append(tenant)
        return {"action": "emitted"}

    monkeypatch.setattr(saas_asaas_billing, "process_auto_billing_for_tenant", issue)
    worker.sweep()
    assert reconciled == expected_reconcile
    assert issued == expected_issue
