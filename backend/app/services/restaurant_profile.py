"""Shared profile fields; route authorization, transactions and events stay explicit."""

import re

from fastapi import HTTPException, status

from ..models import Restaurante
from ..schemas import RestauranteConfigUpdate
from .storage_paths import validate_tenant_storage_reference

RESTAURANT_PROFILE_FIELDS = (
    "nome", "slug", "logo_url", "banner_url", "subtitulo", "sobre_nos",
    "endereco", "google_maps_url", "latitude", "longitude", "status_override",
    "socials", "horarios_funcionamento", "formas_pagamento_aceitas",
    "cor_primaria", "cor_fundo",
)


def apply_restaurant_profile_update(
    restaurante: Restaurante, update: RestauranteConfigUpdate,
) -> None:
    # Preserve the legacy PATCH semantics: missing/null is ignored; empty values apply.
    # Do not iterate arbitrary client keys or all schema fields.
    rest_id = int(restaurante.id) if getattr(restaurante, "id", None) else 0
    if update.tema_cardapio is not None:
        restaurante.tema_cardapio = update.tema_cardapio.model_dump()
    for field in RESTAURANT_PROFILE_FIELDS:
        value = getattr(update, field)
        if value is not None:
            # An unchanged legacy value is preserved. New values use explicit CSS HEX.
            if field in ("cor_primaria", "cor_fundo") and value != getattr(restaurante, field):
                raw = value.strip()
                if not re.fullmatch(r"#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?", raw):
                    raise HTTPException(422, "Informe a cor em HEX: #RGB ou #RRGGBB.")
                value = ("#" + "".join(char * 2 for char in raw[1:]) if len(raw) == 4 else raw).lower()
            if rest_id > 0 and field in ("logo_url", "banner_url"):
                asset_kind = "logo" if field == "logo_url" else "banner"
                try:
                    value = validate_tenant_storage_reference(value, rest_id, asset_kind)
                except ValueError as exc:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=str(exc),
                    ) from exc
            setattr(restaurante, field, value)

