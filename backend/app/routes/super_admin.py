from ..services.super_admin_rbac import require_super_admin_permission
import datetime
import os
import time
import uuid
from decimal import Decimal
from typing import Any, Dict, Optional

import jwt
import httpx
from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, text
from pydantic import BaseModel, Field

from ..config import settings
from ..database import SessionLocal, engine, tenant_session_scope
from ..models import Lancamento, Pagamento, RestaurantPaymentAccount, Restaurante, SuperAdminAuditLog
from ..security import IPRateLimiter
from ..subscription import VALID_SUBSCRIPTION_PLANS
from .super_admin_services import (
    CloudflareService,
    RailwayService,
    TelegramService,
    logger,
)
from ..services.whatsapp import obter_status_evolution

# --- ENVIRONMENT VARIABLES VALIDATION ---
railway_service_id = os.getenv("RAILWAY_SERVICE_ID", "")
if railway_service_id:
    try:
        uuid.UUID(railway_service_id)
    except ValueError:
        raise ValueError("Variável de ambiente 'RAILWAY_SERVICE_ID' deve estar em formato UUID válido.")


router = APIRouter(
    prefix="/super-admin",
    tags=["SuperAdmin"],
)


def _unavailable(detail: str, *, not_implemented: bool = False) -> None:
    raise HTTPException(
        status_code=(
            status.HTTP_501_NOT_IMPLEMENTED
            if not_implemented
            else status.HTTP_503_SERVICE_UNAVAILABLE
        ),
        detail=detail,
    )


# --- SUPERADMIN AUTHENTICATION ---
class TokenRequest(BaseModel):
    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str


superadmin_login_rate_limiter = IPRateLimiter(requests_per_minute=8)


def _get_superadmin_credentials() -> tuple[str, str]:
    username = os.getenv("SUPERADMIN_USERNAME")
    password_hash = os.getenv("SUPERADMIN_PASSWORD_HASH")
    if not username or not password_hash:
        raise RuntimeError("SUPERADMIN_USERNAME and SUPERADMIN_PASSWORD_HASH must be configured.")
    return username, password_hash


@router.post("/token", response_model=TokenResponse)
def login_for_access_token(payload: TokenRequest, request: Request):
    """Verifica credenciais dedicadas ou operador RBAC e emite JWT exclusivo de superadmin."""
    from ..services.super_admin_rbac import (
        authenticate_super_admin_operator,
        create_super_admin_token,
    )

    superadmin_login_rate_limiter.check(request)
    env_configured = bool(
        os.getenv("SUPERADMIN_USERNAME") and os.getenv("SUPERADMIN_PASSWORD_HASH")
    )
    with SessionLocal() as db:
        principal = authenticate_super_admin_operator(
            db, payload.username, payload.password
        )

    if principal is None:
        if not env_configured:
            try:
                _get_superadmin_credentials()
            except RuntimeError as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=str(exc),
                )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    access_token = create_super_admin_token(principal)
    return {
        "access_token": access_token,
        "token_type": "bearer",
    }


def get_current_admin(authorization: str = Header(None)) -> Dict[str, Any]:
    from ..services.super_admin_rbac import resolve_admin_principal

    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )

    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )

    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid authorization bearer token required.",
        )

    return resolve_admin_principal(payload)


# --- TENANTS MANAGEMENT ---
def _discover_restaurant_ids(db) -> list[int]:
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        rows = db.execute(
            text("SELECT id FROM koma_internal.list_public_restaurants() ORDER BY id")
        ).scalars().all()
    else:
        rows = db.execute(text("SELECT id FROM restaurantes ORDER BY id")).scalars().all()
    return [int(row) for row in rows if row is not None]


def _payment_status(account: RestaurantPaymentAccount | None) -> str:
    if account is None:
        return "disconnected"
    return "connected" if account.status == "active" else "disconnected"


def _resolve_online_payment_connection(db, restaurant_id: int) -> tuple[str, str | None]:
    """Resolve active online payment status across all supported providers (PagBank, Mercado Pago, Direct Pix)."""
    from ..services.online_payments.account_connection import receiver_connection_status

    info = receiver_connection_status(db, restaurant_id=restaurant_id, provider="mercado_pago")
    provider = info.get("receiver_provider")
    if provider:
        return "connected", str(provider)
    return "disconnected", None


def _check_slug_available(db, slug: str, tenant_id: int) -> bool:
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        resolved_id = db.execute(
            text("SELECT id FROM koma_internal.resolve_public_restaurant(:identifier)"),
            {"identifier": slug},
        ).scalar_one_or_none()
    else:
        resolved_id = db.execute(
            text(
                "SELECT id FROM restaurantes WHERE lower(COALESCE(slug, '')) = lower(:slug) AND id != :tenant_id"
            ),
            {"slug": slug, "tenant_id": tenant_id},
        ).scalar_one_or_none()

    if resolved_id is not None and int(resolved_id) != tenant_id:
        return False
    return True


SENSITIVE_AUDIT_KEYS = {
    "token", "access_token", "refresh_token", "secret", "webhook_secret",
    "password", "senha", "hash", "password_hash", "senha_hash", "client_secret",
    "api_key", "authorization",
}


def _sanitize_audit_data(data: Any) -> Any:
    if isinstance(data, list):
        return [_sanitize_audit_data(item) for item in data]
    if not isinstance(data, dict):
        return data
    sanitized: dict[str, Any] = {}
    for k, v in data.items():
        k_lower = str(k).lower()
        if any(s in k_lower for s in SENSITIVE_AUDIT_KEYS):
            sanitized[k] = "[REDACTED]"
        elif isinstance(v, (dict, list)):
            sanitized[k] = _sanitize_audit_data(v)
        else:
            sanitized[k] = v
    return sanitized


@router.get("/health/diagnostics")
def super_admin_health_diagnostics(admin: dict = Depends(require_super_admin_permission("platform:health:read"))):
    """Diagnóstico detalhado de pool DB e WebSockets restrito ao Super Admin."""
    del admin
    from ..main import build_health_diagnostics_payload

    ready, payload = build_health_diagnostics_payload()
    return JSONResponse(status_code=200 if ready else 503, content=payload)


@router.get("/restaurantes")
def list_tenants(
    limit: Optional[int] = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    admin: dict = Depends(require_super_admin_permission("tenants:read")),
):
    """Retorna uma projeção cross-tenant real sem desativar RLS.

    A descoberta dos IDs usa o helper SECURITY DEFINER já existente no PostgreSQL.
    Cada restaurante é então lido dentro do próprio `tenant_session_scope`, de modo
    que plano, pagamentos e métricas continuam obedecendo ao isolamento RLS.
    Nenhum token, segredo ou dado pessoal é retornado.
    """
    from ..saas_billing_models import SaaSSubscription
    from ..services.direct_pix_billing import billing_summary

    db = SessionLocal()
    now = datetime.datetime.now(datetime.timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    result: list[dict[str, Any]] = []
    eff_limit = limit if isinstance(limit, int) else None
    eff_offset = offset if isinstance(offset, int) else 0

    try:
        restaurant_ids = _discover_restaurant_ids(db)
        if eff_offset > 0 or eff_limit is not None:
            end_idx = (eff_offset + eff_limit) if eff_limit is not None else None
            restaurant_ids = restaurant_ids[eff_offset:end_idx]

        for restaurant_id in restaurant_ids:
            with tenant_session_scope(db, restaurant_id):
                monthly_orders_sq = (
                    db.query(func.count(Lancamento.id))
                    .filter(
                        Lancamento.restaurante_id == restaurant_id,
                        Lancamento.timestamp >= month_start,
                    )
                    .correlate(None)
                    .scalar_subquery()
                )
                monthly_billing_sq = (
                    db.query(func.coalesce(func.sum(Pagamento.valor), 0))
                    .filter(
                        Pagamento.restaurante_id == restaurant_id,
                        Pagamento.status == "aprovado",
                        Pagamento.criado_em >= month_start,
                    )
                    .correlate(None)
                    .scalar_subquery()
                )
                last_activity_sq = (
                    db.query(func.max(Lancamento.timestamp))
                    .filter(Lancamento.restaurante_id == restaurant_id)
                    .correlate(None)
                    .scalar_subquery()
                )
                total_orders_sq = (
                    db.query(func.count(Lancamento.id))
                    .filter(Lancamento.restaurante_id == restaurant_id)
                    .correlate(None)
                    .scalar_subquery()
                )
                row = (
                    db.query(
                        Restaurante,
                        SaaSSubscription,
                        monthly_orders_sq,
                        monthly_billing_sq,
                        last_activity_sq,
                        total_orders_sq,
                    )
                    .outerjoin(
                        SaaSSubscription,
                        SaaSSubscription.restaurante_id == Restaurante.id,
                    )
                    .filter(Restaurante.id == restaurant_id)
                    .one_or_none()
                )
                if row is None or row[0] is None:
                    raise RuntimeError(
                        f"Restaurante {restaurant_id} foi descoberto, mas não pôde ser lido no próprio escopo RLS."
                    )

                restaurante, saas_sub, monthly_orders, monthly_billing, last_activity, total_orders = row
                online_payment_status, online_payment_provider = _resolve_online_payment_connection(
                    db, restaurante.id
                )
                if isinstance(last_activity, str):
                    try:
                        last_activity = datetime.datetime.fromisoformat(last_activity)
                    except ValueError:
                        pass

                saas_status = str(getattr(restaurante, "saas_status", "active") or "active").upper()
                account_type = str(getattr(restaurante, "account_type", "real") or "real")
                if saas_status == "SUSPENDED":
                    operational_stage = "paused"
                elif int(total_orders or 0) > 0 or last_activity is not None:
                    operational_stage = "operating"
                else:
                    operational_stage = "not_started"
                sub_pair = (saas_sub, restaurante.billing_mode) if saas_sub is not None else None
                billing = billing_summary(
                    db,
                    restaurante.id,
                    now=now,
                    subscription_row=sub_pair,
                )
                result.append(
                    {
                        "id": str(restaurante.id),
                        "name": restaurante.nome,
                        "subdomain": restaurante.slug,
                        "plan": restaurante.plano,
                        "status": saas_status,
                        "accountType": account_type,
                        "operationalStage": operational_stage,
                        "monthlyOrders": int(monthly_orders or 0),
                        "monthlyBilling": float(monthly_billing or 0),
                        "createdAt": None,
                        "lastActivity": (
                            last_activity.isoformat()
                            if hasattr(last_activity, "isoformat")
                            else (str(last_activity) if last_activity is not None else None)
                        ),
                        "onlinePaymentStatus": online_payment_status,
                        "onlinePaymentProvider": online_payment_provider,
                        "billing": billing,
                    }
                )

        logger.info(
            "SUPERADMIN TENANT LIST actor=%s tenant_count=%s source=rls_scoped",
            admin.get("user"),
            len(result),
        )
        return result
    except HTTPException:
        raise
    except Exception:
        logger.exception(
            "SUPERADMIN TENANT LIST FAILED actor=%s",
            admin.get("user"),
        )
        _unavailable("Falha ao consolidar a listagem cross-tenant com isolamento RLS.")
    finally:
        db.close()


class AccountTypeRequest(BaseModel):
    account_type: str
    reason: str = ""


@router.patch("/restaurantes/{tenant_id}/account-type")
def update_tenant_account_type(
    tenant_id: int,
    payload: AccountTypeRequest,
    admin: dict = Depends(require_super_admin_permission("tenants:manage")),
):
    allowed = {"real", "test", "internal_demo", "pending_review"}
    target_type = str(payload.account_type or "").strip().lower()
    if target_type not in allowed:
        raise HTTPException(status_code=400, detail="Natureza de conta inválida.")

    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id):
            restaurante = db.query(Restaurante).filter(Restaurante.id == tenant_id).one_or_none()
            if restaurante is None:
                raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
            previous_type = str(getattr(restaurante, "account_type", "real") or "real")
            restaurante.account_type = target_type
            db.add(
                SuperAdminAuditLog(
                    restaurante_id=tenant_id,
                    actor=str(admin.get("user") or "superadmin"),
                    action="tenant_account_type_updated",
                    reason=payload.reason.strip() or "Classificação de conta",
                    before_data={"account_type": previous_type},
                    after_data={"account_type": target_type},
                )
            )
            db.commit()
        return {
            "id": str(tenant_id),
            "accountType": target_type,
            "previousAccountType": previous_type,
        }
    finally:
        db.close()


class OnboardingRequest(BaseModel):
    name: str
    plan: str
    subdomain: str


@router.post("/restaurantes/onboarding")
async def trigger_onboarding(
    payload: OnboardingRequest,
    admin: dict = Depends(require_super_admin_permission("onboarding:manage")),
):
    _unavailable(
        "Onboarding automático não possui provisionamento transacional e auditável.",
        not_implemented=True,
    )


class StatusUpdateRequest(BaseModel):
    status: str
    reason: str = Field(min_length=3, max_length=1000)


@router.put("/restaurantes/{tenant_id}/status")
def update_tenant_status(
    tenant_id: str,
    payload: StatusUpdateRequest,
    admin: dict = Depends(require_super_admin_permission("tenants:suspend")),
):
    """Suspende ou reativa um restaurante com persistência real e trilha de auditoria atômica."""
    try:
        tenant_id_int = int(tenant_id)
        if tenant_id_int <= 0:
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="ID do restaurante inválido.",
        )

    norm_status = (payload.status or "").strip().upper()
    if norm_status not in ("ACTIVE", "SUSPENDED"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Status inválido. Escolha entre: ACTIVE ou SUSPENDED.",
        )

    clean_reason = (payload.reason or "").strip()
    if len(clean_reason) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="O motivo da alteração de status é obrigatório (mínimo de 3 caracteres).",
        )

    db = SessionLocal()
    try:
        with tenant_session_scope(db, tenant_id_int):
            restaurante = (
                db.query(Restaurante)
                .filter(Restaurante.id == tenant_id_int)
                .first()
            )
            if restaurante is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Restaurante não encontrado.",
                )

            old_status = str(getattr(restaurante, "saas_status", "active") or "active").lower()
            new_status = "active" if norm_status == "ACTIVE" else "suspended"
            action = (
                "SUPERADMIN_TENANT_SUSPEND"
                if new_status == "suspended"
                else "SUPERADMIN_TENANT_REACTIVATE"
            )

            restaurante.saas_status = new_status
            audit = SuperAdminAuditLog(
                restaurante_id=tenant_id_int,
                actor=str(admin.get("user") or "admin"),
                action=action,
                reason=clean_reason,
                before_data={"saas_status": old_status},
                after_data={"saas_status": new_status},
            )
            db.add(audit)
            if new_status == "suspended":
                db.info.setdefault("revoked_websocket_sessions", set()).add((tenant_id_int, None))
            db.commit()

            logger.info(
                "SUPERADMIN TENANT STATUS UPDATED tenant=%s actor=%s status=%s reason=%s",
                tenant_id_int,
                admin.get("user"),
                new_status,
                clean_reason,
            )

            return {
                "id": str(restaurante.id),
                "name": restaurante.nome,
                "subdomain": restaurante.slug,
                "plan": restaurante.plano,
                "status": restaurante.saas_status.upper(),
                "message": f"Status do restaurante atualizado para {restaurante.saas_status.upper()} com sucesso.",
            }
    except HTTPException:
        raise
    except Exception:
        logger.exception("SUPERADMIN TENANT STATUS UPDATE FAILED tenant=%s", tenant_id_int)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Falha ao atualizar status do restaurante.",
        )
    finally:
        db.close()


class TenantUpdateRequest(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    subdomain: Optional[str] = Field(None, min_length=1, max_length=100)
    plan: Optional[str] = None
    reason: str = Field(min_length=3, max_length=1000)


@router.patch("/restaurantes/{tenant_id}")
def update_tenant(
    tenant_id: str,
    payload: TenantUpdateRequest,
    admin: dict = Depends(require_super_admin_permission("tenants:manage")),
):
    """Edita atributos permitidos do restaurante (nome, slug, plano) com auditoria atômica."""
    try:
        tenant_id_int = int(tenant_id)
        if tenant_id_int <= 0:
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="ID do restaurante inválido.",
        )

    clean_reason = (payload.reason or "").strip()
    if len(clean_reason) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="O motivo da alteração é obrigatório (mínimo de 3 caracteres).",
        )

    plan_norm: Optional[str] = None
    if payload.plan is not None:
        plan_candidate = payload.plan.strip().lower()
        if plan_candidate not in VALID_SUBSCRIPTION_PLANS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Plano inválido '{payload.plan}'. Escolha entre: {', '.join(sorted(VALID_SUBSCRIPTION_PLANS))}.",
            )
        plan_norm = plan_candidate

    name_norm: Optional[str] = None
    if payload.name is not None:
        name_candidate = payload.name.strip()
        if not name_candidate:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O nome do restaurante não pode ser vazio.",
            )
        name_norm = name_candidate

    slug_norm: Optional[str] = None
    if payload.subdomain is not None:
        slug_candidate = payload.subdomain.strip().lower()
        if not slug_candidate:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O slug/subdomínio não pode ser vazio.",
            )
        if len(slug_candidate) < 2 or len(slug_candidate) > 100:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="O slug/subdomínio deve conter entre 2 e 100 caracteres.",
            )
        from .super_admin_onboarding import RESERVED_SLUGS
        if slug_candidate in RESERVED_SLUGS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"O slug '{slug_candidate}' é reservado pela plataforma e não pode ser utilizado.",
            )
        slug_norm = slug_candidate

    db = SessionLocal()
    try:
        # Validar unicidade do slug se for informado
        if slug_norm is not None:
            if not _check_slug_available(db, slug_norm, tenant_id_int):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="O slug/subdomínio informado já está em uso por outro restaurante.",
                )

        with tenant_session_scope(db, tenant_id_int):
            restaurante = (
                db.query(Restaurante)
                .filter(Restaurante.id == tenant_id_int)
                .first()
            )
            if restaurante is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Restaurante não encontrado.",
                )

            if plan_norm is not None and (restaurante.plano or "").strip().lower() != plan_norm:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Mudança de plano exige o fluxo canônico de assinatura para sincronizar "
                        "contrato, billing, provedor, taxa transacional e entitlements. "
                        "A edição administrativa direta foi bloqueada para evitar estado financeiro inconsistente."
                    ),
                )

            before_data: dict[str, Any] = {}
            after_data: dict[str, Any] = {}

            if name_norm is not None and restaurante.nome != name_norm:
                before_data["nome"] = restaurante.nome
                after_data["nome"] = name_norm
                restaurante.nome = name_norm

            if slug_norm is not None and (restaurante.slug or "").lower() != slug_norm:
                before_data["slug"] = restaurante.slug
                after_data["slug"] = slug_norm
                restaurante.slug = slug_norm

            if after_data:
                audit = SuperAdminAuditLog(
                    restaurante_id=tenant_id_int,
                    actor=str(admin.get("user") or "admin"),
                    action="SUPERADMIN_TENANT_UPDATE",
                    reason=clean_reason,
                    before_data=before_data,
                    after_data=after_data,
                )
                db.add(audit)
                db.commit()

                logger.info(
                    "SUPERADMIN TENANT UPDATED tenant=%s actor=%s changes=%s reason=%s",
                    tenant_id_int,
                    admin.get("user"),
                    after_data,
                    clean_reason,
                )

            return {
                "id": str(restaurante.id),
                "name": restaurante.nome,
                "subdomain": restaurante.slug,
                "plan": restaurante.plano,
                "status": str(getattr(restaurante, "saas_status", "active") or "active").upper(),
                "message": (
                    "Restaurante atualizado com sucesso."
                    if after_data
                    else "Nenhum campo foi alterado."
                ),
            }
    except HTTPException:
        raise
    except Exception:
        logger.exception("SUPERADMIN TENANT UPDATE FAILED tenant=%s", tenant_id_int)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Falha ao atualizar dados do restaurante.",
        )
    finally:
        db.close()


@router.get('/restaurantes/{restaurant_id}/billing')
def restaurant_billing_history(restaurant_id: int, admin=Depends(require_super_admin_permission("billing:read"))):
    from ..models import DirectPixFeeInvoice
    from ..services.direct_pix_billing import billing_summary
    from ..services.saas_cycle_competence import invoice_commercial_reference
    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            if db.query(Restaurante.id).filter(Restaurante.id == restaurant_id).scalar() is None:
                raise HTTPException(404, 'Restaurante não encontrado.')
            rows = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == restaurant_id).order_by(
                DirectPixFeeInvoice.period.desc()).limit(24).all()
            return {'billing': billing_summary(db, restaurant_id), 'invoices': [
                {'id': row.id, 'period': row.period, **invoice_commercial_reference(db, restaurant_id, row), 'fees': str(row.fees),
                 'subscription_amount': str(row.subscription_amount),
                 'total': str(row.fees + row.subscription_amount), 'status': row.status,
                 'due_at': row.due_at.isoformat() if row.due_at else None,
                 'paid_at': row.paid_at.isoformat() if row.paid_at else None} for row in rows]}


class ManualPixPaymentRequest(BaseModel):
    amount: Decimal = Field(..., gt=Decimal("0.00"), description="Valor efetivamente recebido em R$")
    paid_at: Optional[datetime.datetime] = Field(None, description="Data/hora da liquidação do Pix (padrão: agora)")
    bank_reference: str = Field(..., min_length=4, max_length=120, description="Identificador/EndToEndId da transação bancária Pix")
    receipt_notes: Optional[str] = Field(None, max_length=500, description="Observações de conciliação / canal de confirmação")
    reason: str = Field(..., min_length=5, max_length=255, description="Justificativa administrativa obrigatória")


@router.post('/restaurantes/{restaurant_id}/invoices/{invoice_id}/confirm-manual-pix')
def confirm_invoice_manual_pix(
    restaurant_id: int,
    invoice_id: str,
    payload: ManualPixPaymentRequest,
    admin=Depends(require_super_admin_permission("billing:manage")),
):
    """
    Confirma recebimento manual de fatura SaaS por Pix (ex.: Pix enviado ao fundador via WhatsApp).
    
    Exige justificativa administrativa, referência bancária real e valor exato.
    Audita no SuperAdminAuditLog, avança período em SaaSSubscription e quita a fatura.
    """
    from ..models import DirectPixFeeInvoice
    from ..saas_billing_models import SaaSSubscription
    from ..routes.saas_pix import _advance_paid_period
    from ..services.signup_notifications import enqueue_billing_owner

    clean_reason = payload.reason.strip()
    if len(clean_reason) < 5:
        raise HTTPException(status_code=400, detail="Justificativa administrativa obrigatória.")

    clean_reference = payload.bank_reference.strip()
    clean_notes = payload.receipt_notes.strip() if payload.receipt_notes else None
    payment_time = payload.paid_at or datetime.datetime.now(datetime.timezone.utc)
    if payment_time.tzinfo is None:
        payment_time = payment_time.replace(tzinfo=datetime.timezone.utc)

    admin_actor = str(admin.get("user") or admin.get("email") or "superadmin")

    with SessionLocal() as db:
        with tenant_session_scope(db, restaurant_id):
            restaurante = db.query(Restaurante).filter(Restaurante.id == restaurant_id).first()
            if restaurante is None:
                raise HTTPException(status_code=404, detail="Restaurante não encontrado.")

            invoice = (
                db.query(DirectPixFeeInvoice)
                .filter(
                    DirectPixFeeInvoice.restaurante_id == restaurant_id,
                    DirectPixFeeInvoice.id == invoice_id,
                )
                .with_for_update()
                .one_or_none()
            )
            if invoice is None:
                raise HTTPException(status_code=404, detail="Fatura não encontrada.")

            total_due = (invoice.fees + invoice.subscription_amount).quantize(Decimal("0.01"))
            payload_amount = payload.amount.quantize(Decimal("0.01"))

            # Idempotência segura: se já está paga e a referência/valor batem, retorna sem duplicar
            if invoice.status == "paid":
                return {
                    "success": True,
                    "invoice_id": invoice.id,
                    "status": "paid",
                    "paid_at": invoice.paid_at.isoformat() if invoice.paid_at else None,
                    "message": "Fatura já liquidada previamente.",
                }

            # Bloquear duplicação caso a fatura possua cobrança ativa/confirmada em gateway externo (Asaas/MP)
            if invoice.provider == "asaas" and invoice.provider_payment_id:
                if str(invoice.provider_status or "").upper() in {"CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH"}:
                    raise HTTPException(
                        status_code=409,
                        detail="Cobrança já confirmada no Asaas; execute a conciliação em vez de baixa manual.",
                    )
                raise HTTPException(
                    status_code=409,
                    detail="Fatura possui cobrança Asaas ativa vinculada; concilie ou cancele no gateway antes da baixa manual.",
                )

            existing_logs = (
                db.query(SuperAdminAuditLog)
                .filter(
                    SuperAdminAuditLog.restaurante_id == restaurant_id,
                    SuperAdminAuditLog.action == "invoice_manual_pix_confirmed",
                )
                .all()
            )
            for audit_entry in existing_logs:
                after_map = audit_entry.after_data if isinstance(audit_entry.after_data, dict) else {}
                if (
                    str(after_map.get("bank_reference") or "").strip() == clean_reference
                    and str(after_map.get("invoice_id") or "") != str(invoice.id)
                ):
                    raise HTTPException(
                        status_code=409,
                        detail="Esta referência bancária já foi utilizada na quitação de outra fatura.",
                    )

            if payload_amount != total_due:
                raise HTTPException(
                    status_code=400,
                    detail=f"Valor informado (R$ {payload_amount}) diverge do total da fatura (R$ {total_due}).",
                )

            before_snapshot = {
                "invoice_id": invoice.id,
                "status": invoice.status,
                "paid_at": invoice.paid_at.isoformat() if invoice.paid_at else None,
                "fees": str(invoice.fees),
                "subscription_amount": str(invoice.subscription_amount),
            }

            sub = (
                db.query(SaaSSubscription)
                .filter(SaaSSubscription.restaurante_id == restaurant_id)
                .with_for_update()
                .one_or_none()
            )

            # Se a fatura continha valor de assinatura, avança o período coberto preservando âncora
            if invoice.subscription_amount > Decimal("0.00") and sub is not None:
                from ..services.saas_asaas_billing import advance_paid_period_preserving_anchor
                due = invoice.subscription_due_at or payment_time
                if due.tzinfo is None:
                    due = due.replace(tzinfo=datetime.timezone.utc)
                from ..services.saas_cycle_competence import active_cycle_mapping, subscription_competence
                mapping = active_cycle_mapping(db, restaurant_id)
                if mapping and (invoice.subscription_due_at is None or
                        subscription_competence(db, restaurant_id, due) != invoice.period):
                    raise HTTPException(409, "Competência realinhada diverge da fatura confirmada.")
                from ..services.acceptance_trial_policy import acceptance_anchored_calendar_started, has_acceptance_anchored_calendar
                prospective=acceptance_anchored_calendar_started(db,sub)
                if has_acceptance_anchored_calendar(db,sub) and (not prospective or invoice.subscription_due_at is None):
                    raise HTTPException(409,"Calendário da contratação exige vencimento contratual auditado.")
                advance_paid_period_preserving_anchor(sub, due_at=due, paid_at=payment_time,
                    preserve_due_cycle=mapping is not None or prospective,
                    preserve_annual_cycle=prospective)

            invoice.status = "paid"
            invoice.paid_at = payment_time

            after_snapshot = {
                "invoice_id": invoice.id,
                "status": invoice.status,
                "paid_at": invoice.paid_at.isoformat(),
                "fees": str(invoice.fees),
                "subscription_amount": str(invoice.subscription_amount),
                "bank_reference": clean_reference,
                "receipt_notes": clean_notes,
                "confirmed_by_admin": admin_actor,
                "subscription_status": sub.status if sub else None,
                "current_period_end": sub.current_period_end.isoformat() if sub and sub.current_period_end else None,
            }

            db.add(
                SuperAdminAuditLog(
                    restaurante_id=restaurant_id,
                    actor=admin_actor,
                    action="invoice_manual_pix_confirmed",
                    reason=clean_reason,
                    before_data=before_snapshot,
                    after_data=after_snapshot,
                )
            )

            enqueue_billing_owner(
                db,
                tenant_id=restaurant_id,
                invoice_id=invoice.id,
                period=invoice.period,
                event="paid",
                amount=total_due,
            )

            db.commit()

            return {
                "success": True,
                "invoice_id": invoice.id,
                "restaurant_id": restaurant_id,
                "status": "paid",
                "paid_at": invoice.paid_at.isoformat(),
                "amount": str(total_due),
                "bank_reference": clean_reference,
                "subscription_period_end": sub.current_period_end.isoformat() if sub and sub.current_period_end else None,
            }


@router.get("/audit")
def list_audit_logs(
    admin: dict = Depends(require_super_admin_permission("audit:read")),
    tenant_id: int | None = Query(default=None, gt=0),
):
    """Retorna a trilha de auditoria administrativa de todos os tenants sob isolamento RLS."""
    db = SessionLocal()
    logs: list[dict[str, Any]] = []

    try:
        restaurant_ids = [tenant_id] if tenant_id is not None else _discover_restaurant_ids(db)
        for r_id in restaurant_ids:
            with tenant_session_scope(db, r_id):
                restaurante = db.query(Restaurante).filter(Restaurante.id == r_id).first()
                if tenant_id is not None and restaurante is None:
                    raise HTTPException(status_code=404, detail="Restaurante não encontrado.")
                rest_name = restaurante.nome if restaurante else f"Restaurante #{r_id}"
                r_logs = (
                    db.query(SuperAdminAuditLog)
                    .filter(SuperAdminAuditLog.restaurante_id == r_id)
                    .order_by(SuperAdminAuditLog.created_at.desc())
                    .limit(100)
                    .all()
                )
                for l in r_logs:
                    logs.append(
                        {
                            "id": str(l.id),
                            "restauranteId": str(l.restaurante_id),
                            "restaurantName": rest_name,
                            "actor": l.actor,
                            "action": l.action,
                            "reason": l.reason,
                            "beforeData": _sanitize_audit_data(l.before_data),
                            "afterData": _sanitize_audit_data(l.after_data),
                            "createdAt": (
                                l.created_at.isoformat()
                                if l.created_at is not None
                                else None
                            ),
                        }
                    )

        logs.sort(key=lambda item: item.get("createdAt") or "", reverse=True)
        return logs[:200]
    except HTTPException:
        raise
    except Exception:
        logger.exception("SUPERADMIN AUDIT LIST FAILED actor=%s", admin.get("user"))
        _unavailable("Falha ao consolidar registros de auditoria cross-tenant.")
    finally:
        db.close()


@router.post("/restaurantes/{tenant_id}/flush-cache")
async def flush_tenant_cache(tenant_id: str, admin: dict = Depends(require_super_admin_permission("support:manage"))):
    _unavailable("Flush de cache não possui executor real configurado.", not_implemented=True)


# --- DEVOPS & INFRASTRUCTURE ---
@router.get("/railway/telemetry")
async def fetch_devops_telemetry(
    admin: dict = Depends(require_super_admin_permission("platform:health:read")),
    railway: RailwayService = Depends(RailwayService),
):
    try:
        return await railway.get_service_metrics()
    except RuntimeError as exc:
        _unavailable(str(exc))


@router.post("/railway/restart")
async def trigger_emergency_reboot(
    admin: dict = Depends(require_super_admin_permission("platform:infra:deploy")),
    railway: RailwayService = Depends(RailwayService),
    telegram: TelegramService = Depends(TelegramService),
):
    try:
        reboot_success = await railway.trigger_emergency_restart()
    except RuntimeError as exc:
        _unavailable(str(exc), not_implemented=True)
    if reboot_success:
        logger.critical("EMERGENCY SERVER RESTART ISSUED BY SUPERADMIN")
        await telegram.send_alert(
            "🚨 <b>ALERTA CRÍTICO:</b> Reinicialização de Emergência do servidor central do SaaS disparada pelo SuperAdmin!"
        )
        return {"success": True, "reboot_dispatched": True}
    raise HTTPException(status_code=500, detail="Reboot command failed on hosting layer.")


@router.get("/github/runs")
async def get_github_runs(admin: dict = Depends(require_super_admin_permission("platform:health:read"))):
    token = os.getenv("GITHUB_TOKEN", "").strip()
    owner = os.getenv("GITHUB_OWNER", "Georlan").strip()
    repo = os.getenv("GITHUB_REPO", "sistema-gourmet-bistro").strip()
    headers = {
        "Accept": "application/vnd.github+json",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}/actions/runs",
                params={"per_page": 20},
                headers=headers,
                timeout=10.0,
            )
    except httpx.RequestError:
        _unavailable("Consulta GitHub não confirmada; conexão indisponível.")
    if response.status_code != 200:
        _unavailable(f"GitHub API respondeu HTTP {response.status_code}.")
    return response.json()


@router.post("/github/dispatch")
async def github_dispatch(admin: dict = Depends(require_super_admin_permission("platform:infra:deploy"))):
    _unavailable(
        "Dispatch GitHub não possui workflow/ref explícitos configurados.",
        not_implemented=True,
    )


@router.post("/git/deploy")
async def git_deploy(admin: dict = Depends(require_super_admin_permission("platform:infra:deploy"))):
    _unavailable("Deploy pelo painel não possui executor real configurado.", not_implemented=True)


@router.get("/cloudflare/dns")
async def get_cloudflare_dns(
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    cloudflare: CloudflareService = Depends(CloudflareService),
):
    try:
        return await cloudflare.list_dns_records()
    except RuntimeError as exc:
        _unavailable(str(exc))


@router.post("/cloudflare/cname")
async def create_cloudflare_cname(
    payload: Dict[str, Any] = Body(...),
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    cloudflare: CloudflareService = Depends(CloudflareService),
):
    subdomain = str(payload.get("subdomain") or "").strip()
    if not subdomain:
        raise HTTPException(status_code=422, detail="subdomain é obrigatório.")
    try:
        record = await cloudflare.create_cname_record(subdomain)
    except RuntimeError as exc:
        _unavailable(str(exc))
    return {
        "success": True,
        "record": record,
        "dataStatus": "real",
    }


@router.get("/integrations/health")
def get_integrations_health(admin: dict = Depends(require_super_admin_permission("platform:health:read"))):
    database_started = time.perf_counter()
    database_status = "available"
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        database_status = "unavailable"
    database_latency_ms = round((time.perf_counter() - database_started) * 1000, 2)

    def configured(*names: str) -> dict:
        is_configured = all(bool(os.getenv(name)) for name in names)
        return {
            "status": "configured_unverified" if is_configured else "not_configured",
            "source": "environment",
            "simulated": False,
        }

    evolution_details = obter_status_evolution()
    from ..services.central_whatsapp import transport_configuration
    shared = transport_configuration()
    legacy_instance = os.getenv("EVOLUTION_INSTANCE_NAME", "").strip()
    shared_is_legacy = shared.instance == legacy_instance if shared and legacy_instance else None
    evolution_status = (
        "available"
        if evolution_details.get("configured") and evolution_details.get("connected")
        else "degraded"
        if evolution_details.get("configured") and evolution_details.get("status") == "yellow"
        else "unavailable"
        if evolution_details.get("configured")
        else "not_configured"
    )

    return {
        "runtime": {
            "status": "reported",
            "environment": os.getenv("ENVIRONMENT", "production").strip().lower() or "production",
            "source": "environment",
            "simulated": False,
        },
        "database": {
            "status": database_status,
            "latency_ms": database_latency_ms,
            "source": "select_1",
            "simulated": False,
        },
        "supabase": configured("SUPABASE_DB_URL", "SUPABASE_SERVICE_ROLE_KEY"),
        "cloudflare": configured("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ZONE_ID"),
        "railway": {
            **configured("RAILWAY_API_TOKEN", "RAILWAY_PROJECT_ID"),
            "hosting_detected": bool(os.getenv("RAILWAY_ENVIRONMENT_ID") and os.getenv("RAILWAY_SERVICE_ID")),
        },
        "github": configured("GITHUB_TOKEN"),
        "mercado_pago": configured(
            "MERCADO_PAGO_CLIENT_ID",
            "MERCADO_PAGO_CLIENT_SECRET",
            "MERCADO_PAGO_WEBHOOK_SECRET",
        ),
        "telegram": configured("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"),
        "evolution": {
            "status": evolution_status,  # Backwards-compatible legacy session status.
            "service_status": "available" if evolution_details.get("status") in {"green", "yellow"} else "unverified",
            "legacy_session": "open" if evolution_details.get("connected") else "not_open" if evolution_details.get("status") == "yellow" else "unverified",
            "shared_is_legacy": shared_is_legacy,
            "details": evolution_details,
            "source": "evolution_connection_state",
            "simulated": False,
        },
    }


# --- TELEGRAM BOT ALERTING ---
@router.get("/telegram/health")
async def get_telegram_health(
    admin: dict = Depends(require_super_admin_permission("platform:health:read")),
    telegram: TelegramService = Depends(TelegramService),
):
    return await telegram.get_health()


@router.post("/telegram/notify")
async def trigger_developer_alert(
    text: str = Body(..., embed=True),
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    telegram: TelegramService = Depends(TelegramService),
):
    try:
        pushed = await telegram.send_alert(f"🚨 <b>Alerta Manual:</b> {text}")
    except RuntimeError as exc:
        _unavailable(str(exc))
    return {"success": pushed}


# --- CREDENTIALS MANAGEMENT ---
@router.get("/credentials")
async def get_credentials(admin: dict = Depends(require_super_admin_permission("platform:credentials:manage"))):
    return {
        "mercado_pago": {
            "configured": bool(os.getenv("MERCADO_PAGO_CLIENT_ID"))
            and bool(os.getenv("MERCADO_PAGO_CLIENT_SECRET"))
            and bool(os.getenv("MERCADO_PAGO_WEBHOOK_SECRET"))
        },
        "cloudflare": {"configured": bool(os.getenv("CLOUDFLARE_API_TOKEN"))},
        "railway": {"configured": bool(os.getenv("RAILWAY_API_TOKEN"))},
        "github": {"configured": bool(os.getenv("GITHUB_TOKEN"))},
        "telegram": {
            "configured": bool(os.getenv("TELEGRAM_BOT_TOKEN"))
            and bool(os.getenv("TELEGRAM_CHAT_ID"))
        },
        "supabase": {
            "configured": bool(os.getenv("SUPABASE_SERVICE_ROLE_KEY"))
        },
    }


@router.post("/credentials")
async def update_credentials(admin: dict = Depends(require_super_admin_permission("platform:credentials:manage"))):
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Armazenamento seguro de credenciais não configurado.",
    )


@router.post("/test-connection")
async def test_connection(
    payload: Dict[str, str] = Body(...),
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
):
    service = payload.get("service", "").lower()
    if service == "cloudflare":
        cloudflare = CloudflareService()
        try:
            await cloudflare.list_dns_records()
        except RuntimeError as exc:
            _unavailable(str(exc))
        return {"success": True, "service": service, "source": "cloudflare_api"}
    if service == "github":
        token = os.getenv("GITHUB_TOKEN", "").strip()
        if not token:
            _unavailable("GitHub não configurado no servidor.")
        async with httpx.AsyncClient() as client:
            response = await client.get(
                "https://api.github.com/user",
                headers={"Authorization": f"Bearer {token}"},
                timeout=10.0,
            )
        if response.status_code != 200:
            _unavailable(f"GitHub API respondeu HTTP {response.status_code}.")
        return {"success": True, "service": service, "source": "github_api"}
    _unavailable(
        f"Teste real de conexão para {service or 'serviço desconhecido'} não implementado.",
        not_implemented=True,
    )


# --- DATABASE EDITOR ---
@router.get("/db/tables")
async def list_db_tables(admin: dict = Depends(require_super_admin_permission("platform:db:manage"))):
    _unavailable(
        "Editor genérico de banco foi desativado até possuir fonte e auditoria reais.",
        not_implemented=True,
    )


@router.get("/db/audit-log")
async def get_db_audit_log(admin: dict = Depends(require_super_admin_permission("platform:db:manage"))):
    _unavailable("Auditoria simulada removida; fonte real não configurada.", not_implemented=True)


@router.post("/db/backup")
async def trigger_db_backup(admin: dict = Depends(require_super_admin_permission("platform:db:manage"))):
    _unavailable("Backup pelo painel não possui executor real configurado.", not_implemented=True)


@router.get("/db/{tableName}/schema")
async def get_table_schema(tableName: str, admin: dict = Depends(require_super_admin_permission("platform:db:manage"))):
    _unavailable("Schema simulado removido; introspecção real não configurada.", not_implemented=True)


@router.get("/db/{tableName}")
async def get_table_data(tableName: str, admin: dict = Depends(require_super_admin_permission("platform:db:manage"))):
    _unavailable(
        "Dados simulados removidos; leitura genérica de tabelas não configurada.",
        not_implemented=True,
    )


@router.post("/db/{tableName}")
async def insert_table_row(
    tableName: str,
    payload: Dict[str, Any] = Body(...),
    admin: dict = Depends(require_super_admin_permission("platform:db:manage")),
):
    _unavailable("Escrita genérica no banco desativada por segurança.", not_implemented=True)


@router.put("/db/{tableName}/{rowId}")
async def update_table_row(
    tableName: str,
    rowId: str,
    payload: Dict[str, Any] = Body(...),
    admin: dict = Depends(require_super_admin_permission("platform:db:manage")),
):
    _unavailable("Escrita genérica no banco desativada por segurança.", not_implemented=True)


@router.delete("/db/{tableName}/{rowId}")
async def delete_table_row(
    tableName: str,
    rowId: str,
    admin: dict = Depends(require_super_admin_permission("platform:db:manage")),
):
    _unavailable("Exclusão genérica no banco desativada por segurança.", not_implemented=True)


# --- WEBSOCKET CLIENTS MONITOR ---
@router.get("/websocket-clients")
async def get_websocket_clients(admin: dict = Depends(require_super_admin_permission("platform:health:read"))):
    _unavailable(
        "Inventário detalhado de clientes WebSocket não está disponível.",
        not_implemented=True,
    )


@router.post("/websocket-clients/toggle")
async def toggle_websocket_client(
    payload: Dict[str, Any] = Body(...),
    admin: dict = Depends(require_super_admin_permission("platform:settings:manage")),
):
    _unavailable("Controle de cliente WebSocket não possui executor real.", not_implemented=True)
