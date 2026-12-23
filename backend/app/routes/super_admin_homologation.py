from __future__ import annotations
from ..services.super_admin_rbac import require_super_admin_permission

import os
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..config import settings
from ..services.saas_asaas import SAAS_ASAAS_WEBHOOK_PATH
from ..services.saas_mercadopago import (
    SAAS_MERCADO_PAGO_REQUIRED_WEBHOOK_EVENTS,
    SAAS_MERCADO_PAGO_WEBHOOK_PATH,
)
from .super_admin import get_current_admin

router = APIRouter(prefix="/homologation", tags=["SuperAdmin"])
_HOMOLOGATION_ENVIRONMENTS = {"homologation", "homolog", "staging", "development", "test"}

SAAS_ASAAS_REQUIRED_WEBHOOK_EVENTS = (
    "PAYMENT_CREATED",
    "PAYMENT_CONFIRMED",
    "PAYMENT_RECEIVED",
    "PAYMENT_OVERDUE",
    "PAYMENT_REFUNDED",
)


def _env_flag(name: str, *, default: bool = False) -> bool:
    fallback = "true" if default else "false"
    return os.getenv(name, fallback).strip().lower() == "true"


def _check(
    check_id: str,
    label: str,
    ready: bool,
    detail: str,
    *,
    scope: str,
    configured: bool | None = None,
    verified: bool | None = None,
    verification_status: str | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "id": check_id,
        "label": label,
        "ready": ready,
        "detail": detail,
        "scope": scope,
        "configured": ready if configured is None else configured,
    }
    if verified is not None:
        item["verified"] = verified
    if verification_status is not None:
        item["verificationStatus"] = verification_status
    return item


def _is_production_api_url(url: str) -> bool:
    if not url:
        return False
    normalized = url.strip().lower()
    if "komafood.com.br" in normalized and not any(
        marker in normalized for marker in ("homolog", "staging", "dev", "test")
    ):
        return True
    if any(marker in normalized for marker in ("api.komafood.com.br", "app.komafood.com.br", "central.komafood.com.br")):
        return True
    if ("//prod." in normalized or "//production." in normalized or "api-production.koma" in normalized) and not any(
        marker in normalized for marker in ("homolog", "staging", "dev", "test")
    ):
        return True
    return False


def _public_api_matches_environment(api_url: str, is_homologation: bool) -> tuple[bool, str]:
    if not api_url:
        env_label = "homologação" if is_homologation else "produção"
        return False, f"Bloqueado: defina KOMA_PUBLIC_API_URL explicitamente para o backend de {env_label}"
    normalized = api_url.strip().lower()
    if not (normalized.startswith("http://") or normalized.startswith("https://")):
        return False, f"Bloqueado: KOMA_PUBLIC_API_URL deve iniciar com http:// ou https:// ({api_url})"
    if is_homologation:
        if _is_production_api_url(normalized):
            return False, f"Bloqueado: KOMA_PUBLIC_API_URL aponta para produção ({api_url})"
        valid_homologation = any(
            marker in normalized
            for marker in ("homolog", "staging", "localhost", "127.0.0.1", "railway.app", "test", "dev")
        )
        if not valid_homologation:
            return False, f"Bloqueado: KOMA_PUBLIC_API_URL não corresponde ao backend de homologação ({api_url})"
    else:
        if not normalized.startswith("https://"):
            return False, f"Bloqueado: KOMA_PUBLIC_API_URL deve usar HTTPS em produção ({api_url})"
        if any(marker in normalized for marker in ("localhost", "127.0.0.1", "homolog", "staging")):
            return False, f"Bloqueado: KOMA_PUBLIC_API_URL aponta para ambiente não produtivo ({api_url})"
    return True, f"Configurada: {api_url}"


def _public_app_matches_environment(public_app_url: str, is_homologation: bool) -> bool:
    if not public_app_url:
        return False
    normalized = public_app_url.lower()
    if is_homologation:
        return any(marker in normalized for marker in ("homolog", "staging", "localhost", "127.0.0.1"))
    return normalized.startswith("https://") and not any(
        marker in normalized for marker in ("localhost", "127.0.0.1", "homolog", "staging")
    )


def _resolve_active_provider() -> str:
    raw = (
        os.getenv("KOMA_SAAS_BILLING_PROVIDER")
        or getattr(settings, "KOMA_SAAS_BILLING_PROVIDER", "asaas")
        or "asaas"
    )
    normalized = raw.strip().lower()
    if normalized in {"asaas", "mercado_pago", "manual_pix"}:
        return normalized
    return "asaas"


@router.get("/readiness")
def get_homologation_readiness(
    request: Request,
    admin=Depends(require_super_admin_permission("platform:health:read")),
) -> dict[str, object]:
    """Return non-sensitive operational readiness aligned with the active SaaS billing provider."""
    _ = admin
    environment = os.getenv("ENVIRONMENT", "production").strip().lower() or "production"
    is_homologation = environment in _HOMOLOGATION_ENVIRONMENTS
    active_provider = _resolve_active_provider()

    public_app_url = settings.KOMA_PUBLIC_APP_URL.strip().rstrip("/")
    configured_api_url = settings.KOMA_PUBLIC_API_URL.strip().rstrip("/")
    request_api_url = str(request.base_url).rstrip("/")
    public_api_url = configured_api_url or request_api_url

    checkout_enabled = _env_flag("KOMA_SAAS_CHECKOUT_ENABLED")
    outbox_worker_enabled = _env_flag("ENABLE_OUTBOX_WORKER", default=True) and environment != "test"
    email_ready = bool(
        (settings.RESEND_API_KEY or os.getenv("RESEND_API_KEY", "")).strip()
        and (settings.EMAIL_FROM or os.getenv("EMAIL_FROM", "")).strip()
    )
    owner_email_ready = bool((settings.KOMA_OWNER_EMAIL or os.getenv("KOMA_OWNER_EMAIL", "")).strip())
    telegram_ready = bool(
        os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        and os.getenv("TELEGRAM_CHAT_ID", "").strip()
    )
    admin_alert_ready = owner_email_ready or telegram_ready

    checks: list[dict[str, Any]] = [
        _check(
            "isolated-environment",
            "Ambiente isolado" if is_homologation else "Ambiente de produção",
            True if not is_homologation else is_homologation,
            f"ENVIRONMENT={environment}" if is_homologation else "ENVIRONMENT=production (validação de produção)",
            scope="payment",
        )
    ]

    if active_provider == "asaas":
        asaas_api_key = (os.getenv("KOMA_SAAS_ASAAS_API_KEY") or getattr(settings, "KOMA_SAAS_ASAAS_API_KEY", "") or "").strip()
        asaas_webhook_token = (
            os.getenv("KOMA_SAAS_ASAAS_WEBHOOK_TOKEN")
            or getattr(settings, "KOMA_SAAS_ASAAS_WEBHOOK_TOKEN", "")
            or ""
        ).strip()
        asaas_env = (
            os.getenv("KOMA_SAAS_ASAAS_ENV")
            or getattr(settings, "KOMA_SAAS_ASAAS_ENV", "sandbox")
            or "sandbox"
        ).strip().lower()

        api_key_valid = bool(asaas_api_key)
        api_key_detail = "Configurada" if api_key_valid else "Falta KOMA_SAAS_ASAAS_API_KEY"
        if api_key_valid and not is_homologation and "$aact_hmlg_" in asaas_api_key:
            api_key_valid = False
            api_key_detail = "Bloqueado: chave sandbox Asaas ($aact_hmlg_) não pode ser usada em produção"
        elif api_key_valid and is_homologation and asaas_env == "sandbox" and "$aact_prod_" in asaas_api_key:
            api_key_valid = False
            api_key_detail = "Bloqueado: chave de produção Asaas ($aact_prod_) incompatível com KOMA_SAAS_ASAAS_ENV=sandbox"

        webhook_token_valid = bool(asaas_webhook_token) and (not asaas_api_key or asaas_webhook_token != asaas_api_key)
        webhook_token_detail = (
            "Configurado"
            if webhook_token_valid
            else (
                "Bloqueado: KOMA_SAAS_ASAAS_WEBHOOK_TOKEN não pode ser igual à API key"
                if asaas_webhook_token and asaas_webhook_token == asaas_api_key
                else "Falta KOMA_SAAS_ASAAS_WEBHOOK_TOKEN"
            )
        )

        asaas_env_valid = (asaas_env == "production") if not is_homologation else (asaas_env in {"sandbox", "homologation"})
        asaas_env_detail = (
            f"KOMA_SAAS_ASAAS_ENV={asaas_env}"
            if asaas_env_valid
            else f"Bloqueado: KOMA_SAAS_ASAAS_ENV={asaas_env} incompatível com ENVIRONMENT={environment}"
        )

        webhook_path = SAAS_ASAAS_WEBHOOK_PATH
        required_events = list(SAAS_ASAAS_REQUIRED_WEBHOOK_EVENTS)
        checks.extend(
            [
                _check(
                    "asaas-api-key",
                    "API Key do Asaas",
                    api_key_valid,
                    api_key_detail,
                    scope="payment",
                ),
                _check(
                    "asaas-webhook-token",
                    "Token de webhook Asaas",
                    webhook_token_valid,
                    webhook_token_detail,
                    scope="payment",
                ),
                _check(
                    "asaas-environment",
                    "Ambiente do provedor Asaas",
                    asaas_env_valid,
                    asaas_env_detail,
                    scope="payment",
                ),
            ]
        )
    elif active_provider == "mercado_pago":
        access_token = settings.KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN.strip()
        public_key = settings.KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY.strip()
        webhook_secret = settings.KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET.strip()
        test_credentials_ready = bool(access_token) if is_homologation else bool(access_token and not access_token.startswith("TEST-"))

        access_token_var = "KOMA_SAAS_MERCADO_PAGO_TEST_ACCESS_TOKEN" if is_homologation else "KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN"
        public_key_var = "KOMA_SAAS_MERCADO_PAGO_TEST_PUBLIC_KEY" if is_homologation else "KOMA_SAAS_MERCADO_PAGO_PUBLIC_KEY"
        webhook_secret_var = "KOMA_SAAS_MERCADO_PAGO_TEST_WEBHOOK_SECRET" if is_homologation else "KOMA_SAAS_MERCADO_PAGO_WEBHOOK_SECRET"

        webhook_path = SAAS_MERCADO_PAGO_WEBHOOK_PATH
        required_events = list(SAAS_MERCADO_PAGO_REQUIRED_WEBHOOK_EVENTS)
        checks.extend(
            [
                _check(
                    "mercado-pago-test-access-token",
                    "Access token TEST do Mercado Pago" if is_homologation else "Access token do Mercado Pago",
                    test_credentials_ready,
                    "Credencial TEST isolada configurada" if (is_homologation and test_credentials_ready) else (
                        "Configurado" if test_credentials_ready else f"Falta {access_token_var}"
                    ),
                    scope="payment",
                ),
                _check(
                    "mercado-pago-test-public-key",
                    "Public key TEST do Mercado Pago" if is_homologation else "Public key do Mercado Pago",
                    bool(public_key),
                    "Configurada" if public_key else f"Falta {public_key_var}",
                    scope="payment",
                ),
                _check(
                    "mercado-pago-webhook-secret",
                    "Secret do webhook Mercado Pago",
                    bool(webhook_secret),
                    "Configurado" if webhook_secret else f"Falta {webhook_secret_var}",
                    scope="payment",
                ),
            ]
        )
    else:
        webhook_path = ""
        required_events = []
        checks.append(
            _check(
                "manual-pix-provider",
                "Provedor Pix Manual ativo",
                True,
                "KOMA_SAAS_BILLING_PROVIDER=manual_pix",
                scope="payment",
            )
        )

    webhook_url = f"{public_api_url}{webhook_path}" if webhook_path else ""
    api_url_ready, api_url_detail = _public_api_matches_environment(configured_api_url, is_homologation)
    if api_url_ready and webhook_path and not webhook_url.endswith(webhook_path):
        api_url_ready = False
        api_url_detail = f"Bloqueado: webhook não termina no endpoint SaaS canônico ({webhook_path})"

    app_url_ready = _public_app_matches_environment(public_app_url, is_homologation)
    if is_homologation:
        app_url_label = "Links apontam para homologação"
        app_url_detail = (
            f"Aponta para {public_app_url}"
            if app_url_ready
            else (
                f"Configure KOMA_PUBLIC_APP_URL para o frontend de homologação (atual: {public_app_url})"
                if public_app_url
                else "Configure KOMA_PUBLIC_APP_URL para o frontend de homologação"
            )
        )
        api_url_label = "Backend de homologação (KOMA_PUBLIC_API_URL)"
    else:
        app_url_label = "URL do app público (KOMA_PUBLIC_APP_URL)"
        app_url_detail = (
            f"Configurada para produção: {public_app_url}"
            if app_url_ready
            else (
                f"Bloqueado: KOMA_PUBLIC_APP_URL inválida para produção ({public_app_url})"
                if public_app_url
                else "Configure KOMA_PUBLIC_APP_URL para produção"
            )
        )
        api_url_label = "URL pública da API (KOMA_PUBLIC_API_URL)"

    checks.extend(
        [
            _check(
                "checkout-enabled",
                "Checkout SaaS habilitado",
                checkout_enabled,
                (
                    "KOMA_SAAS_CHECKOUT_ENABLED=true"
                    if checkout_enabled
                    else "Bloqueado: defina KOMA_SAAS_CHECKOUT_ENABLED=true para habilitar o checkout SaaS"
                ),
                scope="payment",
            ),
            _check(
                "manual-release",
                "Política de ativação do trial",
                bool(settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED) if is_homologation else True,
                (
                    "Configurada: pagamento fica em awaiting_release"
                    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED
                    else (
                        "Bloqueado: defina KOMA_SAAS_MANUAL_RELEASE_REQUIRED=true"
                        if is_homologation
                        else "Pronta: trial automático de 7 dias após aceite e implantação essencial"
                    )
                ),
                scope="payment",
            ),
            _check(
                "public-app-url",
                app_url_label,
                app_url_ready,
                app_url_detail,
                scope="payment",
            ),
            _check(
                "public-api-url",
                api_url_label,
                api_url_ready,
                api_url_detail,
                scope="payment",
            ),
            _check(
                "outbox-worker",
                "Worker de notificações",
                outbox_worker_enabled,
                "Configurado: worker ativo" if outbox_worker_enabled else "Bloqueado: defina ENABLE_OUTBOX_WORKER=true",
                scope="delivery",
            ),
            _check(
                "email-provider",
                "E-mail transacional (Resend)",
                email_ready,
                (
                    "Configurado (RESEND_API_KEY + EMAIL_FROM); entrega não verificada ao vivo neste endpoint"
                    if email_ready
                    else "Não configurado: falta RESEND_API_KEY e/ou EMAIL_FROM"
                ),
                scope="delivery",
                configured=email_ready,
                verified=False if email_ready else None,
                verification_status="unverified" if email_ready else "not_configured",
            ),
            _check(
                "admin-alert-channel",
                "Alertas administrativos KÔMA (Telegram / E-mail)",
                admin_alert_ready,
                (
                    "Configurado (Telegram); envio ao vivo não verificado neste endpoint"
                    if telegram_ready
                    else "Configurado (e-mail do operador); envio ao vivo não verificado neste endpoint"
                    if owner_email_ready
                    else "Não configurado: falta TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID ou KOMA_OWNER_EMAIL"
                ),
                scope="delivery",
                configured=admin_alert_ready,
                verified=False if admin_alert_ready else None,
                verification_status="unverified" if admin_alert_ready else "not_configured",
            ),
        ]
    )

    payment_checks = [item for item in checks if item["scope"] == "payment"]
    delivery_checks = [item for item in checks if item["scope"] == "delivery"]
    ready_for_payments = all(bool(item["ready"]) for item in payment_checks)
    ready_for_end_to_end = ready_for_payments and all(bool(item["ready"]) for item in delivery_checks)

    return {
        "environment": environment,
        "environmentMode": "homologation" if is_homologation else "production",
        "billingProvider": active_provider,
        "checkoutEnabled": checkout_enabled,
        "readyForPayments": ready_for_payments,
        "readyForEndToEnd": ready_for_end_to_end,
        "paymentBlockers": [item["id"] for item in payment_checks if not item["ready"]],
        "deliveryBlockers": [item["id"] for item in delivery_checks if not item["ready"]],
        "deliveryVerification": {
            "resend": {
                "configured": email_ready,
                "verified": False if email_ready else None,
                "status": "unverified" if email_ready else "not_configured",
            },
            "telegram": {
                "configured": telegram_ready,
                "verified": False if telegram_ready else None,
                "status": "unverified" if telegram_ready else "not_configured",
            },
        },
        "publicApiUrl": configured_api_url,
        "webhookUrl": webhook_url,
        "webhookPath": webhook_path,
        "requiredWebhookEvents": required_events,
        "publicAppUrl": public_app_url,
        "checks": checks,
    }
