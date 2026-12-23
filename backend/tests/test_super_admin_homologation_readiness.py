import json

from starlette.requests import Request

from app.config import settings
from app.routes.super_admin_homologation import get_homologation_readiness


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/super-admin/homologation/readiness",
            "root_path": "",
            "scheme": "https",
            "query_string": b"",
            "headers": [],
            "client": ("127.0.0.1", 12345),
            "server": ("api-homologacao.koma.test", 443),
        }
    )


def test_readiness_reports_complete_homologation_without_exposing_secrets(monkeypatch):
    access_token = "TEST-super-secret-token"
    public_key = "TEST-public-key"
    webhook_secret = "webhook-super-secret"
    resend_key = "re_super_secret"

    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setenv("ENABLE_OUTBOX_WORKER", "true")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "test-bot-token")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "owner-chat")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", access_token)
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", public_key)
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", webhook_secret)
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://api-homologacao.example.test")
    monkeypatch.setattr(settings, "RESEND_API_KEY", resend_key)
    monkeypatch.setattr(settings, "EMAIL_FROM", "KOMA <noreply@example.test>")
    monkeypatch.setattr(settings, "KOMA_OWNER_EMAIL", "owner@example.test")
 
    result = get_homologation_readiness(_request(), admin={"user": "qa"})

    assert result["readyForPayments"] is True
    assert result["readyForEndToEnd"] is True
    assert result["paymentBlockers"] == []
    assert result["deliveryBlockers"] == []
    check_ids = {item["id"] for item in result["checks"]}
    assert "admin-alert-channel" in check_ids
    assert "whatsapp-automation" not in check_ids
    assert "owner-whatsapp" not in check_ids
    assert result["publicApiUrl"] == "https://api-homologacao.example.test"
    assert result["webhookPath"] == "/api/integrations/saas-billing/mercado-pago/webhook"
    assert result["webhookUrl"] == "https://api-homologacao.example.test/api/integrations/saas-billing/mercado-pago/webhook"
    assert result["webhookUrl"].endswith("/api/integrations/saas-billing/mercado-pago/webhook")
    assert "subscription_authorized_payment" in result["requiredWebhookEvents"]
    assert "payment" in result["requiredWebhookEvents"]
    assert "subscription_preapproval" in result["requiredWebhookEvents"]

    serialized = json.dumps(result)
    for secret in (access_token, public_key, webhook_secret, resend_key):
        assert secret not in serialized


def test_readiness_turns_missing_manual_release_and_checkout_into_payment_blockers(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "false")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "TEST-token")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "TEST-public")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "secret")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", False)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})

    assert result["readyForPayments"] is False
    assert "checkout-enabled" in result["paymentBlockers"]
    assert "manual-release" in result["paymentBlockers"]
    assert "public-api-url" in result["paymentBlockers"]
    assert result["webhookUrl"].endswith("/api/integrations/saas-billing/mercado-pago/webhook")


def test_readiness_allows_auto_trial_in_production_when_manual_release_is_false(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "production")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", "asaas_key_test")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "asaas_wh_test")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", False)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://app.komafood.com.br")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://sistema-gourmet-bistro-production.up.railway.app")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    checks = {item["id"]: item for item in result["checks"]}
    assert checks["manual-release"]["ready"] is True
    assert "trial automático de 7 dias" in checks["manual-release"]["detail"]
    assert "manual-release" not in result["paymentBlockers"]


def test_readiness_explicitly_names_missing_environment_variables(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "false")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert "KOMA_SAAS_MERCADO_PAGO_TEST_ACCESS_TOKEN" in details["mercado-pago-test-access-token"]
    assert "KOMA_SAAS_MERCADO_PAGO_TEST_PUBLIC_KEY" in details["mercado-pago-test-public-key"]
    assert "KOMA_SAAS_MERCADO_PAGO_TEST_WEBHOOK_SECRET" in details["mercado-pago-webhook-secret"]
    assert "KOMA_SAAS_CHECKOUT_ENABLED=true" in details["checkout-enabled"]
    assert "KOMA_PUBLIC_APP_URL" in details["public-app-url"]
    assert "KOMA_PUBLIC_API_URL" in details["public-api-url"]


def test_readiness_blocks_when_public_api_url_is_missing(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "TEST-token")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "TEST-public")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "secret")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert result["readyForPayments"] is False
    assert "public-api-url" in result["paymentBlockers"]
    assert "KOMA_PUBLIC_API_URL" in details["public-api-url"]
    assert result["webhookUrl"].endswith("/api/integrations/saas-billing/mercado-pago/webhook")


def test_readiness_blocks_when_public_api_url_points_to_production(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "TEST-token")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "TEST-public")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "secret")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://api.komafood.com.br")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert result["readyForPayments"] is False
    assert "public-api-url" in result["paymentBlockers"]
    assert "produção" in details["public-api-url"].lower()


def test_readiness_blocks_when_public_api_url_does_not_match_homologation(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "TEST-token")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "TEST-public")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "secret")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://arbitrary-unrelated-domain.com")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert result["readyForPayments"] is False
    assert "public-api-url" in result["paymentBlockers"]
    assert "não corresponde ao backend de homologação" in details["public-api-url"].lower()


def test_readiness_accepts_app_usr_test_token_in_homologation(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "homologation")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "mercado_pago")
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN", "APP_USR-test-token")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY", "APP_USR-test-public")
    monkeypatch.setattr(settings, "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET", "secret")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://frontend-homologacao.example.test")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://api-homologacao.example.test")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert "mercado-pago-test-access-token" not in result["paymentBlockers"]
    assert details["mercado-pago-test-access-token"] == "Credencial TEST isolada configurada"


def test_readiness_defaults_to_asaas_in_production_without_mp_false_positives(monkeypatch):
    asaas_key = "$aact_prod_super_secret_key"
    asaas_wh = "wh_asaas_super_secret"
    monkeypatch.delenv("KOMA_SAAS_BILLING_PROVIDER", raising=False)
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_ENV", "production")
    monkeypatch.setenv("KOMA_SAAS_ASAAS_API_KEY", asaas_key)
    monkeypatch.setenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", asaas_wh)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "true")
    monkeypatch.setenv("ENABLE_OUTBOX_WORKER", "true")
    monkeypatch.setenv("RESEND_API_KEY", "re_live_secret")
    monkeypatch.setenv("EMAIL_FROM", "KOMA <noreply@komafood.com.br>")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "bot-token")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "12345")
    monkeypatch.setattr(settings, "KOMA_SAAS_MANUAL_RELEASE_REQUIRED", True)
    monkeypatch.setattr(settings, "KOMA_PUBLIC_APP_URL", "https://app.komafood.com.br")
    monkeypatch.setattr(settings, "KOMA_PUBLIC_API_URL", "https://api.komafood.com.br")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    serialized = json.dumps(result)

    assert result["billingProvider"] == "asaas"
    assert result["environmentMode"] == "production"
    assert result["readyForPayments"] is True
    assert result["paymentBlockers"] == []
    assert result["webhookPath"] == "/api/integrations/saas-billing/asaas/webhook"
    assert "Mercado Pago" not in serialized
    assert "KOMA_SAAS_MERCADO_PAGO" not in serialized
    assert "homologação" not in json.dumps(
        [c for c in result["checks"] if c["id"] in {"public-app-url", "public-api-url"}],
        ensure_ascii=False,
    ).lower()
    assert asaas_key not in serialized
    assert asaas_wh not in serialized

    delivery_checks = {c["id"]: c for c in result["checks"] if c["scope"] == "delivery"}
    assert delivery_checks["email-provider"]["configured"] is True
    assert delivery_checks["email-provider"]["verified"] is False
    assert delivery_checks["email-provider"]["verificationStatus"] == "unverified"
    assert "tudo pronto" not in delivery_checks["email-provider"]["detail"].lower()
    assert delivery_checks["admin-alert-channel"]["configured"] is True
    assert delivery_checks["admin-alert-channel"]["verified"] is False
    assert "tudo pronto" not in delivery_checks["admin-alert-channel"]["detail"].lower()


def test_readiness_asaas_reports_missing_asaas_vars_never_mp(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("KOMA_SAAS_BILLING_PROVIDER", "asaas")
    monkeypatch.delenv("KOMA_SAAS_ASAAS_API_KEY", raising=False)
    monkeypatch.delenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", raising=False)
    monkeypatch.setenv("KOMA_SAAS_CHECKOUT_ENABLED", "false")
    monkeypatch.setattr(settings, "KOMA_SAAS_ASAAS_API_KEY", "")
    monkeypatch.setattr(settings, "KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "")

    result = get_homologation_readiness(_request(), admin={"user": "qa"})
    details = {item["id"]: str(item["detail"]) for item in result["checks"]}

    assert "asaas-api-key" in result["paymentBlockers"]
    assert "asaas-webhook-token" in result["paymentBlockers"]
    assert "checkout-enabled" in result["paymentBlockers"]
    assert "KOMA_SAAS_ASAAS_API_KEY" in details["asaas-api-key"]
    assert "KOMA_SAAS_ASAAS_WEBHOOK_TOKEN" in details["asaas-webhook-token"]
    assert "mercado-pago-test-access-token" not in details


