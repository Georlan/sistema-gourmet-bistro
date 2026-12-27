"""Serviço de configuração de canal e recebimentos do iFood por loja."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional
from uuid import UUID
import uuid

from sqlalchemy.orm import Session

from .ifood_order_recovery import invalidate_recoveries
from ..models import (
    IfoodInboxEvent,
    IfoodOnboardingRequest,
    Restaurante,
    MarketplaceMerchantBinding,
    MarketplacePaymentMapping,
)

INTERNAL_PAYMENT_METHODS: tuple[dict[str, Any], ...] = (
    {"id": "dinheiro", "label": "Dinheiro", "active": True},
    {"id": "pix", "label": "Pix (KÔMA)", "active": True},
    {"id": "credito", "label": "Cartão de Crédito", "active": True},
    {"id": "debito", "label": "Cartão de Débito", "active": True},
    {"id": "vale_refeicao", "label": "Vale Refeição / Alimentação", "active": True},
    {"id": "ifood_online", "label": "Pago online no iFood (repasse)", "active": True},
)

_DEFAULT_AUTHORIZED_MODULES = {
    "events": False,
    "merchant": False,
    "order": False,
    "catalog": False,
    "financial": False,
    "shipping": False,
}

_ALLOWED_BUCKETS = frozenset({"prepaid", "collect_on_delivery", "review"})
_ALLOWED_ENVIRONMENTS = frozenset({"test", "production"})


def _utc_now(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    return now.replace(tzinfo=timezone.utc) if now.tzinfo is None else now.astimezone(timezone.utc)


def _normalize_modules(raw: Any) -> dict[str, bool]:
    base = dict(_DEFAULT_AUTHORIZED_MODULES)
    if isinstance(raw, dict):
        for key in base:
            if key in raw:
                base[key] = raw[key] is True
    return base


def _derive_connection_and_activity_state(
    binding: Optional[MarketplaceMerchantBinding],
    *,
    last_event_at: Optional[datetime],
    now: datetime,
) -> tuple[str, str, Optional[str]]:
    if binding is None:
        return "nao_conectado", "idle_no_orders", None
    if not binding.active:
        if binding.authorization_status == "action_required":
            return "acao_necessaria", "error", "Revalide as permissões do aplicativo e da loja no iFood."
        if binding.authorization_status == "pending":
            return "aguardando_autorizacao", "idle_no_orders", None
        return "nao_conectado", "idle_no_orders", None

    modules = _normalize_modules(binding.authorized_modules)
    auth_status = binding.authorization_status or "pending"
    if binding.last_sync_error:
        return "acao_necessaria", "error", str(binding.last_sync_error)
    if auth_status == "action_required":
        return "acao_necessaria", "error", "Autorização ou permissão pendente de correção no Portal do Parceiro."
    if auth_status == "pending":
        return "aguardando_autorizacao", "idle_no_orders", None
    if not (modules["events"] and modules["order"]):
        return (
            "acao_necessaria",
            "error",
            "A conexão exige autorização efetiva dos módulos Events e Order.",
        )
    if auth_status != "authorized":
        return "aguardando_autorizacao", "idle_no_orders", None

    # Falta de movimento não é falha de conexão.
    if last_event_at is None:
        return "conectado", "idle_no_orders", None
    last_utc = last_event_at.replace(tzinfo=timezone.utc) if last_event_at.tzinfo is None else last_event_at.astimezone(timezone.utc)
    if (now - last_utc) > timedelta(minutes=15):
        return "conectado", "idle_no_orders", None
    return "conectado", "active_recent", None


def _default_payment_rules() -> list[dict[str, str]]:
    return [
        {"bucket": "prepaid", "external_method": "PIX", "external_brand": "", "internal_method": "ifood_online"},
        {"bucket": "prepaid", "external_method": "CREDIT", "external_brand": "", "internal_method": "ifood_online"},
        {"bucket": "prepaid", "external_method": "DEBIT", "external_brand": "", "internal_method": "ifood_online"},
        {"bucket": "prepaid", "external_method": "DIGITAL_WALLET", "external_brand": "", "internal_method": "ifood_online"},
        {"bucket": "collect_on_delivery", "external_method": "CASH", "external_brand": "", "internal_method": "dinheiro"},
        {"bucket": "collect_on_delivery", "external_method": "CREDIT", "external_brand": "", "internal_method": "credito"},
        {"bucket": "collect_on_delivery", "external_method": "DEBIT", "external_brand": "", "internal_method": "debito"},
        {"bucket": "collect_on_delivery", "external_method": "MEAL_VOUCHER", "external_brand": "", "internal_method": "vale_refeicao"},
    ]


def ensure_default_payment_mappings(db: Session, restaurant_id: int, provider: str = "ifood") -> list[MarketplacePaymentMapping]:
    existing = (
        db.query(MarketplacePaymentMapping)
        .filter(
            MarketplacePaymentMapping.restaurante_id == restaurant_id,
            MarketplacePaymentMapping.provider == provider,
        )
        .all()
    )
    if existing:
        return existing

    now = _utc_now()
    created: list[MarketplacePaymentMapping] = []
    for rule in _default_payment_rules():
        row = MarketplacePaymentMapping(
            id=str(uuid.uuid4()),
            restaurante_id=restaurant_id,
            provider=provider,
            bucket=rule["bucket"],
            external_method=rule["external_method"],
            external_brand=rule["external_brand"],
            internal_method=rule["internal_method"],
            internal_active=True,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
        created.append(row)
    db.flush()
    return created


def _serialize_mapping(row: MarketplacePaymentMapping) -> dict[str, Any]:
    effective_bucket = row.bucket
    review_reason: Optional[str] = None
    if not row.internal_method:
        effective_bucket = "review"
        review_reason = "unlinked_internal_method"
    elif not row.internal_active:
        effective_bucket = "review"
        review_reason = "inactive_internal_method"

    return {
        "id": row.id,
        "provider": row.provider,
        "bucket": row.bucket,
        "effective_bucket": effective_bucket,
        "external_method": row.external_method,
        "external_brand": row.external_brand or "",
        "internal_method": row.internal_method,
        "internal_active": bool(row.internal_active),
        "review_reason": review_reason,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _channel_bindings(db: Session, restaurant_id: int, *, lock: bool = False):
    """O contrato legado representa um canal por vez, nunca a unidade mais recente."""
    query = db.query(MarketplaceMerchantBinding).filter(
        MarketplaceMerchantBinding.restaurante_id == restaurant_id,
        MarketplaceMerchantBinding.provider == "ifood",
        MarketplaceMerchantBinding.active.is_(True)
        | (MarketplaceMerchantBinding.authorization_status != "not_connected"),
    )
    if lock:
        query = query.with_for_update()
    return query.order_by(MarketplaceMerchantBinding.active.desc()).limit(2).all()


def _editable_connection(db: Session, restaurant_id: int):
    # Mesma ordem de locks do cadastro. Um cliente antigo não pode reassociar
    # uma autorização nem desconectar em lote canais de unidades distintas.
    db.get(Restaurante, restaurant_id, with_for_update=True)
    pending = db.query(IfoodOnboardingRequest.id).filter(
        IfoodOnboardingRequest.restaurante_id == restaurant_id,
        IfoodOnboardingRequest.status.in_(("received", "awaiting_store_approval", "verifying", "conflict")),
        (IfoodOnboardingRequest.expires_at.is_(None) | (IfoodOnboardingRequest.expires_at > _utc_now())),
    ).with_for_update().first()
    if pending:
        raise ValueError("Confira a solicitação em andamento antes de alterar a conexão.")
    rows = _channel_bindings(db, restaurant_id, lock=True)
    if len(rows) > 1:
        raise ValueError("Há mais de uma unidade. Confira os vínculos com o suporte.")
    current = rows[0] if rows else None
    if current and not current.active and current.authorization_status == "authorized":
        raise ValueError("Esta unidade já foi verificada. Fale com o suporte para alterar o vínculo.")
    return current


def get_ifood_channel_settings(
    db: Session,
    *,
    restaurant_id: int,
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    from .ifood_sandbox import can_query

    now_utc = _utc_now(now)
    rows = _channel_bindings(db, restaurant_id)
    binding = rows[0] if len(rows) == 1 else None

    latest_inbox_at = None if not binding or not binding.active else (
        db.query(IfoodInboxEvent.received_at)
        .filter(IfoodInboxEvent.restaurante_id == restaurant_id, IfoodInboxEvent.merchant_id == binding.merchant_id)
        .order_by(IfoodInboxEvent.received_at.desc())
        .limit(1)
        .scalar()
    )
    effective_last_event = (binding.last_event_at or latest_inbox_at) if binding and binding.active else None
    conn_state, activity_state, sync_error = _derive_connection_and_activity_state(
        binding,
        last_event_at=effective_last_event,
        now=now_utc,
    )
    if len(rows) > 1:
        conn_state, activity_state = "acao_necessaria", "error"
        sync_error = "Há mais de uma unidade. Confira os vínculos com o suporte."
    modules = _normalize_modules(binding.authorized_modules if binding and binding.active else None)

    mappings = ensure_default_payment_mappings(db, restaurant_id, provider="ifood")
    db.flush()
    serialized = [_serialize_mapping(m) for m in mappings]

    return {
        "provider": "ifood",
        "connection": {
            "state": conn_state,
            "activity_state": activity_state,
            "merchant_id": binding.merchant_id if binding and (binding.active or binding.authorization_status == "pending") else None,
            "merchant_name": binding.merchant_name if binding and (binding.active or binding.authorization_status == "pending") else None,
            "environment": binding.environment if binding else "test",
            "authorization_status": binding.authorization_status if binding else "not_connected",
            "authorized_modules": modules,
            "merchant_query_enabled": can_query("merchant", restaurant_id, binding),
            "catalog_query_enabled": can_query("catalog", restaurant_id, binding),
            "module_limitations": [
                f"Módulo {mod} ainda não autorizado para esta loja."
                for mod, allowed in modules.items()
                if not allowed
            ],
            "last_event_at": effective_last_event.isoformat() if effective_last_event else None,
            "last_error": sync_error,
            "auto_accept": bool(binding and binding.active and binding.auto_accept),
            "server_managed_credentials": True,
        },
        "payment_mappings": {
            "prepaid": [m for m in serialized if m["effective_bucket"] == "prepaid"],
            "collect_on_delivery": [m for m in serialized if m["effective_bucket"] == "collect_on_delivery"],
            "review": [m for m in serialized if m["effective_bucket"] == "review"],
        },
        "internal_methods": list(INTERNAL_PAYMENT_METHODS),
    }


def save_ifood_connection_request(
    db: Session,
    *,
    restaurant_id: int,
    merchant_id: str,
    merchant_name: Optional[str] = None,
    environment: str = "test",
) -> MarketplaceMerchantBinding:
    """Loja registra uma intenção; a permissão nunca vem do formulário."""
    try:
        merchant = str(UUID(merchant_id.strip()))
    except (ValueError, AttributeError):
        raise ValueError("Informe o ID da loja no formato UUID.") from None
    env = environment.strip().lower()
    if env not in _ALLOWED_ENVIRONMENTS:
        raise ValueError("Ambiente inválido.")
    if env == "production" and restaurant_id in {1, 6}:
        raise ValueError("Tenant protegido não é elegível para ambiente de produção iFood.")

    # Never move a verified binding, grant presence or change its authorization here.
    current = _editable_connection(db, restaurant_id)
    now = _utc_now()
    name = (merchant_name or "").strip() or None
    if current and current.active:
        if current.merchant_id != merchant or current.environment != env:
            raise ValueError("Desconecte a loja atual antes de solicitar outro vínculo ou ambiente.")
        # A label-only edit cannot invalidate a live authorization generation.
        current.merchant_name = name
        db.flush()
        return current

    if current is None:
        current = MarketplaceMerchantBinding(
            restaurante_id=restaurant_id, provider="ifood", merchant_id=merchant, created_at=now,
        )
        db.add(current)
    current.merchant_id = merchant
    current.merchant_name = name
    current.environment = env
    current.active = False
    current.auto_accept = False
    current.authorization_status = "pending"
    current.authorized_modules = dict(_DEFAULT_AUTHORIZED_MODULES)
    current.last_event_at = None
    current.last_sync_error = None
    current.updated_at = now
    db.flush()
    return current


def disconnect_ifood_channel(db: Session, *, restaurant_id: int) -> bool:
    row = _editable_connection(db, restaurant_id)
    if not row or not (row.active or row.authorization_status in ("pending", "action_required")):
        return False
    invalidate_recoveries(db, restaurant_id=restaurant_id, merchant_id=row.merchant_id)
    row.active = False
    row.authorization_status = "not_connected"
    row.authorized_modules = {}
    row.last_sync_error = None
    row.updated_at = _utc_now()
    db.flush()
    return True


def upsert_ifood_payment_mapping(
    db: Session,
    *,
    restaurant_id: int,
    bucket: str,
    external_method: str,
    external_brand: str = "",
    internal_method: Optional[str] = None,
    internal_active: bool = True,
) -> dict[str, Any]:
    clean_bucket = str(bucket or "").strip().lower()
    if clean_bucket not in _ALLOWED_BUCKETS:
        raise ValueError("Categoria de recebimento inválida.")
    clean_ext_method = str(external_method or "").strip().upper()
    if not clean_ext_method:
        raise ValueError("Método externo é obrigatório.")
    clean_brand = str(external_brand or "").strip().upper()
    clean_internal = str(internal_method or "").strip() or None

    now = _utc_now()
    row = (
        db.query(MarketplacePaymentMapping)
        .filter(
            MarketplacePaymentMapping.restaurante_id == restaurant_id,
            MarketplacePaymentMapping.provider == "ifood",
            MarketplacePaymentMapping.bucket == clean_bucket,
            MarketplacePaymentMapping.external_method == clean_ext_method,
            MarketplacePaymentMapping.external_brand == clean_brand,
        )
        .first()
    )
    if row is None:
        row = MarketplacePaymentMapping(
            id=str(uuid.uuid4()),
            restaurante_id=restaurant_id,
            provider="ifood",
            bucket=clean_bucket,
            external_method=clean_ext_method,
            external_brand=clean_brand,
            created_at=now,
        )
        db.add(row)

    row.internal_method = clean_internal
    row.internal_active = bool(internal_active)
    row.updated_at = now
    db.flush()
    return _serialize_mapping(row)


@dataclass(frozen=True)
class PaymentPartResolution:
    bucket: str
    external_method: str
    external_brand: str
    amount: Decimal
    internal_method: Optional[str]
    needs_review: bool
    review_reason: Optional[str]
    is_manual_pix: bool


def classify_ifood_payment_for_display(
    db: Session,
    *,
    restaurant_id: int,
    methods: list[dict[str, Any]],
) -> dict[str, Any]:
    """Classifica pagamento online, na entrega ou misto sem reescrever histórico.

    - Pix online iFood nunca vira Pix manual KÔMA.
    - Repasse nunca é marcado como recebido por inferência.
    - Método desconhecido ou forma interna inativa cai em 'review'.
    """
    mappings = ensure_default_payment_mappings(db, restaurant_id, provider="ifood")
    by_key = {
        (m.bucket, m.external_method.upper(), (m.external_brand or "").upper()): m
        for m in mappings
    }

    paid_online = Decimal("0.00")
    collect_on_delivery = Decimal("0.00")
    parts: list[dict[str, Any]] = []
    needs_review = False

    for entry in methods:
        pay_type = str(entry.get("type") or "").strip().upper()
        ext_method = str(entry.get("method") or "UNKNOWN").strip().upper() or "UNKNOWN"
        ext_brand = str(entry.get("brand") or "").strip().upper()
        amount = Decimal(str(entry.get("value") or "0.00"))
        bucket = "prepaid" if pay_type == "ONLINE" else "collect_on_delivery" if pay_type == "OFFLINE" else "review"

        if bucket == "prepaid":
            paid_online += amount
        elif bucket == "collect_on_delivery":
            collect_on_delivery += amount

        rule = by_key.get((bucket, ext_method, ext_brand)) or by_key.get((bucket, ext_method, ""))
        part_review = False
        review_reason: Optional[str] = None
        internal_method: Optional[str] = None
        if bucket == "review" or rule is None or not rule.internal_method:
            part_review = True
            review_reason = "unknown_or_unlinked_method"
        elif not rule.internal_active:
            part_review = True
            review_reason = "inactive_internal_method"
        else:
            internal_method = rule.internal_method

        if part_review:
            needs_review = True

        parts.append({
            "bucket": bucket,
            "external_method": ext_method,
            "external_brand": ext_brand,
            "amount": float(amount),
            "internal_method": internal_method,
            "needs_review": part_review,
            "review_reason": review_reason,
            "is_manual_pix": False,  # Pix online iFood jamais é tratado como Pix manual KÔMA
            "requires_local_collection": bucket == "collect_on_delivery",
        })

    is_mixed = paid_online > Decimal("0.00") and collect_on_delivery > Decimal("0.00")
    return {
        "paid_online_amount": float(paid_online),
        "collect_on_delivery_amount": float(collect_on_delivery),
        "is_mixed": is_mixed,
        "needs_review": needs_review,
        "payout_received": False,  # Nunca inferido pelo pedido
        "parts": parts,
    }
