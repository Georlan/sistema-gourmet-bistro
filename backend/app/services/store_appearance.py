"""Compare only the profile and images edited together in Loja e aparência."""
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel

from ..schemas import RestauranteConfigUpdate


class StoreAppearanceOriginal(BaseModel):
    nome: str
    subtitulo: str | None
    sobre_nos: str | None
    endereco: str | None
    google_maps_url: str | None
    socials: Any
    cor_fundo: str | None = None
    tema_cardapio: dict | None = None
    cor_primaria: str | None
    logo_url: str | None
    banner_url: str | None


class StoreAppearanceUpdate(RestauranteConfigUpdate):
    original: StoreAppearanceOriginal | None = None


def appearance_snapshot(restaurant) -> dict:
    values = {field: getattr(restaurant, field) for field in StoreAppearanceOriginal.model_fields}
    values["logo_url"] = restaurant.logo_url or restaurant.cardapio_logo_path or None
    values["banner_url"] = restaurant.banner_url or restaurant.cardapio_banner_path or None
    return values


def assert_appearance_original(restaurant, original: StoreAppearanceOriginal | None) -> None:
    if original is None:
        return
    # Clients predating menu themes never sent these two fields.
    snapshot = appearance_snapshot(restaurant)
    if any(snapshot[key] != value for key, value in original.model_dump(exclude_unset=True).items()):
        raise HTTPException(409, "A loja mudou em outro acesso. Recarregue e confira as alterações antes de publicar.")
