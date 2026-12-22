import datetime

import pytest

from app.application.printing.comanda_renderer import (
    ComandaVariant,
    render_canonical_comanda,
)
from app.domain.printing import PrintItem
from app.printer_service import (
    ESC_BOLD_OFF,
    ESC_BOLD_ON,
    ESC_DOUBLE_HEIGHT_ON,
    ESC_FONT_A,
    ESC_NORMAL_SIZE,
    ESC_RECEIPT_LINE,
    printer_service,
)


LOCAL_TIMEZONE = datetime.timezone(datetime.timedelta(hours=-3))


def _render(items, variant, *, order_type="Retirada"):
    old_width = printer_service.width
    printer_service.width = 40
    try:
        return render_canonical_comanda(
            restaurant_name="Bagueteria e Pastelaria Por do Sol",
            restaurant_name_position="cabecalho",
            print_footer=None,
            order_number=93,
            order_type=order_type,
            operator_name="Admin",
            items=items,
            variant=variant,
        )
    finally:
        printer_service.width = old_width


def test_online_pickup_hides_operator_and_prints_customer_payment_and_paid_warning():
    ticket = _render(
        [
            PrintItem(
                codigo="ref-01",
                nome="REFRIGERANTE 1L",
                preco_unit=12.0,
                destino_impressao="NENHUM",
            )
        ],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="GEORLAN",
            customer_phone="88999991234",
            event_at=datetime.datetime(2026, 8, 31, 22, 15, tzinfo=LOCAL_TIMEZONE),
            payment_method="pix",
            online_payment_status="approved",
            amount_paid=12.0,
            show_financial_breakdown=True,
        ),
    )

    assert ticket.startswith(ESC_RECEIPT_LINE + ESC_FONT_A)
    assert "BAGUETERIA E PASTELARIA POR DO SOL" in ticket
    assert "RETIRADA" in ticket
    assert "ORIGEM: CARDÁPIO ONLINE" in ticket
    assert "PEDIDO #93" in ticket
    assert "PEDIDO: #93" not in ticket
    assert ESC_DOUBLE_HEIGHT_ON + ESC_BOLD_ON in ticket
    assert ESC_BOLD_OFF + ESC_NORMAL_SIZE in ticket
    assert "DATA: 31/08/2026" in ticket
    assert "HORA: 22:15" in ticket
    assert "OPERADOR:" not in ticket
    assert "CANAL:" not in ticket
    assert "CLIENTE" in ticket
    assert "GEORLAN" in ticket
    assert "TEL: (88) 99999-1234" in ticket
    assert "FIDELIDADE:" not in ticket
    assert "ITENS" in ticket
    assert "VALOR" in ticket
    assert "1x REFRIGERANTE 1L" in ticket
    assert "R$ 12,00" in ticket
    assert "PAGAMENTO" in ticket
    assert ESC_BOLD_ON + "FORMA: PIX ONLINE" + ESC_BOLD_OFF in ticket
    assert "VALOR PAGO: R$ 12,00" in ticket
    assert "PAGO ONLINE" in ticket
    assert "NÃO COBRAR" in ticket
    assert "SUBTOTAL ITENS:" not in ticket
    assert "TOTAL DO PEDIDO:" in ticket
    assert "TOTAL GERAL DA MESA:" not in ticket
    assert f"Gerenciado por {ESC_BOLD_ON}Kôma{ESC_BOLD_OFF}" in ticket
    assert "Documento não fiscal" in ticket


def test_online_reprint_is_same_base_plus_reprint_marker_without_operator_metadata():
    ticket = _render(
        [PrintItem(codigo="202", nome="COMBO AMIZADE", preco_unit=59.90)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="GEORLAN",
            customer_phone="88999991234",
            payment_method="dinheiro",
            is_reprint=True,
            show_financial_breakdown=True,
        ),
    )

    assert ticket.count("REIMPRESSÃO") == 1
    assert "ORIGEM: CARDÁPIO ONLINE" in ticket
    assert "PEDIDO #93" in ticket
    assert "OPERADOR:" not in ticket
    assert "CANAL:" not in ticket
    assert ESC_BOLD_ON + "FORMA: DINHEIRO" + ESC_BOLD_OFF in ticket
    assert "TOTAL DO PEDIDO:" in ticket


def test_delivery_keeps_customer_loyalty_payment_and_full_financial_breakdown():
    ticket = _render(
        [
            PrintItem(codigo="001", nome="HAMBÚRGUER", preco_unit=27.0),
            PrintItem(codigo="010", nome="REFRIGERANTE", preco_unit=8.0),
        ],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="MARIA",
            customer_phone="88999991234",
            loyalty_previous_orders=15,
            event_at=datetime.datetime(2026, 8, 31, 22, 20, tzinfo=LOCAL_TIMEZONE),
            delivery_address="Rua José de Alencar, 124, Apto 302",
            delivery_neighborhood="Centro",
            payment_method="dinheiro",
            change_for=50.0,
            delivery_fee=5.0,
            coupon_discount=3.0,
            cashback_discount=2.0,
            show_financial_breakdown=True,
        ),
        order_type="Delivery",
    )

    assert ticket.startswith(ESC_RECEIPT_LINE + ESC_FONT_A)
    assert "DELIVERY" in ticket
    assert "ORIGEM: CARDÁPIO ONLINE" in ticket
    assert "PEDIDO #93" in ticket
    assert "OPERADOR:" not in ticket
    assert "CANAL:" not in ticket
    assert "CLIENTE" in ticket
    assert "MARIA" in ticket
    assert "TEL: (88) 99999-1234" in ticket
    assert "FIDELIDADE: 15 PEDIDOS ANTERIORES" in ticket
    assert "ENTREGA" in ticket
    assert "ENDEREÇO: Rua José de Alencar, 124," in ticket
    assert "BAIRRO: Centro" in ticket
    assert "PAGAMENTO" in ticket
    assert ESC_BOLD_ON + "FORMA: DINHEIRO" + ESC_BOLD_OFF in ticket
    assert "TROCO PARA: R$ 50,00" in ticket
    assert "SUBTOTAL ITENS:" in ticket
    assert "R$ 35,00" in ticket
    assert "TAXA DE ENTREGA:" in ticket
    assert "R$ 5,00" in ticket
    assert "DESCONTO CUPOM:" in ticket
    assert "-R$ 3,00" in ticket
    assert "DESCONTO CASHBACK:" in ticket
    assert "-R$ 2,00" in ticket
    assert "TOTAL DO PEDIDO:" in ticket
    assert ticket.count("R$ 35,00") >= 2


def test_cashback_without_registered_loyalty_keeps_basic_customer_block_only():
    ticket = _render(
        [PrintItem(codigo="001", nome="HAMBÚRGUER", preco_unit=27.0)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="VISITANTE",
            customer_phone="88999991234",
            payment_method="pix",
            cashback_discount=2.0,
            show_financial_breakdown=True,
        ),
    )

    assert "VISITANTE" in ticket
    assert "TEL: (88) 99999-1234" in ticket
    assert "FIDELIDADE:" not in ticket
    assert "DESCONTO CASHBACK:" in ticket


def test_pickup_payment_block_is_structural_even_for_legacy_order_without_method():
    ticket = _render(
        [PrintItem(codigo="001", nome="PUDIM DA CASA", preco_unit=10.90)],
        ComandaVariant(
            origin_label="CAIXA / PDV",
            location_label="BALCÃO",
            operator_label="OPERADOR",
            customer_name="CLIENTE",
            payment_required=True,
            amount_due=10.90,
            show_financial_breakdown=True,
        ),
        order_type="Retirada",
    )

    assert "PAGAMENTO" in ticket
    assert "FORMA: NÃO INFORMADA" in ticket
    assert "A COBRAR: R$ 10,90" in ticket
    assert "NÃO COBRAR" not in ticket


def test_paid_fulfillment_never_instructs_operator_to_charge_again():
    ticket = _render(
        [PrintItem(codigo="001", nome="PUDIM DA CASA", preco_unit=10.90)],
        ComandaVariant(
            origin_label="CAIXA / PDV",
            location_label="ENTREGA",
            operator_label="OPERADOR",
            customer_name="CLIENTE",
            payment_method="cartao_debito",
            payment_required=True,
            amount_paid=15.90,
            amount_due=0.0,
            delivery_fee=5.0,
            show_financial_breakdown=True,
        ),
        order_type="Delivery",
    )

    assert "FORMA: CARTÃO DE DÉBITO" in ticket
    assert "VALOR PAGO: R$ 15,90" in ticket
    assert "PAGO" in ticket
    assert "NÃO COBRAR" in ticket
    assert "A COBRAR:" not in ticket


@pytest.mark.parametrize(
    ("balance", "charge_line"),
    [(8.27, "SALDO A CONFERIR: R$ 8,27"), (0.01, "SALDO A CONFERIR: R$ 0,01"), (0.0, None)],
)
def test_approved_online_payment_does_not_hide_current_balance(balance, charge_line):
    ticket = _render(
        [PrintItem(codigo="QA-001", nome="PRODUTO TESTE", preco_unit=20.0 + balance)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            customer_name="CLIENTE TESTE",
            payment_method="pix",
            online_payment_status="approved",
            payment_required=True,
            amount_paid=20.0,
            amount_due=balance,
            show_financial_breakdown=True,
        ),
        order_type="Delivery",
    )

    assert "VALOR PAGO: R$ 20,00" in ticket
    if charge_line:
        assert charge_line in ticket
        assert "NÃO COBRAR" not in ticket
        assert "PAGO ONLINE" not in ticket
        assert "A COBRAR:" not in ticket
    else:
        assert "NÃO COBRAR" in ticket
        assert "PAGO ONLINE" in ticket
        assert "A COBRAR:" not in ticket


def test_waiter_dine_in_does_not_gain_payment_block_by_default():
    ticket = _render(
        [PrintItem(codigo="001", nome="BACON PRIME", preco_unit=29.90)],
        ComandaVariant(
            origin_label=None,
            location_label=None,
            operator_label="GARÇOM",
            table_id=6,
            preserve_item_customers=True,
        ),
        order_type="Consumo no Local",
    )

    assert "PAGAMENTO" not in ticket
    assert "FORMA:" not in ticket
    assert "A COBRAR:" not in ticket


def test_secondary_sector_still_uses_same_visual_base():
    ticket = _render(
        [PrintItem(codigo="B01", nome="DRINK DA CASA", preco_unit=18.0)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            via_label="BAR",
        ),
    )

    assert ticket.startswith(ESC_RECEIPT_LINE + ESC_FONT_A)
    assert "VIA: BAR" in ticket
    assert "PEDIDO #93" in ticket
    assert "ITENS" in ticket
    item_line = next(line for line in ticket.splitlines() if "1x DRINK DA CASA" in line)
    assert "R$ 18,00" in item_line
    assert f"Gerenciado por {ESC_BOLD_ON}Kôma{ESC_BOLD_OFF}" in ticket


def test_online_dine_in_without_table_prints_customer_pix_and_never_fakes_delivery():
    ticket = _render(
        [
            PrintItem(
                codigo="dine-01",
                nome="EXECUTIVO DA CASA COM NOME MUITO COMPRIDO",
                quantidade=2,
                preco_unit=32.90,
                observacao=(
                    "SEM CEBOLA, MOLHO SEPARADO, UM PRATO SEM SALADA E O OUTRO "
                    "COM ARROZ BEM PASSADO"
                ),
                destino_impressao="COZINHA",
            ),
            PrintItem(
                codigo="dine-02",
                nome="COCA-COLA LATA",
                preco_unit=6.0,
                destino_impressao="NENHUM",
            ),
        ],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="CLIENTE ONLINE COM NOME EXTREMAMENTE COMPRIDO PARA TESTE",
            customer_phone="88999991234",
            event_at=datetime.datetime(2026, 9, 20, 15, 1, tzinfo=LOCAL_TIMEZONE),
            payment_method="pix",
            coupon_discount=5.0,
            cashback_discount=3.0,
            online_payment_status="approved",
            amount_paid=63.80,
            show_financial_breakdown=True,
        ),
        order_type="Consumo no Local",
    )

    assert "CONSUMO NO LOCAL" in ticket
    assert "ORIGEM: CARDÁPIO ONLINE" in ticket
    assert "MESA:" not in ticket
    assert "SEM MESA" not in ticket
    assert "ENTREGA" not in ticket
    assert "TAXA DE ENTREGA:" not in ticket
    assert "CLIENTE" in ticket
    assert "CLIENTE ONLINE COM NOME" in ticket
    assert "TEL: (88) 99999-1234" in ticket
    assert "2x EXECUTIVO DA CASA" in ticket
    assert "1x COCA-COLA LATA" in ticket
    assert "FORMA: PIX ONLINE" in ticket
    assert "PAGO ONLINE" in ticket
    assert "NÃO COBRAR" in ticket
    assert "DESCONTO CUPOM:" in ticket
    assert "DESCONTO CASHBACK:" in ticket
    assert "TOTAL DO PEDIDO:" in ticket


def test_online_dine_in_reprint_after_table_association_keeps_online_customer_and_adds_table():
    ticket = _render(
        [PrintItem(codigo="dine-03", nome="BROWNIE COM SORVETE", preco_unit=14.90)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="GABRIELE",
            customer_phone="88996601927",
            payment_method="dinheiro",
            table_id=4,
            is_reprint=True,
            show_financial_breakdown=True,
        ),
        order_type="Consumo no Local",
    )

    assert "CONSUMO NO LOCAL" in ticket
    assert "ORIGEM: CARDÁPIO ONLINE" in ticket
    assert "MESA: 4" in ticket
    assert "GABRIELE" in ticket
    assert "TEL: (88) 99660-1927" in ticket
    assert "FORMA: DINHEIRO" in ticket
    assert ticket.count("REIMPRESSÃO") == 1

def test_remote_production_separates_and_bolds_marmitaria_groups_with_item_price():
    ticket = _render(
        [
            PrintItem(
                codigo="quentinha-g",
                nome="QUENTINHA G",
                preco_unit=10.0,
                composicao=(
                    "GUARNIÇÕES: Arroz refogado, cuscuz temperado, feijão de corda",
                    "PROTEÍNAS: Filé de frango acebolado",
                    "SALADAS: Salada tropical",
                ),
            )
        ],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="SAMIRA ELEN",
            payment_method="dinheiro",
            change_for=100.0,
            payment_required=True,
            amount_due=70.0,
            show_financial_breakdown=True,
        ),
        order_type="Retirada",
    )

    item_line = next(line for line in ticket.splitlines() if "1x QUENTINHA G" in line)
    assert "R$ 10,00" in item_line
    for label in ("GUARNIÇÕES:", "PROTEÍNAS:", "SALADAS:"):
        group_line = next(line for line in ticket.splitlines() if label in line)
        assert group_line.startswith(ESC_DOUBLE_HEIGHT_ON + "   " + ESC_BOLD_ON + label + ESC_BOLD_OFF)
        assert group_line.endswith(ESC_NORMAL_SIZE)
    assert ticket.index("GUARNIÇÕES:") < ticket.index("PROTEÍNAS:") < ticket.index("SALADAS:")
    assert "\n\n" + ESC_DOUBLE_HEIGHT_ON + "   " + ESC_BOLD_ON + "GUARNIÇÕES:" in ticket
    assert "\n\n" + ESC_DOUBLE_HEIGHT_ON + "   " + ESC_BOLD_ON + "PROTEÍNAS:" in ticket
    assert ESC_BOLD_OFF + " ARROZ REFOGADO" in ticket
    assert ESC_BOLD_ON + "TROCO PARA: R$ 100,00" + ESC_BOLD_OFF in ticket
    assert ESC_BOLD_ON + "LEVAR TROCO: R$ 30,00" + ESC_BOLD_OFF in ticket
    charge_line = next(line for line in ticket.splitlines() if "A COBRAR: R$ 70,00" in line)
    assert charge_line.startswith(ESC_DOUBLE_HEIGHT_ON + ESC_BOLD_ON)


def test_remote_paid_online_makes_do_not_charge_a_large_operational_warning():
    ticket = _render(
        [PrintItem(codigo="quentinha-g", nome="QUENTINHA G", preco_unit=22.0)],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="DAIANE",
            payment_method="pix",
            online_payment_status="approved",
            amount_paid=22.0,
            payment_required=True,
            amount_due=0.0,
            show_financial_breakdown=True,
        ),
        order_type="Delivery",
    )

    assert "PAGO ONLINE" in ticket
    assert "NÃO COBRAR" in ticket
    assert "NÃO COBRAR DO CLIENTE" not in ticket
    warning_line = next(line for line in ticket.splitlines() if "NÃO COBRAR" in line)
    assert warning_line.startswith(ESC_DOUBLE_HEIGHT_ON + ESC_BOLD_ON)


def test_beverage_only_pickup_and_delivery_print_each_item_amount():
    """Drink prices belong to order tickets, regardless of destination routing."""
    items = [
        PrintItem(
            codigo="beb-coca", nome="REFRIGERANTE LATA",
            quantidade=2, preco_unit=7.50, destino_impressao="BAR",
        ),
        PrintItem(
            codigo="beb-suco", nome="SUCO NATURAL",
            quantidade=1, preco_unit=9.00, destino_impressao="NENHUM",
        ),
    ]
    for order_type in ("Retirada", "Delivery"):
        ticket = _render(
            items,
            ComandaVariant(origin_label="CARDÁPIO ONLINE", via_label="BAR"),
            order_type=order_type,
        )
        cola_line = next(line for line in ticket.splitlines() if "2x REFRIGERANTE LATA" in line)
        juice_line = next(line for line in ticket.splitlines() if "1x SUCO NATURAL" in line)
        assert "R$ 15,00" in cola_line
        assert "R$ 9,00" in juice_line
        assert "ITENS" in ticket and "VALOR" in ticket
        assert "VIA: BAR" in ticket
        assert "TOTAL DO PEDIDO:" in ticket
        assert "R$ 24,00" in ticket


def test_mixed_delivery_prints_beverage_and_meal_amounts_separately():
    ticket = _render(
        [
            PrintItem(codigo="food", nome="QUENTINHA G", preco_unit=25.0, destino_impressao="COZINHA"),
            PrintItem(codigo="drink", nome="REFRIGERANTE", preco_unit=6.0, destino_impressao="BAR"),
        ],
        ComandaVariant(origin_label="CARDÁPIO ONLINE"),
        order_type="Delivery",
    )
    assert "R$ 25,00" in next(line for line in ticket.splitlines() if "1x QUENTINHA G" in line)
    assert "R$ 6,00" in next(line for line in ticket.splitlines() if "1x REFRIGERANTE" in line)
    assert "R$ 31,00" in ticket
@pytest.mark.parametrize("columns", (40, 48))
@pytest.mark.parametrize("order_type", ("Retirada", "Delivery"))
def test_mixed_marmitaria_and_beverage_prices_are_right_aligned_at_real_paper_width(
    columns, order_type,
):
    """Regressão do cupom ID 6: cada item tem o preço na coluna direita.

    A composição pode quebrar em várias linhas, mas não deve esconder o preço
    da quentinha nem o da bebida. Exercita 40 e 48 colunas (G250/80 mm).
    """
    items = [
        PrintItem(
            codigo="quentinha-g",
            nome="QUENTINHA G",
            preco_unit=10.0,
            destino_impressao="COZINHA",
            composicao=(
                "GUARNIÇÕES: Arroz branco refogado, farofa, macarrão, feijão de corda",
                "PROTEÍNAS: Filé de frango acebolado",
            ),
        ),
        PrintItem(
            codigo="refrigerante-lata",
            nome="REFRIGERANTE LATA",
            preco_unit=6.0,
            destino_impressao="BAR",
        ),
    ]
    delivery_fee = 2.0 if order_type == "Delivery" else 0.0
    previous_width = printer_service.width
    printer_service.width = columns
    try:
        ticket = render_canonical_comanda(
            restaurant_name="Quentinha Caseira",
            restaurant_name_position="cabecalho",
            print_footer=None,
            order_number=105,
            order_type=order_type,
            operator_name="Admin",
            items=items,
            variant=ComandaVariant(
                origin_label="CARDÁPIO ONLINE",
                location_label=None,
                operator_label=None,
                customer_name="CLIENTE TESTE",
                payment_method="dinheiro",
                payment_required=True,
                amount_due=16.0 + delivery_fee,
                delivery_fee=delivery_fee,
                show_financial_breakdown=True,
            ),
        )
    finally:
        printer_service.width = previous_width

    assert "ITENS" in ticket and "VALOR" in ticket
    for item_name, amount in (
        ("QUENTINHA G", "R$ 10,00"),
        ("REFRIGERANTE LATA", "R$ 6,00"),
    ):
        matching_lines = [
            line for line in ticket.splitlines() if f"1x {item_name}" in line
        ]
        assert len(matching_lines) == 1
        item_line = (
            matching_lines[0]
            .replace(ESC_BOLD_ON, "")
            .replace(ESC_BOLD_OFF, "")
        )
        assert item_line.endswith(amount)
        assert len(item_line) == columns

    assert ticket.index("GUARNIÇÕES:") < ticket.index("PROTEÍNAS:")
    if delivery_fee > 0:
        assert "SUBTOTAL ITENS:" in ticket
    else:
        assert "SUBTOTAL ITENS:" not in ticket
    assert "R$ 16,00" in ticket
    assert "TOTAL DO PEDIDO:" in ticket
    assert f"R$ {16 + delivery_fee:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".") in ticket



def test_canonical_je_ticket_is_compact_without_device_specific_label_logic():
    """Mudanças de texto são publicadas no backend, sem exigir novo APK."""
    ticket = _render(
        [
            PrintItem(
                codigo="x-burguer",
                nome="X-HAMBÚRGUER ARTESANAL COM CHEDDAR E BACON",
                quantidade=2,
                preco_unit=14.0,
                observacao="Opções: Bacon, Carne de Hambúrguer",
            ),
            PrintItem(
                codigo="acerola",
                nome="SUCO DE ACEROLA",
                preco_unit=5.0,
                observacao="Sem açúcar",
            ),
        ],
        ComandaVariant(
            origin_label="CARDÁPIO ONLINE",
            location_label=None,
            operator_label=None,
            customer_name="PAULO JOSÉ",
            customer_phone="88996639284",
            payment_method="dinheiro",
            amount_due=33.0,
            payment_required=True,
            show_financial_breakdown=True,
        ),
    )
    assert "CLIENTE" in ticket
    assert "PAULO JOSÉ" in ticket
    assert "NOME:" not in ticket
    assert "TEL: (88) 99663-9284" in ticket
    assert "OBS: OPÇÕES:" not in ticket
    assert "OPÇÕES: BACON" in ticket
    assert "OBS: SEM AÇÚCAR" in ticket
    assert "SUBTOTAL ITENS:" not in ticket
    assert "TOTAL DO PEDIDO:" in ticket
    assert "R$ 33,00" in ticket
