"""Map the v2 Food graph into paused canonical products, never a parallel menu."""
from decimal import Decimal, InvalidOperation
from uuid import UUID, uuid4

from ..models import GrupoModificador, MarketplaceCatalogLink, OpcaoModificador, ProdutoGrupoModificador


def _check(condition):
    if not condition:
        raise ValueError("Estrutura exige revisão.")


def _amount(value):
    n = Decimal(str(value))
    _check(n.is_finite() and 0 <= n < 10**12 and n.quantize(Decimal(".01")) == n)
    return n


def _name(obj):
    _check(obj["status"] == "AVAILABLE" and isinstance(obj["name"], str))
    name = obj["name"].strip()
    _check(0 < len(name) <= 200)
    return name


def _pizza(groups, choices, modifiers):
    """Only a complete, additive, single-choice matrix can be represented losslessly."""
    _check(all(g["min"] == g["max"] == 1 for g in groups))
    direct, grid = {}, {}
    for mod in modifiers:
        key = str(UUID(mod["customizationOptionId"]))
        parent = mod.get("parentCustomizationOptionId")
        _check(mod["status"] == "AVAILABLE" and key in choices)
        _check(not mod.get("externalCode") or mod["externalCode"] == choices[key]["external_code"])
        if parent:
            parent = str(UUID(parent))
            _check(parent in choices and (key, parent) not in grid)
            grid[key, parent] = _amount(mod["price"])
        else:
            _check(key not in direct)
            direct[key] = _amount(mod["price"])
    children = {c for c, p in grid}
    parents = {p for c, p in grid}
    group_ids = [{o["id"] for o in g["options"]} for g in groups]
    _check(children in group_ids and parents in group_ids and not children & parents)
    _check(set(choices) - children - parents == set(direct))
    _check(all(o["price"] == direct.get(key, 0) for key, o in choices.items()))
    _check(len(grid) == len(children) * len(parents))
    base = min(grid.values())
    _check(base > 0)
    for c in children:
        choices[c]["price"] = min(grid[c, p] for p in parents) - base
    for p in parents:
        choices[p]["price"] = min(grid[c, p] for c in children) - base
    for (c, p), price in grid.items():
        _check(base + choices[c]["price"] + choices[p]["price"] == price)
    for key, price in direct.items():
        choices[key]["price"] = price
    return float(base)


def normalize_groups(item, template):
    """Reject partial schedules, hidden contexts, duplicate paths and nested options."""
    try:
        shifts = item.get("shifts") or []
        days = "monday tuesday wednesday thursday friday saturday sunday".split()
        if shifts:
            _check(len(shifts) == 1 and shifts[0]["startTime"] == "00:00"
                   and shifts[0]["endTime"] == "23:59" and all(shifts[0][d] is True for d in days))
        groups, choices = [], {}
        _check(template in ("DEFAULT", "PIZZA") and not item.get("combos"))
        for source in item.get("optionGroups") or []:
            low, high = source["min"], source["max"]
            _check(type(low) is int and type(high) is int and 0 <= low <= high <= 999 and high > 0)
            gid = str(UUID(source["id"]))
            _check(all(g["id"] != gid for g in groups))
            options = []
            for opt in source["options"]:
                key = str(UUID(opt["id"]))
                code = opt.get("externalCode")
                _check(code is None or isinstance(code, str) and len(code) <= 128)
                _check(key not in choices and not any(opt.get(k) for k in (
                    "shifts", "contextModifiers", "optionGroups", "hasOptionGroups", "customizationModifiers",
                )))
                _check(opt["price"].get("originalValue") is None)
                choices[key] = dict(id=key, name=_name(opt), external_code=code, price=_amount(opt["price"]["value"]))
                options.append(choices[key])
            _check(options)
            groups.append(dict(id=gid, name=_name(source), min=low, max=high, options=options))
        _check(not item.get("hasOptionGroups") or groups)
        price = (item.get("price") or {}).get("value")
        if template == "PIZZA":
            _check(_amount(price) == 0)
            price = _pizza(groups, choices, item["customizationModifiers"])
        else:
            _check(not item.get("customizationModifiers"))
        for option in choices.values():
            option["price"] = float(option["price"])
        return price, groups
    except (KeyError, AttributeError, TypeError, ValueError, InvalidOperation):
        return None


def save_groups(db, rid, merchant_id, rows, operator_id):
    """Called inside the draft transaction after the product links have flushed."""
    paths = {r["external_path_key"]: r["groups"] for r in rows if r.get("groups")}
    if not paths:
        return
    scope = dict(restaurante_id=rid, provider="ifood", merchant_id=merchant_id)
    links = db.query(MarketplaceCatalogLink).filter_by(**scope).filter(
        MarketplaceCatalogLink.external_path_key.in_(paths)
    ).all()
    _check(len(links) == len(paths) and all(link.item_kind == "product" for link in links))
    for link in links:
        for group in paths[link.external_path_key]:
            gid = str(uuid4())
            limits = dict(restaurante_id=rid, min_selecoes=group["min"], max_selecoes=group["max"])
            db.add(GrupoModificador(**limits, id=gid, nome=group["name"], validar_limites_no_pedido=True,
                                    tipo="obrigatorio" if group["min"] else "opcional"))
            db.flush()
            db.add(ProdutoGrupoModificador(**limits, produto_id=link.local_id, grupo_id=gid, modo_selecao="porcoes"))
            for option in group["options"]:
                oid = str(uuid4())
                db.add(OpcaoModificador(id=oid, restaurante_id=rid, grupo_id=gid, nome=option["name"],
                                        preco_adicional=option["price"], ativo=True))
                db.add(MarketplaceCatalogLink(
                    **scope, external_path_key=f"{link.external_path_key}/{option['id']}", item_kind="option",
                    local_id=oid, external_name=option["name"], external_code=option["external_code"],
                    confirmed_by_operator_id=str(operator_id) if operator_id is not None else None,
                ))
    db.flush()
