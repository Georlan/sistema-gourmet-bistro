"""Read-only courier handoff. No partner payloads, payment writes or remote calls.

Provider adapters persist through OrderApplicationService + ExternalOrderReference.
Only the Caixa dispatch/assignment decides which deliveries reach this projection.
"""
import math
from collections import defaultdict
from decimal import Decimal
from sqlalchemy import and_, or_
from ..models import ExternalOrderReference, Lancamento
from .order_financials import money, payable_total, open_balance
from .order_item_composition import load_item_modifiers

_PROVIDER_LABELS = {'ifood': 'iFood', '99food': '99Food', 'keeta': 'Keeta',
                    'komi': 'Komi', 'quero-delivery': 'Quero Delivery', 'quero_delivery': 'Quero Delivery',
                    'whatsapp': 'WhatsApp', 'api': 'API'}
_LOCAL_PROVIDERS = {'whatsapp', 'api'}


def marketplace_label(channel: str | None) -> str | None:
    if not channel or channel in _LOCAL_PROVIDERS or channel == 'external':
        return None
    return _PROVIDER_LABELS.get(channel, 'Parceiro')


def _query_external_references(db, restaurant_id, check_ids, *, launch_ids=None, with_delivered_by=False):
    if not check_ids:
        return []
    resolved_launch_ids = (
        launch_ids
        if launch_ids is not None
        else db.query(Lancamento.id).filter(
            Lancamento.restaurante_id == restaurant_id,
            Lancamento.comanda_id.in_(check_ids),
        )
    )
    columns = [
        ExternalOrderReference.provider,
        ExternalOrderReference.external_order_id,
        ExternalOrderReference.internal_order_id,
        Lancamento.comanda_id,
    ]
    if with_delivered_by:
        columns.append(ExternalOrderReference.raw_payload['platform_fee']['value'].as_float().label('platform_fee'))
        columns.append(ExternalOrderReference.raw_payload['delivered_by'].as_string().label('delivered_by'))
        columns.append(ExternalOrderReference.raw_payload.label('raw_payload'))
        columns.append(ExternalOrderReference.raw_payload['schedule'].label('schedule'))
    return (
        db.query(*columns)
        .outerjoin(
            Lancamento,
            and_(
                Lancamento.id == ExternalOrderReference.internal_order_id,
                Lancamento.restaurante_id == restaurant_id,
            ),
        )
        .filter(
            ExternalOrderReference.restaurante_id == restaurant_id,
            or_(
                ExternalOrderReference.internal_order_id.in_(check_ids),
                ExternalOrderReference.internal_order_id.in_(resolved_launch_ids),
            ),
        )
        .all()
    )


def load_courier_references(db, restaurant_id, check_ids):
    rows = _query_external_references(db, restaurant_id, check_ids, with_delivered_by=False)
    result = defaultdict(list)
    for row in rows:
        result[row.comanda_id or row.internal_order_id].append({'provider': row.provider, 'reference': row.external_order_id})
    return dict(result)


_OUTBOUND_PRIORITY = ("needs_reconciliation", "failed", "sending", "pending_external_confirm")
_PENDING_OUTBOUND = {"sending", "pending_external_confirm", "needs_reconciliation"}


def _outbound_sync_statuses(sync):
    commands = sync.get("commands")
    commands = commands if isinstance(commands, dict) else {}
    statuses = {
        state["status"] for state in commands.values()
        if isinstance(state, dict) and isinstance(state.get("status"), str)
    }
    # Preserve legacy summaries, but do not let a stale summary override a
    # newer status for the same command.
    last_command = sync.get("outbound_command")
    tracked = commands.get(last_command) if isinstance(last_command, str) else None
    use_summary = not isinstance(tracked, dict) or not isinstance(tracked.get("status"), str)
    summary = sync.get("outbound_status")
    if use_summary and isinstance(summary, str):
        statuses.add(summary)
    latest = tracked["status"] if not use_summary else summary if isinstance(summary, str) else None
    return statuses, latest, use_summary and bool(sync.get("last_error"))


def load_external_order_sources(db, restaurant_id, check_ids, *, launch_ids=None):
    """Projeta canal e responsabilidade logística a partir de ExternalOrderReference."""
    rows = _query_external_references(db, restaurant_id, check_ids, launch_ids=launch_ids, with_delivered_by=True)
    grouped = defaultdict(list)
    for row in rows:
        target_id = row.comanda_id or row.internal_order_id
        raw = row.raw_payload if isinstance(getattr(row, 'raw_payload', None), dict) else {}
        sync = raw.get('external_sync') if isinstance(raw.get('external_sync'), dict) else {}
        pay_cls = raw.get('payment_classification') if isinstance(raw.get('payment_classification'), dict) else {}
        pay_parts = pay_cls.get('parts') if isinstance(pay_cls.get('parts'), list) else []
        review_reasons = [str(p.get('review_reason')) for p in pay_parts if isinstance(p, dict) and p.get('review_reason')]
        statuses, latest, legacy_error = _outbound_sync_statuses(sync)
        grouped[target_id].append({
            'provider': row.provider,
            'delivered_by': row.delivered_by,
            'outbound_status': latest,
            'sync_statuses': statuses,
            'legacy_sync_error': legacy_error,
            'platform_fee': getattr(row, 'platform_fee', None),
            'schedule': row.schedule if row.provider == 'ifood' else None,
            'payment_needs_review': bool(pay_cls.get('needs_review')),
            'payment_review_reason': review_reasons[0] if review_reasons else None,
        })
    result = {}
    for cid, entries in grouped.items():
        channels = {e['provider'] for e in entries if e.get('provider')}
        delivery_owners = {e['delivered_by'] for e in entries if e['delivered_by'] in ('merchant', 'marketplace', 'pickup')}
        sync_statuses = set().union(*(e['sync_statuses'] for e in entries))
        latest = next((e['outbound_status'] for e in reversed(entries) if e['outbound_status']), None)
        actionable = next((status for status in _OUTBOUND_PRIORITY if status in sync_statuses), latest)
        pay_reasons = [e['payment_review_reason'] for e in entries if e.get('payment_review_reason')]
        result[cid] = {
            **({'ifood_schedule': entries[0]['schedule']} if len(entries) == 1 and entries[0]['schedule'] else {}),
            **({'prepaid_platform_fee': entries[0]['platform_fee']} if len(entries) == 1 and entries[0]['platform_fee'] else {}),
            'channel': next(iter(channels)) if len(channels) == 1 else 'external',
            'delivered_by': next(iter(delivery_owners)) if len(delivery_owners) == 1 else None,
            'outbound_status': actionable,
            'pending_external_confirm': bool(sync_statuses & _PENDING_OUTBOUND),
            'has_sync_divergence': bool(sync_statuses & {'needs_reconciliation', 'failed'}) or any(e['legacy_sync_error'] for e in entries),
            'payment_needs_review': any(e.get('payment_needs_review') for e in entries),
            'payment_review_reason': pay_reasons[0] if pay_reasons else None,
        }
    return result


def courier_confirmation(order, references):
    # Local completion is independent from any acknowledgement by a marketplace.
    from .delivery_receipts import customer_delivery_receipt
    code = customer_delivery_receipt(order)
    external = any(ref['provider'].strip().lower() not in _LOCAL_PROVIDERS for ref in references)
    return {'mode': 'koma_code' if code else 'local_internal' if external else 'local',
            'enabled': True, 'code_length': len(code) if code else None,
            'reason': None}


def courier_payment(order):
    total = payable_total(order)
    paid = money(getattr(order, 'valor_pago', 0))
    balance = open_balance(order)
    online_status = str(getattr(order, 'online_payment_status', '') or '').strip().casefold()
    is_approved_online = online_status == 'approved'
    # Online approval without local valor_pago covers marketplace prepaid orders;
    # whenever a partial payment is recorded (0 < valor_pago < total - 0.01),
    # the remaining balance must be collected instead of marking the order paid.
    is_partial_online = is_approved_online and paid > Decimal('0.00') and balance > Decimal('0.01')
    if (is_approved_online and not is_partial_online) or balance <= Decimal('0.01'):
        due = Decimal('0.00')
    else:
        due = balance
    raw_method = str(order.delivery_forma_pagamento or '').strip().casefold()
    method = {'dinheiro': 'cash', 'cash': 'cash', 'credit': 'card', 'debit': 'card',
              'credito': 'card', 'crédito': 'card', 'debito': 'card', 'débito': 'card',
              'cartao': 'card', 'cartão': 'card', 'cartao_credito': 'card', 'cartao_debito': 'card',
              'pix': 'pix', 'online_pix': 'pix'}.get(raw_method, 'unknown')
    online_unconfirmed = online_status not in {'', 'approved'}
    status = 'check' if online_unconfirmed else 'paid' if due == 0 and total > 0 else 'not_due' if due == 0 else 'collect'
    change_for = money(order.delivery_troco_para) if method == 'cash' and due > 0 and order.delivery_troco_para is not None else None
    change = max(Decimal('0.00'), change_for - due) if change_for is not None and change_for >= due else None
    is_partial = paid > Decimal('0.00') and due > Decimal('0.00')
    return {'status': status, 'method': method, 'amount_due': float(due),
            'amount_paid': float(paid), 'is_partial': is_partial,
            'change_for': float(change_for) if change_for is not None else None,
            'change_amount': float(change) if change is not None else None,
            'change_needs_check': change_for is not None and change_for < due}


def courier_coordinates(address):
    """Return only a validated pair from the current authorized address snapshot."""
    latitude = address.get('latitude') if address else None
    longitude = address.get('longitude') if address else None
    if (type(latitude) not in (int, float) or type(longitude) not in (int, float)
            or abs(latitude) > 90 or abs(longitude) > 180
            or not math.isfinite(latitude) or not math.isfinite(longitude)
            or (latitude == 0 and longitude == 0)):
        return {'latitude': None, 'longitude': None}
    return {'latitude': latitude, 'longitude': longitude}


def project_courier_orders(db, restaurant_id, orders):
    if not orders:
        return []
    from ..delivery_address_snapshot import load_delivery_address_snapshots
    references = load_courier_references(db, restaurant_id, [order.id for order in orders])
    addresses = load_delivery_address_snapshots(db, restaurante_id=restaurant_id, comanda_ids=[order.id for order in orders])
    modifiers = load_item_modifiers(db, restaurant_id, [item.id for order in orders for item in order.itens if item.status != 'cancelado'])
    result = []
    for order in orders:
        refs = references.get(order.id, [])
        origins = {launch.origem for launch in order.lancamentos}
        provider = refs[0]['provider'] if len({ref['provider'] for ref in refs}) == 1 else 'external' if refs else 'cardapio' if 'cardapio' in origins else 'caixa' if 'caixa' in origins else 'koma'
        source = {'channel': provider, 'label': _PROVIDER_LABELS.get(provider, {'cardapio': 'Cardápio', 'caixa': 'Caixa', 'koma': 'KÔMA'}.get(provider, 'Parceiro')), 'references': refs}
        groups = {}
        for item in order.itens:
            if item.status == 'cancelado':
                continue
            selected = tuple(mod.nome for mod in modifiers.get(item.id, []))
            name = item.produto.nome if item.produto else 'Item'
            key = (name, item.observacao or '', selected, str(item.preco_unit))
            if key not in groups:
                groups[key] = {'name': name, 'quantity': 0, 'notes': item.observacao or None, 'modifiers': list(selected)}
            groups[key]['quantity'] += 1
        items = list(groups.values())
        address = addresses.get(order.id)
        route = ', '.join(str(address.get(key) or '').strip() for key in ('logradouro', 'numero', 'bairro', 'cidade', 'uf') if address.get(key)) if address else order.delivery_endereco
        destination = {'label': route, 'complement': address.get('complemento') if address else None,
                       'reference': address.get('referencia') if address else None, 'route_query': route,
                       **courier_coordinates(address)}
        payment = courier_payment(order)
        result.append({
            'id': order.id, 'numero_pedido': order.numero_pedido,
            'requires_delivery_code': bool(order.delivery_receipt_secret),
            'cliente_nome': order.identificador or 'Cliente', 'delivery_endereco': order.delivery_endereco,
            'delivery_taxa': float(money(order.delivery_taxa)), 'delivery_status': order.delivery_status,
            'total': float(payable_total(order)), 'valor_pago': float(money(order.valor_pago)),
            'valor_a_cobrar': payment['amount_due'],
            'itens_resumo': ', '.join(f"{item['quantity']}x {item['name']}" for item in items),
            'criado_em': order.criado_em.isoformat() if order.criado_em else None,
            'source': source, 'destination': destination, 'payment': payment, 'items': items,
            'confirmation': courier_confirmation(order, refs),
        })
    return result
