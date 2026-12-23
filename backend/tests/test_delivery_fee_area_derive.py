from app.services.delivery_fee_policy import public_delivery_areas, resolve_neighborhood_area


def test_resolve_neighborhood_area_by_canonical_area_id_without_city():
    raw = [
        {"bairro": "Centro", "cidade": "Limoeiro do Norte", "uf": "CE", "taxa": 5.0},
        {"bairro": "Centro", "cidade": "Russas", "uf": "CE", "taxa": 12.0},
    ]
    areas = public_delivery_areas(8, raw)
    limoeiro = next(row for row in areas if row["cidade"] == "Limoeiro do Norte")

    resolved = resolve_neighborhood_area(
        8,
        raw,
        "Centro",
        city="",
        state="",
        area_id=limoeiro["area_id"],
    )
    assert resolved is not None
    assert resolved["cidade"] == "Limoeiro do Norte"
    assert resolved["uf"] == "CE"
    assert float(resolved["taxa"]) == 5.0

    try:
        resolve_neighborhood_area(
            8,
            raw,
            "Centro",
            city="Russas",
            state="CE",
            area_id=limoeiro["area_id"],
        )
        raise AssertionError("Esperava ValueError quando cidade diverge do area_id")
    except ValueError:
        pass
