from dataclasses import replace
from decimal import Decimal

import pytest

from app.application.orders.addressing import delivery_address_from_payload
from app.application.orders.service import OrderApplicationService
from app.database import SessionLocal
from app.delivery_address_snapshot import load_delivery_address_snapshot
from app.domain.orders.errors import OrderValidationError
from app.models import Comanda, ConfiguracaoRestaurante
from app.schemas import DeliveryAddressSnapshotSchema
from app.services.delivery_fee_policy import public_delivery_areas, resolve_neighborhood_area
from tests.characterization.orders.fixtures import CHAR_RESTAURANT_ID, char_client, char_setup
from tests.test_delivery_address_snapshot import _service_command


ROWS = [
    dict(bairro="São José", cidade="Fortaleza", uf="CE", taxa=7.45),
    dict(bairro="São José", cidade="Natal", uf="RN", taxa=5.00),
]


def test_area_id_survives_price_and_order_changes_but_not_tenant_changes():
    area = public_delivery_areas(420, ROWS)[0]
    updated = public_delivery_areas(420, [ROWS[1], dict(ROWS[0], taxa=8)])[1]
    assert area["area_id"] == updated["area_id"]
    assert area["area_id"] != public_delivery_areas(421, ROWS)[0]["area_id"]
    with pytest.raises(ValueError, match="mudou"):
        resolve_neighborhood_area(421, ROWS, "São José", area_id=area["area_id"])
    with pytest.raises(ValueError, match="mudou"):
        resolve_neighborhood_area(420, ROWS, "Outro", area_id=area["area_id"])


def test_never_guess_homonyms_or_replace_unknown_area_by_default():
    area = public_delivery_areas(420, ROWS)[0]
    with pytest.raises(ValueError, match="cidade"):
        resolve_neighborhood_area(420, ROWS, "sao jose")
    with pytest.raises(ValueError, match="cidade"):
        resolve_neighborhood_area(420, ROWS, "sao jose", city="Natal", state="RN", area_id=area["area_id"])
    assert resolve_neighborhood_area(420, ROWS, " sao   jose ", city="FORTALEZA", state="ce")["taxa"] == 7.45
    assert resolve_neighborhood_area(420, ROWS, "Outro", city="Fortaleza", state="ce") is None


def test_area_id_from_public_menu_validated_and_persisted(char_setup, char_client):
    with SessionLocal() as db:
        config = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=CHAR_RESTAURANT_ID).one()
        previous = config.tipo_taxa_entrega, config.tabela_taxas_bairros, config.frete_gratis_valor
        config.tipo_taxa_entrega, config.tabela_taxas_bairros, config.frete_gratis_valor = "bairro", ROWS, 500
        db.commit()
        try:
            response = char_client.get(f"/api/cardapio-digital/public?restaurante_id={CHAR_RESTAURANT_ID}")
            assert response.status_code == 200
            area = response.json()["restaurante"]["tabela_taxas_bairros"][0]
            payload = DeliveryAddressSnapshotSchema(
                area_id=area["area_id"], bairro="São José", cidade="Fortaleza", uf="CE",
                logradouro="Rua Teste", numero="12",
            )
            address = delivery_address_from_payload(payload)
            cmd = _service_command()
            dto = OrderApplicationService.create_order(
                db, replace(cmd, delivery=replace(cmd.delivery, address_snapshot=address))
            )
            order = db.query(Comanda).filter_by(id=dto.comanda_id).one()
            assert Decimal(str(order.delivery_taxa)) * 100 == 745
            snapshot = load_delivery_address_snapshot(db, restaurante_id=CHAR_RESTAURANT_ID, comanda_id=order.id)
            assert snapshot == address.to_snapshot()
            assert snapshot["area_id"] == area["area_id"]
            with pytest.raises(OrderValidationError, match="cidade"):
                OrderApplicationService.resolve_server_delivery_fee(
                    db, CHAR_RESTAURANT_ID, cmd.fulfillment, Decimal("1200"), address.neighborhood,
                    replace(address, city="Natal", state="RN"),
                )
            with pytest.raises(OrderValidationError, match="fora da área"):
                OrderApplicationService.resolve_server_delivery_fee(
                    db, CHAR_RESTAURANT_ID, cmd.fulfillment, Decimal("1200"), "Outro",
                    replace(address, city="Outra cidade", neighborhood="Outro", area_id=None),
                )
            response = char_client.put(
                "/caixa/configuracoes", headers=char_setup["headers"],
                json={"tipo_taxa_entrega": "bairro", "tabela_taxas_bairros": [{"bairro": "São José", "taxa": 5}]},
            )
            assert response.status_code == 422 and "cidade" in response.text
        finally:
            db.rollback()
            config.tipo_taxa_entrega, config.tabela_taxas_bairros, config.frete_gratis_valor = previous
            db.commit()


def test_legacy_default_and_accent_matching_without_city():
    legacy = [{"bairro": "São José", "taxa": 4.5}]
    assert resolve_neighborhood_area(420, legacy, "sao jose")["taxa"] == 4.50
    assert resolve_neighborhood_area(420, legacy, "Outro") is None
    with pytest.raises(ValueError, match="todos os bairros"):
        resolve_neighborhood_area(420, ROWS + legacy, "Outro")


def test_exception_in_other_covered_city_does_not_override_default():
    rows = [ROWS[0], dict(ROWS[1], bairro="Centro")]
    area = public_delivery_areas(420, rows)[0]
    assert resolve_neighborhood_area(420, rows, "São José", city="Natal", state="RN") is None
    with pytest.raises(ValueError, match="cidade"):
        resolve_neighborhood_area(420, rows, "São José", city="Natal", state="RN", area_id=area["area_id"])


def test_reject_new_accent_collisions_but_read_exact_legacy_prices():
    from app.services.delivery_fee_policy import normalize_neighborhood_fee_table

    rows = [dict(bairro="São José", taxa=7.45), dict(bairro="Sao Jose", taxa=5)]
    with pytest.raises(ValueError, match="duplicado"):
        normalize_neighborhood_fee_table(rows)
    assert resolve_neighborhood_area(420, rows, " SÃO José ")["taxa"] == 7.45
    assert resolve_neighborhood_area(420, rows, "sao jose")["taxa"] == 5
    with pytest.raises(ValueError, match="bairro"):
        resolve_neighborhood_area(420, rows, "São Jose")
    area_id = public_delivery_areas(420, rows)[0]["area_id"]
    assert resolve_neighborhood_area(420, rows, "sao jose", area_id=area_id)["taxa"] == 7.45
