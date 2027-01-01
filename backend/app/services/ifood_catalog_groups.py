"""Map the v2 Food graph into paused canonical products, never a parallel menu."""
from decimal import Decimal, InvalidOperation
import ipaddress
import re
from typing import Any
from urllib.parse import urlparse
from uuid import UUID, uuid4

from ..models import GrupoModificador, MarketplaceCatalogLink, OpcaoModificador, ProdutoGrupoModificador

_DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_DAY_LABELS = {
    "monday": "Seg", "tuesday": "Ter", "wednesday": "Qua", "thursday": "Qui",
    "friday": "Sex", "saturday": "Sáb", "sunday": "Dom",
}
_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$")
_RELATIVE_IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9/_.-]{0,300}\.(jpg|jpeg|png|webp)$", re.IGNORECASE)
_IFOOD_IMAGE_BASE = "https://static-images.ifood.com.br/image/upload/t_high/pratos/"
_ALLOWED_CONTEXTS = {"DEFAULT", "WHITELABEL", "INDOOR"}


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


def validate_image_url(raw_path: Any) -> tuple[str | None, str | None]:
    """Valida e normaliza imagePath/imageUrl do iFood de forma segura (somente HTTPS público)."""
    if raw_path is None:
        return None, None
    if not isinstance(raw_path, str):
        return None, "Foto ignorada: formato inválido."
    clean = raw_path.strip()
    if not clean:
        return None, None
    if len(clean) > 500 or any(ord(c) < 33 or ord(c) == 127 for c in clean):
        return None, "Foto ignorada: URL inválida."
    if "://" in clean:
        parsed = urlparse(clean)
        host = (parsed.hostname or "").strip().lower()
        if (
            parsed.scheme.lower() != "https"
            or parsed.username
            or parsed.password
            or not host
            or host == "localhost"
            or host.endswith(".local")
            or "." not in host
        ):
            return None, "Foto ignorada: apenas URLs HTTPS públicas são aceitas."
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return None, "Foto ignorada: endereço interno não permitido."
        except ValueError:
            pass
        return clean, None
    if ".." in clean or clean.startswith("/") or not _RELATIVE_IMAGE_RE.match(clean):
        return None, "Foto ignorada: caminho ou extensão não suportada."
    return _IFOOD_IMAGE_BASE + clean, None


def _parse_hhmm(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    match = _TIME_RE.match(raw.strip())
    if not match:
        return None
    return f"{match.group(1)}:{match.group(2)}"


def _add_minutes_hhmm(start_hhmm: str, duration_min: int) -> str | None:
    if type(duration_min) is not int or not 1 <= duration_min <= 1440:
        return None
    h, m = int(start_hhmm[:2]), int(start_hhmm[3:5])
    total = min(h * 60 + m + duration_min, 23 * 60 + 59)
    return f"{total // 60:02d}:{total % 60:02d}"


def normalize_shifts(raw_shifts: Any) -> tuple[list[dict[str, Any]], bool, str | None]:
    """Normaliza shifts do iFood (item ou categoria). Retorna (shifts, is_24_7, error)."""
    if not raw_shifts:
        return [], True, None
    if not isinstance(raw_shifts, list):
        return [], False, "Horários em formato inválido."
    normalized: list[dict[str, Any]] = []
    for entry in raw_shifts:
        if not isinstance(entry, dict):
            return [], False, "Horário inválido."
        start = _parse_hhmm(entry.get("startTime"))
        end = _parse_hhmm(entry.get("endTime"))
        if start and not end and "duration" in entry:
            end = _add_minutes_hhmm(start, entry.get("duration"))
        if not start or not end:
            return [], False, "Horário incompleto exige revisão."
        if isinstance(entry.get("daysOfWeek"), list):
            days = [str(d).strip().lower() for d in entry["daysOfWeek"] if str(d).strip().lower() in _DAYS]
        else:
            if not any(d in entry for d in _DAYS):
                return [], False, "Dias da semana ausentes no horário."
            days = [d for d in _DAYS if entry.get(d) is True]
        if not days:
            return [], False, "Horário sem dias ativos."
        normalized.append({
            "days": days,
            "days_label": ", ".join(_DAY_LABELS[d] for d in days),
            "start_time": start,
            "end_time": end,
        })
    is_24_7 = (
        len(normalized) == 1
        and normalized[0]["start_time"] == "00:00"
        and normalized[0]["end_time"] == "23:59"
        and len(normalized[0]["days"]) == 7
    )
    return normalized, is_24_7, None


def extract_channel_contexts(item: dict[str, Any], default_price: float | None = None) -> list[dict[str, Any]]:
    """Extrai preços e disponibilidade por canal/contexto iFood sem alterar o preço KÔMA."""
    base_price_obj = item.get("price") if isinstance(item.get("price"), dict) else {}
    base_val = default_price
    if base_val is None and "value" in base_price_obj:
        try:
            base_val = float(_amount(base_price_obj["value"]))
        except (ValueError, InvalidOperation):
            base_val = None
    base_orig = None
    if base_price_obj.get("originalValue") is not None:
        try:
            base_orig = float(_amount(base_price_obj["originalValue"]))
        except (ValueError, InvalidOperation):
            base_orig = None
    base_status = item.get("status", "AVAILABLE")

    contexts_map: dict[str, dict[str, Any]] = {}
    if base_val is not None:
        contexts_map["DEFAULT"] = {
            "context": "DEFAULT",
            "price": base_val,
            "original_price": base_orig,
            "status": base_status,
        }
    for mod in item.get("contextModifiers") or []:
        if not isinstance(mod, dict):
            continue
        ctx = str(mod.get("catalogContext") or "").strip().upper()
        if ctx not in _ALLOWED_CONTEXTS:
            continue
        mod_price_obj = mod.get("price") if isinstance(mod.get("price"), dict) else {}
        mod_val = base_val
        if "value" in mod_price_obj:
            try:
                mod_val = float(_amount(mod_price_obj["value"]))
            except (ValueError, InvalidOperation):
                continue
        mod_orig = None
        if mod_price_obj.get("originalValue") is not None:
            try:
                mod_orig = float(_amount(mod_price_obj["originalValue"]))
            except (ValueError, InvalidOperation):
                mod_orig = None
        contexts_map[ctx] = {
            "context": ctx,
            "price": mod_val,
            "original_price": mod_orig,
            "status": mod.get("status", base_status),
        }
    return [contexts_map[k] for k in sorted(contexts_map)]


def _pizza_multi_flavor(groups, choices, modifiers):
    """Suporta pizzas com multi-sabor/frações (ex.: meia-a-meia) preservando matriz exata de preços."""
    _check(len(groups) >= 2)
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
    _check(len(grid) == len(children) * len(parents))
    parent_group = next(g for g in groups if {o["id"] for o in g["options"]} == parents)
    child_group = next(g for g in groups if {o["id"] for o in g["options"]} == children)
    _check(parent_group["min"] == 1 and parent_group["max"] == 1 and child_group["max"] >= 1)
    base = min(grid.values())
    _check(base > 0)
    for p in parents:
        choices[p]["price"] = min(grid[c, p] for c in children) - base
    for c in children:
        choices[c]["price"] = min(grid[c, p] - (base + choices[p]["price"]) for p in parents)
        _check(choices[c]["price"] >= 0)
    for key, price in direct.items():
        choices[key]["price"] = price
    matrix = [
        {
            "size_option_id": p,
            "size_name": choices[p]["name"],
            "flavor_option_id": c,
            "flavor_name": choices[c]["name"],
            "exact_price": float(price),
        }
        for (c, p), price in sorted(grid.items())
    ]
    return float(base), {
        "max_flavors": child_group["max"],
        "min_flavors": child_group["min"],
        "matrix": matrix,
    }


def _collect_nested_groups(opt: dict[str, Any]) -> list[dict[str, Any]]:
    nested = []
    for sub in opt.get("optionGroups") or []:
        if not isinstance(sub, dict):
            continue
        sub_opts = []
        for so in sub.get("options") or []:
            if not isinstance(so, dict) or not isinstance(so.get("name"), str):
                continue
            price_val = 0.0
            if isinstance(so.get("price"), dict) and "value" in so["price"]:
                try:
                    price_val = float(_amount(so["price"]["value"]))
                except (ValueError, InvalidOperation):
                    price_val = 0.0
            sub_opts.append({"id": str(so.get("id") or ""), "name": so["name"].strip(), "price": price_val})
        nested.append({
            "id": str(sub.get("id") or ""),
            "name": str(sub.get("name") or "Subgrupo").strip(),
            "min": int(sub.get("min") or 0),
            "max": int(sub.get("max") or 1),
            "options": sub_opts,
        })
    return nested


def normalize_catalog_item(
    item: dict[str, Any],
    template: str,
    *,
    category_shifts: Any = None,
) -> dict[str, Any] | None:
    """Normaliza item completo do Catalog v2: fotos, shifts, canais, complementos/subopções, pizzas e combos."""
    try:
        review_notes: list[str] = []
        image_url, image_note = validate_image_url(item.get("imagePath") or item.get("imageUrl"))
        if image_note:
            review_notes.append(image_note)

        raw_shifts = item.get("shifts") if item.get("shifts") is not None else category_shifts
        shifts, is_24_7, shift_error = normalize_shifts(raw_shifts)
        if shift_error:
            return None
        if shifts and not is_24_7:
            review_notes.append("Item possui horário de exibição específico no iFood.")

        effective_template = "COMBO" if (template == "COMBO" or item.get("type") == "COMBO" or item.get("combos")) else template
        _check(effective_template in ("DEFAULT", "PIZZA", "COMBO"))

        raw_groups = list(item.get("optionGroups") or [])
        if effective_template == "COMBO" and item.get("combos"):
            for combo_entry in item.get("combos") or []:
                if isinstance(combo_entry, dict) and isinstance(combo_entry.get("optionGroups"), list):
                    raw_groups.extend(combo_entry["optionGroups"])

        groups, choices, nested_groups_review = [], {}, []
        option_rules_review = False
        for source in raw_groups:
            # The local group has a single rule/availability, not contextual
            # or scheduled availability for the received external group.
            if any(source.get(field) for field in ("contextModifiers", "shifts", "customizationModifiers")):
                option_rules_review = True
            low, high = source["min"], source["max"]
            _check(type(low) is int and type(high) is int and 0 <= low <= high <= 999 and high > 0)
            gid = str(UUID(source["id"]))
            _check(all(g["id"] != gid for g in groups))
            options = []
            for opt in source["options"]:
                key = str(UUID(opt["id"]))
                code = opt.get("externalCode")
                _check(code is None or isinstance(code, str) and len(code) <= 128)
                _check(key not in choices)
                # iFood Catalog v2 permits price/status/externalCode overrides
                # on options per context. The local modifier has only one
                # price and availability. See Catalog Fundamentals:
                # https://developer.ifood.com.br/en-US/docs/food/guides/modules/catalog/fundamentals
                if (any(opt.get(field) for field in ("shifts", "contextModifiers", "customizationModifiers"))
                        or opt["price"].get("originalValue") is not None):
                    option_rules_review = True
                if opt.get("optionGroups") or opt.get("hasOptionGroups"):
                    nested_groups_review.append({
                        "parent_option_id": key,
                        "parent_option_name": str(opt.get("name") or "").strip(),
                        "subgroups": _collect_nested_groups(opt),
                    })
                choices[key] = dict(id=key, name=_name(opt), external_code=code, price=_amount(opt["price"]["value"]))
                options.append(choices[key])
            _check(options)
            groups.append(dict(id=gid, name=_name(source), min=low, max=high, options=options))

        if nested_groups_review:
            review_notes.append("Contém subopções em múltiplos níveis preservadas para revisão.")
        if option_rules_review:
            review_notes.append(
                "Complementos têm regras de canal, horário, promoção ou customização que não são replicadas; "
                "os valores das opções na prévia são de base."
            )

        _check(not item.get("hasOptionGroups") or groups)

        raw_price = (item.get("price") or {}).get("value")
        pizza_fractions = None
        if effective_template == "PIZZA":
            _check(_amount(raw_price) == 0)
            modifiers = item.get("customizationModifiers") or []
            _check(modifiers)
            if all(g["min"] == g["max"] == 1 for g in groups):
                price = _pizza(groups, choices, modifiers)
            else:
                price, pizza_fractions = _pizza_multi_flavor(groups, choices, modifiers)
                review_notes.append(
                    f"Pizza multi-sabor (até {pizza_fractions['max_flavors']} sabores): preços exatos preservados para revisão."
                )
        else:
            _check(not item.get("customizationModifiers"))
            price = float(_amount(raw_price))
            _check(price > 0)
            if effective_template == "COMBO":
                review_notes.append("Combo importado em rascunho pausado com grupos de escolha preservados.")

        for option in choices.values():
            option["price"] = float(option["price"])

        # DEFAULT is the effective context of the selected import catalog,
        # not necessarily the raw item price/status. Reject ambiguous overrides
        # instead of silently using the last entry or falling back to base.
        base_price = price
        context_modifiers = item.get("contextModifiers") or []
        _check(isinstance(context_modifiers, list))
        seen_contexts = set()
        for mod in context_modifiers:
            _check(isinstance(mod, dict))
            context = mod.get("catalogContext")
            _check(context in _ALLOWED_CONTEXTS and context not in seen_contexts)
            seen_contexts.add(context)
            _check("status" not in mod or mod["status"] in ("AVAILABLE", "UNAVAILABLE"))
            if "price" in mod:
                _check(isinstance(mod["price"], dict) and "value" in mod["price"])
                _amount(mod["price"]["value"])
                if mod["price"].get("originalValue") is not None:
                    _amount(mod["price"]["originalValue"])
        default_modifiers = [mod for mod in context_modifiers if mod.get("catalogContext") == "DEFAULT"]
        default_status = item["status"]
        manual_review = bool(pizza_fractions or nested_groups_review or option_rules_review or effective_template == "COMBO")
        if default_modifiers:
            default = default_modifiers[0]
            default_status = default.get("status", default_status)
            if "price" in default:
                _check(isinstance(default["price"], dict) and "value" in default["price"])
                effective_price = float(_amount(default["price"]["value"]))
                if effective_template == "DEFAULT":
                    _check(effective_price > 0)
                    price = effective_price
                elif effective_template == "PIZZA" and effective_price != 0:
                    manual_review = True
                    review_notes.append("Preço de contexto da pizza exige revisão da matriz.")
        _check(default_status in ("AVAILABLE", "UNAVAILABLE"))
        channel_contexts = extract_channel_contexts(item, default_price=base_price)
        if manual_review:
            review_notes.append("Estrutura visível apenas na prévia: o rascunho local não representa esta combinação com fidelidade.")
        if len(channel_contexts) > 1 or any(c.get("original_price") is not None for c in channel_contexts):
            review_notes.append(
                "Preços/disponibilidade por canal iFood preservados sem alterar o preço do cardápio próprio KÔMA."
            )

        return {
            "price": price,
            "status": default_status,
            "requires_manual_review": manual_review,
            "groups": groups,
            "image_url": image_url,
            "shifts": shifts,
            "channel_contexts": channel_contexts,
            "structure_type": effective_template,
            "review_notes": review_notes,
            "nested_groups_review": nested_groups_review,
            "pizza_fractions": pizza_fractions,
        }
    except (KeyError, AttributeError, TypeError, ValueError, InvalidOperation):
        return None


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
