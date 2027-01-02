"""Recoverable signup before legal acceptance or payment details are requested."""
from ..services.super_admin_rbac import require_super_admin_permission
import datetime as dt
import hashlib
import json
import re
import secrets
import uuid
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import text
from ..database import get_db, tenant_session_scope
from ..signup_models import RestaurantSignup
from ..contract_models import ContractAcceptance
from ..crypt import encrypt_field, decrypt_field
from ..subscription import VALID_SUBSCRIPTION_PLANS
from .super_admin import get_current_admin
from ..security import IPRateLimiter
_signup_rate_limiter = IPRateLimiter(requests_per_minute=20)

router = APIRouter(prefix="/api/signups", tags=["Inscrições"])
admin_router = APIRouter(prefix="/signups", tags=["SuperAdmin"])
_CONTRACT_PROTOCOL_RE = re.compile(r"^KOMA-CTR-\d{8}-[A-F0-9]{12}$")
_SUPPORTED_OPERATION_PROFILES = {"generic", "pizzaria", "acai", "churrasco", "marmitaria"}

class SignupInput(BaseModel):
    event_ref: str | None = Field(default=None, max_length=2048)
    restaurant_name: str = Field(min_length=2, max_length=255)
    operation_profile: str = "generic"
    responsible_name: str = Field(min_length=2, max_length=100)
    email: str = Field(min_length=3, max_length=100)
    phone: str = Field(min_length=10, max_length=30)
    plan: str
    billing_cycle: str
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("operation_profile")
    @classmethod
    def operation_profile_valid(cls, value):
        normalized = value.strip().lower()
        if normalized not in _SUPPORTED_OPERATION_PROFILES:
            raise ValueError("Tipo de operação inválido")
        return normalized

    @field_validator("email")
    @classmethod
    def email_valid(cls, value):
        import re
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("Informe um e-mail válido")
        return value.lower()

    @field_validator("phone")
    @classmethod
    def phone_valid(cls, value):
        digits = ''.join(c for c in value if c.isdigit())
        if not 10 <= len(digits) <= 15:
            raise ValueError("Informe um telefone válido")
        return digits

    @field_validator("plan")
    @classmethod
    def plan_valid(cls, value):
        if value not in VALID_SUBSCRIPTION_PLANS:
            raise ValueError("Plano inválido")
        return value

    @field_validator("billing_cycle")
    @classmethod
    def cycle_valid(cls, value):
        if value not in {"mensal", "anual"}:
            raise ValueError("Ciclo inválido")
        return value


def token_hash(token):
    if not token or not 40 <= len(token) <= 128:
        raise HTTPException(404, "Inscrição não encontrada ou link expirado.")
    return hashlib.sha256(token.encode()).hexdigest()


def read_signup(db, token):
    hashed = token_hash(token)
    if db.get_bind().dialect.name == "postgresql":
        row = db.execute(text("SELECT * FROM koma_internal.read_signup(:token)"), {"token": hashed}).mappings().one_or_none()
        return dict(row) if row else None
    row = db.query(RestaurantSignup).filter(RestaurantSignup.token_hash == hashed, RestaurantSignup.expires_at > dt.datetime.now(dt.timezone.utc)).one_or_none()
    return {c.name: getattr(row, c.name) for c in RestaurantSignup.__table__.columns} if row else None


def require_signup(db, token):
    row = read_signup(db, token)
    if not row:
        raise HTTPException(404, "Inscrição não encontrada ou link expirado.")
    return row


def signup_receipt(db, signup_id):
    if db.get_bind().dialect.name == "postgresql":
        return db.execute(text("SELECT koma_internal.signup_receipt(:id)"), {"id": signup_id}).scalar()
    row = db.query(ContractAcceptance).filter(ContractAcceptance.request_id == signup_id).one_or_none()
    return row.receipt_snapshot_encrypted if row else None


@router.post("", status_code=201)
def create_signup(payload: SignupInput, request: Request, response: Response, db=Depends(get_db)):
    _signup_rate_limiter.check(request)
    response.headers["Cache-Control"] = "no-store"
    token = secrets.token_urlsafe(32)
    now = dt.datetime.now(dt.timezone.utc)
    values = dict(id=str(uuid.uuid4()), token_hash=token_hash(token), payload_encrypted=encrypt_field(json.dumps(payload.model_dump(exclude={"event_ref"}))), created_at=now, updated_at=now, expires_at=now + dt.timedelta(days=30))
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT koma_internal.create_signup(:id, :token_hash, :payload_encrypted)"), values)
    else:
        db.add(RestaurantSignup(**values))
    from ..services.event_acquisition import attribute_signup
    attribute_signup(db, values["id"], payload.event_ref)
    db.commit()
    return {"id": values["id"], "token": token, "message": "Inscrição recebida. Você pode continuar agora ou retomar neste dispositivo por 30 dias."}


@router.get("/current")
def get_signup(response: Response, x_signup_token: str = Header(default=""), db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    row = require_signup(db, x_signup_token)
    receipt = signup_receipt(db, row["id"])
    receipt_data = json.loads(decrypt_field(receipt)) if receipt else None
    activation = None
    pre_activation_cancelled=False
    if receipt_data:
        from ..services.restaurant_provisioning import resolve_activation_acceptance
        from ..models import Restaurante, Usuario
        acceptance = resolve_activation_acceptance(db, receipt_data["protocol"])
        pre_activation_cancelled=bool(acceptance and acceptance.get("cancelled"))
        tenant_id = acceptance.get("linked_restaurante_id") if acceptance else None
        if tenant_id and not pre_activation_cancelled:
            with tenant_session_scope(db, tenant_id):
                restaurant = db.query(Restaurante).filter(Restaurante.id == tenant_id).one()
                admin = db.query(Usuario).filter(Usuario.restaurante_id == tenant_id, Usuario.status == "pendente_ativacao", Usuario.email == receipt_data["contractingParty"]["email"].lower()).first()
                expires = admin.token_expira_em if admin else None
                if expires and expires.tzinfo is None: expires = expires.replace(tzinfo=dt.timezone.utc)
                from ..services.acceptance_trial_policy import linked_acceptance_trial_clock
                activation = {"restaurantId": str(tenant_id), "slug": restaurant.slug,
                    "activationToken": admin.token_convite if admin and expires and expires > dt.datetime.now(dt.timezone.utc) else None,
                    **linked_acceptance_trial_clock(db,int(tenant_id))}
    return {"id": row["id"], "data": json.loads(decrypt_field(row["payload_encrypted"])), "receipt": receipt_data, "activation": activation, "preActivationCancelled":pre_activation_cancelled}


@router.post("/current/cancel")
def cancel_current_signup(request: Request, response: Response, x_signup_token: str = Header(default=""), db=Depends(get_db)):
    """Cancel the first prospective contract before tenant activation, by private signup capability."""
    _signup_rate_limiter.check(request)
    response.headers["Cache-Control"]="no-store"
    row=require_signup(db,x_signup_token)
    raw=signup_receipt(db,row["id"])
    if not raw:
        raise HTTPException(409,"Inscrição ainda não possui aceite comercial.")
    receipt=json.loads(decrypt_field(raw))
    protocol=receipt["protocol"]
    from ..services.saas_checkout_lock import checkout_lock
    from ..services.acceptance_trial_policy import pre_activation_policy
    from ..contract_models import RestaurantContractAcceptance
    from ..saas_billing_models import SaaSBillingSetup
    with checkout_lock(db,protocol):
        if db.get_bind().dialect.name=="postgresql":
            state=db.execute(text("SELECT koma_internal.cancel_prospective_signup(:hash)"),
                             {"hash":token_hash(x_signup_token)}).scalar()
        else:
            policy=pre_activation_policy(db,protocol)
            acceptance=db.query(ContractAcceptance).filter_by(request_id=row["id"]).one()
            link=db.query(RestaurantContractAcceptance).filter_by(acceptance_id=acceptance.id).first()
            billing=db.query(SaaSBillingSetup).filter_by(contract_acceptance_id=acceptance.id).first()
            if not policy or policy["legal_version"]!="3.8.1":
                state="legacy"
            elif policy["cancelled"]:
                state="cancelled"
            elif link:
                state="linked"
            elif billing and (billing.provider_subscription_id or billing.provider_payment_method_reference):
                state="provider_review"
            else:
                db.execute(text("INSERT INTO contract_pre_activation_cancellations(acceptance_id,cancelled_at) VALUES (:id,:at)"),
                           {"id":acceptance.id,"at":dt.datetime.now(dt.timezone.utc)})
                state="cancelled"
        if state!="cancelled":
            if state=="linked":
                from ..services.restaurant_provisioning import resolve_activation_acceptance
                from ..services.acceptance_trial_policy import cancel_linked_pending_first_trial
                acceptance=resolve_activation_acceptance(db,protocol)
                tenant_id=acceptance.get("linked_restaurante_id") if acceptance else None
                if tenant_id:
                    with tenant_session_scope(db,int(tenant_id)):
                        if cancel_linked_pending_first_trial(db,int(tenant_id),receipt):
                            return {"status":"cancelled","cancelled":True,"message":"Contratação cancelada antes da ativação da conta."}
                raise HTTPException(409,"Seu restaurante já foi vinculado. Cancele em Meu Plano com sua conta administrativa.")
            raise HTTPException(409,"Esta contratação exige revisão antes do cancelamento. Nenhuma cobrança foi autorizada por esta solicitação.")
        db.commit()
    return {"status":"cancelled","cancelled":True,"message":"Contratação cancelada antes da ativação."}


@admin_router.get("")
def list_signups(response: Response, admin=Depends(require_super_admin_permission("commercial:read")), db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    if db.get_bind().dialect.name == "postgresql":
        rows = db.execute(text("SELECT * FROM koma_internal.list_signups_for_admin()" )).mappings().all()
    else:
        rows = db.execute(text("""SELECT s.id, s.payload_encrypted, s.created_at, COALESCE(b.updated_at,c.accepted_at,s.updated_at) AS updated_at,
          c.protocol, b.status AS billing_status, l.restaurante_id
          FROM restaurant_signups s LEFT JOIN contract_acceptances c ON c.request_id=s.id
          LEFT JOIN saas_billing_setups b ON b.protocol=c.protocol
          LEFT JOIN restaurant_contract_acceptances l ON l.acceptance_id=c.id
          WHERE s.expires_at > CURRENT_TIMESTAMP ORDER BY s.created_at DESC LIMIT 200""")).mappings().all()
    items = []
    now = dt.datetime.now(dt.timezone.utc)
    for row in rows:
        updated = row["updated_at"]
        if isinstance(updated, str): updated = dt.datetime.fromisoformat(updated)
        if updated.tzinfo is None: updated = updated.replace(tzinfo=dt.timezone.utc)
        status = (
            "activated" if row["restaurante_id"]
            else "awaiting_release" if row["billing_status"] == "ready"
            else "payment_failed" if row["billing_status"] == "failed"
            else "payment_pending" if row["protocol"]
            else "started"
        )
        items.append({"id": row["id"], **json.loads(decrypt_field(row["payload_encrypted"])), "status": status, "inactive": status != "activated" and now-updated > dt.timedelta(hours=24), "updated_at": updated.isoformat(), "protocol": row["protocol"], "restaurant_id": row["restaurante_id"]})
    return {"items": items, "limit": 200}

@admin_router.get("/deliveries")
def delivery_status(admin=Depends(require_super_admin_permission("commercial:read")), db=Depends(get_db)):
    if db.get_bind().dialect.name == "postgresql":
        rows = db.execute(text("SELECT * FROM koma_internal.signup_delivery_status()" )).mappings().all()
    else:
        rows = db.execute(text("SELECT id,status,attempts,last_error FROM signup_notifications ORDER BY next_attempt_at DESC LIMIT 200")).mappings().all()
    return {"items": [dict(row) for row in rows]}

@router.put("/current")
def update_signup(payload: SignupInput, response: Response, x_signup_token: str = Header(default=""), db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    row = require_signup(db, x_signup_token)
    if signup_receipt(db, row["id"]):
        raise HTTPException(409, "O contrato já foi aceito. Os dados desta contratação estão congelados.")
    encrypted = encrypt_field(json.dumps(payload.model_dump(exclude={"event_ref"})))
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT koma_internal.update_signup(:token,:payload)"), {"token":token_hash(x_signup_token),"payload":encrypted})
    else:
        db.query(RestaurantSignup).filter(RestaurantSignup.id==row["id"]).update({"payload_encrypted":encrypted,"updated_at":dt.datetime.now(dt.timezone.utc)})
    db.commit()
    return {"id":row["id"], "token":x_signup_token, "message":"Inscrição atualizada."}

@admin_router.post("/deliveries/{delivery_id}/retry")
def retry_delivery(delivery_id: str, admin=Depends(require_super_admin_permission("commercial:manage")), db=Depends(get_db)):
    if db.get_bind().dialect.name == "postgresql":
        updated = db.execute(text("SELECT koma_internal.retry_signup_notification(:id)"), {"id":delivery_id}).scalar()
    else:
        from ..signup_models import SignupNotification
        updated = db.query(SignupNotification).filter(SignupNotification.id==delivery_id, SignupNotification.status.in_(["pending","failed"]), SignupNotification.expires_at>dt.datetime.now(dt.timezone.utc), SignupNotification.payload_encrypted!='').update({"status":"pending","attempts":0,"next_attempt_at":dt.datetime.now(dt.timezone.utc),"last_error":None})
    db.commit()
    if not updated: raise HTTPException(409, "Envio concluído, em andamento ou expirado. Para convite expirado, gere um novo convite na aba Acessos.")
    return {"message":"Nova tentativa agendada."}


class ReleaseSignupRequest(BaseModel):
    reason: str = Field(default="Liberação manual de inscrição confirmada pelo SuperAdmin", min_length=3, max_length=255)
    restaurant_id: int | None = Field(default=None, ge=1, le=2_147_483_647)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


@admin_router.post("/{protocol}/release")
def release_signup(
    protocol: str,
    payload: ReleaseSignupRequest | None = None,
    admin=Depends(require_super_admin_permission("commercial:manage")),
    db=Depends(get_db),
):
    from ..services.restaurant_provisioning import (
        resolve_activation_acceptance,
        provision_restaurant_for_contract,
    )
    from ..services.billing_service import get_billing_setup

    normalized = protocol.strip().upper()
    if not _CONTRACT_PROTOCOL_RE.fullmatch(normalized):
        raise HTTPException(status_code=422, detail="Protocolo contratual inválido.")
    acceptance = resolve_activation_acceptance(db, normalized)
    if not acceptance:
        raise HTTPException(status_code=404, detail="Contrato não encontrado.")

    requested_restaurant_id = payload.restaurant_id if payload else None
    if acceptance.get("linked_restaurante_id"):
        existing_id = int(acceptance["linked_restaurante_id"])
        if requested_restaurant_id is not None and int(requested_restaurant_id) != existing_id:
            raise HTTPException(
                status_code=409,
                detail=f"Este contrato já foi provisionado no restaurante #{existing_id}.",
            )
        return {
            "success": True,
            "status": "activated",
            "restaurant_id": str(existing_id),
            "protocol": normalized,
            "idempotent": True,
            "message": "Contratação já estava liberada para este restaurante.",
        }

    billing_setup = get_billing_setup(db, normalized)
    if not billing_setup or billing_setup.status != "ready":
        raise HTTPException(
            status_code=409,
            detail="A contratação só pode ser liberada após a autorização recorrente estar confirmada (status ready).",
        )

    reason = payload.reason if payload and payload.reason else "Liberação manual de inscrição confirmada pelo SuperAdmin"
    actor_name = getattr(admin, "username", None) or (admin.get("user") if isinstance(admin, dict) else "superadmin")

    provision_res = provision_restaurant_for_contract(
        db,
        acceptance=acceptance,
        billing_setup=billing_setup,
        actor=f"superadmin:{actor_name}",
        reason=reason,
        requested_restaurant_id=requested_restaurant_id,
        allow_id_reuse=True,
    )

    trial_ends_at = provision_res.get("trial_ends_at")
    return {
        "success": True,
        "status": "activated",
        "restaurant_id": str(provision_res["restaurant_id"]),
        "slug": provision_res["slug"],
        "admin_email": provision_res["admin_email"],
        "trial_status": provision_res.get("trial_status", "onboarding"),
        "trial_ends_at": trial_ends_at.isoformat() if trial_ends_at else None,
        "invitation_token": provision_res.get("invitation_token"),
        "protocol": normalized,
        "idempotent": False,
        "message": (
            "Inscrição liberada com sucesso. O restaurante já pode concluir a implantação; "
            "os 7 dias grátis permanecem preservados até os 4 itens essenciais e o início confirmado pelo administrador."
        ),
    }
