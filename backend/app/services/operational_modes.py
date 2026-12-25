"""Canonical fulfillment-mode policy shared by onboarding and runtime."""

from __future__ import annotations

from typing import Iterable

from sqlalchemy.orm import Session

from ..models import ConfiguracaoRestaurante

ALLOWED_ORDER_TYPES = ("consumo_local", "retirada", "delivery")


def normalize_active_order_types(raw: object) -> list[str] | None:
    """Return explicit policy, or None when the tenant is still on legacy behavior."""
    if raw is None:
        return None
    if not isinstance(raw, (list, tuple)):
        return []
    allowed = set(ALLOWED_ORDER_TYPES)
    normalized: list[str] = []
    for value in raw:
        item = str(value or "").strip().lower()
        if item in {"balcao", "balcão"}:
            item = "retirada"
        if item in allowed and item not in normalized:
            normalized.append(item)
    return normalized


def explicit_order_types(config: ConfiguracaoRestaurante | None) -> list[str] | None:
    if config is None:
        return None
    return normalize_active_order_types(getattr(config, "tipos_pedido_ativos", None))


def mode_is_allowed(config: ConfiguracaoRestaurante | None, mode: str) -> bool:
    """Legacy NULL keeps previous runtime behavior; explicit policy is authoritative."""
    explicit = explicit_order_types(config)
    if explicit is None:
        return True
    return mode in explicit


def online_order_types(config: ConfiguracaoRestaurante | None) -> list[str]:
    """Restrição web intersectada com a política global, sem alterá-la."""
    global_types = explicit_order_types(config)
    permitted = list(ALLOWED_ORDER_TYPES) if global_types is None else global_types
    online = normalize_active_order_types(getattr(config, "tipos_pedido_online_ativos", None))
    if online is None:
        return permitted
    return [mode for mode in online if mode in permitted]


def set_global_order_types(config: ConfiguracaoRestaurante, after: list[str]) -> None:
    """Evoluir dark kitchen não habilita, por consequência, consumo web."""
    before = explicit_order_types(config)
    if before is not None and "consumo_local" not in before and "consumo_local" in after:
        online = normalize_active_order_types(getattr(config, "tipos_pedido_online_ativos", None))
        # Um canal previamente configurado também não deve voltar a receber
        # pedidos por consequência de reativar a operação física.
        config.tipos_pedido_online_ativos = (
            online_order_types(config) if online is None
            else [mode for mode in online if mode != "consumo_local"]
        )
    config.tipos_pedido_ativos = after


def presential_enabled_for_tenant(db: Session, restaurante_id: int) -> bool:
    config = db.query(ConfiguracaoRestaurante.tipos_pedido_ativos).filter(
        ConfiguracaoRestaurante.restaurante_id == restaurante_id,
    ).first()
    explicit = normalize_active_order_types(config[0]) if config else None
    return explicit is None or "consumo_local" in explicit


def canonical_order_type_from_comanda(tipo: object) -> str | None:
    normalized = str(tipo or "").strip().lower()
    if normalized in {"retirada"}:
        return "retirada"
    if normalized in {"delivery", "entrega"}:
        return "delivery"
    if normalized in {"consumo no local"}:
        return "consumo_local"
    return None


def any_active_mode_matches(order_types: Iterable[str], comanda_tipo: object) -> bool:
    mode = canonical_order_type_from_comanda(comanda_tipo)
    return bool(mode and mode in set(order_types))
