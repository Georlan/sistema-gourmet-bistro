"""Categoria hierárquica e resolução canônica de complementos do catálogo.

Este módulo mantém os vínculos por categoria separados do cadastro de produtos:
- CategoriaRelacao representa a árvore lógica sem mover produtos de categoria.
- CategoriaGrupoModificador define prioridade/recomendação por categoria e herança.
- Grupos só aparecem quando vinculados ao produto, categoria ou ancestral aplicável.
- effective_modifier_payloads_by_product é a única resolução usada pelos canais.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Iterable, Sequence

from sqlalchemy import Boolean, Column, ForeignKey, ForeignKeyConstraint, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Session

from .database import Base, current_restaurante_id
from .models import Categoria, GrupoModificador, OpcaoModificador, Produto, ProdutoGrupoModificador, ProdutoFamiliaGrupoModificador, Restaurante


class CategoriaRelacao(Base):
    __tablename__ = "categoria_relacoes"
    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "categoria_id",
            name="uq_categoria_relacoes_tenant_child",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "categoria_id"],
            ["categorias.restaurante_id", "categorias.id"],
            name="fk_categoria_relacoes_child_tenant",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "categoria_pai_id"],
            ["categorias.restaurante_id", "categorias.id"],
            name="fk_categoria_relacoes_parent_tenant",
            ondelete="CASCADE",
        ),
        Index(
            "ix_categoria_relacoes_tenant_parent",
            "restaurante_id",
            "categoria_pai_id",
        ),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    categoria_id = Column(String, nullable=False)
    categoria_pai_id = Column(String, nullable=False)


class CategoriaGrupoModificador(Base):
    __tablename__ = "categoria_grupo_modificadores"
    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "categoria_id",
            "grupo_id",
            name="uq_categoria_grupo_modificadores_tenant",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "categoria_id"],
            ["categorias.restaurante_id", "categorias.id"],
            name="fk_categoria_grupo_categoria_tenant",
            ondelete="CASCADE",
        ),
        Index(
            "ix_categoria_grupo_tenant_categoria",
            "restaurante_id",
            "categoria_id",
        ),
        Index(
            "ix_categoria_grupo_tenant_grupo",
            "restaurante_id",
            "grupo_id",
        ),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    categoria_id = Column(String, nullable=False)
    grupo_id = Column(
        String,
        ForeignKey("grupo_modificadores.id", ondelete="CASCADE"),
        nullable=False,
    )
    incluir_subcategorias = Column(Boolean, nullable=False, default=True)
    min_selecoes = Column(Integer, nullable=True)
    max_selecoes = Column(Integer, nullable=True)
    modo_selecao = Column(String(16), nullable=True)


def normalize_catalog_name(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value or "")
    ascii_value = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", "-", ascii_value.casefold()).strip("-")


def category_parent_map(db: Session, restaurante_id: int) -> dict[str, str]:
    rows = (
        db.query(CategoriaRelacao)
        .filter(CategoriaRelacao.restaurante_id == restaurante_id)
        .all()
    )
    return {str(row.categoria_id): str(row.categoria_pai_id) for row in rows}


def category_lineage(category_id: str, parents: dict[str, str]) -> tuple[str, ...]:
    """Retorna categoria atual + ancestrais, protegendo contra ciclos legados."""
    lineage: list[str] = []
    current = str(category_id)
    visited: set[str] = set()
    while current and current not in visited:
        visited.add(current)
        lineage.append(current)
        current = parents.get(current, "")
    return tuple(lineage)


@dataclass(frozen=True)
class _ModifierLinks:
    direct: tuple[ProdutoGrupoModificador, ...]
    families: tuple[ProdutoFamiliaGrupoModificador, ...]
    categories: tuple[CategoriaGrupoModificador, ...]
    parents: dict[str, str]


def _modifier_links(db: Session, restaurante_id: int, products: Sequence[Produto], *, limits_only: bool = False) -> _ModifierLinks:
    product_ids = [str(product.id) for product in products]
    direct_query = db.query(ProdutoGrupoModificador).filter(
        ProdutoGrupoModificador.restaurante_id == restaurante_id,
        ProdutoGrupoModificador.produto_id.in_(product_ids),
    )
    family_ids = {str(p.familia_id) for p in products if p.familia_id and not p.marmitaria_tamanho}
    family_query = db.query(ProdutoFamiliaGrupoModificador).filter(
        ProdutoFamiliaGrupoModificador.restaurante_id == restaurante_id,
        ProdutoFamiliaGrupoModificador.familia_id.in_(family_ids),
    ) if family_ids else None
    category_query = db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.restaurante_id == restaurante_id,
    )
    if limits_only:
        direct_query = direct_query.filter(ProdutoGrupoModificador.min_selecoes.isnot(None), ProdutoGrupoModificador.max_selecoes.isnot(None))
        category_query = category_query.filter(CategoriaGrupoModificador.min_selecoes.isnot(None), CategoriaGrupoModificador.max_selecoes.isnot(None))
    return _ModifierLinks(
        tuple(direct_query.all()) if product_ids else (),
        tuple(family_query.all()) if family_query is not None and not limits_only else (),
        tuple(category_query.all()),
        category_parent_map(db, restaurante_id),
    )


def _recommended_modifier_group_ids_by_product(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto],
    *,
    links: _ModifierLinks | None = None,
) -> dict[str, tuple[str, ...]]:
    """Resolve os grupos recomendados por produto, categoria e ancestrais."""
    links = links or _modifier_links(db, restaurante_id, products)
    direct_by_product: dict[str, list[str]] = {}
    for row in links.direct:
        direct_by_product.setdefault(str(row.produto_id), []).append(str(row.grupo_id))

    groups_by_family: dict[str, list[str]] = {}
    for row in links.families:
        groups_by_family.setdefault(str(row.familia_id), []).append(str(row.grupo_id))

    category_links = links.categories
    links_by_category: dict[str, list[CategoriaGrupoModificador]] = {}
    for link in category_links:
        links_by_category.setdefault(str(link.categoria_id), []).append(link)

    parents = links.parents
    resolved: dict[str, tuple[str, ...]] = {}
    for product in products:
        ordered: list[str] = []
        seen: set[str] = set()

        for group_id in direct_by_product.get(str(product.id), []):
            if group_id not in seen:
                seen.add(group_id)
                ordered.append(group_id)

        if product.marmitaria_tamanho:
            resolved[str(product.id)] = tuple(ordered)
            continue

        # Family groups are inherited at read/checkout time. No direct-link
        # rows are duplicated into each SKU when a group is assigned.
        for group_id in groups_by_family.get(str(product.familia_id), []):
            if group_id not in seen:
                seen.add(group_id)
                ordered.append(group_id)

        lineage = category_lineage(str(product.categoria_id), parents)
        for index, category_id in enumerate(lineage):
            for link in links_by_category.get(category_id, []):
                if index > 0 and not bool(link.incluir_subcategorias):
                    continue
                group_id = str(link.grupo_id)
                if group_id not in seen:
                    seen.add(group_id)
                    ordered.append(group_id)

        resolved[str(product.id)] = tuple(ordered)
    return resolved


def inherited_modifier_groups(db: Session, restaurante_id: int) -> dict[str, tuple[str, ...]]:
    products = db.query(Produto).filter(Produto.restaurante_id == restaurante_id).all()
    links = _modifier_links(db, restaurante_id, products)
    return _recommended_modifier_group_ids_by_product(
        db, restaurante_id, products,
        links=_ModifierLinks((), links.families, links.categories, links.parents),
    )


def effective_modifier_group_ids_by_product(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None = None,
) -> dict[str, tuple[str, ...]]:
    """Resolve apenas grupos explicitamente aplicáveis a cada produto.

    Um grupo entra no produto por vínculo direto, pela família comercial
    ou por categoria/ancestral com herança habilitada. Grupos opcionais sem vínculo não vazam para o restante
    do cardápio; isso evita combinações sem sentido, como adicionais de
    hambúrguer em bebidas.
    """
    if products is None:
        products = (
            db.query(Produto)
            .filter(Produto.restaurante_id == restaurante_id)
            .all()
        )
    products = list(products)
    return _recommended_modifier_group_ids_by_product(
        db,
        restaurante_id,
        products,
    )


def modifier_limits_by_product(db: Session, restaurante_id: int, products: Sequence[Produto], *, links: _ModifierLinks | None = None) -> dict[str, dict[str, tuple[int, int, str]]]:
    """Limites do produto prevalecem sobre categoria e ancestrais."""
    if not products:
        return {}
    links = links or _modifier_links(db, restaurante_id, products, limits_only=True)
    categories = [link for link in links.categories if link.min_selecoes is not None and link.max_selecoes is not None]
    by_category: dict[str, list[CategoriaGrupoModificador]] = {}
    for link in categories:
        by_category.setdefault(str(link.categoria_id), []).append(link)
    direct_by_product: dict[str, dict[str, tuple[int, int, str]]] = {}
    for link in links.direct:
        if link.min_selecoes is not None and link.max_selecoes is not None:
            direct_by_product.setdefault(str(link.produto_id), {})[str(link.grupo_id)] = (
                int(link.min_selecoes), int(link.max_selecoes), link.modo_selecao or "tipos",
            )
    parents = links.parents
    result = {}
    for product in products:
        limits = dict(direct_by_product.get(str(product.id), {}))
        for index, category in enumerate(() if product.marmitaria_tamanho else category_lineage(str(product.categoria_id), parents)):
            for link in by_category.get(category, []):
                if index and not link.incluir_subcategorias:
                    continue
                limits.setdefault(str(link.grupo_id), (int(link.min_selecoes), int(link.max_selecoes), link.modo_selecao or "tipos"))
        result[str(product.id)] = limits
    return result


def effective_modifier_rules_by_product(
    db: Session, restaurante_id: int, products: Sequence[Produto],
) -> tuple[dict[str, tuple[str, ...]], dict[str, dict[str, tuple[int, int, str]]]]:
    """Resolve IDs and composition limits from one tenant-local set of reads."""
    products = list(products)
    if not products:
        return {}, {}
    links = _modifier_links(db, restaurante_id, products)
    return (
        _recommended_modifier_group_ids_by_product(db, restaurante_id, products, links=links),
        modifier_limits_by_product(db, restaurante_id, products, links=links),
    )


def effective_modifier_rules_and_groups_for_validation(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto],
) -> tuple[dict[str, tuple[str, ...]], dict[str, dict[str, tuple[int, int, str]]], dict[str, GrupoModificador]]:
    """Load modifier links, limits, and GrupoModificador rows in 1-2 queries for order validation."""
    from types import SimpleNamespace
    from sqlalchemy import Boolean, Integer, String, cast, literal, select, union_all

    products = list(products)
    if not products:
        return {}, {}, {}

    product_ids = [str(p.id) for p in products]
    family_ids = {str(p.familia_id) for p in products if p.familia_id and not p.marmitaria_tamanho}
    has_non_marmitaria = any(not p.marmitaria_tamanho for p in products)

    branches = [
        select(
            literal("p").label("src"),
            cast(ProdutoGrupoModificador.produto_id, String).label("owner_id"),
            cast(ProdutoGrupoModificador.grupo_id, String).label("grupo_id"),
            ProdutoGrupoModificador.min_selecoes.label("min_selecoes"),
            ProdutoGrupoModificador.max_selecoes.label("max_selecoes"),
            cast(ProdutoGrupoModificador.modo_selecao, String).label("modo_selecao"),
            cast(literal(False), Boolean).label("incluir_subcategorias"),
        ).where(
            ProdutoGrupoModificador.restaurante_id == restaurante_id,
            ProdutoGrupoModificador.produto_id.in_(product_ids),
        )
    ]
    if family_ids:
        branches.append(
            select(
                literal("f").label("src"),
                cast(ProdutoFamiliaGrupoModificador.familia_id, String).label("owner_id"),
                cast(ProdutoFamiliaGrupoModificador.grupo_id, String).label("grupo_id"),
                cast(literal(None), Integer).label("min_selecoes"),
                cast(literal(None), Integer).label("max_selecoes"),
                cast(literal(None), String).label("modo_selecao"),
                cast(literal(False), Boolean).label("incluir_subcategorias"),
            ).where(
                ProdutoFamiliaGrupoModificador.restaurante_id == restaurante_id,
                ProdutoFamiliaGrupoModificador.familia_id.in_(family_ids),
            )
        )
    if has_non_marmitaria:
        branches.append(
            select(
                literal("c").label("src"),
                cast(CategoriaGrupoModificador.categoria_id, String).label("owner_id"),
                cast(CategoriaGrupoModificador.grupo_id, String).label("grupo_id"),
                CategoriaGrupoModificador.min_selecoes.label("min_selecoes"),
                CategoriaGrupoModificador.max_selecoes.label("max_selecoes"),
                cast(CategoriaGrupoModificador.modo_selecao, String).label("modo_selecao"),
                CategoriaGrupoModificador.incluir_subcategorias.label("incluir_subcategorias"),
            ).where(
                CategoriaGrupoModificador.restaurante_id == restaurante_id,
            )
        )

    links_sq = union_all(*branches).subquery("mod_links_sq")
    rows = (
        db.query(
            links_sq.c.src,
            links_sq.c.owner_id,
            links_sq.c.grupo_id,
            links_sq.c.min_selecoes,
            links_sq.c.max_selecoes,
            links_sq.c.modo_selecao,
            links_sq.c.incluir_subcategorias,
            GrupoModificador,
        )
        .join(
            GrupoModificador,
            (GrupoModificador.id == links_sq.c.grupo_id)
            & (GrupoModificador.restaurante_id == restaurante_id),
        )
        .all()
    )

    direct_links: list[SimpleNamespace] = []
    family_links: list[SimpleNamespace] = []
    category_links: list[SimpleNamespace] = []
    groups_by_id: dict[str, GrupoModificador] = {}
    needs_parents = False

    for src, owner_id, grupo_id, min_sel, max_sel, modo_sel, inc_sub, group_obj in rows:
        gid = str(grupo_id)
        groups_by_id[gid] = group_obj
        if src == "p":
            direct_links.append(SimpleNamespace(
                produto_id=owner_id, grupo_id=gid, min_selecoes=min_sel, max_selecoes=max_sel, modo_selecao=modo_sel,
            ))
        elif src == "f":
            family_links.append(SimpleNamespace(familia_id=owner_id, grupo_id=gid))
        else:
            if inc_sub:
                needs_parents = True
            category_links.append(SimpleNamespace(
                categoria_id=owner_id, grupo_id=gid, min_selecoes=min_sel, max_selecoes=max_sel,
                modo_selecao=modo_sel, incluir_subcategorias=bool(inc_sub),
            ))

    parents = category_parent_map(db, restaurante_id) if (needs_parents and has_non_marmitaria) else {}
    links = _ModifierLinks(tuple(direct_links), tuple(family_links), tuple(category_links), parents)
    return (
        _recommended_modifier_group_ids_by_product(db, restaurante_id, products, links=links),
        modifier_limits_by_product(db, restaurante_id, products, links=links),
        groups_by_id,
    )


def effective_modifier_payloads_by_product(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None = None,
) -> dict[str, list[dict]]:
    """Serializa grupos efetivos, preservando IDs e sinalizando recomendações."""
    if products is None:
        products = (
            db.query(Produto)
            .filter(Produto.restaurante_id == restaurante_id)
            .all()
        )
    products = list(products)
    if not products:
        return {}
    recommended_by_product, limits_by_product = effective_modifier_rules_by_product(db, restaurante_id, products)
    groups_by_product = recommended_by_product

    needed_group_ids = {
        group_id
        for group_ids in groups_by_product.values()
        for group_id in group_ids
    }
    if not needed_group_ids:
        return {str(product.id): [] for product in products}

    groups = (
        db.query(GrupoModificador)
        .filter(
            GrupoModificador.restaurante_id == restaurante_id,
            GrupoModificador.id.in_(needed_group_ids),
        )
        .all()
    )
    options = (
        db.query(OpcaoModificador)
        .filter(
            OpcaoModificador.restaurante_id == restaurante_id,
            OpcaoModificador.grupo_id.in_(needed_group_ids),
            OpcaoModificador.ativo.is_(True), OpcaoModificador.arquivada.is_(False),
        )
        .all()
    )

    options_by_group: dict[str, list[dict]] = {}
    for option in options:
        options_by_group.setdefault(str(option.grupo_id), []).append(
            {
                "id": option.id,
                "grupo_id": option.grupo_id,
                "nome": option.nome,
                "preco_adicional": float(option.preco_adicional or 0.0),
                "ativo": bool(option.ativo),
            }
        )
    for group_options in options_by_group.values():
        group_options.sort(key=lambda item: (normalize_catalog_name(item["nome"]), item["id"]))

    group_payload = {
        str(group.id): {
            "id": group.id,
            "nome": group.nome,
            "min_selecoes": int(group.min_selecoes or 0),
            "max_selecoes": int(group.max_selecoes or 1),
            "tipo": (
                group.tipo
                if group.tipo == "meio_a_meio"
                else ("obrigatorio" if int(group.min_selecoes or 0) > 0 else "opcional")
            ),
            "regra_preco_meio_a_meio": getattr(group, "regra_preco_meio_a_meio", None) or "maior_preco",
            **({"modo_selecao": "tipos"} if group.validar_limites_no_pedido else {}),
            "opcoes": options_by_group.get(str(group.id), []),
        }
        for group in groups
    }

    payloads: dict[str, list[dict]] = {}
    for product in products:
        recommended_ids = set(recommended_by_product.get(str(product.id), ()))
        payloads[str(product.id)] = [
            {
                **group_payload[group_id],
                **({"min_selecoes": limits_by_product[str(product.id)][group_id][0],
                    "max_selecoes": limits_by_product[str(product.id)][group_id][1],
                    "modo_selecao": limits_by_product[str(product.id)][group_id][2],
                    "tipo": (
                        "meio_a_meio"
                        if group_payload[group_id]["tipo"] == "meio_a_meio"
                        else ("obrigatorio" if limits_by_product[str(product.id)][group_id][0] else "opcional")
                    )}
                   if group_id in limits_by_product[str(product.id)] else {}),
                "recomendado": group_id in recommended_ids,
            }
            for group_id in groups_by_product.get(str(product.id), ())
            if group_id in group_payload
        ]
    return payloads


def replace_category_links_for_group(
    db: Session,
    *,
    restaurante_id: int,
    grupo_id: str,
    categoria_ids: Iterable[str],
    incluir_subcategorias: bool = True,
) -> None:
    normalized_ids = list(dict.fromkeys(str(item).strip() for item in categoria_ids if str(item).strip()))
    if normalized_ids:
        existing_count = (
            db.query(Categoria)
            .filter(
                Categoria.restaurante_id == restaurante_id,
                Categoria.id.in_(normalized_ids),
            )
            .count()
        )
        if existing_count != len(normalized_ids):
            raise ValueError("Uma ou mais categorias não pertencem ao restaurante ativo.")

    existing = db.query(CategoriaGrupoModificador).filter(
        CategoriaGrupoModificador.restaurante_id == restaurante_id,
        CategoriaGrupoModificador.grupo_id == grupo_id,
    ).all()
    by_category = {str(link.categoria_id): link for link in existing}
    for link in existing:
        if str(link.categoria_id) not in normalized_ids:
            if link.min_selecoes is not None:
                raise ValueError("Remova o grupo na configuração do tamanho de marmita, preservando sua composição.")
            db.delete(link)
    for category_id in normalized_ids:
        if category_id in by_category:
            by_category[category_id].incluir_subcategorias = incluir_subcategorias
        else:
            db.add(CategoriaGrupoModificador(
                restaurante_id=restaurante_id, categoria_id=category_id,
                grupo_id=grupo_id, incluir_subcategorias=incluir_subcategorias,
            ))


def category_hierarchy_payload(db: Session, restaurante_id: int) -> list[dict]:
    categories = (
        db.query(Categoria)
        .filter(Categoria.restaurante_id == restaurante_id)
        .all()
    )
    parents = category_parent_map(db, restaurante_id)
    return [
        {
            "id": category.id,
            "nome": category.nome,
            "destino_impressao": category.destino_impressao,
            "parent_id": parents.get(str(category.id)),
        }
        for category in sorted(categories, key=lambda item: (normalize_catalog_name(item.nome), str(item.id)))
    ]


@dataclass(frozen=True)
class SuggestedModifierGroup:
    slug: str
    name: str
    max_selections: int
    options: tuple[tuple[str, float], ...]


HAMBURGER_ADDON_SUGGESTIONS: tuple[SuggestedModifierGroup, ...] = (
    SuggestedModifierGroup(
        "queijos-cremosos",
        "Queijos e Cremosos",
        4,
        (
            ("Queijo Coalho", 4.0),
            ("Mussarela Derretida", 8.0),
            ("Cream Cheese Original", 4.0),
            ("Cheddar Cremoso", 3.0),
            ("Catupiry Original", 4.0),
        ),
    ),
    SuggestedModifierGroup(
        "carnes-proteinas",
        "Carnes e Proteínas",
        4,
        (
            ("Presunto", 4.0),
            ("Ovos", 3.0),
            ("Hambúrguer Frango", 8.0),
            ("Hambúrguer Bovino", 8.0),
            ("Cupim Desfiado", 10.0),
            ("Calabresa", 4.0),
            ("Bacon Fatiado", 4.0),
            ("Bacon Cubos", 4.0),
        ),
    ),
    SuggestedModifierGroup(
        "molhos-sabores",
        "Molhos e Sabores",
        2,
        (("Molho de Alho", 3.0), ("Geleia de Pimenta", 3.0)),
    ),
    SuggestedModifierGroup(
        "vegetais-extras",
        "Vegetais e Extras",
        4,
        (
            ("Picles", 3.0),
            ("Milho Verde", 2.0),
            ("Cebola Caramelizada", 3.0),
            ("Azeitona Fatiada", 2.0),
        ),
    ),
    SuggestedModifierGroup(
        "paes",
        "Pães",
        2,
        (("Pão Brioche Hambúrguer", 3.0), ("Pão Brioche Baguete", 6.0)),
    ),
)


def _hamburger_category(category: Categoria) -> bool:
    normalized = normalize_catalog_name(category.nome)
    return "hamburg" in normalized or "burger" in normalized


def ensure_hamburger_addon_suggestions(db: Session, restaurante_id: int) -> dict:
    """Provisiona sugestões sem apagar customizações e sem duplicar reexecuções."""
    categories = (
        db.query(Categoria)
        .filter(Categoria.restaurante_id == restaurante_id)
        .all()
    )
    parent = next(
        (category for category in categories if normalize_catalog_name(category.nome) == "hamburgueres"),
        None,
    )
    created_parent = False
    if parent is None:
        parent = Categoria(
            id=f"cat-{restaurante_id}-hamburgueres",
            restaurante_id=restaurante_id,
            nome="Hambúrgueres",
            destino_impressao="COZINHA",
        )
        db.add(parent)
        db.flush()
        categories.append(parent)
        created_parent = True

    linked_children = 0
    preserved_parent_links = 0
    for category in categories:
        if category.id == parent.id or not _hamburger_category(category):
            continue
        relation = (
            db.query(CategoriaRelacao)
            .filter(
                CategoriaRelacao.restaurante_id == restaurante_id,
                CategoriaRelacao.categoria_id == category.id,
            )
            .first()
        )
        if relation is None:
            db.add(
                CategoriaRelacao(
                    restaurante_id=restaurante_id,
                    categoria_id=category.id,
                    categoria_pai_id=parent.id,
                )
            )
            linked_children += 1
        elif relation.categoria_pai_id == parent.id:
            continue
        else:
            # Não destrói uma hierarquia criada manualmente.
            preserved_parent_links += 1

    created_groups = 0
    created_options = 0
    updated_options = 0
    group_ids: list[str] = []
    existing_groups = (
        db.query(GrupoModificador)
        .filter(GrupoModificador.restaurante_id == restaurante_id)
        .all()
    )
    for suggestion in HAMBURGER_ADDON_SUGGESTIONS:
        group = next(
            (
                existing
                for existing in existing_groups
                if normalize_catalog_name(existing.nome) == normalize_catalog_name(suggestion.name)
            ),
            None,
        )
        if group is None:
            group = GrupoModificador(
                id=f"gmod-{restaurante_id}-{suggestion.slug}",
                restaurante_id=restaurante_id,
                nome=suggestion.name,
                min_selecoes=0,
                max_selecoes=suggestion.max_selections,
                tipo="opcional",
            )
            db.add(group)
            db.flush()
            existing_groups.append(group)
            created_groups += 1
        else:
            group.min_selecoes = 0
            group.max_selecoes = suggestion.max_selections
            group.tipo = "opcional"
        group_ids.append(str(group.id))

        current_options = (
            db.query(OpcaoModificador)
            .filter(
                OpcaoModificador.restaurante_id == restaurante_id,
                OpcaoModificador.grupo_id == group.id,
            )
            .all()
        )
        by_name = {normalize_catalog_name(option.nome): option for option in current_options}
        for option_name, price in suggestion.options:
            option = by_name.get(normalize_catalog_name(option_name))
            if option is None:
                db.add(
                    OpcaoModificador(
                        id=(
                            f"opmod-{restaurante_id}-{suggestion.slug}-"
                            f"{normalize_catalog_name(option_name)}"
                        ),
                        restaurante_id=restaurante_id,
                        grupo_id=group.id,
                        nome=option_name,
                        preco_adicional=price,
                        ativo=True,
                    )
                )
                created_options += 1
            else:
                if option.arquivada:
                    continue
                changed = float(option.preco_adicional or 0.0) != float(price) or not bool(option.ativo)
                option.preco_adicional = price
                option.ativo = True
                if changed:
                    updated_options += 1

        category_link = (
            db.query(CategoriaGrupoModificador)
            .filter(
                CategoriaGrupoModificador.restaurante_id == restaurante_id,
                CategoriaGrupoModificador.categoria_id == parent.id,
                CategoriaGrupoModificador.grupo_id == group.id,
            )
            .first()
        )
        if category_link is None:
            db.add(
                CategoriaGrupoModificador(
                    restaurante_id=restaurante_id,
                    categoria_id=parent.id,
                    grupo_id=group.id,
                    incluir_subcategorias=True,
                )
            )
        else:
            category_link.incluir_subcategorias = True

    db.flush()
    return {
        "categoria_pai": {"id": parent.id, "nome": parent.nome, "criada": created_parent},
        "subcategorias_vinculadas": linked_children,
        "subcategorias_preservadas": preserved_parent_links,
        "grupos_criados": created_groups,
        "opcoes_criadas": created_options,
        "opcoes_atualizadas": updated_options,
        "grupo_ids": group_ids,
        "total_sugestoes": sum(len(group.options) for group in HAMBURGER_ADDON_SUGGESTIONS),
    }


_ARCHIVED_MODIFIER_GROUP_TYPE = "__archived__"


def normalized_modifier_selection_mode(raw_mode: object) -> str:
    """Normaliza modo de seleção entre 'tipos' (padrão) e 'porcoes'."""
    if str(raw_mode or "tipos").strip().lower() == "porcoes":
        return "porcoes"
    return "tipos"


def count_active_unarchived_modifier_options(group: dict) -> int:
    """Conta apenas opções ativas e não arquivadas do payload de grupo."""
    return sum(
        1
        for option in (group.get("opcoes") or ())
        if bool(option.get("ativo", True)) and not bool(option.get("arquivada", False))
    )


def modifier_group_infeasibility_reason(group: dict) -> str | None:
    """Retorna motivo de inviabilidade de grupo obrigatório, ou None se válido/opcional."""
    if str(group.get("tipo") or "").strip().lower() == _ARCHIVED_MODIFIER_GROUP_TYPE:
        return None
    min_sel = int(group.get("min_selecoes") or 0)
    if min_sel <= 0:
        return None
    raw_max = group.get("max_selecoes")
    max_sel = int(raw_max) if raw_max is not None else None
    mode = normalized_modifier_selection_mode(group.get("modo_selecao"))
    active_options = count_active_unarchived_modifier_options(group)
    if active_options <= 0:
        return "zero_active_options"
    if max_sel is not None and max_sel < min_sel:
        return "max_below_min"
    if mode == "tipos" and active_options < min_sel:
        return "insufficient_distinct_options"
    return None


def find_unfeasible_required_modifier_groups(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None = None,
    *,
    max_products: int | None = None,
) -> list[dict]:
    """Localiza produtos vendáveis com grupo obrigatório sem seleção possível via resolvedor canônico."""
    if products is None:
        query = (
            db.query(Produto)
            .filter(
                Produto.restaurante_id == restaurante_id,
                Produto.ativo.is_(True),
            )
            .order_by(Produto.id.asc())
        )
        if max_products is not None:
            query = query.limit(max(1, int(max_products)))
        sellable = query.all()
    else:
        sellable = [p for p in products if bool(getattr(p, "ativo", False))]
        if max_products is not None:
            sellable = sellable[: max(1, int(max_products))]

    if not sellable:
        return []

    effective_by_product = effective_modifier_payloads_by_product(db, restaurante_id, sellable)
    findings: list[dict] = []
    for product in sellable:
        for group in effective_by_product.get(str(product.id), ()):
            reason = modifier_group_infeasibility_reason(group)
            if reason is None:
                continue
            raw_max = group.get("max_selecoes")
            findings.append(
                {
                    "product_id": str(product.id),
                    "product_name": str(getattr(product, "nome", "") or ""),
                    "group_id": str(group.get("id") or ""),
                    "group_name": str(group.get("nome") or ""),
                    "modo_selecao": normalized_modifier_selection_mode(group.get("modo_selecao")),
                    "min_selecoes": int(group.get("min_selecoes") or 0),
                    "max_selecoes": int(raw_max) if raw_max is not None else None,
                    "active_options_count": count_active_unarchived_modifier_options(group),
                    "reason": reason,
                }
            )
    return findings


def _format_unfeasible_modifier_detail(finding: dict) -> str:
    group_name = str(finding.get("group_name") or "Complementos").strip() or "Complementos"
    product_name = str(finding.get("product_name") or "produto ativo").strip() or "produto ativo"
    reason = finding.get("reason")
    min_sel = int(finding.get("min_selecoes") or 0)
    max_sel = finding.get("max_selecoes")
    active_count = int(finding.get("active_options_count") or 0)

    if reason == "zero_active_options":
        return (
            f"O grupo obrigatório '{group_name}' não possui opções ativas para '{product_name}'. "
            "Ative ou adicione ao menos 1 opção neste grupo, ou altere a exigência mínima manualmente antes de salvar."
        )
    if reason == "max_below_min":
        return (
            f"O grupo obrigatório '{group_name}' tem mínimo ({min_sel}) maior que o máximo ({max_sel}) "
            f"para '{product_name}'. Ajuste os limites do grupo antes de salvar."
        )
    return (
        f"O grupo obrigatório '{group_name}' exige ao menos {min_sel} opções distintas para '{product_name}', "
        f"mas possui apenas {active_count} ativa(s). Ative mais opções neste grupo ou ajuste o mínimo manualmente para até {active_count}."
    )


def lock_catalog(db: Session, restaurante_id: int) -> None:
    """Serialize related catalog writes using the existing restaurant row lock."""
    db.query(Restaurante.id).filter(Restaurante.id == restaurante_id).with_for_update().one()


def _modifier_deficits(finding: dict) -> tuple[int, int]:
    minimum = finding["min_selecoes"]
    maximum = finding["max_selecoes"]
    options_needed = minimum if finding["modo_selecao"] == "tipos" else 1
    return (
        max(0, options_needed - finding["active_options_count"]),
        max(0, minimum - maximum) if maximum is not None else 0,
    )


ModifierFeasibilitySnapshot = dict[tuple[str, str], tuple[int, int]]


def _required_modifier_findings(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None,
    group_ids: Sequence[str] | set[str] | None,
) -> list[dict]:
    if group_ids is not None and not group_ids:
        return []
    candidate_products = (
        db.query(Produto)
        .filter(
            Produto.restaurante_id == restaurante_id,
            Produto.ativo.is_(True),
            Produto.marmitaria_tamanho.is_(None),
        )
        .order_by(Produto.id.asc())
        .all()
        if products is None
        else [
            p
            for p in products
            if p.restaurante_id == restaurante_id and p.ativo and not p.marmitaria_tamanho
        ]
    )
    findings = find_unfeasible_required_modifier_groups(db, restaurante_id, candidate_products)
    if group_ids is not None:
        return [finding for finding in findings if finding["group_id"] in group_ids]
    return findings


def snapshot_required_modifier_feasibility(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None = None,
    *,
    group_ids: Sequence[str] | set[str] | None = None,
) -> ModifierFeasibilitySnapshot:
    """Take an immutable-by-value baseline before changing the effective catalog."""
    return {
        (finding["product_id"], finding["group_id"]): _modifier_deficits(finding)
        for finding in _required_modifier_findings(db, restaurante_id, products, group_ids)
    }


def validate_feasible_required_modifier_groups(
    db: Session,
    restaurante_id: int,
    products: Sequence[Produto] | None = None,
    *,
    group_ids: Sequence[str] | set[str] | None = None,
    before: ModifierFeasibilitySnapshot | None = None,
) -> None:
    """Reject new or worsened infeasibility; permit incremental legacy repair."""
    from fastapi import HTTPException

    for finding in _required_modifier_findings(db, restaurante_id, products, group_ids):
        previous = (before or {}).get((finding["product_id"], finding["group_id"]), (0, 0))
        current = _modifier_deficits(finding)
        if all(after <= earlier for after, earlier in zip(current, previous)):
            continue
        db.rollback()
        raise HTTPException(status_code=422, detail=_format_unfeasible_modifier_detail(finding))


def affected_modifier_group_ids(
    db: Session,
    restaurante_id: int,
    group_ids: Sequence[str] | set[str],
) -> set[str]:
    """Groups changed by the write, including current linked followers."""
    base_ids = {str(gid) for gid in group_ids if str(gid).strip()}
    if not base_ids:
        return set()
    follower_ids = {
        str(gid)
        for (gid,) in db.query(GrupoModificador.id)
        .filter(
            GrupoModificador.restaurante_id == restaurante_id,
            GrupoModificador.grupo_origem_id.in_(base_ids),
            GrupoModificador.tipo != _ARCHIVED_MODIFIER_GROUP_TYPE,
        )
        .all()
    }
    return base_ids | follower_ids
