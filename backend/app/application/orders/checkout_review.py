"""Versioned terms accepted by the public checkout, never a source of prices."""
from __future__ import annotations

import hashlib
import json
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from ...domain.orders.errors import OrderValidationError
from ...domain.orders.pricing import to_money_decimal
from ...promotions import money, normalize_gift_name, normalize_promotion_quantities, normalize_promotion_type


Cents = Annotated[int, Field(strict=True, ge=0)]
CatalogRevision = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class CheckoutReviewOption(BaseModel):
    model_config = ConfigDict(extra="forbid")
    grupo_id: str = Field(min_length=1, max_length=128)
    opcao_id: str = Field(min_length=1, max_length=128)
    preco_centavos: Cents


class CheckoutReviewLine(BaseModel):
    model_config = ConfigDict(extra="forbid")
    produto_id: str = Field(min_length=1, max_length=128)
    quantidade: int = Field(strict=True, ge=1, le=100)
    catalogo: CatalogRevision
    opcoes: list[CheckoutReviewOption]

    def canonical(self) -> dict:
        return self.model_dump(exclude={"opcoes"}) | {
            "opcoes": [(op.grupo_id, op.opcao_id, op.preco_centavos) for op in self.opcoes],
        }


class CheckoutReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    versao: Literal[1]
    restaurante_id: int = Field(strict=True, gt=0)
    modalidade: Literal["delivery", "retirada", "consumo_local"]
    promocao_indices: list[int] | None = Field(default=None, max_length=25)
    cupom_codigo: str | None = Field(default=None, max_length=50)
    usar_cashback: bool = Field(strict=True)
    linhas: list[CheckoutReviewLine] = Field(min_length=1, max_length=100)
    promocao: CatalogRevision | None = None
    frete_centavos: Cents
    cupom_centavos: Cents
    cashback_centavos: Cents
    total_centavos: Cents

    def canonical(self) -> dict:
        return self.model_dump(exclude={"linhas"}) | {"linhas": [line.canonical() for line in self.linhas]}


def cents(value) -> int:
    return int(to_money_decimal(value) * 100)


def _digest(terms) -> str:
    return hashlib.sha256(json.dumps(terms, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def product_review(tenant_id, product_id, price, groups) -> str:
    return _digest([1, tenant_id, str(product_id), cents(price), sorted(groups)])


def modifier_group_terms(group_id, group_type, minimum, maximum, mode, half_price_rule):
    return (
        str(group_id), "meio_a_meio" if group_type == "meio_a_meio" else "regular",
        int(minimum or 0), int(1 if maximum is None else maximum), mode or "",
        (half_price_rule or "maior_preco") if group_type == "meio_a_meio" else "",
    )


def promotion_review(tenant_id, promotion: dict) -> str:
    return _digest([
        1, tenant_id, str(promotion["id"]), cents(money(promotion["preco"])),
        normalize_promotion_type(promotion), normalize_gift_name(promotion.get("brinde_nome")),
        [sorted({str(pid) for pid in slot}) for slot in promotion["componentes"]],
        normalize_promotion_quantities(promotion), promotion.get("inicio_em"), promotion.get("fim_em"),
    ])


def check_review_lines(review, validated, context) -> list[dict]:
    affected = []
    for index, item in enumerate(validated.items):
        product = context.catalog_products[str(item.product_id)]
        options = [(str(m.group_id), str(m.id), cents(m.price)) for m in item.modifiers]
        expected = review.linhas[index] if index < len(review.linhas) else None
        current = {
            "produto_id": str(item.product_id), "quantidade": int(item.quantity),
            "catalogo": product.checkout_revision, "opcoes": options,
        }
        if expected is None or current != expected.canonical():
            affected.append({
                "indice": index, "produto_id": str(item.product_id), "nome": item.name,
                "preco_base_centavos": cents(item.base_price),
                "opcoes": [
                    {"grupo_id": group, "opcao_id": option, "preco_centavos": price}
                    for group, option, price in options
                ],
            })
    return affected


def quote_amounts(quote) -> dict[str, int]:
    return {
        "frete_centavos": cents(quote.delivery_fee),
        "cupom_centavos": cents(quote.coupon_discount),
        "cashback_centavos": cents(quote.cashback_discount),
        "total_centavos": cents(quote.total),
    }


class CheckoutReviewChanged(OrderValidationError):
    def __init__(self, reason: str, *, lines=(), amounts=None):
        super().__init__("A sacola mudou desde a revisão.")
        self.reason = reason
        self.lines = list(lines)
        self.amounts = amounts

    def detail(self) -> dict:
        return {
            "codigo": "checkout_revisao_alterada",
            "motivo": self.reason,
            "itens": self.lines,
            "valores": self.amounts,
        }


def assert_review_amounts(review: CheckoutReview, quote, affected=()):
    current = quote_amounts(quote)
    if affected or any(getattr(review, field) != amount for field, amount in current.items()):
        raise CheckoutReviewChanged("itens" if affected else "valores", lines=affected, amounts=current)
