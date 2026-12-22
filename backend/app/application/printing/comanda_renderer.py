from __future__ import annotations

import datetime
import textwrap
from dataclasses import dataclass
from typing import Optional

from ...domain.printing import PrintItem
from ...printer_service import (
    ESC_BOLD_OFF,
    ESC_BOLD_ON,
    ESC_DOUBLE_HEIGHT_ON,
    ESC_NORMAL_SIZE,
    align_center,
    format_phone_for_print,
    printer_service,
    split_justified,
)
from ...timezone_utils import to_operational_local_time


@dataclass(frozen=True)
class ComandaVariant:
    """Contexto que varia sem criar outro layout de comanda operacional."""

    scheduled_for: Optional[datetime.datetime] = None
    origin_label: Optional[str] = None
    location_label: Optional[str] = "BALCÃO"
    operator_label: Optional[str] = "OPERADOR"
    customer_name: Optional[str] = None
    customer_phone: Optional[str] = None
    loyalty_previous_orders: Optional[int] = None
    is_reprint: bool = False
    event_at: Optional[datetime.datetime] = None
    via_label: Optional[str] = None
    table_id: Optional[int] = None
    preserve_item_customers: bool = False
    delivery_phone: Optional[str] = None
    delivery_address: Optional[str] = None
    delivery_neighborhood: Optional[str] = None
    payment_method: Optional[str] = None
    change_for: Optional[float] = None
    delivery_fee: float = 0.0
    prepaid_platform_fee: float = 0.0
    coupon_discount: float = 0.0
    cashback_discount: float = 0.0
    online_payment_status: Optional[str] = None
    amount_paid: float = 0.0
    amount_due: float = 0.0
    payment_required: bool = False
    show_financial_breakdown: bool = False
    is_test_order: bool = False


def _format_brl(value: float) -> str:
    return f"R$ {float(value or 0.0):,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _format_discount_brl(value: float) -> str:
    return f"-{_format_brl(abs(float(value or 0.0)))}"


def _payment_method_label(method: Optional[str], *, online_status: Optional[str]) -> Optional[str]:
    raw = str(method or "").strip()
    if not raw:
        return None
    normalized = " ".join(raw.lower().replace("_", " ").replace("-", " ").split())
    labels = {
        "pix": "PIX",
        "dinheiro": "DINHEIRO",
        "cartao credito": "CARTÃO DE CRÉDITO",
        "credito": "CARTÃO DE CRÉDITO",
        "credit": "CARTÃO DE CRÉDITO",
        "cartao de credito": "CARTÃO DE CRÉDITO",
        "cartao debito": "CARTÃO DE DÉBITO",
        "debito": "CARTÃO DE DÉBITO",
        "cartao de debito": "CARTÃO DE DÉBITO",
    }
    label = labels.get(normalized, raw.upper())
    if str(online_status or "").strip().casefold() == "approved":
        return f"{label} ONLINE"
    return label


def _order_type_label(tipo: object) -> str:
    normalized = str(tipo or "").strip().casefold()
    if any(term in normalized for term in ("delivery", "entrega")):
        return "DELIVERY"
    if any(term in normalized for term in ("retir", "viagem", "balc")):
        return "RETIRADA"
    return "CONSUMO NO LOCAL"


def _to_receipt_item(item: PrintItem, *, preserve_customer: bool = False) -> dict:
    return {
        "codigo": item.codigo,
        "produto": {"id": item.codigo, "nome": item.nome},
        "preco_unit": float(item.preco_unit or 0.0),
        "status": "preparando",
        # Remotos exibem cliente no bloco contextual. No salão, a identidade por
        # item precisa ser preservada para mesas divididas por cliente.
        "cliente_nome": (
            item.cliente_nome or "Consumo Geral"
            if preserve_customer
            else "Consumo Geral"
        ),
        "observacao": item.observacao or "",
        "composicao": item.composicao,
        "modifier_signature": item.modifier_signature,
        "quantidade": max(int(item.quantidade or 1), 1),
    }


def _clean_esc_text(value: str) -> str:
    return (
        str(value or "")
        .replace(ESC_BOLD_ON, "")
        .replace(ESC_BOLD_OFF, "")
        .replace(ESC_DOUBLE_HEIGHT_ON, "")
        .replace(ESC_NORMAL_SIZE, "")
        .strip()
    )


def _style_document_title(
    lines: list[str],
    *,
    document_title: Optional[str],
    width: int,
) -> None:
    """Destaca títulos de documentos sem criar um segundo sistema visual."""
    target = str(document_title or "").strip()
    if not target:
        return
    normalized = target.casefold()
    for index, line in enumerate(lines):
        if _clean_esc_text(line).casefold() != normalized:
            continue
        lines[index] = (
            ESC_DOUBLE_HEIGHT_ON
            + ESC_BOLD_ON
            + align_center(target.upper(), width)
            + ESC_BOLD_OFF
            + ESC_NORMAL_SIZE
        )
        break


def _style_operational_type(lines: list[str], *, width: int) -> None:
    """Faz o tipo do atendimento participar do cabeçalho operacional principal."""
    operational_types = {"consumo no local", "retirada", "delivery"}
    for index, line in enumerate(lines):
        clean = _clean_esc_text(line)
        if clean.casefold() not in operational_types:
            continue
        lines[index] = (
            ESC_DOUBLE_HEIGHT_ON
            + ESC_BOLD_ON
            + align_center(clean.upper(), width)
            + ESC_BOLD_OFF
            + ESC_NORMAL_SIZE
        )
        break


def _style_koma_footer(lines: list[str]) -> None:
    """Destaca somente a marca Kôma no rodapé, sem alterar o alinhamento."""
    target = "Gerenciado por Kôma"
    for index, line in enumerate(lines):
        if _clean_esc_text(line) != target:
            continue
        lines[index] = line.replace(
            "Kôma",
            ESC_BOLD_ON + "Kôma" + ESC_BOLD_OFF,
            1,
        )
        break


def _insert_reprint_marker(lines: list[str], *, width: int) -> None:
    """Marca uma segunda via sem transformar pedido em conta/fechamento."""
    marker = "REIMPRESSÃO"
    if any(_clean_esc_text(line).casefold() == marker.casefold() for line in lines):
        return

    operational_types = {"consumo no local", "retirada", "delivery"}
    type_index = next(
        (
            index
            for index, line in enumerate(lines)
            if _clean_esc_text(line).casefold() in operational_types
        ),
        None,
    )
    if type_index is not None:
        insert_at = type_index + 1
    else:
        insert_at = next(
            (index for index, line in enumerate(lines) if "PEDIDO: #" in line),
            None,
        )
    if insert_at is None:
        return

    lines.insert(
        insert_at,
        ESC_BOLD_ON + align_center(marker, width) + ESC_BOLD_OFF,
    )


def _resolve_operational_identity(
    *,
    identity_label: str,
    document_title: Optional[str],
) -> tuple[str, bool]:
    """Normaliza o alias legado da antiga impressão total de mesa.

    Antes da consolidação conceitual, a via completa de mesa chegava ao renderer
    como ``CONTA/CONTAS`` mesmo sem ser fechamento. Como esse é o único caller
    operacional desse alias fora de FECHAMENTO, o Core o traduz para segunda via
    de PEDIDO e mantém CONTA exclusivamente no documento de fechamento.
    """
    resolved = str(identity_label or "PEDIDO").strip().upper() or "PEDIDO"
    is_closing = str(document_title or "").strip().casefold() == "fechamento"
    if not is_closing and resolved in {"CONTA", "CONTAS"}:
        return ("PEDIDOS" if resolved == "CONTAS" else "PEDIDO", True)
    return resolved, False


def _replace_metadata_line(
    lines: list[str],
    *,
    order_number: Optional[object],
    event_at: Optional[datetime.datetime],
    operator_label: Optional[str],
    operator_name: Optional[str],
    location_label: Optional[str],
    identity_label: str,
    width: int,
) -> None:
    """Aplica a hierarquia operacional sobre a base compartilhada da comanda.

    Pedido e mesa são identidades operacionais primárias. Em consumo local, a
    mesa deixa o bloco pequeno de metadados e sobe para o cabeçalho, imediatamente
    antes do número do pedido. Fechamento continua sendo documento de CONTA.
    """
    # As colunas DateTime legadas do banco armazenam UTC e podem voltar naive.
    # A política temporal da impressão precisa, portanto, normalizar tanto
    # datetimes aware quanto naive pelo helper operacional canônico.
    local_event = event_at
    if isinstance(local_event, datetime.datetime):
        local_event = to_operational_local_time(local_event) or local_event

    for index, line in enumerate(lines):
        if "PEDIDO: #" not in line:
            continue
        resolved_order = str(order_number).strip() if order_number is not None else ""
        if not resolved_order:
            tail = line.split("PEDIDO: #", 1)[1]
            for marker in ("MESA:", "SEM MESA"):
                if marker in tail:
                    tail = tail.split(marker, 1)[0]
                    break
            resolved_order = _clean_esc_text(tail)

        table_label: Optional[str] = None
        if "MESA:" in line:
            table_label = "MESA: " + _clean_esc_text(line.split("MESA:", 1)[1])

        resolved_label = str(identity_label or "PEDIDO").strip().upper() or "PEDIDO"
        separator = ":" if resolved_label in {"CONTA", "CONTAS"} else ""
        identity_line = (
            ESC_DOUBLE_HEIGHT_ON
            + ESC_BOLD_ON
            + align_center(f"{resolved_label}{separator} #{resolved_order}", width)
            + ESC_BOLD_OFF
            + ESC_NORMAL_SIZE
        )

        if table_label and resolved_label not in {"CONTA", "CONTAS"}:
            table_line = (
                ESC_DOUBLE_HEIGHT_ON
                + ESC_BOLD_ON
                + align_center(table_label, width)
                + ESC_BOLD_OFF
                + ESC_NORMAL_SIZE
            )
            lines[index:index + 1] = [table_line, identity_line]
        else:
            lines[index] = identity_line
            if table_label:
                lines.insert(index + 1, ESC_BOLD_ON + table_label + ESC_BOLD_OFF)
        break

    if isinstance(local_event, datetime.datetime):
        for index, line in enumerate(lines):
            if "DATA:" in line and "HORA:" in line:
                lines[index] = split_justified(
                    f"DATA: {local_event.strftime('%d/%m/%Y')}",
                    f"HORA: {local_event.strftime('%H:%M')}",
                    width,
                )
                break

    for index, line in enumerate(lines):
        if "GARÇOM:" not in line:
            continue
        if operator_label is None:
            if location_label:
                lines[index] = f"CANAL: {str(location_label).strip().upper()}"
            else:
                lines.pop(index)
            break

        operator_text = (
            f"{str(operator_label or 'OPERADOR').strip().upper()}: "
            f"{str(operator_name or 'OPERADOR').strip()}"
        )
        if location_label:
            channel_text = f"CANAL: {str(location_label).strip().upper()}"
            lines[index] = split_justified(operator_text, channel_text, width)
        else:
            lines[index] = operator_text
        break


def _insert_variant_header(
    lines: list[str],
    *,
    tipo: str,
    variant: ComandaVariant,
    width: int,
) -> None:
    order_type = _order_type_label(tipo)
    type_index = next(
        (index for index, line in enumerate(lines) if order_type in line),
        None,
    )
    if type_index is None:
        return

    extras: list[str] = []
    if variant.scheduled_for:
        scheduled_local = to_operational_local_time(variant.scheduled_for)
        extras.extend([
            ESC_BOLD_ON + align_center("PEDIDO AGENDADO", width) + ESC_BOLD_OFF,
            ESC_DOUBLE_HEIGHT_ON + ESC_BOLD_ON
            + align_center(scheduled_local.strftime("PARA %d/%m/%Y AS %H:%M"), width)
            + ESC_BOLD_OFF + ESC_NORMAL_SIZE,
        ])
    if variant.origin_label:
        extras.append(align_center(f"ORIGEM: {variant.origin_label.upper()}", width))
    if variant.via_label:
        extras.append(align_center(f"VIA: {variant.via_label.upper()}", width))
    if variant.is_reprint:
        extras.append(
            ESC_BOLD_ON + align_center("REIMPRESSÃO", width) + ESC_BOLD_OFF
        )
    if extras:
        lines[type_index + 1:type_index + 1] = extras


def _insert_context_block(
    lines: list[str],
    *,
    variant: ComandaVariant,
    width: int,
) -> None:
    items_index = next(
        (index for index, line in enumerate(lines) if "ITENS" in line),
        None,
    )
    if items_index is None:
        return

    block: list[str] = []
    customer_phone = variant.customer_phone or variant.delivery_phone
    if variant.customer_name or customer_phone:
        block.append(ESC_BOLD_ON + "CLIENTE" + ESC_BOLD_OFF)
        if variant.customer_name:
            customer_lines = textwrap.wrap(
                str(variant.customer_name).strip(),
                width=width,
                break_long_words=True,
                break_on_hyphens=False,
            ) or ["NÃO INFORMADO"]
            block.extend(customer_lines)
        if customer_phone:
            block.append(f"TEL: {format_phone_for_print(customer_phone)}")
        if (
            float(variant.cashback_discount or 0.0) > 0
            and variant.loyalty_previous_orders is not None
        ):
            previous_orders = max(int(variant.loyalty_previous_orders), 0)
            order_label = (
                "PEDIDO ANTERIOR"
                if previous_orders == 1
                else "PEDIDOS ANTERIORES"
            )
            block.append(
                ESC_BOLD_ON
                + f"FIDELIDADE: {previous_orders} {order_label}"
                + ESC_BOLD_OFF
            )

    has_delivery_data = any(
        (
            variant.delivery_address,
            variant.delivery_neighborhood,
        )
    )
    if has_delivery_data:
        if block:
            block.append("-" * width)
        block.append(ESC_BOLD_ON + "ENTREGA" + ESC_BOLD_OFF)
        if variant.delivery_address:
            wrapped = textwrap.wrap(
                f"ENDEREÇO: {variant.delivery_address}",
                width=width,
                break_long_words=True,
                break_on_hyphens=False,
            ) or ["ENDEREÇO: NÃO INFORMADO"]
            block.extend(wrapped)
        if variant.delivery_neighborhood:
            block.append(f"BAIRRO: {variant.delivery_neighborhood}")

    if block:
        block.extend(["-" * width, ""])
        lines[items_index:items_index] = block


def _insert_payment_block(
    lines: list[str],
    *,
    variant: ComandaVariant,
    width: int,
) -> None:
    total_index = next(
        (index for index, line in enumerate(lines) if "TOTAL GERAL DA MESA:" in line),
        None,
    )
    if total_index is None:
        return

    payment_label = _payment_method_label(
        variant.payment_method,
        online_status=variant.online_payment_status,
    )
    paid_online = str(variant.online_payment_status or "").strip().casefold() == "approved"
    amount_paid = max(float(variant.amount_paid or 0.0), 0.0)
    amount_due = max(float(variant.amount_due or 0.0), 0.0)
    fully_paid = bool(variant.payment_required and amount_paid > 0 and amount_due < 0.01)
    has_change = variant.change_for is not None and float(variant.change_for or 0.0) > 0
    if not variant.payment_required and not payment_label and not paid_online and not has_change:
        return

    def critical(text: str) -> str:
        return (
            ESC_DOUBLE_HEIGHT_ON
            + ESC_BOLD_ON
            + align_center(text, width)
            + ESC_BOLD_OFF
            + ESC_NORMAL_SIZE
        )

    block: list[str] = [
        "-" * width,
        ESC_BOLD_ON + align_center("PAGAMENTO", width) + ESC_BOLD_OFF,
    ]
    if payment_label:
        block.append(ESC_BOLD_ON + f"FORMA: {payment_label}" + ESC_BOLD_OFF)
    elif variant.payment_required:
        block.append(ESC_BOLD_ON + "FORMA: NÃO INFORMADA" + ESC_BOLD_OFF)

    if has_change:
        change_for = float(variant.change_for or 0.0)
        block.append(
            ESC_BOLD_ON
            + f"TROCO PARA: {_format_brl(change_for)}"
            + ESC_BOLD_OFF
        )
        change_to_take = max(change_for - amount_due, 0.0)
        if variant.payment_required and amount_due >= 0.01 and change_to_take >= 0.01:
            block.append(
                ESC_BOLD_ON
                + f"LEVAR TROCO: {_format_brl(change_to_take)}"
                + ESC_BOLD_OFF
            )

    if paid_online and variant.payment_required and amount_due >= 0.01:
        # The provider confirmed an earlier payment, not necessarily the current total.
        # Flag the discrepancy for the cashier without instructing a second charge.
        if amount_paid > 0:
            block.append(f"VALOR PAGO: {_format_brl(amount_paid)}")
        block.extend(
            [
                "=" * width,
                critical(f"SALDO A CONFERIR: {_format_brl(amount_due)}"),
                "=" * width,
            ]
        )
    elif paid_online or fully_paid:
        if amount_paid > 0:
            block.append(f"VALOR PAGO: {_format_brl(amount_paid)}")
        block.extend(
            [
                "=" * width,
                critical("PAGO ONLINE" if paid_online else "PAGO"),
                critical("NÃO COBRAR"),
                "=" * width,
            ]
        )
    elif variant.payment_required:
        block.extend(
            [
                "=" * width,
                critical(f"A COBRAR: {_format_brl(amount_due)}"),
                "=" * width,
            ]
        )

    block.append("")
    lines[total_index:total_index] = block

def _style_items_header(
    lines: list[str],
    *,
    width: int,
    show_values: bool = True,
) -> None:
    for index, line in enumerate(lines):
        if line != ESC_BOLD_ON + "ITENS" + ESC_BOLD_OFF:
            continue
        if show_values:
            lines[index] = (
                ESC_BOLD_ON
                + split_justified("ITENS", "VALOR", width)
                + ESC_BOLD_OFF
            )
        else:
            lines[index] = ESC_BOLD_ON + "ITENS" + ESC_BOLD_OFF
        break


def apply_operational_visual_hierarchy(
    receipt: str,
    *,
    order_number: Optional[object] = None,
    event_at: Optional[datetime.datetime] = None,
    operator_label: Optional[str] = "GARÇOM",
    operator_name: Optional[str] = None,
    location_label: Optional[str] = None,
    identity_label: str = "PEDIDO",
    document_title: Optional[str] = None,
    show_item_values: bool = True,
    paper_width: Optional[int] = None,
) -> str:
    """Aplica o sistema visual compartilhado a qualquer documento operacional."""
    width = int(paper_width or getattr(printer_service, "width", 40) or 40)
    lines = receipt.split("\n")
    resolved_identity, is_full_reprint = _resolve_operational_identity(
        identity_label=identity_label,
        document_title=document_title,
    )
    _style_operational_type(lines, width=width)
    if is_full_reprint:
        _insert_reprint_marker(lines, width=width)
    _style_document_title(
        lines,
        document_title=document_title,
        width=width,
    )
    _replace_metadata_line(
        lines,
        order_number=order_number,
        event_at=event_at,
        operator_label=operator_label,
        operator_name=operator_name,
        location_label=location_label,
        identity_label=resolved_identity,
        width=width,
    )
    _style_items_header(lines, width=width, show_values=show_item_values)
    _style_koma_footer(lines)
    return "\n".join(lines)


def _replace_total(
    lines: list[str],
    *,
    items: list[PrintItem],
    variant: ComandaVariant,
    order_type: str,
    width: int,
) -> None:
    total_index = next(
        (index for index, line in enumerate(lines) if "TOTAL GERAL DA MESA:" in line),
        None,
    )
    if total_index is None:
        return

    items_total = sum(float(item.total) for item in items)
    delivery_fee = max(float(variant.delivery_fee or 0.0), 0.0)
    coupon_discount = max(float(variant.coupon_discount or 0.0), 0.0)
    cashback_discount = max(float(variant.cashback_discount or 0.0), 0.0)
    order_total = max(
        0.0,
        items_total + delivery_fee + variant.prepaid_platform_fee - coupon_discount - cashback_discount,
    )

    if variant.show_financial_breakdown:
        # Sem taxa/desconto, o subtotal repetiria o total e gastaria papel.
        # Delivery mantém subtotal e taxa explícitos para conferência.
        detailed_breakdown = bool(
            _order_type_label(order_type) == "DELIVERY"
            or delivery_fee > 0
            or variant.prepaid_platform_fee > 0
            or coupon_discount > 0
            or cashback_discount > 0
        )
        charge_lines = (
            [split_justified("SUBTOTAL ITENS:", _format_brl(items_total), width)]
            if detailed_breakdown else []
        )
        if _order_type_label(order_type) == "DELIVERY":
            charge_lines.append(
                split_justified("TAXA DE ENTREGA:", _format_brl(delivery_fee), width)
            )
        if variant.prepaid_platform_fee > 0:
            charge_lines.append(split_justified("TAXA DE SERVIÇO IFOOD:", _format_brl(variant.prepaid_platform_fee), width))
        if coupon_discount > 0:
            charge_lines.append(
                split_justified(
                    "DESCONTO CUPOM:",
                    _format_discount_brl(coupon_discount),
                    width,
                )
            )
        if cashback_discount > 0:
            charge_lines.append(
                split_justified(
                    "DESCONTO CASHBACK:",
                    _format_discount_brl(cashback_discount),
                    width,
                )
            )
        if charge_lines:
            charge_lines.append("-" * width)
            lines[total_index:total_index] = charge_lines
            total_index += len(charge_lines)
    elif delivery_fee > 0:
        charge_lines = [
            split_justified("SUBTOTAL ITENS:", _format_brl(items_total), width),
            split_justified("TAXA DE ENTREGA:", _format_brl(delivery_fee), width),
            "-" * width,
        ]
        lines[total_index:total_index] = charge_lines
        total_index += len(charge_lines)

    replacement = split_justified(
        "TOTAL DO PEDIDO:",
        _format_brl(order_total),
        width,
    )
    lines[total_index] = ESC_BOLD_ON + replacement + ESC_BOLD_OFF


def apply_compact_58_projection(payload_text: str, *, width: int = 32) -> str:
    """Aplica semântica compacta de 58 mm no backend (compatível com agentes legados)."""
    output: list[str] = []
    last_sep: Optional[str] = None
    for raw_line in payload_text.split("\n"):
        visible = _clean_esc_text(raw_line)
        lowered = visible.casefold()
        if lowered in {"gerenciado por kôma", "gerenciado por koma"}:
            continue
        if not visible:
            continue
        if lowered in {"documento não fiscal", "documento nao fiscal"}:
            output.append(align_center("DOCUMENTO NAO FISCAL", width))
            last_sep = None
            continue
        if len(visible) >= 8 and set(visible) in ({"-"}, {"="}):
            sep_char = visible[0]
            if last_sep is not None:
                continue
            output.append(sep_char * width)
            last_sep = sep_char
            continue
        last_sep = None
        output.append(raw_line)
    return "\n".join(output)


def render_canonical_comanda(
    *,
    restaurant_name: str,
    restaurant_name_position: str,
    print_footer: Optional[str],
    order_number: object,
    order_type: str,
    operator_name: str,
    items: list[PrintItem],
    variant: ComandaVariant,
    paper_width: Optional[int] = None,
    compact_58: bool = False,
) -> str:
    """Fonte única do layout de toda comanda operacional do Kôma.

    Consumo local, retirada e delivery passam por este renderer. Os motores só
    resolvem dados e contexto; cabeçalho, identidade, itens, valores, observações,
    total e rodapé pertencem a esta função. Documentos semanticamente diferentes
    (fechamento, caixa, despacho e delta de item) permanecem fora deste modelo.
    """
    width = int(paper_width or getattr(printer_service, "width", 40) or 40)
    production_hierarchy = _order_type_label(order_type) in {"RETIRADA", "DELIVERY"}
    receipt = printer_service.generate_receipt(
        num_pedido=order_number,
        tipo=order_type,
        mesa_id=variant.table_id,
        garcom_nome=operator_name,
        comandas_details=[
            {
                "identificador": "Consumo Geral",
                "itens": [
                    _to_receipt_item(
                        item,
                        preserve_customer=variant.preserve_item_customers,
                    )
                    for item in items
                ],
            }
        ],
        print_header=restaurant_name,
        print_footer=print_footer,
        taxa_servico_ativa=False,
        apenas_valores=False,
        restaurant_name_position=restaurant_name_position,
        production_hierarchy=production_hierarchy,
        paper_width=width,
    )
    receipt = apply_operational_visual_hierarchy(
        receipt,
        order_number=order_number,
        event_at=variant.event_at,
        operator_label=variant.operator_label,
        operator_name=operator_name,
        location_label=variant.location_label,
        show_item_values=True,
        paper_width=width,
    )
    lines = receipt.split("\n")
    _insert_variant_header(lines, tipo=order_type, variant=variant, width=width)
    _insert_context_block(lines, variant=variant, width=width)
    _insert_payment_block(lines, variant=variant, width=width)
    _replace_total(
        lines,
        items=items,
        variant=variant,
        order_type=order_type,
        width=width,
    )
    if variant.is_test_order:
        lines.insert(
            0,
            ESC_BOLD_ON + align_center("*** TESTE HOMOLOGACAO (SEM VALOR) ***", width) + ESC_BOLD_OFF,
        )
    rendered = "\n".join(lines)
    if compact_58:
        return apply_compact_58_projection(rendered, width=width)
    return rendered