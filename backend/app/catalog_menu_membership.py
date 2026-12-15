"""Shared SQL membership predicate for publication and the public catalog."""
from collections.abc import Sequence

from sqlalchemy import exists, or_

from .models import Produto, ProdutoCardapioExtra


def matches_any_menu(menu_ids: Sequence[str]):
    """Correlated EXISTS keeps one row per product, even if multiple menus match."""
    return or_(
        Produto.cardapio_id.in_(menu_ids),
        exists().where(
            ProdutoCardapioExtra.restaurante_id == Produto.restaurante_id,
            ProdutoCardapioExtra.produto_id == Produto.id,
            ProdutoCardapioExtra.cardapio_id.in_(menu_ids),
        ).correlate(Produto),
    )
