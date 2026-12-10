from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest


@pytest.fixture
def verifier():
    path = Path(__file__).resolve().parents[1] / "scripts" / "verify_journey_0311_sandbox.py"
    spec = importlib.util.spec_from_file_location("verify_journey_0311_sandbox", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("providers_configured", [False, True])
def test_full_mode_cannot_report_homologation_or_run_provider_calls(
    verifier, monkeypatch, capsys, providers_configured
):
    monkeypatch.setattr(sys, "argv", ["verify_journey_0311_sandbox.py", "--mode", "full"])
    monkeypatch.setattr(
        verifier,
        "_run_preflight",
        lambda: {
            "database_postgres": True,
            "asaas_key_configured": providers_configured,
            "resend_configured": providers_configured,
            "qa_test_email": "owner@example.invalid",
        },
    )

    def unexpected(**kwargs):
        pytest.fail("full must stop before invoking the mutating workflow")

    monkeypatch.setattr(verifier, "_run_journey_b_backend", unexpected)
    assert verifier.main() != 0
    assert "convite" in capsys.readouterr().err


def test_backend_mode_labels_partial_evidence(verifier, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["verify_journey_0311_sandbox.py", "--mode", "backend-qa"])
    monkeypatch.setattr(
        verifier, "_run_preflight", lambda: {"database_postgres": True, "qa_test_email": "owner@example.invalid"}
    )
    monkeypatch.setattr(verifier, "_run_journey_b_backend", lambda **_: {"owner_activated_from_database_token": True})
    assert verifier.main() == 0
    output = capsys.readouterr().out
    assert "backend_only" in output
    assert "'mailbox_delivery_verified': False" in output
    assert "'asaas_customer_link_verified': False" in output


def test_backend_mode_requires_postgres(verifier, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["verify_journey_0311_sandbox.py", "--mode", "backend-qa"])
    monkeypatch.setattr(
        verifier, "_run_preflight", lambda: {"database_postgres": False, "qa_test_email": "owner@example.invalid"}
    )
    monkeypatch.setattr(verifier, "_run_journey_b_backend", lambda **_: pytest.fail("must require PostgreSQL"))
    assert verifier.main() != 0
    assert "PostgreSQL" in capsys.readouterr().err
