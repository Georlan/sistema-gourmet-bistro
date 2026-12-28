"""Preview/commit for additive, paused catalog imports. No publication side effects."""
from hashlib import sha256
import json
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy.orm import Session

from ..catalog_addons import normalize_catalog_name
from ..marmitaria_catalog import enabled as marmitaria_enabled, size_category, size_key
from ..models import Cardapio, Categoria, ConfiguracaoRestaurante, Produto

ShortId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class DraftItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: ShortId
    nome: Name
    categoria_id: ShortId
    categoria_nome: Name
    destino_impressao: Literal["COZINHA", "BAR", "NENHUM"] = "NENHUM"
    descricao: str = Field(default="", max_length=1000)
    preco: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2, allow_inf_nan=False)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cardapio_id: ShortId
    products: list[DraftItem] = Field(min_length=1, max_length=200)
    confirmacao: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


def prepare_draft(db: Session, tenant: int, request: DraftRequest) -> dict:
    menu = db.query(Cardapio).filter_by(restaurante_id=tenant, id=request.cardapio_id).first()
    if menu is None:
        raise HTTPException(404, "Cardápio não encontrado neste restaurante.")
    config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=tenant).first()
    active_ids = [config.cardapio_ativo_id, *(config.cardapios_adicionais_ids or [])] if config else []
    categories = db.query(Categoria).filter_by(restaurante_id=tenant).all()
    by_id = {c.id: c for c in categories}
    by_name = {normalize_catalog_name(c.nome): c for c in categories}
    products = db.query(Produto.id, Produto.nome).filter(Produto.restaurante_id == tenant).all()
    ids = {p.id for p in products}
    by_product_name: dict[str, list[str]] = {}
    for p in products:
        by_product_name.setdefault(normalize_catalog_name(p.nome), []).append(p.id)
    plan, seen_ids, seen_names, new_categories = [], set(), set(), {}
    marmitaria = marmitaria_enabled(db, tenant)

    for item in request.products:
        name = normalize_catalog_name(item.nome)
        category_name = normalize_catalog_name(item.categoria_nome)
        if not name or not category_name:
            raise HTTPException(422, "Informe um nome válido para cada produto e categoria.")
        if item.id in seen_ids or name in seen_names:
            raise HTTPException(422, "O lote contém produtos repetidos. Revise os nomes e IDs.")
        seen_ids.add(item.id)
        seen_names.add(name)
        existing = sorted(set(by_product_name.get(name, ())) | ({item.id} if item.id in ids else set()))
        row = {
            **item.model_dump(mode="json"), "existentes_ids": existing,
            "acao": "revisar_existente" if existing else "criar_pausado",
            "preco_pendente": item.preco is None or item.preco == 0,
        }
        if not existing:
            direct = by_id.get(item.categoria_id)
            matched = by_name.get(category_name)
            if direct and normalize_catalog_name(direct.nome) != category_name:
                raise HTTPException(409, f'O código da categoria de "{item.nome}" já pertence a outra categoria.')
            category = direct or matched
            if category:
                row["categoria_id"] = category.id
                row["categoria_nome"] = category.nome
                row["destino_impressao"] = category.destino_impressao
            else:
                pending = new_categories.setdefault(category_name, {
                    "id": item.categoria_id, "nome": item.categoria_nome, "destino_impressao": item.destino_impressao,
                })
                row["categoria_id"] = pending["id"]
            if marmitaria and (size_key(item.nome) in {"p", "m", "g"}
                               or size_category(category or Categoria(nome=item.categoria_nome))):
                raise HTTPException(409, "Use o cadastro de Marmitas para tamanhos P, M ou G.")
        plan.append(row)

    if len({cat["id"] for cat in new_categories.values()}) != len(new_categories):
        raise HTTPException(422, "Duas categorias novas usam o mesmo código. Revise o lote.")

    result = {
        "cardapio": {"id": menu.id, "nome": menu.nome, "publicado": menu.id in active_ids},
        "itens": plan,
        "novas_categorias": list(new_categories.values()),
    }
    result["confirmacao"] = sha256(json.dumps(
        [tenant, result], sort_keys=True, ensure_ascii=False, separators=(",", ":"),
    ).encode()).hexdigest()
    return result


def save_draft(db: Session, tenant: int, plan: dict) -> list[str]:
    for category in plan["novas_categorias"]:
        db.add(Categoria(restaurante_id=tenant, **category))
    db.flush()
    created_ids = []
    for item in plan["itens"]:
        if item["acao"] != "criar_pausado":
            continue
        db.add(Produto(
            restaurante_id=tenant, id=item["id"], nome=item["nome"], descricao=item["descricao"],
            imagem=item.get("imagem") or "",
            categoria_id=item["categoria_id"], cardapio_id=plan["cardapio"]["id"],
            preco=Decimal(item["preco"] or "0"), ativo=False,
        ))
        created_ids.append(item["id"])
    db.flush()
    return created_ids
