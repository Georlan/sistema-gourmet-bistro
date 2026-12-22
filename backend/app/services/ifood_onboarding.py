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
  para teste, NÃO recebendo pedidos). Só ``release_operational`` ativa.
- Nunca pedir/guardar senha do iFood. A senha do admin KÔMA é opcional no
  pré-cadastro: só o hash bcrypt é persistido (``admin_password_hash``),
  nunca retornado/logado, e é limpo após o provisionamento — sem senha,
  o dono ativa pelo convite existente. O token de retomada pré-tenant é
  opaco e só o hash SHA-256 é persistido.
- App centralizado homologado apenas em ORDER+EVENTS: módulos
  catalog/financial/shipping nunca são marcados como autorizados aqui
  (sem Merchant/Catalog homologados, não há cardápio pronto nem vínculo
  automático de loja).
"""

from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from ..database import tenant_session_scope
from ..models import IfoodOnboardingRequest, MarketplaceMerchantBinding, Restaurante
from ..security import get_password_hash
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
# Expiração preguiçosa só derruba quem ainda espera aprovação/verificação;
# conflito aguarda revisão do operador e verificado/liberado não expira.
EXPIRABLE_STATUSES = PENDING_STATUSES

NEXT_STEPS: dict[str, str] = {
    STATUS_RECEIVED: (
        "Solicitação recebida. Nossa equipe vai solicitar a autorização da "
        "loja no iFood; você não precisa enviar senha de nada."
    ),
    STATUS_AWAITING: (
        "Aguardando a aprovação da loja no Portal do Parceiro do iFood. "
        "Quem aprova é o dono da loja, no portal dele."
    ),
    STATUS_VERIFYING: "Estamos conferindo a autorização da loja no iFood.",
    STATUS_VERIFIED: (
        "Loja autorizada e pronta para teste. O recebimento de pedidos ainda "
        "está desligado até a liberação operacional."
    ),
    STATUS_RELEASED: "Loja liberada para operar recebendo pedidos do iFood.",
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
    if re.search(r"[A-Za-z]", raw):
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
    if not _EMAIL_RE.fullmatch(email):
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


def _hash_admin_password(password: Any) -> Optional[str]:
    """Valida a senha opcional do admin KÔMA e devolve só o hash bcrypt.

    Mesma política do /comecar atual: 8–72 caracteres e no máximo
    72 bytes. Texto puro nunca é persistido, retornado ou logado.
    """
    if password is None:
        return None
    if (
        not isinstance(password, str)
        or not 8 <= len(password) <= 72
        or len(password.encode("utf-8")) > 72
    ):
        raise OnboardingError(
            "A senha deve possuir entre 8 caracteres e 72 bytes."
        )
    return get_password_hash(password)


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
    if raw is None:
        modules["events"] = True
        modules["order"] = True
        return modules
    if not isinstance(raw, dict):
        raise OnboardingError("Módulos inválidos: informe um objeto com events/order.")
    for key in _HOMOLOGATED_MODULES:
        if key in raw:
            modules[key] = bool(raw[key])
    # catalog/financial/shipping ficam False mesmo se pedidos: sem
    # Merchant/Catalog homologados, marcar seria prometer o que não existe.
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
        "merchant_name": row.merchant_name,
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
        "merchant_name": row.merchant_name,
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
    now: Optional[datetime] = None,
) -> tuple[IfoodOnboardingRequest, str]:
    """Pré-cadastro pré-tenant: sem reserva de CNPJ/merchant, token opaco.

    ``password`` é a senha opcional do admin KÔMA (nunca a do iFood):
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
    admin_password_hash = _hash_admin_password(password)
    moment = _utc_now(now)
    token = secrets.token_urlsafe(32)
    row = IfoodOnboardingRequest(
        id=str(uuid.uuid4()),
        restaurante_id=None,
        resume_token_hash=hash_resume_token(token),
        admin_password_hash=admin_password_hash,
        source="new",
        cnpj=clean_cnpj,
        merchant_id=clean_merchant,
        merchant_name=(str(merchant_name or "").strip()[:160] or None),
        status=STATUS_RECEIVED,
        evidence=[],
        requested_at=moment,
        expires_at=moment + timedelta(days=RESUME_TOKEN_TTL_DAYS),
        created_at=moment,
        updated_at=moment,
        **contact,
    )
    db.add(row)
    db.flush()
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
        .filter(IfoodOnboardingRequest.resume_token_hash == hash_resume_token(raw))
        .one_or_none()
    )
    if row is not None:
        _lazy_expire(db, row, now=_utc_now(now))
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
    if row.status not in PENDING_STATUSES and row.status != STATUS_CONFLICT:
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
    try:
        from ..fiscal_models import RestaurantFiscalProfile
    except Exception:  # pragma: no cover - módulo sempre presente no app
        return None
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
) -> IfoodOnboardingRequest:
    """Caminho do restaurante já cadastrado: reusa a solicitação viva do tenant."""
    moment = _utc_now(now)
    restaurante = db.get(Restaurante, restaurante_id)
    if restaurante is None:
        raise OnboardingError("Restaurante não encontrado.", status_code=404)

    clean_merchant = validate_merchant_id(merchant_id)
    clean_name = str(merchant_name or "").strip()[:160] or None
    if cnpj is not None and str(cnpj).strip():
        clean_cnpj = validate_cnpj(cnpj)
    else:
        clean_cnpj = prefill_cnpj_for_restaurant(db, restaurante_id)
        if not clean_cnpj:
            raise OnboardingError(
                "Informe o CNPJ da loja para solicitar a conexão com o iFood."
            )

    row = current_request_for_restaurant(db, restaurante_id, now=moment)
    if row is not None and row.status in TERMINAL_STATUSES:
        row = None

    if row is not None and row.status in (STATUS_VERIFIED, STATUS_RELEASED):
        # Já verificado/liberado: não rebaixa nem troca merchant por formulário.
        if clean_merchant and row.merchant_id and clean_merchant != row.merchant_id:
            raise OnboardingError(
                "Esta loja já tem vínculo iFood verificado para outro merchant_id. "
                "Fale com o suporte para trocar.",
                status_code=409,
            )
        return row

    # Intenção pendente no binding existente (nunca concede autorização).
    binding = None
    if clean_merchant:
        from .ifood_channel_settings import save_ifood_connection_request

        try:
            binding = save_ifood_connection_request(
                db,
                restaurant_id=restaurante_id,
                merchant_id=clean_merchant,
                merchant_name=clean_name,
            )
        except ValueError as exc:
            raise OnboardingError(str(exc), status_code=409) from exc

    if row is None:
        # Contato vem do usuário logado do tenant e pode estar incompleto
        # (telefone opcional no cadastro); sentinelas visíveis ao operador
        # evitam travar a solicitação por dado que o formulário não pede.
        email = str(contact_email or "").strip().lower()
        if not _EMAIL_RE.fullmatch(email):
            email = f"restaurante-{restaurante_id}@koma.invalid"
        phone_digits = re.sub(r"\D", "", str(contact_phone or ""))
        contact = {
            "contact_name": (str(contact_name or "").strip() or restaurante.nome)[:160],
            "contact_email": email[:160],
            "contact_phone": (phone_digits or "0000000000")[:32],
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
            requested_at=moment,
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
        if clean_name:
            row.merchant_name = clean_name
        if row.status == STATUS_CONFLICT and clean_merchant:
            # Correção do merchant pelo dono volta para a fila do operador.
            row.status = STATUS_RECEIVED
        row.expires_at = moment + timedelta(days=RESUME_TOKEN_TTL_DAYS)
        row.updated_at = moment
    if binding is not None:
        row.binding_id = binding.id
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
        query.order_by(IfoodOnboardingRequest.created_at.asc())
        .limit(max(1, min(int(limit or 200), 500)))
        .all()
    )
    for row in rows:
        _lazy_expire(db, row, now=moment)
    return rows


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


def _inspect_target_tenant(
    db: Session, restaurante_id: int, merchant_id: str
) -> dict[str, bool]:
    """Lê restaurante/binding no escopo do tenant alvo (RLS do binding).

    A entrada no escopo descarta a transação corrente; chamar antes de
    qualquer escrita pendente que precise sobreviver.
    """
    with tenant_session_scope(db, int(restaurante_id)):
        exists = db.get(Restaurante, int(restaurante_id)) is not None
        other_active = (
            db.query(MarketplaceMerchantBinding.id)
            .filter(
                MarketplaceMerchantBinding.restaurante_id == int(restaurante_id),
                MarketplaceMerchantBinding.provider == "ifood",
                MarketplaceMerchantBinding.active.is_(True),
                MarketplaceMerchantBinding.merchant_id != merchant_id,
            )
            .first()
            is not None
        )
    return {"exists": exists, "other_active": other_active}


def _email_exists_anywhere(db: Session, email: str) -> bool:
    clean = str(email or "").strip().lower()
    if not clean:
        return False
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        rows = db.execute(
            text("SELECT id FROM koma_internal.auth_user_candidates(:identifier, NULL)"),
            {"identifier": clean},
        ).all()
        return len(rows) > 0
    found = db.execute(
        text("SELECT 1 FROM usuarios WHERE lower(coalesce(email, '')) = :identifier LIMIT 1"),
        {"identifier": clean},
    ).scalar_one_or_none()
    return found is not None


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


def _upsert_authorized_binding(
    db: Session,
    *,
    restaurante_id: int,
    merchant_id: str,
    merchant_name: Optional[str],
    modules: dict[str, bool],
    now: datetime,
) -> str:
    """Cria/atualiza o binding no escopo do tenant alvo e comita ali.

    A RLS de ``marketplace_merchant_bindings`` é só do tenant dono, então o
    operador (contexto 0) escreve entrando no escopo do alvo. Se a etapa
    seguinte (atualizar a solicitação) falhar, repetir o verify reaproveita
    este mesmo binding — nunca duplica.
    """
    with tenant_session_scope(db, int(restaurante_id)):
        binding = (
            db.query(MarketplaceMerchantBinding)
            .filter(
                MarketplaceMerchantBinding.restaurante_id == restaurante_id,
                MarketplaceMerchantBinding.provider == "ifood",
                MarketplaceMerchantBinding.merchant_id == merchant_id,
            )
            .order_by(MarketplaceMerchantBinding.updated_at.desc())
            .with_for_update()
            .first()
        )
        if binding is None:
            # Reaproveita a intenção pendente do próprio tenant, se existir.
            binding = (
                db.query(MarketplaceMerchantBinding)
                .filter(
                    MarketplaceMerchantBinding.restaurante_id == restaurante_id,
                    MarketplaceMerchantBinding.provider == "ifood",
                    MarketplaceMerchantBinding.active.is_(False),
                    MarketplaceMerchantBinding.authorization_status == "pending",
                )
                .order_by(MarketplaceMerchantBinding.updated_at.desc())
                .with_for_update()
                .first()
            )
        if binding is None:
            binding = MarketplaceMerchantBinding(
                id=str(uuid.uuid4()),
                restaurante_id=restaurante_id,
                provider="ifood",
                merchant_id=merchant_id,
                created_at=now,
            )
            db.add(binding)
        binding.merchant_id = merchant_id
        if merchant_name:
            binding.merchant_name = merchant_name
        binding.environment = "production"
        binding.authorization_status = "authorized"
        binding.authorized_modules = dict(modules)
        binding.auto_accept = False
        # Pronto para teste, NÃO recebendo: só release_operational ativa.
        binding.active = False
        binding.last_sync_error = None
        binding.updated_at = now
        db.flush()
        binding_id = str(binding.id)
        db.commit()
    return binding_id


def _mutate_binding_in_tenant_scope(
    db: Session,
    *,
    restaurante_id: Optional[int],
    binding_id: Optional[str],
    now: datetime,
    mutate,
) -> Optional[dict[str, Any]]:
    """Aplica ``mutate(binding)`` no escopo do tenant e comita; retorna snapshot."""
    if not restaurante_id or not binding_id:
        return None
    with tenant_session_scope(db, int(restaurante_id)):
        binding = db.get(MarketplaceMerchantBinding, binding_id)
        if binding is None or binding.restaurante_id != int(restaurante_id):
            return None
        snapshot = {
            "id": str(binding.id),
            "merchant_id": binding.merchant_id,
            "active": bool(binding.active),
            "authorization_status": binding.authorization_status,
            "authorized_modules": dict(binding.authorized_modules or {}),
        }
        mutate(binding)
        binding.updated_at = now
        db.flush()
        db.commit()
    return snapshot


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
    nasce ativo com essa senha. Sem hash, o token de convite gerado pelo
    motor NÃO é retornado nem guardado aqui e a ativação do dono segue o
    fluxo existente de convite/recuperação.
    """
    from .universal_provisioning import UniversalProvisioningInput, provision_restaurant

    admin_password_hash = row.admin_password_hash or None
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
        origin="super_admin",
        actor=actor,
        idempotency_key=f"ifood-onboarding:{row.id}",
        # Hash já calculado no pré-cadastro: identidade evita re-hash e
        # o texto puro nunca existe neste fluxo. Sem hash, hasher padrão.
        **({"password_hasher": lambda value: value} if admin_password_hash else {}),
    )
    return int(result["id"])


def transition(
    db: Session,
    request_id: str,
    *,
    action: str,
    actor: str,
    evidence: Any,
    merchant_id: Any = None,
    merchant_name: Any = None,
    target_restaurante_id: Optional[int] = None,
    modules: Any = None,
    now: Optional[datetime] = None,
) -> IfoodOnboardingRequest:
    """Transição do operador; evidência é obrigatória em todas as ações."""
    moment = _utc_now(now)
    clean_action = str(action or "").strip().lower()
    clean_evidence = _require_evidence(evidence)
    clean_actor = str(actor or "").strip()[:160] or "superadmin"

    row = (
        db.query(IfoodOnboardingRequest)
        .filter(IfoodOnboardingRequest.id == str(request_id))
        .with_for_update()
        .one_or_none()
    )
    if row is None:
        raise OnboardingError("Solicitação de onboarding não encontrada.", status_code=404)
    _lazy_expire(db, row, now=moment)

    if clean_action == "mark_requested":
        return _mark_requested(
            db, row, actor=clean_actor, evidence=clean_evidence,
            merchant_id=merchant_id, merchant_name=merchant_name, now=moment,
        )
    if clean_action == "verify":
        return _verify(
            db, row, actor=clean_actor, evidence=clean_evidence,
            merchant_id=merchant_id, merchant_name=merchant_name,
            target_restaurante_id=target_restaurante_id, modules=modules, now=moment,
        )
    if clean_action == "reject":
        return _reject(db, row, actor=clean_actor, evidence=clean_evidence, now=moment)
    if clean_action == "conflict":
        if row.status in TERMINAL_STATUSES or row.status == STATUS_RELEASED:
            raise OnboardingError(
                f"Não é possível marcar conflito a partir de '{row.status}'.", status_code=409
            )
        previous = row.status
        row.status = STATUS_CONFLICT
        row.operator_actor = clean_actor
        row.updated_at = moment
        _append_evidence(
            row, action="conflict", actor=clean_actor, evidence=clean_evidence,
            from_status=previous, to_status=STATUS_CONFLICT, now=moment,
        )
        db.flush()
        return row
    if clean_action == "release_operational":
        return _release_operational(
            db, row, actor=clean_actor, evidence=clean_evidence, now=moment
        )
    if clean_action == "revoke":
        return _revoke(db, row, actor=clean_actor, evidence=clean_evidence, now=moment)
    raise OnboardingError(
        "Ação inválida. Use mark_requested, verify, reject, conflict, "
        "release_operational ou revoke."
    )


def _mark_requested(db, row, *, actor, evidence, merchant_id, merchant_name, now):
    if row.status == STATUS_AWAITING:
        return row  # idempotente
    if row.status not in (STATUS_RECEIVED, STATUS_CONFLICT):
        raise OnboardingError(
            f"Não é possível registrar solicitação no portal a partir de '{row.status}'.",
            status_code=409,
        )
    clean_merchant = validate_merchant_id(merchant_id) or row.merchant_id
    if not clean_merchant:
        raise OnboardingError(
            "Informe o merchant_id para registrar a solicitação no Portal do Parceiro."
        )
    previous = row.status
    row.merchant_id = clean_merchant
    if merchant_name is not None:
        row.merchant_name = str(merchant_name or "").strip()[:160] or None
    row.status = STATUS_AWAITING
    row.requested_at = now
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action="mark_requested", actor=actor, evidence=evidence,
        from_status=previous, to_status=STATUS_AWAITING, now=now,
        note="Solicitação de autorização registrada no Portal do Parceiro (Order+Events).",
    )
    db.flush()
    return row


def _reload_request(db, request_id: str) -> IfoodOnboardingRequest:
    db.expire_all()
    return (
        db.query(IfoodOnboardingRequest)
        .filter(IfoodOnboardingRequest.id == request_id)
        .with_for_update()
        .one()
    )


def _verify(
    db, row, *, actor, evidence, merchant_id, merchant_name,
    target_restaurante_id, modules, now,
):
    clean_merchant = validate_merchant_id(merchant_id, required=True)
    clean_name = (
        str(merchant_name or "").strip()[:160] or None
    ) if merchant_name is not None else row.merchant_name
    clean_modules = _normalize_modules(modules)
    request_id = row.id
    source = row.source
    row_restaurante_id = row.restaurante_id
    row_provisioned_id = row.provisioned_restaurante_id
    contact_email = row.contact_email

    # Replay idempotente: já verificado/liberado para o mesmo merchant.
    if row.status in (STATUS_VERIFIED, STATUS_RELEASED):
        if row.merchant_id == clean_merchant and row.binding_id:
            _clear_admin_password_hash(row)
            db.flush()
            return row
        raise OnboardingError(
            "Solicitação já verificada para outro merchant_id.", status_code=409
        )
    if row.status in TERMINAL_STATUSES:
        raise OnboardingError(
            f"Não é possível verificar uma solicitação '{row.status}'.", status_code=409
        )
    if row.merchant_id and row.merchant_id != clean_merchant:
        raise OnboardingError(
            "merchant_id não confere com o da solicitação. Confira o ID exato "
            "da loja autorizada no Portal do Parceiro.",
            status_code=409,
        )
    previous_status = row.status

    # Conflito: merchant já ATIVO em outro tenant (sem expor a outra loja).
    active_owner = _active_binding_owner(db, clean_merchant)
    known_target = target_restaurante_id or row_restaurante_id or row_provisioned_id
    if active_owner is not None and (
        known_target is None or active_owner[0] != int(known_target)
    ):
        _mark_conflict_and_raise(
            db, row, actor=actor, evidence=evidence, now=now,
            detail=(
                "Este merchant_id já está ativo em outra loja. A solicitação "
                "foi marcada como conflito para revisão."
            ),
        )

    # Resolve o tenant alvo sem provisionar duas vezes.
    provisioned_now = False
    if target_restaurante_id is not None:
        if source == "existing" and row_restaurante_id not in (None, target_restaurante_id):
            raise OnboardingError(
                "Solicitação de restaurante existente não pode ser movida para outro tenant.",
                status_code=409,
            )
        target_id = int(target_restaurante_id)
    elif row_restaurante_id is not None:
        target_id = int(row_restaurante_id)
    elif row_provisioned_id is not None:
        target_id = int(row_provisioned_id)
    else:
        target_id = None

    if target_id is not None and target_id in _PROTECTED_TENANT_IDS:
        _mark_conflict_and_raise(
            db, row, actor=actor, evidence=evidence, now=now,
            detail="Tenant protegido não é elegível para vínculo iFood de produção.",
        )

    if target_id is not None:
        # Existência e binding ativo de outro merchant, no escopo do alvo
        # (RLS). A troca de escopo descarta a transação corrente; a
        # solicitação é recarregada em seguida.
        inspection = _inspect_target_tenant(db, target_id, clean_merchant)
        row = _reload_request(db, request_id)
        if row.status in (STATUS_VERIFIED, STATUS_RELEASED) and row.binding_id:
            return row
        if not inspection["exists"]:
            raise OnboardingError("Restaurante alvo não encontrado.", status_code=404)
        if inspection["other_active"]:
            _mark_conflict_and_raise(
                db, row, actor=actor, evidence=evidence, now=now,
                detail=(
                    "Este restaurante já recebe pedidos de outro merchant_id. "
                    "Desconecte o vínculo atual antes de verificar um novo."
                ),
            )

    if target_id is None:
        # source="new": e-mail já existente vira conflito para revisão; o
        # operador pode repetir informando target_restaurante_id explícito.
        if _email_exists_anywhere(db, contact_email):
            _mark_conflict_and_raise(
                db, row, actor=actor, evidence=evidence, now=now,
                detail=(
                    "Já existe uma conta KÔMA com este e-mail. Revise e, se for "
                    "a mesma loja, repita a verificação informando o "
                    "restaurante alvo explicitamente."
                ),
            )
        try:
            target_id = _provision_new_restaurant(db, row, actor=actor)
        except Exception as exc:  # motor pode levantar HTTPException/IntegrityError
            if db.in_transaction():
                db.rollback()
            fresh = db.get(IfoodOnboardingRequest, request_id)
            if fresh is not None and fresh.status not in TERMINAL_STATUSES:
                fresh.status = STATUS_VERIFYING
                fresh.operator_actor = actor
                fresh.updated_at = now
                _append_evidence(
                    fresh, action="verify", actor=actor, evidence=evidence,
                    from_status=previous_status, to_status=STATUS_VERIFYING, now=now,
                    note="Provisionamento não concluído; verificação pode ser repetida.",
                )
                db.commit()
            detail = getattr(exc, "detail", None) or "Não foi possível provisionar o restaurante."
            raise OnboardingError(str(detail), status_code=409) from exc
        provisioned_now = True
        # O motor comita e troca o escopo de tenant; recarrega a solicitação.
        row = _reload_request(db, request_id)
        if row.status in (STATUS_VERIFIED, STATUS_RELEASED) and row.binding_id:
            _clear_admin_password_hash(row)
            db.flush()
            return row
        if target_id in _PROTECTED_TENANT_IDS:
            _mark_conflict_and_raise(
                db, row, actor=actor, evidence=evidence, now=now,
                detail="Tenant protegido não é elegível para vínculo iFood de produção.",
            )

    # Binding nasce autorizado mas inativo, escrito no escopo do tenant alvo.
    binding_id = _upsert_authorized_binding(
        db,
        restaurante_id=int(target_id),
        merchant_id=clean_merchant,
        merchant_name=clean_name,
        modules=clean_modules,
        now=now,
    )
    row = _reload_request(db, request_id)
    if row.status in (STATUS_VERIFIED, STATUS_RELEASED) and row.binding_id:
        _clear_admin_password_hash(row)
        db.flush()
        return row
    previous = row.status
    row.merchant_id = clean_merchant
    if clean_name:
        row.merchant_name = clean_name
    row.restaurante_id = int(target_id)
    if provisioned_now:
        row.provisioned_restaurante_id = int(target_id)
    row.binding_id = binding_id
    _clear_admin_password_hash(row)
    row.status = STATUS_VERIFIED
    row.verified_at = now
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action="verify", actor=actor, evidence=evidence,
        from_status=previous, to_status=STATUS_VERIFIED, now=now,
        note=(
            "Binding autorizado (Order+Events conforme evidência), "
            "active=False e auto_accept=False: pronto para teste, sem receber. "
            + (
                "Restaurante provisionado em preparação (defer_trial, sem "
                "cobrança/trial novo; plano interno padrão do motor)."
                if provisioned_now
                else "Restaurante existente reutilizado, sem novo tenant."
            )
        ),
    )
    db.flush()
    return row

def _reject(db, row, *, actor, evidence, now):
    if row.status == STATUS_REJECTED:
        return row
    if row.status in (STATUS_VERIFIED, STATUS_RELEASED):
        raise OnboardingError(
            "Solicitação já verificada não pode ser recusada; use revoke.",
            status_code=409,
        )
    if row.status in TERMINAL_STATUSES:
        raise OnboardingError(
            f"Não é possível recusar uma solicitação '{row.status}'.", status_code=409
        )
    request_id, restaurante_id, binding_id = row.id, row.restaurante_id, row.binding_id

    def _disconnect_pending(binding):
        if not binding.active and binding.authorization_status == "pending":
            binding.authorization_status = "not_connected"

    _mutate_binding_in_tenant_scope(
        db, restaurante_id=restaurante_id, binding_id=binding_id, now=now,
        mutate=_disconnect_pending,
    )
    row = _reload_request(db, request_id)
    previous = row.status
    row.status = STATUS_REJECTED
    _clear_admin_password_hash(row)
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action="reject", actor=actor, evidence=evidence,
        from_status=previous, to_status=STATUS_REJECTED, now=now,
    )
    db.flush()
    return row


def _release_operational(db, row, *, actor, evidence, now):
    if row.status == STATUS_RELEASED:
        return row  # idempotente
    if row.status != STATUS_VERIFIED:
        raise OnboardingError(
            "Liberação operacional só é permitida após a verificação "
            "(verified_ready_for_test).",
            status_code=409,
        )
    request_id, restaurante_id, binding_id = row.id, row.restaurante_id, row.binding_id
    merchant_id = row.merchant_id
    if not restaurante_id or not binding_id or not merchant_id:
        raise OnboardingError(
            "Binding verificado não encontrado para esta solicitação.", status_code=409
        )
    active_owner = _active_binding_owner(db, merchant_id)
    if active_owner is not None and active_owner[1] != binding_id:
        _mark_conflict_and_raise(
            db, row, actor=actor, evidence=evidence, now=now,
            detail=(
                "Este merchant_id já está ativo em outra loja. A solicitação "
                "foi marcada como conflito para revisão."
            ),
        )

    def _activate(binding):
        modules = binding.authorized_modules or {}
        if not (modules.get("events") and modules.get("order")):
            raise OnboardingError(
                "Módulos Events e Order precisam estar autorizados para "
                "liberar a operação.",
                status_code=409,
            )
        binding.active = True
        binding.auto_accept = False
        binding.authorization_status = "authorized"

    snapshot = _mutate_binding_in_tenant_scope(
        db, restaurante_id=restaurante_id, binding_id=binding_id, now=now,
        mutate=_activate,
    )
    if snapshot is None:
        raise OnboardingError(
            "Binding verificado não encontrado para esta solicitação.", status_code=409
        )
    row = _reload_request(db, request_id)
    previous = row.status
    row.status = STATUS_RELEASED
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action="release_operational", actor=actor, evidence=evidence,
        from_status=previous, to_status=STATUS_RELEASED, now=now,
        note="Checklist operacional conferido; binding ativo com auto_accept=False.",
    )
    db.flush()
    return row


def _revoke(db, row, *, actor, evidence, now):
    if row.status == STATUS_CANCELLED:
        return row
    if row.status in (STATUS_REJECTED, STATUS_EXPIRED):
        raise OnboardingError(
            f"Não é possível revogar uma solicitação '{row.status}'.", status_code=409
        )
    request_id, restaurante_id, binding_id = row.id, row.restaurante_id, row.binding_id

    def _deactivate(binding):
        binding.active = False
        binding.auto_accept = False
        binding.authorization_status = "not_connected"

    _mutate_binding_in_tenant_scope(
        db, restaurante_id=restaurante_id, binding_id=binding_id, now=now,
        mutate=_deactivate,
    )
    row = _reload_request(db, request_id)
    previous = row.status
    row.status = STATUS_CANCELLED
    _clear_admin_password_hash(row)
    row.operator_actor = actor
    row.updated_at = now
    _append_evidence(
        row, action="revoke", actor=actor, evidence=evidence,
        from_status=previous, to_status=STATUS_CANCELLED, now=now,
        note="Vínculo inativado; solicitação cancelada.",
    )
    db.flush()
    return row
