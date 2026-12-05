"""Catálogo e configurações iniciais do provisionamento expresso."""

import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from sqlalchemy.orm import Session

from ..schemas import MeioAMeioPricingRule
from .delivery_fee_policy import MAX_DELIVERY_FEE


class BlueprintInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class BlueprintCategory(BlueprintInput):
    id: str = Field(min_length=1, max_length=100)
    nome: str = Field(min_length=1, max_length=120)
    destino_impressao: Literal["COZINHA", "BAR", "NENHUM"] = "COZINHA"


class BlueprintProduct(BlueprintInput):
    id: str = Field(min_length=1, max_length=100)
    nome: str = Field(min_length=1, max_length=120)
    categoria_id: str
    preco: float = Field(ge=0.01, le=100_000)
    descricao: str = Field(default="", max_length=500)


class BlueprintOption(BlueprintInput):
    nome: str = Field(min_length=1, max_length=110)
    preco_adicional: float = Field(default=0, ge=0, le=100_000)
    ativo: bool = True


class BlueprintGroup(BlueprintInput):
    nome: str = Field(min_length=1, max_length=100)
    tipo: Literal["obrigatorio", "opcional", "meio_a_meio"] = "opcional"
    regra_preco_meio_a_meio: MeioAMeioPricingRule = "maior_preco"
    min_selecoes: int = Field(default=0, ge=0)
    max_selecoes: int = Field(default=1, ge=1)
    validar_limites_no_pedido: bool = True
    incluir_subcategorias: bool = True
    produto_ids: list[str] = Field(default_factory=list, max_length=250)
    categoria_ids: list[str] = Field(default_factory=list, max_length=60)
    opcoes: list[BlueprintOption] = Field(min_length=1, max_length=100)


class ProvisioningBlueprint(BlueprintInput):
    categories: list[BlueprintCategory] = Field(min_length=1, max_length=60)
    products: list[BlueprintProduct] = Field(min_length=1, max_length=250)
    modifier_groups: list[BlueprintGroup] = Field(default_factory=list, max_length=50)
    send_owner_invite: StrictBool = False
    taxa_entrega_fixa: float | None = Field(default=None, ge=0, le=float(MAX_DELIVERY_FEE))

    @model_validator(mode="after")
    def validate_catalog(self):
        category_ids = {item.id for item in self.categories}
        product_ids = {item.id for item in self.products}
        for labels in (
            [item.id for item in self.categories],
            [item.nome.casefold() for item in self.categories],
            [item.id for item in self.products],
        ):
            if len(set(labels)) != len(labels):
                raise ValueError("Há IDs ou nomes de categoria repetidos no catálogo inicial.")
        if any(item.categoria_id not in category_ids for item in self.products):
            raise ValueError("Cadastre no blueprint a categoria de cada produto.")
        for group in self.modifier_groups:
            if not (group.produto_ids or group.categoria_ids):
                raise ValueError(f"Vincule o grupo '{group.nome}' a um produto ou categoria.")
            if not product_ids.issuperset(group.produto_ids) or not category_ids.issuperset(group.categoria_ids):
                raise ValueError(f"Grupo '{group.nome}' referencia um produto ou categoria fora do blueprint.")
            options = {option.nome.casefold() for option in group.opcoes}
            if len(options) != len(group.opcoes):
                raise ValueError(f"Grupo '{group.nome}' contém opções repetidas.")
            if group.max_selecoes < group.min_selecoes or group.min_selecoes > sum(op.ativo for op in group.opcoes):
                raise ValueError(f"Grupo '{group.nome}' tem limites incompatíveis com as opções disponíveis.")
        return self


def stage_blueprint_groups(db: Session, tenant_id: int, groups: list[BlueprintGroup]) -> None:
    """Vincula os grupos ao catálogo recém-criado dentro da transação do tenant."""
    from ..catalog_addons import CategoriaGrupoModificador, validate_feasible_required_modifier_groups
    from ..models import GrupoModificador, OpcaoModificador, ProdutoGrupoModificador

    mapped = [(f"gmod-{uuid.uuid4().hex}", group) for group in groups]
    db.add_all([
        GrupoModificador(
            id=group_id,
            restaurante_id=tenant_id,
            **group.model_dump(exclude={"opcoes", "produto_ids", "categoria_ids", "incluir_subcategorias"}),
        )
        for group_id, group in mapped
    ])
    db.flush()
    for group_id, group in mapped:
        db.add_all([
            OpcaoModificador(id=f"opmod-{uuid.uuid4().hex}", restaurante_id=tenant_id,
                             grupo_id=group_id, **option.model_dump())
            for option in group.opcoes
        ])
        db.add_all([
            ProdutoGrupoModificador(restaurante_id=tenant_id, produto_id=pid, grupo_id=group_id)
            for pid in dict.fromkeys(group.produto_ids)
        ])
        db.add_all([
            CategoriaGrupoModificador(restaurante_id=tenant_id, categoria_id=cid, grupo_id=group_id,
                                      incluir_subcategorias=group.incluir_subcategorias)
            for cid in dict.fromkeys(group.categoria_ids)
        ])
    db.flush()
    validate_feasible_required_modifier_groups(db, tenant_id, group_ids={gid for gid, _ in mapped})
