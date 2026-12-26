import type { Order, OrderItem, Table } from '../types';
import { normalizeOperationalTimestamp } from './operationalTime';
import {
  deriveFinancialState, deriveOperationalElapsedTime, deriveProductionState,
  getOrderItems, isActiveOperationalOrder, type OperationalTimestampSource,
} from './operationalState';
import { getOrderDisplayNumber } from './orderIdentity';
/** Cashier delivery column membership, not a payment or item-status inference. */
export function projectCashierDeliveryState(status?: string, modalidade?: string) {
  return {
    awaitingAcceptance: status === 'pendente' || status === 'analise',
    inProduction: status === 'aceito' || status === 'producao',
    inFinalization: (status === 'finalizado' && modalidade === 'delivery') || status === 'pronto' || ['transito', 'saiu_para_entrega'].includes(status || ''),
    active: ['pendente', 'analise', 'aceito', 'producao', 'pronto', 'transito'].includes(status || ''),
    label: getCashierDeliveryStatusLabel(status, modalidade),
  };
}

export function getCashierDeliveryStatusLabel(status?: string, modalidade?: string): string {
  if (status === 'finalizado' && modalidade === 'delivery') return 'Entregue · receber';
  if (status === 'aceito') return 'Aceito · aguardando preparo';
  if (status === 'producao') return 'Em preparo';
  if (status === 'pronto') {
    if (modalidade === 'delivery') return 'Pronto para sair';
    if (modalidade === 'dine_in') return 'Pronto para servir';
    return 'Pronto para retirada';
  }
  if (status === 'transito') return modalidade === 'delivery' ? 'Em rota' : 'Aguardando retirada';
  if (status === 'pendente' || status === 'analise') return 'Aguardando aceite';
  return 'Em atendimento';
}

export interface CashierTableSlice extends Order {
  projectionScope: 'launch' | 'table';
  comandaId: string;
  aberta_em?: unknown;
  data_abertura?: unknown;
  aberto_em?: unknown;
  criadoEm?: unknown;
  mesa?: Table & OperationalTimestampSource;
  contaPedida?: boolean;
  temItensEmPreparo?: boolean;
  itensEmPreparoCount?: number;
  comandaIds?: string[];
  customerNames?: readonly string[];
}

interface CashierTimeSource extends OperationalTimestampSource {
  mesa?: OperationalTimestampSource;
  itens?: unknown;
}

type CashierNumberSource = Partial<Pick<Order, 'id' | 'numeroPedido' | 'displayNumber'>> & {
  comandaId?: string;
  numero_pedido?: number | string;
  projectionScope?: string;
};

/** This predicate classifies fulfillment only; it does not decide payment state. */
export const isCashierTableOrder = (order: Order | null | undefined) => {
  if (!order || Number(order.mesaId) <= 0) return false;

  const normalizedType = String(order.tipo || '').trim().toLowerCase();
  if (['delivery', 'entrega', 'retirada', 'pickup'].includes(normalizedType)) return false;

  const isDineIn = ['consumo no local', 'consumo_local', 'dine_in', 'mesa', 'local', 'salao', 'salão']
    .includes(normalizedType);
  if (!isDineIn) return true;

  // Origem define se o consumo local nasceu em canal digital. A mesa é somente
  // localização e deliveryStatus é somente ciclo operacional. O fallback por
  // status fica restrito a snapshots legados sem origem conhecida.
  const origin = String(order.origemOperacional || '').trim().toLowerCase();
  const hasOperationalLifecycle = ['pendente', 'analise', 'aceito', 'producao', 'pronto', 'transito']
    .includes(String(order.deliveryStatus || '').toLowerCase());

  if (origin === 'cardapio') return false;
  if (origin === 'caixa') return !hasOperationalLifecycle;
  if (['garcom', 'smartpos'].includes(origin)) return true;

  return !hasOperationalLifecycle;
};

/**
 * Receives the existing active-check snapshot (GET detalhes/todos?fechada=false).
 * These are cashier display slices, not a production/financial state machine:
 * requesting a bill moves all unpaid items to closing without making them ready.
 * Preparation intentionally retains paid items; closing without a bill request
 * intentionally selects ready, but not served, items. Keep those policies intact.
 */
export function projectCashierTableSlices(orders: Order[], salonTables: Table[], now: number) {
  return {
    tableOrdersInProduction: projectTableProduction(orders, salonTables, now),
    tableOrdersReady: projectTableClosing(orders, salonTables, now),
  };
}

export function getCashierHumanOrderNumber(order?: CashierNumberSource | null): string {
  const rawId = String(order?.comandaId || order?.id || '');
  if (rawId.startsWith('temp-')) return '…';
  const displayNumber = order?.projectionScope !== 'table' ? getOrderDisplayNumber(order || {}) : undefined;
  if (displayNumber) return displayNumber;
  const number = Number(order?.numeroPedido ?? order?.numero_pedido);
  if (Number.isFinite(number) && number > 0) return String(number);
  return String(order?.comandaId || order?.id || '—').slice(-4).toUpperCase();
}

export function getNamedCashierCustomer(value: string | null | undefined): string {
  const name = String(value || '').trim();
  return /^(mesa\s*\d+|balc[aã]o|consumo geral|cliente( sem nome| identificado)?)$/i.test(name) ? '' : name;
}

export function getCashierTableCustomerContext(orders: readonly Pick<Order, 'identificador' | 'clientePhone'>[]) {
  const names = new Map<string, string>();
  const phones = new Set<string>();
  for (const order of orders) {
    const name = getNamedCashierCustomer(order.identificador);
    if (!name) continue;
    const key = name.toLocaleLowerCase('pt-BR');
    if (!names.has(key)) names.set(key, name);
    if (order.clientePhone?.trim()) phones.add(order.clientePhone.trim());
  }
  const customerNames = [...names.values()];
  // A grouped table must not present one customer's phone as contact for several.
  return { customerNames, clientePhone: names.size === 1 && phones.size === 1 ? [...phones][0] : null };
}

export const getCashierTableOrderPresentation = (order: Order & { projectionScope?: string; customerNames?: readonly string[] }, salonTables: Table[]) => {
  const mesaId = Number(order.mesaId || 0);
  const configuredName = salonTables.find(table => Number(table.id) === mesaId)?.nome?.trim();
  const activeItemCount = deriveProductionState(getOrderItems(order)).activeItemCount;
  const orderNumbers = Array.from(new Set(
    (order.numeroPedidos?.length ? order.numeroPedidos : [order.numeroPedido])
      .map(number => Number(number))
      .filter(number => Number.isFinite(number) && number > 0)
  ));
  const isPendingConfirmation = String(order.id || '').startsWith('temp-');
  const displayNumber = order.projectionScope !== 'table' ? getOrderDisplayNumber(order) : undefined;
  const orderLabel = isPendingConfirmation
    ? 'Pedido em envio'
    : displayNumber
      ? `Pedido ${displayNumber}`
      : orderNumbers.length > 1
        ? `Pedidos ${orderNumbers.map(number => `#${number}`).join(' + ')}`
        : `Pedido #${orderNumbers[0] || getCashierHumanOrderNumber(order)}`;

  const defaultNames = [`mesa ${mesaId}`, `mesa ${String(mesaId).padStart(2, '0')}`];
  const customName = configuredName && !defaultNames.includes(configuredName.toLocaleLowerCase('pt-BR')) ? configuredName : '';
  const names = order.customerNames ?? getCashierTableCustomerContext([order]).customerNames;
  const customer = names.length > 1 ? `${names[0]} + ${names.length - 1}` : names[0];
  return {
    supportingLabel: [customName, customer || order.garcomNome || 'Atendimento'].filter(Boolean).join(' · '),
    shortLabel: mesaId > 0 ? `M${mesaId}` : 'B',
    title: orderLabel,
    subtitle: `${configuredName || (mesaId > 0 ? `Mesa ${String(mesaId).padStart(2, '0')}` : 'Balcão')} · ${activeItemCount} ${activeItemCount === 1 ? 'item' : 'itens'} · ${customer || order.garcomNome || 'Atendimento'}`,
  };
};

const getCashierPrimaryTimestamp = (card: CashierTimeSource) => (
  card.mesa?.aberta_em ||
  card.mesa?.data_abertura ||
  card.mesa?.created_at ||
  card.aberta_em ||
  card.data_abertura ||
  card.aberto_em ||
  card.created_at ||
  card.timestamp ||
  card.criadoEm
);

const getCashierElapsedLabel = (card: CashierTimeSource, now: number) => {
  // Preserve the legacy label-only item fallback; SLA thresholds use the
  // order/table opening timestamp, as they did before the extraction.
  const timestamp = getCashierPrimaryTimestamp(card) ||
    (Array.isArray(card.itens) && card.itens.length > 0 && Math.min(
      ...card.itens.map((i: any) => {
        const t = i.criadoEm || i.created_at || i.timestamp;
        return normalizeOperationalTimestamp(t, now) ?? Infinity;
      }).filter((t: number) => t < Infinity)
    ));

  if (!timestamp) return 'AGORA';

  const elapsed = deriveOperationalElapsedTime(timestamp, now);
  if (!elapsed.timestamp) return 'AGORA';
  const diff = elapsed.minutes ?? 0;
  if (diff >= 2880) {
    const days = Math.floor(diff / 1440);
    return `${days}d ${Math.floor((diff % 1440) / 60)}h`;
  }
  if (diff >= 60) {
    return `${Math.floor(diff / 60)}h ${diff % 60}m`;
  }
  return diff === 0 ? 'AGORA' : `${diff} MIN`;
};

// Cálculo de tempo de espera dinâmico (SLA) sincronizado entre Salão/Garçom e Caixa
export const getCashierOrderSlaData = (order: CashierTimeSource, now: number) => {
  const timeFormatted = getCashierElapsedLabel(order, now);
  const timestampReal = getCashierPrimaryTimestamp(order);

  const elapsedMinutes = (deriveOperationalElapsedTime(timestampReal, now).minutes ?? 0);
  const labelText = timeFormatted;

  if (elapsedMinutes > 25) {
    return {
      minutes: elapsedMinutes,
      badgeClass: 'orders-card__time is-late',
      borderTopClass: 'is-late',
      label: labelText
    };
  } else if (elapsedMinutes >= 15) {
    return {
      minutes: elapsedMinutes,
      badgeClass: 'orders-card__time is-attention',
      borderTopClass: 'is-attention',
      label: labelText
    };
  } else {
    return {
      minutes: elapsedMinutes,
      badgeClass: 'orders-card__time is-normal',
      borderTopClass: 'is-normal',
      label: labelText
    };
  }
};

function projectTableProduction(orders: Order[], salonTables: Table[], now: number) {
  const list: CashierTableSlice[] = [];
  (orders || []).forEach(comanda => {
    const isTableOrder = Number(comanda.mesaId) > 0 && isCashierTableOrder(comanda);
    if (!isTableOrder) return;
    if (deriveFinancialState([comanda]) === 'AWAITING_PAYMENT') return;
    const itemsByLancamento: Record<string, OrderItem[]> = {};
    const itensArr = getOrderItems(comanda);
    itensArr.forEach(item => {
      const lid = item.lancamentoId || comanda.id;
      if (!itemsByLancamento[lid]) itemsByLancamento[lid] = [];
      itemsByLancamento[lid].push(item);
    });
    Object.entries(itemsByLancamento).forEach(([lid, items]) => {
      const preparingItems = deriveProductionState(items).preparingItems;
      if (preparingItems.length > 0) {
        const mesaEntity = (salonTables || []).find(t => t.id === comanda.mesaId);
        const rawTableTimestamp =
          (comanda as any).aberta_em ||
          (comanda as any).data_abertura ||
          (comanda as any).aberto_em ||
          (mesaEntity as any)?.aberta_em ||
          (mesaEntity as any)?.data_abertura ||
          (mesaEntity as any)?.created_at ||
          comanda.created_at ||
          comanda.timestamp ||
          (comanda as any).criadoEm;

        const hasSmartPosItem = preparingItems.some((item) => item.origemOperacional === 'smartpos');
        const firstPreparingOrigin = preparingItems.find((item) => item.origemOperacional)?.origemOperacional;

        list.push({
          id: lid,
          projectionScope: 'launch',
          // Only a canonical identity explicitly bound to this launch is usable.
          displayNumber: comanda.launchIdentities?.[lid]?.displayNumber
            || (comanda.lancamentoId === lid ? comanda.displayNumber : undefined),
          comandaId: comanda.id,
          numeroPedido: comanda.numeroPedido,
          origemOperacional: hasSmartPosItem ? 'smartpos' : (firstPreparingOrigin || comanda.origemOperacional),
          mesaId: comanda.mesaId,
          mesaOrigemId: comanda.mesaOrigemId,
          mesaTransferidaDe: comanda.mesaTransferidaDe,
          identificador: comanda.identificador ?? null,
          clientePhone: comanda.clientePhone,
          garcomId: comanda.garcomId,
          garcomNome: comanda.garcomNome,
          tipo: comanda.tipo,
          aberta_em: rawTableTimestamp,
          data_abertura: (comanda as any).data_abertura || rawTableTimestamp,
          aberto_em: (comanda as any).aberto_em || rawTableTimestamp,
          created_at: comanda.created_at || (comanda as any).criadoEm || rawTableTimestamp,
          timestamp: normalizeOperationalTimestamp(comanda.timestamp || rawTableTimestamp, now) ?? now,
          criadoEm: (comanda as any).criadoEm || comanda.created_at,
          mesa: mesaEntity,
          itens: preparingItems
        });
      }
    });
  });
  return list;
}

// Col 3 — Fechar conta: mesas com status 'aguardando_pagamento' (conta pedida) ou itens prontos individualmente
// Unifica comandas da mesma mesa em um único card de pagamento.
function projectTableClosing(orders: Order[], salonTables: Table[], now: number) {
  const list: CashierTableSlice[] = [];
  const groupedByMesa: Record<number, Array<{ comanda: Order; itens: OrderItem[]; contaPedida: boolean }>> = {};

  (orders || []).forEach(comanda => {
    const isTableOrder = Number(comanda.mesaId) > 0 && isCashierTableOrder(comanda);
    if (!isTableOrder) return;

    const production = deriveProductionState(getOrderItems(comanda));
    const unpaid = production.activeItems.filter(item => !item.pago);
    const readyItems = production.readyItems.filter(item => !item.pago);
    const contaPedida = deriveFinancialState([comanda]) === 'AWAITING_PAYMENT';

    if (contaPedida && unpaid.length > 0) {
      if (!groupedByMesa[comanda.mesaId]) {
        groupedByMesa[comanda.mesaId] = [];
      }
      groupedByMesa[comanda.mesaId].push({ comanda, itens: unpaid, contaPedida: true });
    } else if (readyItems.length > 0) {
      if (!groupedByMesa[comanda.mesaId]) {
        groupedByMesa[comanda.mesaId] = [];
      }
      groupedByMesa[comanda.mesaId].push({ comanda, itens: readyItems, contaPedida: false });
    }
  });

  Object.entries(groupedByMesa).forEach(([mesaIdStr, entries]) => {
    const mesaId = Number(mesaIdStr);
    const allItems: OrderItem[] = [];
    entries.forEach(e => {
      (e.itens || []).forEach(it => {
        allItems.push({
          ...it,
          comandaId: e.comanda.id
        });
      });
    });

    const hasContaPedida = entries.some(e => e.contaPedida);
    const relatedTableOrders = (orders || []).filter(
      o => Number(o.mesaId) === mesaId && !(o as any).fechada && isCashierTableOrder(o) && isActiveOperationalOrder(o),
    );
    const itensEmPreparoCount = relatedTableOrders.reduce((count, relatedOrder) => {
      const preparingItems = deriveProductionState(getOrderItems(relatedOrder)).preparingItems;
      return count + preparingItems.filter(item => !item.pago).length;
    }, 0);

    const firstComanda = entries[0].comanda;
    const mesaEntity = (salonTables || []).find(t => t.id === mesaId);

    let oldestComandaTime: any = null;
    entries.forEach(e => {
      const cTime =
        (e.comanda as any).aberta_em ||
        (e.comanda as any).data_abertura ||
        (e.comanda as any).aberto_em ||
        e.comanda.created_at ||
        e.comanda.timestamp ||
        (e.comanda as any).criadoEm;
      if (!oldestComandaTime) {
        oldestComandaTime = cTime;
      } else if (cTime) {
        const t1 = normalizeOperationalTimestamp(cTime, now) ?? Number.NaN;
        const t2 = normalizeOperationalTimestamp(oldestComandaTime, now) ?? Number.NaN;
        if (!isNaN(t1) && (isNaN(t2) || t1 < t2)) {
          oldestComandaTime = cTime;
        }
      }
    });

    if (!oldestComandaTime && mesaEntity) {
      oldestComandaTime = (mesaEntity as any).aberta_em || (mesaEntity as any).data_abertura || (mesaEntity as any).created_at;
    }

    const hasSmartPosOrigin = entries.some((entry) => entry.comanda.origemOperacional === 'smartpos')
      || allItems.some((item) => item.origemOperacional === 'smartpos');

    list.push({
      projectionScope: 'table',
      id: firstComanda.id, // ID real da comanda principal para rotear requisições
      comandaId: firstComanda.id,
      numeroPedido: firstComanda.numeroPedido,
      numeroPedidos: Array.from(new Set(
        entries
          .map(entry => Number(entry.comanda.numeroPedido))
          .filter(number => Number.isFinite(number) && number > 0)
      )),
      origemOperacional: hasSmartPosOrigin ? 'smartpos' : firstComanda.origemOperacional,
      mesaId: mesaId,
      mesaOrigemId: firstComanda.mesaOrigemId,
      mesaTransferidaDe: firstComanda.mesaTransferidaDe,
      identificador: firstComanda.identificador ?? null,
      ...getCashierTableCustomerContext(entries.map(entry => entry.comanda)),
      garcomId: firstComanda.garcomId,
      garcomNome: firstComanda.garcomNome,
      tipo: firstComanda.tipo,
      aberta_em: oldestComandaTime || (firstComanda as any).aberta_em,
      data_abertura: (firstComanda as any).data_abertura || oldestComandaTime,
      aberto_em: (firstComanda as any).aberto_em || oldestComandaTime,
      created_at: firstComanda.created_at || (firstComanda as any).criadoEm || oldestComandaTime,
      timestamp: normalizeOperationalTimestamp(firstComanda.timestamp || oldestComandaTime, now) ?? now,
      criadoEm: (firstComanda as any).criadoEm || firstComanda.created_at,
      mesa: mesaEntity,
      valorPago: entries.reduce((sum, e) => sum + (e.comanda.valorPago || 0), 0),
      itens: allItems,
      contaPedida: hasContaPedida,
      temItensEmPreparo: itensEmPreparoCount > 0,
      itensEmPreparoCount,
      comandaIds: entries.map(e => e.comanda.id)
    });
  });

  return list;
}

export interface DigitalOrderActionCapability {
  action: 'accept' | 'start_preparation' | 'mark_ready' | 'dispatch' | 'finalize' | 'none';
  targetStatus?: 'aceito' | 'producao' | 'pronto' | 'transito' | 'finalizado';
  label: string;
  isAllowed: boolean;
  disabledReason?: string;
}

export function requiresExplicitFulfillmentConfirmation(order: {
  modalidade?: string;
  status?: string;
  isQuickSale?: boolean;
}): boolean {
  const modalidade = String(order.modalidade || '').trim().toLowerCase();
  const status = String(order.status || '').trim().toLowerCase();
  return !order.isQuickSale && status !== 'finalizado' && (modalidade === 'retirada' || modalidade === 'delivery');
}

export function getDigitalOrderActionCapability(
  order: {
    id: string | number;
    status?: string;
    modalidade?: string;
    deliveredBy?: string;
    ifoodPreparationStartsAt?: string | null;
    pago?: boolean;
    isQuickSale?: boolean;
    itens?: unknown;
  },
  options?: {
    isPendingMutation?: boolean;
    selectedCourierId?: string;
    couriersLoaded?: boolean;
    nowTimestamp?: number;
  }
): DigitalOrderActionCapability {
  const isPending = Boolean(options?.isPendingMutation);
  const status = String(order.status || '').trim().toLowerCase();
  const modalidade = String(order.modalidade || '').trim().toLowerCase();
  const isDelivery = modalidade === 'delivery';
  const receiveOnly = requiresExplicitFulfillmentConfirmation(order);

  if (status === 'pendente' || status === 'analise') {
    return {
      action: 'accept',
      targetStatus: 'aceito',
      label: isPending ? 'Aceitando…' : 'Aceitar pedido',
      isAllowed: !isPending,
      disabledReason: isPending ? 'Aceitando pedido…' : undefined,
    };
  }

  if (status === 'aceito' && order.ifoodPreparationStartsAt) {
    const start = Date.parse(order.ifoodPreparationStartsAt);
    const canStart = Number.isFinite(start) && start <= (options?.nowTimestamp ?? Date.now());
    return {
      action: 'start_preparation',
      targetStatus: 'producao',
      label: isPending ? 'Iniciando preparo…' : 'Iniciar preparo',
      isAllowed: canStart && !isPending,
      disabledReason: canStart ? (isPending ? 'Avançando pedido…' : undefined) : 'Aguarde o horário de preparo',
    };
  }

  if (status === 'aceito' || status === 'producao') {
    let defaultLabel = 'Pronto para retirada';
    if (isDelivery) defaultLabel = 'Marcar como pronto';
    else if (modalidade === 'dine_in') defaultLabel = 'Pronto para servir';

    return {
      action: 'mark_ready',
      targetStatus: 'pronto',
      label: isPending ? 'Marcando como pronto…' : defaultLabel,
      isAllowed: !isPending,
      disabledReason: isPending ? 'Avançando pedido…' : undefined,
    };
  }

  if (status === 'pronto') {
    if (isDelivery) {
      if (order.deliveredBy === 'marketplace') {
        return {
          action: 'dispatch',
          targetStatus: 'transito',
          label: isPending ? 'Despachando…' : 'Entregar ao parceiro',
          isAllowed: !isPending,
          disabledReason: isPending ? 'Despachando pedido…' : undefined,
        };
      }
      const hasCourier = Boolean(options?.selectedCourierId);
      const isLoaded = options?.couriersLoaded !== false;
      const canDispatch = hasCourier && isLoaded && !isPending;
      let disabledReason: string | undefined;
      if (isPending) disabledReason = 'Despachando pedido…';
      else if (!hasCourier) disabledReason = 'Selecione um entregador';
      else if (!isLoaded) disabledReason = 'Carregando entregadores…';

      return {
        action: 'dispatch',
        targetStatus: 'transito',
        label: isPending ? 'Despachando…' : 'Despachar pedido',
        isAllowed: canDispatch,
        disabledReason,
      };
    }

    const finalizeLabel = order.pago ? (receiveOnly ? 'Confirmar retirada' : 'Finalizar pedido') : receiveOnly ? 'Receber pagamento' : 'Receber e finalizar';
    return {
      action: 'finalize',
      targetStatus: 'finalizado',
      label: isPending ? 'Finalizando…' : finalizeLabel,
      isAllowed: !isPending,
      disabledReason: isPending ? 'Finalizando pedido…' : undefined,
    };
  }

  if (status === 'finalizado' && isDelivery) {
    return { action: 'finalize', targetStatus: 'finalizado', label: isPending ? 'Abrindo recebimento…' : 'Receber pagamento', isAllowed: !isPending };
  }

  if (status === 'transito' || status === 'saiu_para_entrega') {
    const finalizeLabel = isDelivery
      ? (order.pago ? 'Marcar entregue' : receiveOnly ? 'Receber pagamento' : 'Receber e marcar entregue')
      : (order.pago ? (receiveOnly ? 'Confirmar retirada' : 'Finalizar pedido') : receiveOnly ? 'Receber pagamento' : 'Receber e finalizar');
    return {
      action: 'finalize',
      targetStatus: 'finalizado',
      label: isPending ? 'Finalizando…' : finalizeLabel,
      isAllowed: !isPending,
      disabledReason: isPending ? 'Finalizando pedido…' : undefined,
    };
  }

  return {
    action: 'none',
    label: 'Concluído',
    isAllowed: false,
    disabledReason: 'Pedido não possui ações disponíveis',
  };
}


/** Uses persisted launch times, never the age of the table or the render clock. */
export function getLatestCashierCardKey(
  cards: readonly { key: string; timestamps: readonly unknown[] }[],
): string | null {
  let latest: { key: string; timestamp: number } | null = null;
  for (const card of cards) {
    for (const raw of card.timestamps) {
      if (raw == null || raw === '') continue;
      const timestamp = normalizeOperationalTimestamp(raw);
      if (timestamp === null || !Number.isFinite(timestamp)) continue;
      if (!latest || timestamp > latest.timestamp
        || (timestamp === latest.timestamp && card.key < latest.key)) {
        latest = { key: card.key, timestamp };
      }
    }
  }
  return latest?.key ?? null;
}
