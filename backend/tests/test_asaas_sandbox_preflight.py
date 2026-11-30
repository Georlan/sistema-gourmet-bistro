"""The Sandbox prerequisite check must never emit a provider charge."""
import sys

import httpx
import pytest

from scripts import verify_asaas_sandbox as script


CALLBACK = "https://billing-qa.example" + script.SAAS_ASAAS_WEBHOOK_PATH


def configure(monkeypatch, args):
    monkeypatch.setenv("ENVIRONMENT", "testing")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "sandbox")
    monkeypatch.setattr(sys, "argv", ["verify_asaas_sandbox.py", *args])


def service(handler):
    return script.SaasAsaasService(
        enabled=True,
        asaas_env="sandbox",
        api_key="synthetic-sandbox-api",
        webhook_token="different-synthetic-webhook-token",
        transport=httpx.MockTransport(handler),
    )


def test_preflight_checks_only_sandbox_webhook_registry(monkeypatch, capsys):
    configure(monkeypatch, ["--preflight", "--webhook-url", CALLBACK])
    requested = []

    def handle(request):
        requested.append((request.method, request.url.host, request.url.path))
        if request.url.params["offset"] == "0":
            return httpx.Response(200, json={"data": [], "hasMore": True})
        return httpx.Response(
            200,
            json={
                "data": [{
                    "url": CALLBACK,
                    "enabled": True,
                    "interrupted": False,
                    "events": sorted(script._REQUIRED_WEBHOOK_EVENTS),
                    "authToken": "never-print-provider-secret",
                }],
                "hasMore": False,
            },
        )

    asaas = service(handle)
    monkeypatch.setattr(script, "SaasAsaasService", lambda: asaas)

    assert script.main() == 0
    assert requested == [("GET", "api-sandbox.asaas.com", "/v3/webhooks")] * 2
    receipt = capsys.readouterr()
    assert "Ainda não prova entrega" in receipt.out
    assert "never-print-provider-secret" not in receipt.out + receipt.err


@pytest.mark.parametrize("override", [
    {"url": "https://wrong.example" + script.SAAS_ASAAS_WEBHOOK_PATH},
    {"enabled": False},
    {"interrupted": True},
    {"events": ["PAYMENT_RECEIVED"]},
])
def test_preflight_fails_closed_on_wrong_webhook(monkeypatch, override):
    configure(monkeypatch, ["--preflight", "--webhook-url", CALLBACK])
    hook = {
        "url": CALLBACK,
        "enabled": True,
        "interrupted": False,
        "events": sorted(script._REQUIRED_WEBHOOK_EVENTS),
    } | override
    asaas = service(lambda request: httpx.Response(200, json={"data": [hook]}))
    monkeypatch.setattr(script, "SaasAsaasService", lambda: asaas)
    assert script.main() == 2


def test_preflight_rejects_production_before_network(monkeypatch):
    configure(monkeypatch, ["--preflight", "--webhook-url", CALLBACK])
    monkeypatch.setenv("ENVIRONMENT", "production")
    asaas = service(lambda request: pytest.fail("network is prohibited"))
    monkeypatch.setattr(script, "SaasAsaasService", lambda: asaas)
    assert script.main() == 2


def test_provider_smoke_rejects_real_tenant_before_network(monkeypatch):
    configure(monkeypatch, [])
    monkeypatch.setenv("KOMA_SANDBOX_SYNTHETIC_TENANT_ID", "6")
    asaas = service(lambda request: pytest.fail("network is prohibited"))
    monkeypatch.setattr(script, "SaasAsaasService", lambda: asaas)
    assert script.main() == 2
