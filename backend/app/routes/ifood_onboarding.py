"""Rotas do onboarding iFood (dois caminhos).

- Público pré-tenant: ``POST /api/ifood-onboarding/requests`` e retomada por
  ``X-Resume-Token`` (só hashes são guardados; nunca pedir senha do iFood;
  senha do admin KÔMA só como hash bcrypt, nunca retornada).
- Restaurante existente: ``GET/POST /api/integracoes/canais/ifood/onboarding``
  com ``configuracoes:administrar`` no escopo do tenant.
- Operador: ``GET /api/super-admin/ifood-onboarding`` e transições com
  ``platform:integrations:manage`` e evidência obrigatória.
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import UUID4, BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import current_restaurante_id, get_db, require_tenant_id, tenant_session_scope
from ..models import Usuario
from ..security import IPRateLimiter, require_permission
from ..services import ifood_onboarding as service
from ..services.ifood_preparation_preview import PreparationManifest, preview_preparation
from ..services.super_admin_rbac import require_super_admin_permission


class _PrivateValidationRoute(APIRoute):
    """O 422 padrão pode conter o formulário inteiro, inclusive a senha."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                raise HTTPException(
                    status_code=422, detail="Confira os campos da solicitação.",
                    headers={"Cache-Control": "no-store"},
                ) from None

        return handle


def _require_pre_tenant():
    # O ORM preenche restaurante_id em inserts com contexto de tenant.
    # Nunca transformar uma solicitação pública em vínculo de sessão.
    if current_restaurante_id.get():
        raise HTTPException(status_code=409, detail="Use Integrações no painel da loja.")


public_router = APIRouter(
    prefix="/api/ifood-onboarding",
    tags=["Onboarding iFood"],
    dependencies=[Depends(_require_pre_tenant)],
    route_class=_PrivateValidationRoute,
)
tenant_router = APIRouter(
    prefix="/api/integracoes/canais/ifood/onboarding", tags=["Integrações Canais"]
)
admin_router = APIRouter(prefix="/ifood-onboarding", tags=["SuperAdmin"])

_public_create_rate_limiter = IPRateLimiter(requests_per_minute=20)
_public_resume_rate_limiter = IPRateLimiter(requests_per_minute=30)


class PublicRequestPayload(BaseModel):
    # Os dados de contato são normalizados no serviço. O strip global do
    # Pydantic alteraria também a senha, impedindo o primeiro login.
    model_config = ConfigDict(extra="forbid")

    contact_name: str = Field(min_length=2, max_length=100)
    contact_email: str = Field(min_length=3, max_length=100)
    contact_phone: str = Field(min_length=10, max_length=32)
    restaurant_name: str = Field(min_length=2, max_length=200)
    cnpj: str = Field(min_length=14, max_length=32)
    merchant_id: Optional[str] = Field(default=None, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)
    # Senha do admin KÔMA (mesma política do /comecar: 8–72
    # caracteres e ≤72 bytes, validada no serviço). SecretStr para nunca
    # ecoar em erro/repr/log; só o hash bcrypt é guardado. Não é a senha
    # do iFood.
    password: SecretStr = Field(repr=False)


class PublicUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    merchant_id: Optional[str] = Field(default=None, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)


class TenantRequestPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    cnpj: Optional[str] = Field(default=None, max_length=32)
    merchant_id: Optional[str] = Field(default=None, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)


class AssistedExistingPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    restaurante_id: int = Field(gt=0, strict=True)
    cnpj: str = Field(min_length=14, max_length=32)
    merchant_id: str = Field(min_length=36, max_length=36)
    merchant_name: Optional[str] = Field(default=None, max_length=160)
    owner_authorized: Literal[True]
    evidence: str = Field(min_length=10, max_length=2000)

    @field_validator("owner_authorized", mode="before")
    @classmethod
    def require_explicit_authorization(cls, value):
        if value is not True:
            raise ValueError("Confirme a autorização do responsável.")
        return value


class TransitionPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    action: str = Field(min_length=3, max_length=32)
    merchant_id: Optional[str] = Field(default=None, max_length=128)
    merchant_name: Optional[str] = Field(default=None, max_length=160)
    evidence: str = Field(min_length=3, max_length=2000)
    modules: Optional[dict[str, Any]] = None


def _raise_onboarding(exc: service.OnboardingError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.detail)


# --------------------------------------------------------------------------
# Público pré-tenant
# --------------------------------------------------------------------------

@public_router.post("/requests", status_code=status.HTTP_201_CREATED)
def create_public_request(
    payload: PublicRequestPayload,
    request: Request,
    response: Response,
    x_idempotency_key: Optional[UUID4] = Header(default=None),
    db: Session = Depends(get_db),
):
    _public_create_rate_limiter.check(request)
    response.headers["Cache-Control"] = "no-store"
    try:
        row, token = service.create_public_request(
            db,
            contact_name=payload.contact_name,
            contact_email=payload.contact_email,
            contact_phone=payload.contact_phone,
            restaurant_name=payload.restaurant_name,
            cnpj=payload.cnpj,
            merchant_id=payload.merchant_id,
            merchant_name=payload.merchant_name,
            password=payload.password.get_secret_value(),
            idempotency_key=x_idempotency_key,
        )
        db.commit()
    except service.OnboardingError as exc:
        db.rollback()
        raise _raise_onboarding(exc) from exc
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Não foi possível registrar a solicitação. Tente novamente.",
        ) from exc
    view = service.public_view(row)
    return {
        "id": view["id"],
        "status": view["status"],
        "resume_token": token,
        "expires_at": view["expires_at"],
        "next_step": view["next_step"],
    }


@public_router.get("/requests/current")
def get_current_request(
    request: Request,
    response: Response,
    x_resume_token: str = Header(default=""),
    db: Session = Depends(get_db),
):
    _public_resume_rate_limiter.check(request)
    response.headers["Cache-Control"] = "no-store"
    row = service.get_by_resume_token(db, x_resume_token)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Solicitação não encontrada. Confira o link de retomada.",
        )
    db.commit()  # persiste eventual expiração preguiçosa
    return service.public_view(row)


@public_router.patch("/requests/current")
def update_current_request(
    payload: PublicUpdatePayload,
    request: Request,
    response: Response,
    x_resume_token: str = Header(default=""),
    db: Session = Depends(get_db),
):
    _public_resume_rate_limiter.check(request)
    response.headers["Cache-Control"] = "no-store"
    row = service.get_by_resume_token(db, x_resume_token)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Solicitação não encontrada. Confira o link de retomada.",
        )
    try:
        service.update_pending_merchant(
            db, row, merchant_id=payload.merchant_id, merchant_name=payload.merchant_name
        )
        db.commit()
    except service.OnboardingError as exc:
        db.rollback()
        raise _raise_onboarding(exc) from exc
    return service.public_view(row)


# --------------------------------------------------------------------------
# Restaurante existente (tenant autenticado)
# --------------------------------------------------------------------------

@tenant_router.get("")
def get_tenant_onboarding(
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    response.headers["Cache-Control"] = "no-store"
    rid = require_tenant_id()
    row = service.current_request_for_restaurant(db, rid)
    db.commit()  # persiste eventual expiração preguiçosa
    return service.tenant_view(
        db, row, prefill_cnpj=service.prefill_cnpj_for_restaurant(db, rid)
    )


@tenant_router.post("", status_code=status.HTTP_201_CREATED)
def create_tenant_onboarding(
    payload: TenantRequestPayload,
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    response.headers["Cache-Control"] = "no-store"
    rid = require_tenant_id()
    try:
        row = service.create_or_reuse_existing_request(
            db,
            restaurante_id=rid,
            contact_name=current_user.nome,
            contact_email=current_user.email,
            contact_phone=current_user.telefone,
            cnpj=payload.cnpj,
            merchant_id=payload.merchant_id,
            merchant_name=payload.merchant_name,
        )
        db.commit()
    except service.OnboardingError as exc:
        db.rollback()
        raise _raise_onboarding(exc) from exc
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este merchant_id já está vinculado a outro restaurante.",
        ) from exc
    return service.tenant_view(
        db, row, prefill_cnpj=service.prefill_cnpj_for_restaurant(db, rid)
    )


# Separate route class so existing onboarding validation behavior is unchanged.
preparation_router = APIRouter(route_class=_PrivateValidationRoute)


@preparation_router.post("/preparacao/previa")
def preview_tenant_preparation(
    payload: PreparationManifest,
    response: Response,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(require_permission("configuracoes:administrar")),
):
    """Read-only structural preparation; no operational activation or provider access."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return preview_preparation(db, restaurant_id=require_tenant_id(), manifest=payload)
    except ValueError:
        raise HTTPException(
            status_code=409, detail="Confira a solicitação e o vínculo autorizado e inativo da unidade.",
            headers={"Cache-Control": "no-store"},
        ) from None


tenant_router.include_router(preparation_router)


# --------------------------------------------------------------------------
# Operador (Super Admin)
# --------------------------------------------------------------------------

@admin_router.get("")
def list_operator_queue(
    response: Response,
    status_filter: Optional[str] = None,
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    rows = service.list_operator_queue(db, status=status_filter)
    db.commit()  # persiste eventuais expirações preguiçosas
    return {"items": [service.operator_view(row) for row in rows]}


@admin_router.post("/existing", status_code=status.HTTP_201_CREATED)
def prepare_existing_request(
    payload: AssistedExistingPayload,
    response: Response,
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    db: Session = Depends(get_db),
):
    """Preparação auditada; não cria conta, contato, binding ou autorização externa."""
    response.headers["Cache-Control"] = "no-store"
    actor = str(admin.get("user") or admin.get("username") or "superadmin")
    try:
        # Fiscal e vínculos têm RLS própria: a preparação segue a identidade
        # exata do restaurante, não o contexto global da fila.
        with tenant_session_scope(db, payload.restaurante_id):
            row = service.create_or_reuse_existing_request(
                db, restaurante_id=payload.restaurante_id,
                contact_name=None, contact_email=None, contact_phone=None,
                cnpj=payload.cnpj, merchant_id=payload.merchant_id,
                merchant_name=payload.merchant_name,
                assisted_actor=actor, assisted_evidence=payload.evidence,
            )
            result = service.operator_view(row)
            db.commit()
    except service.OnboardingError as exc:
        db.rollback()
        raise _raise_onboarding(exc) from exc
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Unidade já vinculada; revise a fila.") from exc
    return result


@admin_router.post("/{request_id}/transitions")
def apply_transition(
    request_id: str,
    payload: TransitionPayload,
    response: Response,
    admin: dict = Depends(require_super_admin_permission("platform:integrations:manage")),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    actor = str(admin.get("user") or admin.get("username") or "superadmin")
    try:
        row = service.transition(
            db,
            request_id,
            action=payload.action,
            actor=actor,
            evidence=payload.evidence,
            merchant_id=payload.merchant_id,
            merchant_name=payload.merchant_name,
            modules=payload.modules,
        )
        db.commit()
    except service.OnboardingError as exc:
        # Conflitos marcados pelo serviço já foram comitados; rollback aqui
        # só descarta o restante da transação corrente.
        db.rollback()
        raise _raise_onboarding(exc) from exc
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este merchant_id já está ativo em outra loja.",
        ) from exc
    return service.operator_view(row)
