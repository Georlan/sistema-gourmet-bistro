"""Strict create-only C2 candidate; product/group/option graph, no network."""
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from uuid import UUID

from .ifood_catalog_c1 import build_simple_item, validate_upload_path
from .ifood_catalog_publish import Scope


@dataclass(frozen=True)
class ChoiceDraft:
    local_id: str
    option_id: UUID
    product_id: UUID
    name: str
    price: Decimal
    status: str


@dataclass(frozen=True)
class GroupDraft:
    group_id: UUID
    name: str
    minimum: int
    maximum: int
    options: tuple[ChoiceDraft, ...]


def _choice_price(raw):
    try:
        val=Decimal(str(raw))
        if val.is_finite() and 0 <= val < 10**12 and val.quantize(Decimal(".01"))==val:
            return float(val)
    except (InvalidOperation, ValueError, TypeError):
        pass
    raise ValueError("Preço de complemento inválido.")


def build_grouped_item(scope: Scope, category_id: UUID, item_id: UUID, product_id: UUID,
                       name: str, description: str, price, external_code: str,
                       image_path: str, group: GroupDraft, option_photos: dict[str,str]) -> dict:
    scope.validate()
    if (len(group.options)!=2 or len({o.local_id for o in group.options})!=2
            or set(option_photos)!={o.local_id for o in group.options}
            or not group.name.strip() or len(group.name.strip())>200
            or type(group.minimum) is not int or type(group.maximum) is not int
            or not 0<=group.minimum<=group.maximum<=2 or group.maximum<1):
        raise ValueError("Informe um grupo válido com exatamente dois complementos e uma foto de cada.")
    ids=[item_id,product_id,group.group_id,*[i for o in group.options for i in (o.option_id,o.product_id)]]
    if any(not isinstance(i,UUID) or i.version!=4 for i in ids) or len(set(ids))!=len(ids):
        raise ValueError("Identidades do grafo repetidas ou inválidas.")
    result=build_simple_item(scope,category_id,item_id,product_id,name,description,price,external_code,image_path)
    body=result["json"]
    body["products"][0]["optionGroups"]=[{"id":str(group.group_id),"min":group.minimum,"max":group.maximum}]
    body["optionGroups"]=[{"id":str(group.group_id),"name":group.name.strip(),"status":"AVAILABLE",
        "optionGroupType":"OFFER_UNIT","min":group.minimum,"max":group.maximum,
        "optionIds":[str(o.option_id) for o in group.options]}]
    for o in group.options:
        if not o.name.strip() or len(o.name.strip())>200 or o.status not in {"AVAILABLE","UNAVAILABLE"}:
            raise ValueError("Nome ou disponibilidade de complemento inválidos.")
        path=validate_upload_path(scope,{"imagePath":option_photos[o.local_id]})
        body["products"].append({"id":str(o.product_id),"name":o.name.strip(),
            "externalCode":f"koma-c2-{o.product_id}","imagePath":path})
        body["options"].append({"id":str(o.option_id),"productId":str(o.product_id),"status":o.status,
            "externalCode":f"koma-c2-{o.option_id}","price":{"value":_choice_price(o.price)}})
    return result


def verify_grouped_flat(spec:dict, observed:dict) -> bool:
    """Exact identity/relationships and intended fields; unknown/missing data is not success."""
    try:
        expected=spec["json"]
        if any(not isinstance(observed.get(k),list) for k in ("products","optionGroups","options")):
            return False
        item=observed["item"]; sent=expected["item"]
        if any(item.get(k)!=v for k,v in sent.items()) or item.get("productId")!=expected["products"][0]["id"] or item.get("contextModifiers"):
            return False
        for kind in ("products","optionGroups","options"):
            want=expected[kind]; got=observed[kind]
            by_id={row["id"]:row for row in got}
            if len(by_id)!=len(got) or set(by_id)!={row["id"] for row in want}:
                return False
            for row in want:
                actual=by_id[row["id"]]
                if kind=="products" and "optionGroups" not in row and actual.get("optionGroups"):
                    return False
                if kind=="options" and (actual.get("contextModifiers") or actual.get("optionGroups")):
                    return False
                for k,v in row.items():
                    if k=="optionGroups":
                        # Read authoritative association from product; extra index fields allowed.
                        refs=actual.get(k)
                        if not isinstance(refs,list) or len(refs)!=len(v) or any(
                            any(a.get(f)!=w[f] for f in ("id","min","max")) for a,w in zip(refs,v)
                        ):
                            return False
                    elif k=="optionIds":
                        if actual.get(k)!=v:
                            return False
                    elif actual.get(k)!=v:
                        return False
        return True
    except (KeyError,ValueError,TypeError,AttributeError):
        return False
