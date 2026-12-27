import type { Order } from '../../../types';
import { getCashierOrderSlaData } from '../../../domain/cashierOrderProjection';
import { formatBackendTime } from '../../../utils/dateTime';
import type { DeliveryOrderView } from './cashierWorkspaceTypes';

const ACTIVE_DIGITAL_STATUSES = new Set<DeliveryOrderView['status']>([
  'pendente', 'analise', 'aceito', 'producao', 'pronto', 'transito', 'finalizado',
]);

// Mirrors the backend pending_only filter in _listar_delivery_operacional.
// Keep this based on raw persisted status, before presentation normalization.
const PENDING_DELIVERY_STATUSES = new Set(['pendente', 'analise', 'recebido', 'pending']);

export function isPendingDeliveryComanda(order: { delivery_status?: unknown } | null | undefined): boolean {
  return PENDING_DELIVERY_STATUSES.has(String(order?.delivery_status ?? ''));
}

const DELIVERY_TYPES = new Set(['delivery', 'entrega']);
const PICKUP_TYPES = new Set(['retirada', 'pickup', 'viagem', 'balcao', 'balcão']);
const DINE_IN_TYPES = new Set(['consumo no local', 'consumo_local', 'dine_in', 'mesa', 'local', 'salao', 'salão']);

// Match the remaining active aliases in backend domain/orders/types.py.
// Unknown or terminal rejected/cancelled values never become pending.
const LEGACY_ACTIVE_ALIASES = {
  accepted: 'aceito', preparando: 'producao', em_preparo: 'producao', preparing: 'producao',
  ready: 'pronto', saiu_entrega: 'transito', dispatched: 'transito',
  concluido: 'finalizado', 'concluído': 'finalizado', entregue: 'finalizado', completed: 'finalizado',
} as const;

export function readActiveDigitalOrderStatus(raw: unknown): DeliveryOrderView['status'] | null {
  const status = String(raw || '').trim().toLowerCase() as DeliveryOrderView['status'];
  if (ACTIVE_DIGITAL_STATUSES.has(status)) return status;
  if (PENDING_DELIVERY_STATUSES.has(status)) return 'pendente';
  return Object.hasOwn(LEGACY_ACTIVE_ALIASES, status)
    ? LEGACY_ACTIVE_ALIASES[status as keyof typeof LEGACY_ACTIVE_ALIASES]
    : null;
}

/** Alias legado enquanto os consumidores migram do vocabulário "delivery". */
export function readActiveDeliveryStatus(raw: unknown): DeliveryOrderView['status'] | null {
  return readActiveDigitalOrderStatus(raw);
}

export function readDigitalOrderFulfillment(
  rawType: unknown,
  rawAddress: unknown = '',
): DeliveryOrderView['modalidade'] | null {
  const type = String(rawType || '').trim().toLowerCase();
  if (DELIVERY_TYPES.has(type)) return 'delivery';
  if (PICKUP_TYPES.has(type)) return 'retirada';
  if (DINE_IN_TYPES.has(type)) return 'dine_in';
  if (/retirada\s+no\s+balc[aã]o/i.test(String(rawAddress || ''))) return 'retirada';
  return null;
}


function digitalPaymentBalance(total: number, recorded: unknown, onlineStatus: unknown, finalized: boolean, itemsPaid: boolean) {
  const normalizedOnline = String(onlineStatus || '').trim().toLowerCase();
  const recordedAmount = Math.max(0, Number(recorded) || 0);
  const remainingFromRecorded = Math.max(0, Math.round((total - recordedAmount) * 100) / 100);
  // Online approval covers full total only when no partial recorded amount disagrees
  // (e.g. marketplace prepaid without local valor_pago, or valor_pago covering total within 1 cent).
  const isPartialOnline = normalizedOnline === 'approved' && recordedAmount > 0 && remainingFromRecorded > 0.01;
  const onlineFullyPaid = normalizedOnline === 'approved' && !isPartialOnline;
  // Legacy item-by-item settlements can leave valor_pago at zero.
  const settledByItems = !finalized && recordedAmount === 0 && itemsPaid;
  const amountPaid = onlineFullyPaid || settledByItems ? Math.max(total, recordedAmount) : recordedAmount;
  const rawDue = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
  const amountDue = rawDue <= 0.01 ? 0 : rawDue;
  const pago = onlineFullyPaid || settledByItems || (amountDue === 0 && (finalized || recordedAmount > 0));
  // Keep the operational no-recharge rule separate from proof of a local payment.
  const approvalWithoutPayment = onlineFullyPaid && recordedAmount === 0 && !itemsPaid;
  return { amountPaid, amountDue, pago, approvalWithoutPayment };
}

/**
 * Normaliza a comanda crua retornada pelas rotas operacionais no mesmo read model
 * usado por Pedidos, Retiradas e Entregas. Assim modalidade, saldo, origem,
 * entregador e apresentação não ganham interpretações diferentes por tela.
 */
export function projectApiComandaToDeliveryView(c: any): DeliveryOrderView | null {
  const status = readActiveDeliveryStatus(c?.delivery_status);
  if (!status) return null;

  const itensArr = Array.isArray(c?.itens) ? c.itens : Array.isArray(c?.items) ? c.items : [];
  const activeItems = itensArr.filter((item: any) => item?.status !== 'cancelado');
  const itemCounts: Record<string, number> = {};
  activeItems.forEach((item: any) => {
    const name = item?.produto?.nome || item?.nome || 'Item';
    itemCounts[name] = (itemCounts[name] || 0) + 1;
  });

  const itens = Object.entries(itemCounts)
    .map(([name, qty]) => `${qty}x ${name}`)
    .join(' + ') || 'Nenhum item';
  const subtotal = activeItems.reduce(
    (sum: number, item: any) => sum + (Number(item?.preco_unit ?? item?.preco) || 0),
    0,
  );
  const discounts =
    (Number(c?.valor_desconto_cupom) || 0) +
    (Number(c?.valor_desconto_cashback) || 0);
  const platformFee = Number(c?.prepaid_platform_fee) || 0;
  const total = Math.max(0, subtotal + (Number(c?.delivery_taxa) || 0) + platformFee - discounts);
  const { amountPaid, amountDue, pago, approvalWithoutPayment } = digitalPaymentBalance(total, c?.valor_pago, c?.online_payment_status,
    status === 'finalizado', activeItems.length > 0 && activeItems.every((item: any) => Boolean(item?.pago)));

  const origins = (Array.isArray(c?.lancamentos) ? c.lancamentos : []).map((launch: any) =>
    String(launch?.origem || '').toLowerCase()
  );
  const origemOperacional: DeliveryOrderView['origemOperacional'] = origins.includes('smartpos')
    ? 'smartpos'
    : origins.includes('cardapio')
      ? 'cardapio'
      : origins.includes('caixa')
        ? 'caixa'
        : origins.includes('garcom')
          ? 'garcom'
          : 'desconhecida';

  let canal: DeliveryOrderView['canal'] = origemOperacional === 'smartpos' ? 'smartpos' : 'site';
  const identifier = String(c?.identificador || '');
  const normalizedIdentifier = identifier.toLowerCase();
  if (normalizedIdentifier.includes('ifood')) canal = 'ifood';
  else if (normalizedIdentifier.includes('whats')) canal = 'whats';

  const rawAddress = String(c?.delivery_endereco || '').trim();
  const modalidade = readDigitalOrderFulfillment(c?.tipo, rawAddress);
  if (!modalidade) return null;
  if (status === 'finalizado' && (modalidade !== 'delivery' || c?.fechada || amountDue <= 0)) return null;

  const isQuickSale =
    modalidade === 'retirada' &&
    (
      origemOperacional === 'smartpos'
      || (identifier.trim().toLowerCase() === 'balcão' && !String(c?.delivery_telefone || '').trim())
    );

  const parsedTime = formatBackendTime(c?.criado_em);

  return {
    id: c.id,
    cliente: identifier || 'Cliente Sem Nome',
    telefone: c?.delivery_telefone || '',
    itens,
    detailItems: activeItems,
    total,
    subtotal,
    deliveryFee: Number(c?.delivery_taxa) || 0,
    prepaidPlatformFee: c?.prepaid_platform_fee ?? undefined,
    discountAmount: discounts,
    amountPaid,
    approvalWithoutPayment,
    amountDue,
    canal,
    ...(['ifood', '99food', 'keeta'].includes(c?.source?.channel) ? { partner: c.source.channel } : {}),
    ...(c?.source?.channel ? { sourceChannel: String(c.source.channel) } : {}),
    ...(typeof c?.pending_external_confirm === 'boolean' ? { pendingExternalConfirm: c.pending_external_confirm } : {}),
    ...(typeof c?.has_sync_divergence === 'boolean' ? { hasSyncDivergence: c.has_sync_divergence } : {}),
    ...(c?.outbound_status === null || typeof c?.outbound_status === 'string' ? { outboundStatus: c.outbound_status } : {}),
    ...(typeof c?.impressao_primeira_via_falhou === 'boolean' ? { firstPrintFailed: c.impressao_primeira_via_falhou } : {}),
    ...(typeof c?.payment_needs_review === 'boolean' ? { paymentNeedsReview: c.payment_needs_review } : {}),
    ...(c?.payment_review_reason === null || typeof c?.payment_review_reason === 'string'
      ? { paymentReviewReason: c.payment_review_reason } : {}),
    ...(['marketplace', 'merchant', 'pickup'].includes(c?.delivered_by) ? { deliveredBy: c.delivered_by } : {}),
    origemOperacional,
    isQuickSale,
    quantidadeItens: activeItems.length,
    modalidade,
    pago,
    status,
    endereco: modalidade === 'delivery' ? rawAddress : '',
    deliveryNeighborhood: c?.delivery_bairro,
    paymentMethod: c?.delivery_forma_pagamento || null,
    confirmedPaymentMethod: c?.confirmed_payment_method || null,
    onlinePaymentStatus: c?.online_payment_status || null,
    scheduledFor: c?.scheduled_for || null,
    ifoodPreparationStartsAt: c?.ifood_preparation_starts_at || null,
    changeFor: c?.delivery_troco_para == null ? null : Number(c.delivery_troco_para),
    motoboyId: c?.motoboy_id ?? null,
    criadoEm: parsedTime === '—' ? '12:00' : parsedTime,
    created_at: c?.criado_em,
    numeroPedido: c?.numero_pedido,
    mesaId: Number(c?.mesa_id || 0) || null,
    garcomNome: c?.criada_por?.nome || c?.garcom?.nome || '',
  };
}

function readActiveDigitalStatus(order: Order): DeliveryOrderView['status'] | null {
  const fulfillment = readDigitalOrderFulfillment(order.tipo, order.deliveryAddress);
  if (!fulfillment) return null;
  return readActiveDigitalOrderStatus(order.deliveryStatus);
}

export type CourierDeliveryBuckets = {
  preparing: DeliveryOrderView[];
  ready: DeliveryOrderView[];
  inTransit: DeliveryOrderView[];
  awaitingPayment: DeliveryOrderView[];
};

export type PickupOrderBuckets = {
  awaitingAcceptance: DeliveryOrderView[];
  preparing: DeliveryOrderView[];
  ready: DeliveryOrderView[];
  late: DeliveryOrderView[];
};

/**
 * A resposta de uma transição de status pode ser deliberadamente compacta e
 * omitir os itens. Durante essa janela, mantém o último snapshot operacional
 * completo em vez de exibir um pedido fictício de R$ 0,00. A leitura dedicada
 * seguinte continua sendo a autoridade e substitui o card normalmente.
 */
const isPlaceholderCustomerName = (value: unknown) => {
  const normalized = String(value || '').trim().toLocaleLowerCase('pt-BR');
  return !normalized || normalized === 'cliente sem nome';
};

export function reconcileDeliveryOrderAfterStatus(
  previous: DeliveryOrderView,
  incoming: DeliveryOrderView,
  paymentReported = true,
): DeliveryOrderView {
  const identityAwareIncoming = {
    ...incoming,
    scheduledFor: incoming.scheduledFor ?? previous.scheduledFor,
    ifoodPreparationStartsAt: incoming.ifoodPreparationStartsAt ?? previous.ifoodPreparationStartsAt,
    partner: incoming.partner ?? previous.partner,
    sourceChannel: incoming.sourceChannel ?? previous.sourceChannel,
    pendingExternalConfirm: incoming.pendingExternalConfirm ?? previous.pendingExternalConfirm,
    hasSyncDivergence: incoming.hasSyncDivergence ?? previous.hasSyncDivergence,
    outboundStatus: incoming.outboundStatus === undefined ? previous.outboundStatus : incoming.outboundStatus,
    paymentNeedsReview: incoming.paymentNeedsReview ?? previous.paymentNeedsReview,
    firstPrintFailed: incoming.firstPrintFailed ?? previous.firstPrintFailed,
    paymentReviewReason: incoming.paymentReviewReason === undefined ? previous.paymentReviewReason : incoming.paymentReviewReason,
    prepaidPlatformFee: incoming.prepaidPlatformFee ?? previous.prepaidPlatformFee,
    deliveredBy: incoming.deliveredBy ?? previous.deliveredBy,
    deliveryNeighborhood: incoming.deliveryNeighborhood === undefined && incoming.endereco === previous.endereco ? previous.deliveryNeighborhood : incoming.deliveryNeighborhood,
    cliente: isPlaceholderCustomerName(incoming.cliente) && !isPlaceholderCustomerName(previous.cliente)
      ? previous.cliente : incoming.cliente,
  };

  if (identityAwareIncoming.quantidadeItens > 0 || previous.quantidadeItens <= 0) {
    return identityAwareIncoming;
  }

  const amountPaid = paymentReported ? incoming.amountPaid : previous.amountPaid;
  return {
    ...identityAwareIncoming,
    cliente: previous.cliente,
    telefone: previous.telefone,
    itens: previous.itens,
    detailItems: previous.detailItems,
    total: previous.total,
    subtotal: previous.subtotal,
    deliveryFee: previous.deliveryFee,
    discountAmount: previous.discountAmount,
    amountPaid,
    approvalWithoutPayment: paymentReported ? incoming.approvalWithoutPayment : previous.approvalWithoutPayment,
    amountDue: Math.max(0, previous.total - (amountPaid ?? 0)),
    quantidadeItens: previous.quantidadeItens,
    pago: previous.pago,
    endereco: previous.endereco,
    deliveryNeighborhood: previous.deliveryNeighborhood,
    canal: previous.canal,
    origemOperacional: previous.origemOperacional,
    isQuickSale: previous.isQuickSale,
    modalidade: previous.modalidade,
    paymentMethod: incoming.paymentMethod ?? previous.paymentMethod,
    changeFor: incoming.changeFor ?? previous.changeFor,
    numeroPedido: incoming.numeroPedido ?? previous.numeroPedido,
    mesaId: incoming.mesaId ?? previous.mesaId,
    garcomNome: incoming.garcomNome ?? previous.garcomNome,
  };
}

export function bucketPickupOrders(
  orders: readonly DeliveryOrderView[],
  now: number,
): PickupOrderBuckets {
  const buckets: PickupOrderBuckets = {
    awaitingAcceptance: [],
    preparing: [],
    ready: [],
    late: [],
  };

  orders.forEach((order) => {
    if (order.modalidade !== 'retirada') return;

    if (getCashierOrderSlaData(order, now).minutes > 25) {
      buckets.late.push(order);
    }

    if (order.status === 'pendente' || order.status === 'analise') {
      buckets.awaitingAcceptance.push(order);
    } else if (order.status === 'aceito' || order.status === 'producao') {
      buckets.preparing.push(order);
    } else if (order.status === 'pronto' || order.status === 'transito') {
      buckets.ready.push(order);
    }
  });

  return buckets;
}


/**
 * A tela de Entregas é deliberadamente exclusiva de delivery. O Kanban geral
 * pode continuar projetando delivery + retirada, mas retirada nunca entra no
 * workspace de despacho de motoboys.
 *
 * A separação também respeita a state machine do backend: delivery só pode ser
 * despachado depois de `pronto`; `transito` significa que o pedido já saiu com
 * um entregador e pode então ser concluído.
 */
export function bucketCourierDeliveryOrders(
  orders: readonly DeliveryOrderView[],
): CourierDeliveryBuckets {
  const buckets: CourierDeliveryBuckets = {
    preparing: [],
    ready: [],
    inTransit: [],
    awaitingPayment: [],
  };

  orders.forEach((order) => {
    if (order.modalidade !== 'delivery') return;

    if (order.status === 'analise' || order.status === 'pendente' || order.status === 'aceito' || order.status === 'producao') {
      buckets.preparing.push(order);
    } else if (order.status === 'pronto') {
      buckets.ready.push(order);
    } else if (order.status === 'transito') {
      buckets.inTransit.push(order);
    } else if (order.status === 'finalizado' && !order.pago && Number(order.amountDue) > 0) {
      buckets.awaitingPayment.push(order);
    }
  });

  return buckets;
}

/**
 * Reaproveita o snapshot operacional já carregado pelo App para que o Caixa não
 * precise começar com a coluna online vazia enquanto uma segunda leitura chega.
 * O frontend nunca inventa uma etapa: somente estados ativos presentes no
 * snapshot autoritativo entram nessa projeção. A leitura dedicada de delivery
 * continua reconciliando o estado em background.
 */
export function projectDeliveryOrdersFromSharedSnapshot(
  orders: readonly Order[],
): DeliveryOrderView[] {
  return orders.flatMap((order) => {
    const status = readActiveDigitalStatus(order);
    if (!status) return [];

    const activeItems = (order.itens || []).filter((item) => item.status !== 'cancelado');
    const itemCounts: Record<string, number> = {};
    activeItems.forEach((item) => {
      const name = item.nome || 'Item';
      itemCounts[name] = (itemCounts[name] || 0) + 1;
    });

    const itens = Object.entries(itemCounts)
      .map(([name, qty]) => `${qty}x ${name}`)
      .join(' + ') || 'Nenhum item';
    const subtotal = activeItems.reduce((sum, item) => sum + (Number(item.preco) || 0), 0);
    const canonicalPayableTotal = Number(order.payableTotal);
    const total = Math.max(
      0,
      Number.isFinite(canonicalPayableTotal)
        ? canonicalPayableTotal
        : subtotal + (Number(order.deliveryTax) || 0) - (Number(order.discountTotal) || 0),
    );
    const { amountPaid, amountDue, pago, approvalWithoutPayment } = digitalPaymentBalance(total, order.valorPago, order.onlinePaymentStatus,
      status === 'finalizado', activeItems.length > 0 && activeItems.every(item => Boolean(item.pago)));
    const rawAddress = String(order.deliveryAddress || '').trim();
    const modalidade = readDigitalOrderFulfillment(order.tipo, rawAddress);
    if (!modalidade) return [];
    if (status === 'finalizado' && (modalidade !== 'delivery' || (order as any).fechada || amountDue <= 0)) return [];

    const origemOperacional = order.origemOperacional || 'desconhecida';
    let canal: DeliveryOrderView['canal'] = origemOperacional === 'smartpos' ? 'smartpos' : 'site';
    const identifier = String(order.identificador || '');
    const normalizedIdentifier = identifier.toLowerCase();
    if (normalizedIdentifier.includes('ifood')) canal = 'ifood';
    else if (normalizedIdentifier.includes('whats')) canal = 'whats';

    const isQuickSale =
      modalidade === 'retirada' &&
      (origemOperacional === 'smartpos' ||
        (identifier.trim().toLowerCase() === 'balcão' && !String(order.clientePhone || '').trim()));

    const parsedTime = formatBackendTime(order.created_at ?? order.timestamp);

    return [{
      id: order.id,
      cliente: order.identificador || 'Cliente Sem Nome',
      telefone: order.clientePhone || '',
      itens,
      detailItems: activeItems,
      total,
      subtotal,
      deliveryFee: Number(order.deliveryTax) || 0,
      discountAmount: Number(order.discountTotal) || 0,
      amountPaid,
      approvalWithoutPayment,
      amountDue,
      canal,
      origemOperacional,
      isQuickSale,
      quantidadeItens: activeItems.length,
      modalidade,
      pago,
      onlinePaymentStatus: order.onlinePaymentStatus,
      status,
      endereco: modalidade === 'delivery' ? rawAddress : '',
      deliveryNeighborhood: order.deliveryNeighborhood,
      paymentMethod: order.paymentMethod ?? null,
      confirmedPaymentMethod: order.confirmedPaymentMethod ?? null,
      changeFor: order.changeFor ?? null,
      motoboyId: order.motoboyId ?? null,
      criadoEm: parsedTime === '—' ? '12:00' : parsedTime,
      created_at: order.created_at,
      numeroPedido: order.numeroPedido,
      mesaId: Number(order.mesaId || 0) || null,
      garcomNome: order.garcomNome,
    }];
  });
}
