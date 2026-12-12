from __future__ import annotations

import importlib.util
import os
import sys
from types import SimpleNamespace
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
    monkeypatch.setenv("ENABLE_OUTBOX_WORKER", "true")
    monkeypatch.setenv("RUN_MIGRATIONS_ON_STARTUP", "true")

    def assert_no_worker_or_migrations():
        assert os.environ["ENABLE_OUTBOX_WORKER"] == "false"
        assert os.environ["RUN_MIGRATIONS_ON_STARTUP"] == "false"

    monkeypatch.setattr(verifier, "_assert_disposable_backend_qa", assert_no_worker_or_migrations)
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


def test_backend_mode_requires_postgres(verifier, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["verify_journey_0311_sandbox.py", "--mode", "backend-qa"])
    monkeypatch.setattr(
        verifier, "_run_preflight", lambda: {"database_postgres": False, "qa_test_email": "owner@example.invalid"}
    )
    monkeypatch.setattr(verifier, "_run_journey_b_backend", lambda **_: pytest.fail("must require PostgreSQL"))
    with pytest.raises(SystemExit, match="PostgreSQL"):
        verifier.main()


def test_invite_proof_cannot_be_replayed(verifier, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["verify_journey_0311_sandbox.py", "--mode", "external-invite-qa"])
    monkeypatch.setenv("KOMA_JORNADA_B_SINGLE_INVITE", "yes")
    monkeypatch.setattr(verifier, "_run_preflight", lambda: pytest.fail("must stop before preflight"))
    assert verifier.main() == 2
    assert "48453392778" in capsys.readouterr().err


def _local_settings(monkeypatch, **overrides):
    url = "postgresql://test@127.0.0.1:5433/koma_jornada_b_test"
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    data = {
        "DATABASE_URL": url,
        "RESEND_API_KEY": "",
        "KOMA_SAAS_ASAAS_API_KEY": "",
        "KOMA_SAAS_ASAAS_ENABLED": False,
        "KOMA_SAAS_AUTO_BILLING_ENABLED": False,
    }
    data.update(overrides)
    monkeypatch.setitem(sys.modules, "app.config", SimpleNamespace(settings=SimpleNamespace(**data)))


@pytest.mark.parametrize("setting,value", [
    ("RESEND_API_KEY", "fake-key"),
    ("KOMA_SAAS_ASAAS_API_KEY", "fake-key"),
    ("KOMA_SAAS_ASAAS_ENABLED", True),
    ("KOMA_SAAS_AUTO_BILLING_ENABLED", True),
    ("DATABASE_URL", "sqlite:///:memory:"),
])
def test_local_runner_requires_effective_offline_configuration(verifier, monkeypatch, setting, value):
    _local_settings(monkeypatch, **{setting: value})
    with pytest.raises(SystemExit, match="credenciais"):
        verifier._assert_disposable_backend_qa()


@pytest.mark.parametrize("env,url", [
    ("development", "postgresql://test@127.0.0.1:5433/koma_jornada_b_test"),
    ("test", "postgresql://test@127.0.0.1:5433/koma_app"),
    ("test", "postgresql://test@db.example.invalid:5433/koma_jornada_b_test"),
    ("test", "postgresql://test@127.0.0.1:5433/koma_jornada_b_test?application_name=qa"),
])
def test_local_runner_rejects_non_disposable_targets(verifier, monkeypatch, env, url):
    monkeypatch.setenv("ENVIRONMENT", env)
    monkeypatch.setenv("DATABASE_URL", url)
    with pytest.raises(SystemExit, match="BLOQUEADO"):
        verifier._assert_disposable_backend_qa()


def test_local_runner_accepts_designated_loopback_without_provider_config(verifier, monkeypatch):
    _local_settings(monkeypatch)
    verifier._assert_disposable_backend_qa()


@pytest.mark.parametrize("tenant,owner,expected", [(88, "qa-owner", True), (99, "qa-owner", False), (88, "other", False)])
def test_backend_evidence_requires_owner_and_tenant_from_activation(verifier, tenant, owner, expected):
    class Client:
        def post(self, url, **kwargs):
            assert url == "/auth/ativar"
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"usuario": {"restaurante_id": tenant, "id": owner}, "access_token": "synthetic"},
            )

        def get(self, url, *, headers):
            assert expected and url == "/caixa/configuracoes"
            assert headers == {"Authorization": "Bearer synthetic"}
            return SimpleNamespace(status_code=200)

    assert verifier._activate(Client(), "owner@example.invalid", "synthetic-invite", 88, "qa-owner") is expected
