"""Onboarding iFood em dois caminhos: pré-cadastro e restaurante existente.

Regras que este serviço garante (ver Guia Vivo B7):

- Pré-cadastro NÃO reserva CNPJ nem ``merchant_id``: solicitações pendentes
  com o mesmo CNPJ/merchant coexistem (unidades da mesma rede). Exclusividade
  só existe no binding ATIVO (índice parcial do ``MarketplaceMerchantBinding``).
- CNPJ (documento da loja, só dígitos) != ``merchant_id`` (UUID da loja iFood).
- Nenhum plano comercial é escolhido na UI nem cobrança/trial novo é criado:
  o provisionamento usa ``universal_provisioning.provision_restaurant`` com
  ``defer_trial=True`` (preparação, trial não iniciado, termos
  ``not_contracted``). O motor interno, sem ``plan`` informado, grava o plano
  padrão interno ``"pro"`` em ``restaurantes.plano`` — é default do motor,
  não contratação nem cobrança.
- Verificação do operador exige evidência e ``merchant_id`` exato; o binding
  nasce ``authorized`` mas ``active=False`` e ``auto_accept=False`` (pronto
  para teste, NÃO recebendo pedidos). A liberação operacional está bloqueada.
- Nunca pedir/guardar senha do iFood. A senha do admin KÔMA é obrigatória no
  pré-cadastro: só o hash bcrypt é persistido (``admin_password_hash``),
  nunca retornado/logado, e é limpo após o provisionamento. O token de retomada pré-tenant é
  opaco e só o hash SHA-256 é persistido.
- App centralizado homologado apenas em ORDER+EVENTS: módulos
  catalog/financial/shipping nunca são marcados como autorizados aqui
  (sem Merchant/Catalog homologados, não há cardápio pronto nem vínculo
  automático de loja).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import settings
from ..database import TenantSession, tenant_session_scope
from ..models import IfoodOnboardingRequest, MarketplaceMerchantBinding, Restaurante, Usuario
from ..security import get_password_hash, verify_password
from ..tax_ids import is_valid_cnpj

RESUME_TOKEN_TTL_DAYS = 14

STATUS_RECEIVED = "received"
STATUS_AWAITING = "awaiting_store_approval"
STATUS_VERIFYING = "verifying"
STATUS_VERIFIED = "verified_ready_for_test"
STATUS_RELEASED = "operational_released"
STATUS_REJECTED = "rejected"
STATUS_EXPIRED = "expired"
STATUS_CONFLICT = "conflict"
STATUS_CANCELLED = "cancelled"

PENDING_STATUSES = frozenset({STATUS_RECEIVED, STATUS_AWAITING, STATUS_VERIFYING})
TERMINAL_STATUSES = frozenset({STATUS_REJECTED, STATUS_EXPIRED, STATUS_CANCELLED})
# A expiração do token não desfaz vínculos já verificados.
EXPIRABLE_STATUSES = PENDING_STATUSES | {STATUS_CONFLICT}

NEXT_STEPS: dict[str, str] = {
    STATUS_RECEIVED: (
        "Solicitação recebida. Nossa equipe vai solicitar a autorização da "
        "loja no iFood; você não precisa enviar senha de nada."
    ),
    STATUS_AWAITING: (
        "Aguardando a aprovação da loja no Portal do Parceiro do iFood. "
        "Quem aprova é o dono da loja, no portal dele."
    ),
    STATUS_VERIFYING: "Aprovação registrada. Nossa equipe vai conferir a unidade exata. Pedidos desligados.",
    STATUS_VERIFIED: (
        "Vínculo verificado. O recebimento de pedidos ainda "
        "está desligado até a liberação operacional."
    ),
    STATUS_RELEASED: "Liberação registrada. Confira o estado do canal em Integrações.",
    STATUS_REJECTED: "Solicitação recusada. Fale com o suporte para entender o motivo.",
    STATUS_EXPIRED: "Solicitação expirada. Envie uma nova solicitação para continuar.",
    STATUS_CONFLICT: (
        "Encontramos uma divergência que precisa de revisão da nossa equipe. "
        "Não é preciso reenviar nada agora."
    ),
    STATUS_CANCELLED: "Solicitação cancelada.",
    "not_started": "Informe o CNPJ e, se tiver, o ID da loja no iFood para começar.",
}

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Tenants protegidos nunca recebem binding de produção iFood (mesma trava de
# save_ifood_connection_request).
_PROTECTED_TENANT_IDS = frozenset({1, 6})
_HOMOLOGATED_MODULES = ("events", "order")
_ALL_MODULES = ("events", "order", "catalog", "financial", "shipping")


class OnboardingError(ValueError):
    """Erro de domínio com status HTTP sugerido para a rota."""

    def __init__(self, detail: str, *, status_code: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def _utc_now(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    return now.replace(tzinfo=timezone.utc) if now.tzinfo is None else now.astimezone(timezone.utc)


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


# --------------------------------------------------------------------------
# Validações
# --------------------------------------------------------------------------

def validate_cnpj(value: Any) -> str:
    """Retorna o CNPJ só com dígitos, com dígito verificador conferido."""
    raw = str(value or "").strip()
    if not re.fullmatch(r"[0-9 ./-]+", raw):
        raise OnboardingError("CNPJ inválido: informe apenas os 14 dígitos do CNPJ da loja.")
    digits = re.sub(r"\D", "", raw)
    if len(digits) != 14 or not is_valid_cnpj(digits):
        raise OnboardingError("CNPJ inválido: confira os dígitos do CNPJ da loja.")
    return digits


def validate_merchant_id(value: Any, *, required: bool = False) -> Optional[str]:
    raw = str(value or "").strip()
    if not raw:
        if required:
            raise OnboardingError("Informe o ID da loja no iFood (merchant_id) no formato UUID.")
        return None
    try:
        return str(UUID(raw))
    except (ValueError, AttributeError):
        raise OnboardingError("ID da loja no iFood inválido: use o formato UUID.") from None


def _validate_contact(
    *, contact_name: Any, contact_email: Any, contact_phone: Any, restaurant_name: Any
) -> dict[str, str]:
    name = str(contact_name or "").strip()
    if len(name) < 2:
        raise OnboardingError("Informe o nome do responsável pela loja.")
    email = str(contact_email or "").strip().lower()
    if len(email) > 100 or not _EMAIL_RE.fullmatch(email):
        raise OnboardingError("Informe um e-mail válido do responsável.")
    phone_digits = re.sub(r"\D", "", str(contact_phone or ""))
    if not 10 <= len(phone_digits) <= 15:
        raise OnboardingError("Informe um telefone válido com DDD.")
    restaurant = str(restaurant_name or "").strip()
    if len(restaurant) < 2:
        raise OnboardingError("Informe o nome do restaurante.")
    return {
        "contact_name": name[:160],
        "contact_email": email[:160],
        "contact_phone": phone_digits[:32],
        "restaurant_name": restaurant[:200],
    }


def _validate_admin_password(password: Any) -> None:
    """Valida a senha do admin KÔMA inclusive na retomada.

    Mesma política do /comecar atual: 8–72 caracteres e no máximo
    72 bytes. Texto puro nunca é persistido, retornado ou logado.
    """
    if (
        not isinstance(password, str)
        or not 8 <= len(password) <= 72
        or len(password.encode("utf-8")) > 72
    ):
        raise OnboardingError(
            "A senha deve possuir entre 8 caracteres e 72 bytes."
        )


def _clear_admin_password_hash(row: IfoodOnboardingRequest) -> None:
    """Apaga o hash guardado assim que ele não é mais necessário."""
    if row.admin_password_hash is not None:
        row.admin_password_hash = None


def _require_evidence(evidence: Any) -> str:
    clean = str(evidence or "").strip()
    if len(clean) < 3:
        raise OnboardingError(
            "Evidência obrigatória: registre o que foi conferido no Portal do Parceiro."
        )
    return clean[:2000]


def _normalize_modules(raw: Any) -> dict[str, bool]:
    """Só events/order podem nascer autorizados (homologação atual)."""
    modules = {key: False for key in _ALL_MODULES}
    if not isinstance(raw, dict):
        raise OnboardingError("Módulos inválidos: informe um objeto com events/order.")
    for key in _HOMOLOGATED_MODULES:
        if key in raw:
            modules[key] = raw[key] is True
    # catalog/financial/shipping ficam False mesmo se pedidos: sem
    # Merchant/Catalog homologados, marcar seria prometer o que não existe.
    if not all(modules[key] for key in _HOMOLOGATED_MODULES):
        raise OnboardingError("Confirme a autorização de Events e Order para verificar a loja.")
    return modules


def hash_resume_token(token: str) -> str:
    return hashlib.sha256(str(token).encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------
# Serialização (nunca expõe hash do token nem PII de outra loja)
# --------------------------------------------------------------------------

def _mask_cnpj(cnpj: Optional[str]) -> Optional[str]:
    if not cnpj or len(cnpj) != 14:
        return None
    return f"{cnpj[:2]}.***.***/{cnpj[8:12]}-{cnpj[12:]}"


def _iso(value: Optional[datetime]) -> Optional[str]:
    aware = _aware(value)
    return aware.isoformat() if aware else None


def public_view(row: IfoodOnboardingRequest) -> dict[str, Any]:
    """Visão do solicitante (token de retomada): só os dados dele."""
    return {
        "id": row.id,
        "status": row.status,
        "source": row.source,
        "restaurant_name": row.restaurant_name,
        "contact_name": row.contact_name,
        "contact_email": row.contact_email,
        "contact_phone": row.contact_phone,
        "cnpj_masked": _mask_cnpj(row.cnpj),
        "merchant_id": row.merchant_id,
        "merchant_name": None if row.status == STATUS_CONFLICT else row.merchant_name,
        "restaurante_id": row.restaurante_id,
        "expires_at": _iso(row.expires_at),
        "next_step": NEXT_STEPS.get(row.status, ""),
    }


def tenant_view(
    db: Session, row: Optional[IfoodOnboardingRequest], *, prefill_cnpj: Optional[str] = None
) -> dict[str, Any]:
    if row is None:
        return {
            "id": None,
            "status": "not_started",
            "source": "existing",
            "cnpj": prefill_cnpj,
            "merchant_id": None,
            "merchant_name": None,
            "binding": None,
            "next_step": NEXT_STEPS["not_started"],
        }
    binding = None
    if row.binding_id:
        binding_row = db.get(MarketplaceMerchantBinding, row.binding_id)
        if binding_row is not None and binding_row.restaurante_id == row.restaurante_id:
            binding = {
                "id": binding_row.id,
                "merchant_id": binding_row.merchant_id,
                "merchant_name": binding_row.merchant_name,
                "active": bool(binding_row.active),
                "auto_accept": bool(binding_row.auto_accept),
                "authorization_status": binding_row.authorization_status,
                "authorized_modules": binding_row.authorized_modules,
                "environment": binding_row.environment,
            }
    return {
        "id": row.id,
        "status": row.status,
        "source": row.source,
        "restaurant_name": row.restaurant_name,
        "cnpj": row.cnpj,
        "merchant_id": row.merchant_id,
        "merchant_name": None if row.status == STATUS_CONFLICT else row.merchant_name,
        "restaurante_id": row.restaurante_id,
        "expires_at": _iso(row.expires_at),
        "binding": binding,
        "next_step": NEXT_STEPS.get(row.status, ""),
    }


def operator_view(row: IfoodOnboardingRequest) -> dict[str, Any]:
    return {
        "id": row.id,
        "status": row.status,
        "source": row.source,
        "restaurante_id": row.restaurante_id,
        "provisioned_restaurante_id": row.provisioned_restaurante_id,
        "binding_id": row.binding_id,
        "contact_name": row.contact_name,
        "contact_email": row.contact_email,
        "contact_phone": row.contact_phone,
        "restaurant_name": row.restaurant_name,
        "cnpj": row.cnpj,
        "merchant_id": row.merchant_id,
        "merchant_name": row.merchant_name,
        "evidence": row.evidence or [],
        "operator_actor": row.operator_actor,
        "requested_at": _iso(row.requested_at),
        "verified_at": _iso(row.verified_at),
        "expires_at": _iso(row.expires_at),
        "created_at": _iso(row.created_at),
        "updated_at": _iso(row.updated_at),
        "next_step": NEXT_STEPS.get(row.status, ""),
    }


# --------------------------------------------------------------------------
# Criação / retomada
# --------------------------------------------------------------------------

def _append_evidence(
    row: IfoodOnboardingRequest,
    *,
    action: str,
    actor: str,
    evidence: str,
    from_status: Optional[str],
    to_status: str,
    now: datetime,
    note: Optional[str] = None,
) -> None:
    entries = list(row.evidence or [])
    entry: dict[str, Any] = {
        "action": action,
        "actor": actor,
        "evidence": evidence,
        "at": now.isoformat(),
        "from_status": from_status,
        "to_status": to_status,
    }
    if note:
        entry["note"] = note
    entries.append(entry)
    row.evidence = entries


def _public_attempt(key: UUID, initial: dict[str, Any]) -> tuple[str, str]:
    """A chave identifica a tentativa. O token autentica os dados originais.

    A PK independe do segredo do servidor: a rotação impede a retomada pelo
    POST, mas não cria outra solicitação. PATCH pode corrigir a unidade sem
    sobrescrever a prova do envio inicial. A senha é conferida só por bcrypt.
    """
    prefix = b"koma:ifood-onboarding:v1:" + key.bytes
    request_id = hashlib.sha256(prefix).hexdigest()
    payload = json.dumps(initial, sort_keys=True, separators=(",", ":")).encode()
    token = hmac.new(settings.SECRET_KEY.encode(), prefix + payload, hashlib.sha256).hexdigest()
    return request_id, token


def _public_replay(db, request_id, token, password, now):
    row = db.get(IfoodOnboardingRequest, request_id, with_for_update=True)
    if row is None:
        return None
    expires = _aware(row.expires_at)
    if (
        row.source != "new" or row.status not in EXPIRABLE_STATUSES
        or not expires or expires <= now or not row.admin_password_hash
        or not verify_password(password, row.admin_password_hash)
        or not hmac.compare_digest(row.resume_token_hash or "", hash_resume_token(token))
    ):
        raise OnboardingError("Não foi possível retomar esta tentativa de cadastro.", status_code=409)
    return row


def create_public_request(
    db: Session,
    *,
    contact_name: Any,
    contact_email: Any,
    contact_phone: Any,
    restaurant_name: Any,
    cnpj: Any,
    merchant_id: Any = None,
    merchant_name: Any = None,
    password: Any = None,
    idempotency_key: Optional[UUID] = None,
    now: Optional[datetime] = None,
) -> tuple[IfoodOnboardingRequest, str]:
    """Pré-cadastro pré-tenant: sem reserva de CNPJ/merchant, token opaco.

    ``password`` é a senha do admin KÔMA (nunca a do iFood):
    só o hash bcrypt é guardado, para o admin nascer ativo no verify.
    """
    contact = _validate_contact(
        contact_name=contact_name,
        contact_email=contact_email,
        contact_phone=contact_phone,
        restaurant_name=restaurant_name,
    )
    clean_cnpj = validate_cnpj(cnpj)
    clean_merchant = validate_merchant_id(merchant_id)
    _validate_admin_password(password)
    moment = _utc_now(now)
    initial = {
        **contact,
        "cnpj": clean_cnpj,
        "merchant_id": clean_merchant,
        "merchant_name": str(merchant_name or "").strip()[:160] or None,
    }
    if idempotency_key is not None:
        request_id, token = _public_attempt(idempotency_key, initial)
        existing = _public_replay(db, request_id, token, password, moment)
        if existing is not None:
            return existing, token
    else:
        request_id, token = str(uuid.uuid4()), secrets.token_urlsafe(32)
    row = IfoodOnboardingRequest(
        id=request_id,
        restaurante_id=None,
        resume_token_hash=hash_resume_token(token),
        admin_password_hash=get_password_hash(password),
        source="new",
        status=STATUS_RECEIVED,
        evidence=[],
        expires_at=moment + timedelta(days=RESUME_TOKEN_TTL_DAYS),
        created_at=moment,
        updated_at=moment,
        **initial,
    )
    try:
        db.add(row)
        db.flush()
    except IntegrityError:
        # Se outro processo ganhou a corrida, conferir o mesmo recibo antes
        # de devolver qualquer dado. Nunca reutilizar apenas por CNPJ/e-mail.
        if idempotency_key is None:
            raise
        db.rollback()
        existing = _public_replay(db, request_id, token, password, _utc_now(now))
        if existing is None:
            raise
        return existing, token
    return row, token


def _lazy_expire(db: Session, row: IfoodOnboardingRequest, *, now: datetime) -> bool:
    expires = _aware(row.expires_at)
    if row.status in EXPIRABLE_STATUSES and expires is not None and expires <= now:
        previous = row.status
        row.status = STATUS_EXPIRED
        _clear_admin_password_hash(row)
        row.updated_at = now
        _append_evidence(
            row,
            action="expire",
            actor="system",
            evidence="Prazo de retomada vencido sem verificação.",
            from_status=previous,
            to_status=STATUS_EXPIRED,
            now=now,
        )
        db.flush()
        return True
    return False


def get_by_resume_token(
    db: Session, token: Any, *, now: Optional[datetime] = None
) -> Optional[IfoodOnboardingRequest]:
    raw = str(token or "").strip()
    if not 20 <= len(raw) <= 200:
        return None
    row = (
        db.query(IfoodOnboardingRequest)
        .filter(
            IfoodOnboardingRequest.resume_token_hash == hash_resume_token(raw),
            IfoodOnboardingRequest.source == "new",
        )
        .with_for_update()
        .one_or_none()
    )
    if row is not None:
        moment = _utc_now(now)
        expires = _aware(row.expires_at)
        if not expires or expires <= moment:
            if _lazy_expire(db, row, now=moment):
                db.commit()
            return None
    return row


def update_pending_merchant(
    db: Session,
    row: IfoodOnboardingRequest,
    *,
    merchant_id: Any = None,
    merchant_name: Any = None,
    now: Optional[datetime] = None,
) -> IfoodOnboardingRequest:
    moment = _utc_now(now)
    _lazy_expire(db, row, now=moment)
    if row.status != STATUS_RECEIVED:
        raise OnboardingError(
            "Esta solicitação não está mais pendente e não pode ser alterada.",
            status_code=409,
        )
    if merchant_id is not None:
        row.merchant_id = validate_merchant_id(merchant_id, required=True)
    if merchant_name is not None:
        row.merchant_name = str(merchant_name or "").strip()[:160] or None
    row.updated_at = moment
    db.flush()
    return row


def prefill_cnpj_for_restaurant(db: Session, restaurante_id: int) -> Optional[str]:
    """CNPJ já conhecido do tenant (perfil fiscal), se houver e for válido."""
    from ..fiscal_models import RestaurantFiscalProfile
    profile = (
        db.query(RestaurantFiscalProfile)
        .filter(RestaurantFiscalProfile.restaurante_id == restaurante_id)
        .one_or_none()
    )
    if profile is None or not profile.cnpj:
        return None
    try:
        return validate_cnpj(profile.cnpj)
    except OnboardingError:
        return None


def current_request_for_restaurant(
    db: Session, restaurante_id: int, *, now: Optional[datetime] = None
) -> Optional[IfoodOnboardingRequest]:
    row = (
        db.query(IfoodOnboardingRequest)
        .filter(IfoodOnboardingRequest.restaurante_id == restaurante_id)
        .order_by(IfoodOnboardingRequest.created_at.desc())
        .with_for_update()
        .first()
    )
    if row is not None:
        _lazy_expire(db, row, now=_utc_now(now))
    return row


def create_or_reuse_existing_request(
    db: Session,
    *,
    restaurante_id: int,
    contact_name: Any,
    contact_email: Any,
    contact_phone: Any,
    cnpj: Any = None,
    merchant_id: Any = None,
    merchant_name: Any = None,
    now: Optional[datetime] = None,
    assisted_actor: Optional[str] = None,
    assisted_evidence: Any = None,
) -> IfoodOnboardingRequest:
    """Reusa a solicitação viva do tenant, inclusive preparação auditada pelo operador."""
    if assisted_actor:
        assisted_evidence = _require_evidence(assisted_evidence)
        if not merchant_id:
            raise OnboardingError("Confira o ID da unidade no Portal do Parceiro.")
    moment = _utc_now(now)
    if restaurante_id in _PROTECTED_TENANT_IDS:
        raise OnboardingError("Restaurante não elegível para vínculo iFood.", status_code=409)
    # Serializa também a primeira solicitação, quando ainda não há linha a travar.
    restaurante = db.get(Restaurante, restaurante_id, with_for_update=True)
    if restaurante is None:
        raise OnboardingError("Restaurante não encontrado.", status_code=404)

    clean_merchant = validate_merchant_id(merchant_id)
    clean_name = str(merchant_name or "").strip()[:160] or None
    profile_cnpj = prefill_cnpj_for_restaurant(db, restaurante_id)
    if cnpj is not None and str(cnpj).strip():
        clean_cnpj = validate_cnpj(cnpj)
        if profile_cnpj and clean_cnpj != profile_cnpj:
            raise OnboardingError("O CNPJ diverge do perfil fiscal da loja. Confira a unidade.", status_code=409)
    else:
        clean_cnpj = profile_cnpj
        if not clean_cnpj:
            raise OnboardingError(
                "Informe o CNPJ da loja para solicitar a conexão com o iFood."
            )

    row = current_request_for_restaurant(db, restaurante_id, now=moment)
    if row is not None and row.status in TERMINAL_STATUSES:
        row = None

    # A preparação assistida nunca substitui uma intenção anterior por outra
    # unidade/CNPJ, mesmo antes de a solicitação seguir ao portal.
    if assisted_actor and row is not None and (
        row.cnpj != clean_cnpj or (row.merchant_id and row.merchant_id != clean_merchant)
    ):
        raise OnboardingError(
            "Já existe uma solicitação para outra unidade ou CNPJ. Revise antes de continuar.",
            status_code=409,
        )
    if row is not None and row.status != STATUS_RECEIVED:
        if row.cnpj != clean_cnpj or (clean_merchant and row.merchant_id != clean_merchant):
            raise OnboardingError(
                "Já existe uma solicitação em análise. Fale com o suporte para alterá-la.",
                status_code=409,
            )
        return row

    _pending_for_merchant(db, restaurante_id, clean_merchant or (row.merchant_id if row else None))
    # A solicitação registra a intenção. Apenas a verificação cria o
    # vínculo, para que expiração, conflito ou recusa não deixem órfãos.
    is_new = row is None
    if is_new:
        # Contato vem do usuário logado do tenant e pode estar incompleto
        # (telefone opcional). Não inventar contatos para a fila do operador.
        email = str(contact_email or "").strip().lower()
        if not _EMAIL_RE.fullmatch(email):
            email = ""
        phone_digits = re.sub(r"\D", "", str(contact_phone or ""))
        contact = {
            "contact_name": (str(contact_name or "").strip() or restaurante.nome)[:160],
            "contact_email": email[:160],
            "contact_phone": phone_digits[:32],
            "restaurant_name": str(restaurante.nome)[:200],
        }
        row = IfoodOnboardingRequest(
            id=str(uuid.uuid4()),
            restaurante_id=restaurante_id,
            resume_token_hash=None,
            source="existing",
            cnpj=clean_cnpj,
            merchant_id=clean_merchant,
            merchant_name=clean_name,
            status=STATUS_RECEIVED,
            evidence=[],
            expires_at=moment + timedelta(days=RESUME_TOKEN_TTL_DAYS),
            created_at=moment,
            updated_at=moment,
            **contact,
        )
        db.add(row)
    else:
        row.cnpj = clean_cnpj
        if clean_merchant:
            row.merchant_id = clean_merchant
            row.merchant_name = clean_name
        row.expires_at = moment + timedelta(days=RESUME_TOKEN_TTL_DAYS)
        row.updated_at = moment
    if assisted_actor and not any(
        entry.get("action") == "prepare_existing"
        and entry.get("actor") == assisted_actor
        and entry.get("evidence") == assisted_evidence
        for entry in (row.evidence or [])
    ):
        row.operator_actor = assisted_actor
        _append_evidence(
            row, action="prepare_existing", actor=assisted_actor,
            evidence=assisted_evidence, from_status=None if is_new else STATUS_RECEIVED,
            to_status=STATUS_RECEIVED, now=moment,
            note="Autorização do responsável declarada pelo operador; sem vínculo ativo nem pedidos.",
        )
    db.flush()
    return row


# --------------------------------------------------------------------------
# Fila do operador e transições
# --------------------------------------------------------------------------

def list_operator_queue(
    db: Session,
    *,
    status: Optional[str] = None,
    limit: int = 200,
    now: Optional[datetime] = None,
) -> list[IfoodOnboardingRequest]:
    moment = _utc_now(now)
    query = db.query(IfoodOnboardingRequest)
    if status:
        clean = str(status).strip().lower()
        query = query.filter(IfoodOnboardingRequest.status == clean)
    rows = (
        query.order_by(
            IfoodOnboardingRequest.status.in_(tuple(PENDING_STATUSES | {STATUS_CONFLICT})).desc(),
            IfoodOnboardingRequest.created_at.desc(),
        )
        .limit(max(1, min(int(limit or 200), 500)))
        .all()
    )
    for row in rows:
        if row.status in EXPIRABLE_STATUSES and row.expires_at and _aware(row.expires_at) <= moment:
            # A lista não precisa travar a fila toda. Para expirar uma linha,
            # reconsulte o estado após adquirir o lock da transição.
            db.refresh(row, with_for_update=True)
            _lazy_expire(db, row, now=moment)
    return [row for row in rows if not status or row.status == clean]


def _active_binding_owner(
    db: Session, merchant_id: str
) -> Optional[tuple[int, str]]:
    """(restaurante_id, binding_id) do binding ATIVO do merchant, se houver.

    No PostgreSQL o operador roda em contexto 0 e a RLS do binding é só do
    tenant dono; a leitura cross-tenant passa pela função SECURITY DEFINER
    criada na migração (retorna só ids, nunca dados da outra loja).
    """
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        row = db.execute(
            text(
                "SELECT restaurante_id, binding_id "
                "FROM koma_internal.ifood_active_binding_owner(:merchant_id)"
            ),
            {"merchant_id": merchant_id},
        ).one_or_none()
        return (int(row[0]), str(row[1])) if row is not None else None
    binding = (
        db.query(MarketplaceMerchantBinding)
        .filter(
            MarketplaceMerchantBinding.provider == "ifood",
            MarketplaceMerchantBinding.merchant_id == merchant_id,
            MarketplaceMerchantBinding.active.is_(True),
        )
        .first()
    )
    return (int(binding.restaurante_id), str(binding.id)) if binding else None


def _mark_conflict_and_raise(
    db: Session,
    row: IfoodOnboardingRequest,
    *,
    actor: str,
    evidence: str,
    detail: str,
    now: datetime,
) -> None:
    previous = row.status
    row.status = STATUS_CONFLICT
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row,
        action="conflict",
        actor=actor,
        evidence=evidence,
        from_status=previous,
        to_status=STATUS_CONFLICT,
        now=now,
        note=detail,
    )
    db.flush()
    # O conflito precisa persistir mesmo com a resposta de erro.
    db.commit()
    raise OnboardingError(detail, status_code=409)


def _provision_new_restaurant(
    db: Session, row: IfoodOnboardingRequest, *, actor: str
) -> int:
    """Provisiona em preparação (defer_trial) sem plano comercial escolhido.

    ``plan=None`` faz o motor gravar o default interno ``"pro"``; nenhum
    trial é iniciado, nenhuma cobrança/contrato é criado
    (``commercial_terms_status="not_contracted"``). A chave de idempotência
    determinística impede tenant duplicado em replay após falha parcial.
    Com ``admin_password_hash`` (senha definida pelo dono no pré-cadastro),
    o hash vai como ``admin_password`` com hasher identidade e o admin
    nasce ativo com essa senha. Sem hash não se provisiona uma loja.
    """
    from .universal_provisioning import UniversalProvisioningInput, provision_restaurant

    admin_password_hash = row.admin_password_hash
    if not admin_password_hash:
        raise OnboardingError("Solicitação sem credencial para o primeiro acesso.", status_code=409)
    result = provision_restaurant(
        db,
        UniversalProvisioningInput(
            name=row.restaurant_name,
            plan=None,
            admin_name=row.contact_name,
            admin_email=row.contact_email,
            admin_password=admin_password_hash,
            phone=row.contact_phone,
            defer_trial=True,
            # audit_action padrão do motor: o snapshot de preparação
            # (is_provisional_preparation) só reconhece as ações canônicas.
            audit_reason="Provisionamento em preparação a partir do onboarding iFood verificado",
            commercial_terms_status="not_contracted",
        ),
        origin="ifood_onboarding",
        actor=actor,
        idempotency_key=f"ifood-onboarding:{row.id}",
        # Hash já calculado no pré-cadastro: identidade evita re-hash e
        # o texto puro nunca existe neste fluxo.
        password_hasher=lambda value: value,
    )
    return int(result["id"])


def _provision_receipts(db: Session, request_id: str):
    """O recibo é gravado na mesma transação que o tenant e o administrador."""
    if db.get_bind().dialect.name == "postgresql":
        statement = (
            "SELECT restaurante_id, admin_user_id "
            "FROM koma_internal.ifood_provision_receipt(:request_id)"
        )
    else:
        statement = """
            SELECT restaurante_id, json_extract(after_data, '$.admin_user_id')
            FROM super_admin_audit_logs
            WHERE action = 'UNIVERSAL_TENANT_PROVISION'
              AND json_extract(after_data, '$.origin') = 'ifood_onboarding'
              AND json_extract(after_data, '$.idempotency_key') = 'ifood-onboarding:' || :request_id
        """
    return db.execute(text(statement), {"request_id": request_id}).all()


def _email_owners(db: Session, email: str):
    if db.get_bind().dialect.name == "postgresql":
        statement = "SELECT restaurante_id, id FROM koma_internal.auth_user_candidates(:email, NULL)"
    else:
        statement = "SELECT restaurante_id, id FROM usuarios WHERE lower(email) = :email"
    return db.execute(text(statement), {"email": email.strip().lower()}).all()


def _resolve_new_tenant(db, row, *, actor, evidence, now):
    """A trava da solicitação sobrevive às trocas de tenant do motor."""
    from .universal_provisioning import ProvisioningEmailConflict

    receipts = _provision_receipts(db, row.id)
    owners = _email_owners(db, row.contact_email)
    if not receipts and not owners and not row.restaurante_id and not row.provisioned_restaurante_id:
        try:
            with TenantSession(bind=db.get_bind()) as provision_db:
                _provision_new_restaurant(provision_db, row, actor=actor)
        except ProvisioningEmailConflict:
            _mark_conflict_and_raise(
                db, row, actor=actor, evidence=evidence, now=now,
                detail="Já existe uma conta com este e-mail. Use Integrações na loja de origem.",
            )
        except Exception as exc:
            # A conexão pode ter falhado inclusive DEPOIS do commit do motor.
            # Não expor detalhes de banco, PII ou identificadores no retorno.
            raise OnboardingError(
                "Não foi possível concluir o cadastro. Repita a verificação.", status_code=409,
            ) from exc
        receipts = _provision_receipts(db, row.id)
        owners = _email_owners(db, row.contact_email)

    # Nunca adotar a conta pelo e-mail, CNPJ, slug ou nome da loja. Exigir
    # o recibo exato E o mesmo administrador. Ambiguidade interrompe o fluxo.
    if (
        len(receipts) != 1 or len(owners) != 1 or receipts[0] != owners[0]
        or not receipts[0][1]
        or receipts[0][0] in _PROTECTED_TENANT_IDS
        or row.restaurante_id not in (None, receipts[0][0])
        or row.provisioned_restaurante_id not in (None, receipts[0][0])
    ):
        _mark_conflict_and_raise(
            db, row, actor=actor, evidence=evidence, now=now,
            detail=(
                "Já existe uma conta com este e-mail ou o cadastro não pôde ser confirmado. "
                "Confira o acesso em Integrações na loja de origem."
            ),
        )
    tenant_id, admin_id = receipts[0]
    if not row.restaurante_id:
        row.restaurante_id = row.provisioned_restaurante_id = tenant_id
        _clear_admin_password_hash(row)
        # A solicitação agora é visível ao tenant. O vínculo e a transição
        # final são atômicos no escopo dele, sem trocar a identidade da transação.
        db.commit()
    return tenant_id, admin_id


def _pending_for_merchant(db, tenant_id, merchant_id):
    """Uma intenção legada só pode ser usada se for única e exata."""
    rows = db.query(MarketplaceMerchantBinding).filter(
        MarketplaceMerchantBinding.restaurante_id == tenant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True)
        | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
    ).with_for_update().limit(2).all()
    if not rows:
        return None
    if (
        len(rows) != 1 or rows[0].active
        or rows[0].authorization_status != "pending"
        or rows[0].merchant_id != merchant_id
    ):
        raise OnboardingError(
            "Confira a unidade e os vínculos atuais em Integrações antes de continuar.", status_code=409,
        )
    return rows[0]


def _exact_binding(db, tenant_id, binding_id, merchant_id):
    binding = db.query(MarketplaceMerchantBinding).filter_by(
        id=binding_id, restaurante_id=tenant_id, provider="ifood", merchant_id=merchant_id,
    ).with_for_update().one_or_none()
    if not binding or binding.active:
        raise OnboardingError(
            "O vínculo mudou ou já está ativo. Confira a unidade em Integrações.", status_code=409,
        )
    return binding


def _upsert_authorized_binding(db, row, *, merchant_id, merchant_name, modules, now):
    """Usa exclusivamente a intenção da solicitação, nunca a mais recente."""
    binding = _pending_for_merchant(db, row.restaurante_id, merchant_id)
    if row.binding_id and (not binding or binding.id != row.binding_id):
        raise OnboardingError("A intenção de vínculo mudou. Confira a unidade.", status_code=409)
    if not binding:
        binding = MarketplaceMerchantBinding(
            id=str(uuid.uuid4()), restaurante_id=row.restaurante_id,
            provider="ifood", merchant_id=merchant_id, created_at=now,
        )
        db.add(binding)
    if merchant_name:
        binding.merchant_name = merchant_name
    binding.environment = "production"
    binding.authorization_status = "authorized"
    binding.authorized_modules = modules
    binding.active = binding.auto_accept = False
    binding.last_sync_error = None
    binding.updated_at = now
    db.flush([binding])
    row.binding_id = binding.id


def _locked_request(db, request_id, now):
    row = db.query(IfoodOnboardingRequest).filter_by(
        id=str(request_id),
    ).populate_existing().with_for_update().one_or_none()
    if row is None:
        raise OnboardingError("Solicitação não encontrada.", status_code=404)
    if _lazy_expire(db, row, now=now):
        db.commit()
        raise OnboardingError("Solicitação expirada.", status_code=409)
    return row


def _change(db, row, *, action, status, actor, evidence, now, note=None):
    previous = row.status
    row.status = status
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action=action, actor=actor, evidence=evidence, now=now,
        from_status=previous, to_status=status, note=note,
    )
    db.flush()
    return row


def _verify(db, row, *, actor, evidence, merchant_id, merchant_name, modules, now):
    if row.status in (STATUS_VERIFIED, STATUS_RELEASED) and row.binding_id:
        return row
    if row.status != STATUS_VERIFYING or merchant_id != row.merchant_id:
        raise OnboardingError(
            "Registre a aprovação da unidade exata antes de verificar.", status_code=409,
        )
    clean_modules = _normalize_modules(modules)
    request_id = row.id
    tenant_id, admin_id = row.restaurante_id, None
    if _active_binding_owner(db, merchant_id):
        _mark_conflict_and_raise(
            db, row, actor=actor, evidence=evidence, now=now,
            detail="Já existe um vínculo ativo para esta unidade. Nenhum vínculo foi alterado.",
        )
    if row.source == "new":
        tenant_id, admin_id = _resolve_new_tenant(db, row, actor=actor, evidence=evidence, now=now)
    if not tenant_id or tenant_id in _PROTECTED_TENANT_IDS:
        raise OnboardingError("Loja não elegível para vínculo iFood.", status_code=409)

    with tenant_session_scope(db, tenant_id):
        # A troca de escopo encerra a transação anterior. Conferir novamente
        # sob lock: uma recusa ou revogação concorrente não pode ser desfeita.
        row = _locked_request(db, request_id, now)
        if row.restaurante_id != tenant_id or row.merchant_id != merchant_id:
            raise OnboardingError("Confira a unidade exata.", status_code=409)
        if row.status in (STATUS_VERIFIED, STATUS_RELEASED) and row.binding_id:
            return row
        if row.status != STATUS_VERIFYING:
            raise OnboardingError("A solicitação mudou. Atualize a fila.", status_code=409)
        profile_cnpj = prefill_cnpj_for_restaurant(db, tenant_id)
        if profile_cnpj and profile_cnpj != row.cnpj:
            _mark_conflict_and_raise(
                db, row, actor=actor, evidence=evidence, now=now,
                detail="O CNPJ diverge do perfil fiscal. Confira a unidade.",
            )
        if admin_id:
            admin = db.query(Usuario).filter_by(
                id=admin_id, restaurante_id=tenant_id, cargo="admin", email=row.contact_email,
            ).with_for_update().one_or_none()
            if not admin or admin.removed_at or admin.status != "ativo":
                _mark_conflict_and_raise(
                    db, row, actor=actor, evidence=evidence, now=now,
                    detail="Não foi possível confirmar o administrador. Confira o cadastro.",
                )
        name = (str(merchant_name or "").strip()[:160] or None) if merchant_name is not None else row.merchant_name
        _upsert_authorized_binding(
            db, row, merchant_id=merchant_id, merchant_name=name, modules=clean_modules, now=now,
        )
        row.merchant_name = name
        row.verified_at = now
        _clear_admin_password_hash(row)
        _change(
            db, row, action="verify", status=STATUS_VERIFIED, actor=actor, evidence=evidence,
            now=now, note="Conferência manual de Order e Events. Vínculo e autoaceite inativos.",
        )
        db.commit()
    return row


def _close(db, row, *, action, actor, evidence, now):
    status = STATUS_CANCELLED if action == "revoke" else STATUS_REJECTED
    if row.status == status:
        return row
    if row.status in TERMINAL_STATUSES or row.status == STATUS_RELEASED:
        raise OnboardingError("Esta solicitação não pode mais ser alterada.", status_code=409)
    if row.status == STATUS_VERIFIED and action != "revoke":
        raise OnboardingError("Use revogar para encerrar um vínculo verificado.", status_code=409)
    if row.binding_id:
        binding = _exact_binding(db, row.restaurante_id, row.binding_id, row.merchant_id)
        binding.authorization_status = "not_connected"
        binding.auto_accept = False
        binding.updated_at = now
    _clear_admin_password_hash(row)
    return _change(
        db, row, action=action, status=status, actor=actor, evidence=evidence, now=now,
    )


def transition(
    db: Session,
    request_id: str,
    *,
    action: str,
    actor: str,
    evidence: Any,
    merchant_id: Any = None,
    merchant_name: Any = None,
    modules: Any = None,
    now: Optional[datetime] = None,
) -> IfoodOnboardingRequest:
    """Conferência manual da unidade. Este serviço nunca inicia a operação."""
    moment = _utc_now(now)
    action = str(action or "").strip().lower()
    audit = {
        "actor": str(actor or "").strip()[:160] or "superadmin",
        "evidence": _require_evidence(evidence),
        "now": moment,
    }
    row = _locked_request(db, request_id, moment)
    if action == "release_operational":
        raise OnboardingError(
            "A liberação operacional está bloqueada. Este cadastro não ativa pedidos.", status_code=409,
        )
    if action in ("reject", "revoke"):
        if row.restaurante_id:
            with tenant_session_scope(db, row.restaurante_id):
                row = _locked_request(db, request_id, moment)
                _close(db, row, action=action, **audit)
                db.commit()
            return row
        return _close(db, row, action=action, **audit)
    if action == "conflict":
        if row.status not in PENDING_STATUSES:
            raise OnboardingError("Esta solicitação não está mais pendente.", status_code=409)
        return _change(db, row, action=action, status=STATUS_CONFLICT, **audit)
    if action not in ("mark_requested", "record_approval", "verify"):
        raise OnboardingError("Ação inválida para esta solicitação.")

    merchant = validate_merchant_id(merchant_id, required=action != "mark_requested") or row.merchant_id
    if not merchant:
        raise OnboardingError("Informe o merchant_id da unidade exata no Portal do Parceiro.")
    if row.merchant_id and row.merchant_id != merchant:
        raise OnboardingError("O merchant_id não confere com o da solicitação.", status_code=409)
    if action == "verify":
        return _verify(
            db, row, merchant_id=merchant, merchant_name=merchant_name, modules=modules, **audit,
        )
    if action == "record_approval":
        if row.status == STATUS_VERIFYING:
            return row
        if row.status != STATUS_AWAITING or merchant != row.merchant_id:
            raise OnboardingError("Registre primeiro a solicitação no Portal do Parceiro.", status_code=409)
        return _change(
            db, row, action=action, status=STATUS_VERIFYING, **audit,
            note="Aprovação do responsável registrada. Falta conferir a unidade e os módulos.",
        )
    if row.status == STATUS_AWAITING:
        return row
    if row.status not in (STATUS_RECEIVED, STATUS_CONFLICT):
        raise OnboardingError("Não é possível registrar solicitação neste estado.", status_code=409)
    row.merchant_id = merchant
    if merchant_name is not None:
        row.merchant_name = str(merchant_name or "").strip()[:160] or None
    row.requested_at = moment
    return _change(db, row, action=action, status=STATUS_AWAITING, **audit)
