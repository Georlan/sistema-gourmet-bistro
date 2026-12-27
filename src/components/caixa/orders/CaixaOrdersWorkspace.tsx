import { formatBackendDateTime } from "../../../utils/dateTime";
import { shouldShowSalon } from '../../../domain/cashierSalonVisibility';
import { CashierPrintGlyph } from './CashierPrintGlyph';
import { CheckoutPaymentArt } from '../checkout/CheckoutPaymentArt';
import { CashierOrderMark } from './CashierOrderMark';
import { CashierCardEdge, cashierPartnerOptions } from './CashierCardEdge';
import { CashierColumnHeader } from './CashierColumnHeader';
import { sortNewestFirst } from './cashierOrderSorting';
import { KomaCompactEmptyState } from '../../shared/KomaCompactEmptyState';
import { OrderItemComposition } from '../../shared/OrderItemComposition';
import { itemCompositionSignature, type CompositionSource } from '../../../domain/orderItemComposition';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ArrowRightLeft, Bell, CalendarClock, Check, CheckCircle2, ChevronUp, Clock, Link2, MapPin, Search, Smartphone, X } from 'lucide-react';
import type { OrderItem } from '../../../types';
import { trapOverlayTab } from '../../shared/trapOverlayTab';
import { normalizeOperationalTimestamp } from '../../../domain/operationalTime';
import {
  getCashierDeliveryStatusLabel as deliveryStatusLabel,
  getCashierHumanOrderNumber as humanOrderNumber,
  getCashierOrderSlaData as getOrderSlaData,
  getDigitalOrderActionCapability,
  getLatestCashierCardKey,
} from '../../../domain/cashierOrderProjection';
import { formatCurrency, operationalOriginLabel } from '../cashierPresentation';
import { canMarkTableReady } from './cashierWorkspaceTypes';
import type { CashierTableCard, DeliveryOrderView, OrdersStage, PendingCashPayment, PendingCashPaymentCard } from './cashierWorkspaceTypes';
import { DigitalReceiptAction } from '../digital-receipt/DigitalReceiptAction';
import { getCardDestination, getCardUrgency, getOrderLaneWeight } from './cashierCardPresentation';
import { getDigitalOrderAssociation, getDigitalOrderCustomerLabel, getDigitalOrderFulfillmentLabel, getDigitalOrderPaymentSummary, getDigitalOrderSourceLabel, getDigitalOrderTableBlockLabel, getDigitalOrderVisualKind, isCashPayment } from './digitalOrderPresentation';

export interface CaixaOrdersWorkspaceProps {
  readonly pixConferenceTrigger?: React.ReactNode;
  readonly columns: {
    readonly tableProduction: readonly CashierTableCard[];
    readonly digitalProduction: readonly DeliveryOrderView[];
    readonly tableClosing: readonly CashierTableCard[];
    readonly digitalFinalization: readonly DeliveryOrderView[];
  };
  readonly pendingCashPayments: readonly PendingCashPaymentCard[];
  readonly search: { readonly query: string; readonly onChange: (query: string) => void };
  readonly acceptance: {
    readonly orders: readonly DeliveryOrderView[];
    readonly pendingOrderIds: ReadonlySet<string>;
    readonly automatic: boolean | null;
    readonly state?: 'loading' | 'saving' | 'ready' | 'error';
    readonly onRetry?: () => void;
    readonly stale?: boolean;
    readonly drawerOpen: boolean;
    readonly onAutomaticChange: (automatic: boolean) => void;
    readonly onDrawerChange: (open: boolean) => void;
  };
  readonly navigation: {
    readonly stage: OrdersStage;
    readonly onStageChange: (stage: OrdersStage) => void;
    readonly filter?: OrdersStage | null;
    readonly onFilterChange?: (stage: OrdersStage | null) => void;
    readonly expandedCardIds: Readonly<Record<string, boolean>>;
    readonly onToggleCard: (cardId: string, event?: React.MouseEvent) => void;
  };
  readonly couriers: {
    readonly options: readonly {
      readonly id: string | number;
      readonly nome: string;
      readonly ativo?: boolean;
    }[];
    readonly loadState: 'idle' | 'loading' | 'loaded' | 'error';
    readonly selectedByOrderId: Readonly<Record<string, string>>;
    readonly onChange: (orderId: string, courierId: string) => void;
    readonly onRequestReassignment: (order: DeliveryOrderView) => void;
  };
  readonly actions: {
    readonly confirmCashPayment: (payment: PendingCashPayment) => void;
    readonly rejectCashPayment: (payment: PendingCashPayment) => void;
    readonly acceptDigitalOrder: (order: DeliveryOrderView) => void;
    readonly rejectDigitalOrder: (order: DeliveryOrderView) => void;
    readonly inspectTableOrder: (order: CashierTableCard['order']) => void;
    readonly inspectDigitalOrder: (order: DeliveryOrderView) => void;
    readonly printConference: (order: CashierTableCard['order'] | DeliveryOrderView) => void;
    readonly markTableItemsReady: (order: CashierTableCard['order']) => void;
    readonly advanceDigitalOrder: (order: DeliveryOrderView) => void;
    readonly dispatchDelivery: (orderId: string, courierId: string) => void;
    readonly openTablePayment: (order: CashierTableCard['order'], fullBalance?: boolean) => void;
    readonly finalizeDigitalOrder: (order: DeliveryOrderView) => void;
  };
  readonly hasLocalServiceWork?: boolean;
  readonly hasPrinting?: boolean;
  readonly restaurantConfig?: Record<string, unknown> | null;
  readonly onToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
  readonly isLoading: boolean;
  readonly blocked?: boolean;
  readonly now: number;
}

// Fulfillment is identified inside the number block; it does not change the order identity.
const digitalOrderMark = (order: DeliveryOrderView, number: string, associatedTable: boolean) => (
  <CashierOrderMark number={number}
    kind={order.isQuickSale ? 'counter' : order.modalidade === 'delivery' ? 'delivery' : order.modalidade === 'retirada' ? 'pickup' : 'dine-in'}
    label={order.isQuickSale ? 'Balcão' : order.modalidade === 'delivery' ? 'Entrega' : getDigitalOrderFulfillmentLabel(order)}
    tableLabel={associatedTable ? `Mesa ${String(order.mesaId).padStart(2, '0')}` : undefined} />
);

function renderIfoodSync(order: DeliveryOrderView) {
  if (order.partner !== 'ifood' || !(order.hasSyncDivergence || order.pendingExternalConfirm)) return null;
  return (
    <span className="orders-card__chip" role="status">
      {order.hasSyncDivergence ? 'Conferir no iFood' : 'Aguardando confirmação do iFood'}
    </span>
  );
}

const digitalOrderEdge = (order: DeliveryOrderView) => <CashierCardEdge partner={order.partner} />;

// Contact belongs on the operational card; generic origin copy does not.
const renderDigitalContact = (order: DeliveryOrderView) => {
  const phone = order.telefone?.trim();
  const source = !order.partner && !isSmartPosOrigin(order) ? getDigitalOrderSourceLabel(order) : '';
  const secondary = order.isQuickSale ? '' : [
    getDigitalOrderAssociation(order),
    source === 'Online' ? '' : source,
  ].filter(Boolean).join(' · ');
  if (!phone && !secondary) return null;
  return <span className="orders-card__identity-subtitle orders-card__contact">
    {phone && <span className="orders-card__phone">{phone}</span>}
    {secondary && <span className="orders-card__contact-meta">{secondary}</span>}
  </span>;
};


type SmartPosOriginCandidate = {
  readonly origemOperacional?: string;
  readonly itens?: readonly { readonly origemOperacional?: string }[] | string;
  readonly detailItems?: readonly { readonly origemOperacional?: string }[];
};

const isSmartPosOrigin = (order: SmartPosOriginCandidate): boolean => {
  if (order.origemOperacional === 'smartpos') return true;
  if (Array.isArray(order.itens) && order.itens.some((item) => item.origemOperacional === 'smartpos')) return true;
  if (Array.isArray(order.detailItems) && order.detailItems.some((item) => item.origemOperacional === 'smartpos')) return true;
  return false;
};

const renderSmartPosTag = (order: SmartPosOriginCandidate) => {
  if (!isSmartPosOrigin(order)) return null;
  return (
    <span className="orders-card__recency orders-card__recency--smartpos"
      data-origin="smartpos" title="Pedido lançado pela maquininha SmartPOS">
      <Smartphone size={11} aria-hidden="true" />
      <span>Maquininha</span>
    </span>
  );
};

// Renderizador compacto de itens de alta densidade
const renderCompactItemsList = (
  items: string | readonly (CompositionSource & { nome?: string; produto?: { nome?: string }; status?: string })[],
  cardId: string,
  isExpanded: boolean,
  onToggle: (cardId: string, e: React.MouseEvent) => void,
  showAll = false,
  operationalCard = true
) => {
  let itemList: { name: string; qty: number; source?: CompositionSource }[] = [];

  if (Array.isArray(items)) {
    const groups = new Map<string, { name: string; qty: number; source: CompositionSource }>();
    items.filter(it => it.status !== 'cancelado').forEach(it => {
      const name = it.nome || it.produto?.nome || 'Item';
      const observation = it.observacao || '';
      const key = JSON.stringify([name, observation, itemCompositionSignature(it)]);
      const group = groups.get(key);
      if (group) group.qty += 1;
      else groups.set(key, { name, qty: 1, source: it });
    });
    itemList = Array.from(groups.values());
  } else if (typeof items === 'string') {
    const parts = items.split(/\+|\,/);
    itemList = parts.map(p => {
      const trimmed = p.trim();
      const match = trimmed.match(/^(\d+)x?\s*(.+)$/i);
      if (match) {
        return { qty: parseInt(match[1], 10), name: match[2].trim() };
      }
      return { qty: 1, name: trimmed };
    }).filter(it => it.name.length > 0);
  }

  if (itemList.length === 0) {
    return <p className={"orders-card__items font-medium text-[11px] text-koma-subtle italic p-2 rounded-lg"}>Nenhum item adicionado</p>;
  }

  const visibleItems = isExpanded || showAll ? itemList : itemList.slice(0, 3);
  const hiddenCount = itemList.length - visibleItems.length;

  return (
    <div className={clsx("orders-card__items p-2 rounded-lg space-y-1", !isExpanded && !showAll && "orders-card__items--summary")}>
      {visibleItems.map((it, idx) => (
        <div key={`${it.name}-${idx}`} className={operationalCard ? "orders-card__item" : "text-xs"}>
          <span className={"block font-semibold text-koma-foreground font-sans break-words"}>
            <strong className={"orders-card__item-qty font-mono mr-1"}>{it.qty}x</strong> {it.name}
          </span>
          {it.source && (it.source.composicao_agrupada || it.source.modificadores?.length
            ? <OrderItemComposition item={it.source} className={operationalCard ? "orders-card__composition mt-1.5" : "mt-1.5 text-emerald-700 dark:text-emerald-400"} />
            : it.source.observacao && <span className={operationalCard ? "orders-card__composition block whitespace-pre-wrap break-words" : "block whitespace-pre-wrap break-words text-[11px] text-emerald-700 dark:text-emerald-400"}>{it.source.observacao}</span>)}
        </div>
      ))}
      {itemList.length > 3 && !showAll && (
        <button
          type="button"
          onClick={(e) => onToggle(cardId, e)}
          className={"min-h-11 mt-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:text-emerald-600 dark:text-emerald-300 underline cursor-pointer block transition-all"}
        >
          {isExpanded ? <span className="inline-flex items-center gap-1"><ChevronUp size={12} aria-hidden="true" /> Recolher itens</span> : `+ ${hiddenCount} mais itens (expandir)`}
        </button>
      )}
    </div>
  );
};


const renderScheduleWindow = (
  order: Pick<DeliveryOrderView, 'scheduledFor' | 'ifoodPreparationStartsAt'>,
) => {
  if (!order.scheduledFor && !order.ifoodPreparationStartsAt) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg px-2.5 py-2 text-xs text-koma-warning-text">
      <CalendarClock size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-0.5">
        {order.scheduledFor && (
          <p className="font-bold leading-snug">
            Agendado para {formatBackendDateTime(order.scheduledFor)}
          </p>
        )}
        {order.ifoodPreparationStartsAt && (
          <p className="font-semibold leading-snug">
            Preparo a partir de {formatBackendDateTime(order.ifoodPreparationStartsAt)}
          </p>
        )}
      </div>
    </div>
  );
};

const orderFilterIcons = { salon: 'mesa', digital: 'retirada', delivery: 'entrega', all: 'todos' } as const;

function OrderFilterContent({ lane, label, count }: { lane: keyof typeof orderFilterIcons; label: string; count?: number }) {
  return <>
    <span className="orders-filter-mark" aria-hidden="true">
      <svg width="20" height="20" focusable="false">
        <use href={`/brand/cashier/queue-marks.svg?v=3#${orderFilterIcons[lane]}`} />
      </svg>
    </span>
    <span>{label}</span>
    {count !== undefined && <strong>{count}</strong>}
  </>;
}

function buildOrderLanes(
  { tableProduction, tableClosing, digitalProduction, digitalFinalization }: CaixaOrdersWorkspaceProps['columns'],
  policy: NonNullable<CaixaOrdersWorkspaceProps['restaurantConfig']>['tipos_pedido_ativos'] | undefined,
  hasLocalServiceWork: boolean,
  scheduledOnly = false,
) {
  const showSalon = shouldShowSalon(policy, hasLocalServiceWork || tableProduction.length > 0 || tableClosing.length > 0);
  const enabledPickup = !Array.isArray(policy) || policy.includes('retirada');
  const enabledDelivery = !Array.isArray(policy) || policy.includes('delivery');
  type TableCard = { kind: 'salon' | 'closing'; card: CashierTableCard; time: number; key: string };
  type DigitalCard = { kind: 'digital' | 'finalization'; card: DeliveryOrderView; time: number; key: string };
  const tableCards = (cards: readonly CashierTableCard[], kind: TableCard['kind']): TableCard[] =>
    scheduledOnly ? [] : cards.map(card => ({
      kind, card, key: `${kind}:${card.order.id}`,
      time: Math.max(normalizeOperationalTimestamp(card.order.created_at) ?? 0,
        ...card.order.itens.map(item => normalizeOperationalTimestamp(item.timestamp) ?? 0)),
    }));
  const isScheduledOrder = (order: DeliveryOrderView) => Boolean(order.scheduledFor || order.ifoodPreparationStartsAt);
  const digitalCards = (cards: readonly DeliveryOrderView[], kind: DigitalCard['kind']): DigitalCard[] =>
    cards
      .filter(card => !scheduledOnly || isScheduledOrder(card))
      .map(card => ({
        kind, card, key: `${kind}:${card.id}`,
        time: normalizeOperationalTimestamp(card.created_at) ?? normalizeOperationalTimestamp(card.criadoEm) ?? 0,
      }));

  const tables = [...tableCards(tableProduction, 'salon'), ...tableCards(tableClosing, 'closing')];
  const tableCount = new Set(tables.map(({ card }) => card.order.mesaId)).size;
  const byLane: Record<OrdersStage, (TableCard | DigitalCard)[]> = {
    salon: [...tables],
    digital: [],
    delivery: [],
  };
  for (const entry of [...digitalCards(digitalProduction, 'digital'), ...digitalCards(digitalFinalization, 'finalization')]) {
    const { modalidade } = entry.card;
    byLane[modalidade === 'delivery' ? 'delivery' : modalidade === 'dine_in' ? 'salon' : 'digital'].push(entry);
  }

  const channelLanes = ([
    { id: 'salon', title: 'Mesas', enabled: showSalon },
    { id: 'digital', title: 'Retiradas', enabled: enabledPickup },
    { id: 'delivery', title: 'Entregas', enabled: enabledDelivery },
  ] as const).map(lane => {
    const cards = sortNewestFirst(byLane[lane.id], entry => entry.time);
    const count = lane.id === 'salon' ? cards.length - tables.length + tableCount : cards.length;
    return { ...lane, cards, count };
  }).filter(lane => lane.enabled || lane.count > 0);
  const visibleCards = channelLanes.flatMap(lane => lane.cards);
  return {
    channelLanes,
    withoutSalon: !showSalon,
    latestCardKey: getLatestCashierCardKey(visibleCards.map(({ key, time }) => ({ key, timestamps: [time] }))),
    totalResultadosBusca: visibleCards.length,
  };
}

/** Maintains short-lived arrival feedback without coupling it to operational actions. */
export function CaixaOrdersWorkspace(props: CaixaOrdersWorkspaceProps) {
  const { columns, isLoading, search } = props;
  const orderTypes = props.restaurantConfig?.tipos_pedido_ativos;
  const hasLocalServiceWork = Boolean(props.hasLocalServiceWork)
    || props.pendingCashPayments.some(payment => Number(payment.mesaNum) > 0);
  const [partner, setPartner] = useState('');
  const origins = useMemo(() => {
    const counts = new Map<string, number>();
    for (const order of [...columns.digitalProduction, ...columns.digitalFinalization]) {
      if (order.partner) counts.set(order.partner, (counts.get(order.partner) ?? 0) + 1);
    }
    return counts;
  }, [columns.digitalProduction, columns.digitalFinalization]);
  const visibleColumns = useMemo(() => partner ? {
    tableProduction: [],
    tableClosing: [],
    digitalProduction: columns.digitalProduction.filter(order => order.partner === partner),
    digitalFinalization: columns.digitalFinalization.filter(order => order.partner === partner),
  } : columns, [partner, columns]);
  const [scheduledOnly, setScheduledOnly] = useState(false);
  const scheduledActiveCount = useMemo(
    () => [...visibleColumns.digitalProduction, ...visibleColumns.digitalFinalization].filter(
      (order) => Boolean(order.scheduledFor || order.ifoodPreparationStartsAt),
    ).length,
    [visibleColumns.digitalProduction, visibleColumns.digitalFinalization],
  );
  const effectiveScheduledOnly = scheduledOnly && scheduledActiveCount > 0;
  const orderLanes = useMemo(
    () => buildOrderLanes(visibleColumns, orderTypes, hasLocalServiceWork, effectiveScheduledOnly),
    [visibleColumns, orderTypes, hasLocalServiceWork, effectiveScheduledOnly],
  );
  const previousStages = useRef<{ digital: Set<string>; items: Set<string> } | null>(null);
  const [arrivals, setArrivals] = useState<Set<string>>(new Set());
  const arrivalTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(arrivalTimer.current), []);
  useEffect(() => {
    if (isLoading) return;
    const previous = previousStages.current;
    const next = {
      digital: new Set(columns.digitalProduction.map(order => String(order.id))),
      items: new Set(columns.tableProduction.flatMap(({ order }) => order.itens.map(item => String(item.id)))),
    };
    previousStages.current = next;
    if (!previous || search.query.trim()) return;
    const moved = new Set<string>();
    for (const order of columns.digitalFinalization) {
      if (previous.digital.has(String(order.id))) moved.add(`digital:${order.id}`);
    }
    for (const { order } of columns.tableClosing) {
      if (order.itens.some(item => previous.items.has(String(item.id)))) moved.add(`table:${order.id}`);
    }
    if (!moved.size) return;
    setArrivals(moved);

  }, [columns.digitalProduction, columns.digitalFinalization, columns.tableProduction, columns.tableClosing, search.query, isLoading]);
  return <CaixaOrdersWorkspaceView
    {...props}
    originFilter={(origins.size > 0 || partner) && (
      <label className="flex items-center gap-2 py-1 text-sm font-semibold text-koma-foreground">
        Origem
        <select className="min-h-11 rounded-lg border border-koma-border bg-koma-panel px-3 text-koma-foreground focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]"
          value={partner}
          onChange={event => {
            const next = event.target.value;
            setPartner(next);
            setScheduledOnly(false);
            props.navigation.onFilterChange?.(null);
            const first = [...columns.digitalProduction, ...columns.digitalFinalization].find(order => order.partner === next);
            if (first) props.navigation.onStageChange(first.modalidade === 'delivery' ? 'delivery' : first.modalidade === 'dine_in' ? 'salon' : 'digital');
          }}>
          <option value="">Todas as origens</option>
          {cashierPartnerOptions.map(({value: channel, label}) => (origins.has(channel) || partner === channel) && (
            <option key={channel} value={channel}>
              {label} ({origins.get(channel) ?? 0})
            </option>
          ))}
        </select>
      </label>
    )}
    arrivals={arrivals}
    orderLanes={orderLanes}
    scheduledActiveCount={scheduledActiveCount}
    scheduledOnly={effectiveScheduledOnly}
    onToggleScheduledOnly={() => setScheduledOnly((current) => !current)}
  />;
}

/** Stateless rendering boundary; callbacks remain owned by CaixaPanel. */
export function CaixaOrdersWorkspaceView({
  pixConferenceTrigger, columns, pendingCashPayments: pagamentosPendentes,
  search, acceptance, navigation, couriers, actions, isLoading, blocked, now: nowTimestamp,
  hasPrinting = true, hasLocalServiceWork, restaurantConfig, onToast, arrivals = new Set<string>(), orderLanes,
  originFilter, scheduledActiveCount: injectedScheduledCount, scheduledOnly = false, onToggleScheduledOnly,
}: CaixaOrdersWorkspaceProps & {
  originFilter?: React.ReactNode;
  arrivals?: ReadonlySet<string>;
  orderLanes?: ReturnType<typeof buildOrderLanes>;
  scheduledActiveCount?: number;
  scheduledOnly?: boolean;
  onToggleScheduledOnly?: () => void;
}) {
  const { query: searchQuery, onChange: setSearchQuery } = search;
  const { orders: deliveryOrders, pendingOrderIds, automatic: autoAccept, drawerOpen: isDrawerOpen,
    onAutomaticChange: setAutoAccept, onDrawerChange: setIsDrawerOpen } = acceptance;
  const { stage: mobileOrdersStage, onStageChange: setMobileOrdersStage, filter, onFilterChange,
    expandedCardIds, onToggleCard: toggleCardExpansion } = navigation;

  const courierSelection = (order: DeliveryOrderView) =>
    couriers.selectedByOrderId[String(order.id)]
      ?? (order.motoboyId ? String(order.motoboyId) : '');

  const courierName = (courierId?: string | number | null) => {
    if (!courierId) return null;
    return couriers.options.find((courier) => String(courier.id) === String(courierId))?.nome || null;
  };

  const renderCourierControl = (order: DeliveryOrderView, orderNumber: string) => {
    if (order.modalidade !== 'delivery' || order.status !== 'pronto') return null;
    if (order.deliveredBy === 'marketplace') return null;
    const selectedCourierId = courierSelection(order);

    return (
      <div
        className="orders-card__courier-control"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <img src="/brand/cashier/delivery-v1.svg" alt="" width="32" height="32" />
        <div className="orders-card__courier-field">
        <label htmlFor={`courier-${order.id}`}>Entregador</label>
        <select
            id={`courier-${order.id}`}
            aria-label={`Entregador do pedido ${orderNumber}`}
            value={selectedCourierId}
            disabled={acceptance.stale || couriers.loadState !== 'loaded'}
            onChange={(event) => couriers.onChange(String(order.id), event.target.value)}
            className="orders-card__courier-select"
          >
            <option value="">
              {couriers.loadState === 'loaded' ? 'Selecionar entregador...' : 'Sincronizando entregadores...'}
            </option>
            {couriers.options
              .filter((courier) => courier.ativo !== false || String(courier.id) === selectedCourierId)
              .map((courier) => (
                <option key={courier.id} value={courier.id}>
                  {courier.nome}{courier.ativo === false ? ' (Inativo)' : ''}
                </option>
              ))}
          </select>
        </div>
      </div>
    );
  };

  const renderLatestTag = (key: string) => latestCardKey === key ? (
    <span className="orders-card__recency" data-order-recency="latest">
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="m8 1 2.2 4.8L15 8l-4.8 2.2L8 15l-2.2-4.8L1 8l4.8-2.2L8 1Z" /></svg>
      Mais recente
    </span>
  ) : null;

  const renderTopIndicators = (key: string, order: SmartPosOriginCandidate) => {
    if (latestCardKey !== key && !isSmartPosOrigin(order)) return null;
    return (
      <div className="orders-card__recency-group">
        {renderLatestTag(key)}
        {renderSmartPosTag(order)}
      </div>
    );
  };

  const scheduledCount = injectedScheduledCount ?? [...columns.digitalProduction, ...columns.digitalFinalization].filter(
    (order) => Boolean(order.scheduledFor || order.ifoodPreparationStartsAt),
  ).length;

  const { channelLanes, latestCardKey, totalResultadosBusca, withoutSalon } = orderLanes ?? buildOrderLanes(
    columns, restaurantConfig?.tipos_pedido_ativos,
    Boolean(hasLocalServiceWork) || pagamentosPendentes.some(payment => Number(payment.mesaNum) > 0),
    scheduledOnly,
  );
  const ordersStages = channelLanes.map(lane => ({ id: lane.id, label: lane.title, count: lane.count }));
  const effectiveMobileOrdersStage = ordersStages.some(stage => stage.id === mobileOrdersStage)
    ? mobileOrdersStage : ordersStages[0]?.id;
  const desktopFilter = channelLanes.find(lane => lane.id === filter);
  const selectLane = (id: OrdersStage) => {
    setMobileOrdersStage(id);
    if (desktopFilter) onFilterChange?.(id);
  };
  const ordersColumnCounts = (desktopFilter ? [desktopFilter] : channelLanes).map(lane => lane.count);
  const ordersColumnsTemplate = ordersColumnCounts.every(count => count === 0)
    ? `repeat(${ordersColumnCounts.length}, minmax(0, 1fr))`
    : ordersColumnCounts
      .map(count => `minmax(0, ${getOrderLaneWeight(count)}fr)`)
      .join(' ');
  const ordersBoardStyle = {
    '--orders-columns': ordersColumnsTemplate
  } as React.CSSProperties;


  const renderDigitalReceipt = (order: DeliveryOrderView) => order.firstPrintFailed && hasPrinting !== false ? (
    <button
      type="button"
      disabled={acceptance.stale}
      onClick={(event) => { event.stopPropagation(); actions.printConference(order); }}
      className="orders-card__action orders-card__action--secondary min-h-11"
      aria-label="Recuperar via de produção"
    >
      <CashierPrintGlyph />
      <span>Recuperar via</span>
    </button>
  ) : hasPrinting !== false ? (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); actions.printConference(order); }}
      className="orders-card__icon"
      title="Imprimir pré-conta / conferência"
      aria-label={`Imprimir conferência do pedido ${humanOrderNumber(order)}`}
    >
      <CashierPrintGlyph />
    </button>
  ) : (
    <DigitalReceiptAction
      compact
      order={{
        identificador: getDigitalOrderCustomerLabel(order),
        itens: order.itens as any,
        numeroPedido: order.numeroPedido,
        total: order.total,
        clientePhone: order.telefone,
      }}
      restaurantConfig={restaurantConfig}
      onToast={onToast}
    />
  );

  const renderTableProduction = ({ order, tableMovement, smartPosState, presentation }: CashierTableCard) => {
    const isPendingConfirmation = String(order.comandaId || order.id || '').startsWith('temp-');
    const cardId = `prod-${order.id}`;
    const sla = getOrderSlaData(order, nowTimestamp);
    const urgency = getCardUrgency(sla.minutes, nowTimestamp);
    const isExpanded = !!expandedCardIds[cardId];
    const totalVal = order.itens.reduce((sum: number, it: OrderItem & { preco_unit?: number }) => sum + (it.preco_unit || it.preco || 0), 0);
    return (
      <div
        key={`table-prod-${order.id}`}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          actions.inspectTableOrder(order);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            actions.inspectTableOrder(order);
          }
        }}
        data-layout="salon"
        role="button"
        tabIndex={0}
        aria-label={`${presentation.title}, ${presentation.subtitle}, ver detalhes`}
        className={clsx(
          'orders-card orders-card--salon text-left cursor-pointer',
          urgency.kind === "scheduled" ? "is-normal" : sla.borderTopClass,
          `orders-card--age-${urgency.kind}`
        )}
      >
        {renderTopIndicators(`salon:${order.id}`, order)}
        <div className="orders-card__identity">
          <div className="orders-card__number is-table">
            <span className="orders-card__table-label">{order.mesaId > 0 ? 'Mesa' : 'Balcão'}</span>
            <strong>{order.mesaId > 0 ? String(order.mesaId).padStart(2, '0') : 'B'}</strong>
          </div>
          <div className="min-w-0">
            <strong className="orders-card__identity-title">{presentation.title}</strong>
            <span className="orders-card__identity-subtitle">
              {order.itens.some(item => item.status === 'preparando') && 'Em preparo · '}
              {presentation.supportingLabel}
            </span>
          </div>
          <div className="orders-card__identity-side">
            <span className="orders-card__price">{formatCurrency(totalVal)}</span>
            <span className={clsx('orders-card__age', urgency.kind === 'scheduled' ? 'orders-card__time is-normal' : sla.badgeClass)} data-urgency={urgency.kind}><span>{urgency.label}</span><span>{sla.label}</span></span>
          </div>
        </div>
        {(Number(order.valorPago) > 0 || smartPosState || tableMovement.transferredFromMesaIds.length > 0 || tableMovement.mergedMesaIds.length > 0) && (
        <div className="orders-card__identity-chips">
          {Number(order.valorPago) > 0 && <span className="orders-card__paid">Já recebido {formatCurrency(Number(order.valorPago))}</span>}
          {smartPosState && (
            <span className={clsx('orders-card__chip', smartPosState.chipClass)}>{smartPosState.label}</span>
          )}
          {tableMovement.transferredFromMesaIds.length > 0 && (
            <span className={"orders-card__chip is-muted"}>
              <ArrowRightLeft size={12} aria-hidden="true" /> Transferida da M{tableMovement.transferredFromMesaIds.join(', M')}
            </span>
          )}
          {tableMovement.mergedMesaIds.length > 0 && (
            <span className={"orders-card__chip is-muted"}>
              <Link2 size={12} aria-hidden="true" /> Mesclada com M{tableMovement.mergedMesaIds.join(', M')}
            </span>
          )}
        </div>
        )}
        {renderCompactItemsList(order.itens, cardId, isExpanded, toggleCardExpansion, hasPrinting === false)}
        <div className="orders-card__controls">
          {(() => {
            const canMarkReady = canMarkTableReady({ order, smartPosState });
            const primaryLabel = isPendingConfirmation
              ? 'Aguardando confirmação…'
              : smartPosState?.blocksPayment
                ? smartPosState.ctaLabel
                : 'Receber mesa';
            return canMarkReady ? (
              <div className="orders-card__foot-actions">
                <button
                  type="button"
                  disabled={isLoading}
                  className="orders-card__action flex-1"
                  title="Marcar lançamento como pronto para servir"
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.markTableItemsReady(order);
                  }}
                >
                  Pronto para servir
                </button>
                <button
                  type="button"
                  disabled={isLoading}
                  className="orders-card__action orders-card__action--secondary"
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.openTablePayment(order, true);
                  }}
                >
                  {primaryLabel}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isPendingConfirmation || isLoading}
                className="orders-card__action w-full"
                onClick={(event) => {
                  event.stopPropagation();
                  actions.openTablePayment(order, true);
                }}
              >
                {primaryLabel}
              </button>
            );
          })()}
          {hasPrinting !== false ? (
            <button
              type="button"
              disabled={isPendingConfirmation}
              onClick={(e) => {
                e.stopPropagation();
                if (isPendingConfirmation) return;
                actions.printConference(order);
              }}
              className="orders-card__icon disabled:opacity-40 disabled:cursor-wait"
              title={isPendingConfirmation ? 'Aguardando confirmação do pedido' : order.projectionScope === 'launch' ? `Reimprimir ${presentation.title}` : 'Imprimir conferência da mesa'}
              aria-label={order.projectionScope === 'launch' ? `Reimprimir ${presentation.title}` : `Imprimir conferência de ${presentation.title}`}
            >
              <CashierPrintGlyph />
            </button>
          ) : (
            <DigitalReceiptAction
              compact
              order={{
                mesaId: order.mesaId,
                identificador: presentation.title,
                itens: order.itens,
                valorPago: order.valorPago,
                clientePhone: order.clientePhone,
              }}
              restaurantConfig={restaurantConfig}
              onToast={onToast}
            />
          )}
        </div>
      </div>
    );
  };

  const renderDigitalProduction = (order: DeliveryOrderView) => {
    const cardId = `sim-prod-${order.id}`;
    const sla = getOrderSlaData(order, nowTimestamp);
    const urgency = getCardUrgency(sla.minutes, nowTimestamp, order.scheduledFor, order.ifoodPreparationStartsAt);
    const isExpanded = !!expandedCardIds[cardId];
    const isDeliveryOrder = order.modalidade === 'delivery';
    const destination = isDeliveryOrder && order.endereco ? getCardDestination(order) : '';
    const badgeText = deliveryStatusLabel(order.status, order.modalidade);
    const isMutating = acceptance.pendingOrderIds.has(String(order.id));
    const selectedCourierId = courierSelection(order);
    const capability = getDigitalOrderActionCapability(order, {
      isPendingMutation: isMutating,
      selectedCourierId,
      couriersLoaded: couriers.loadState === 'loaded',
      nowTimestamp,
    });
    const buttonText = !capability.isAllowed && capability.action === 'start_preparation' && capability.disabledReason
      ? capability.disabledReason
      : capability.label;
    const tableBlockLabel = getDigitalOrderTableBlockLabel(order);
    const orderNumber = humanOrderNumber(order);
    return (
      <div
        key={order.id}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          actions.inspectDigitalOrder(order);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            actions.inspectDigitalOrder(order);
          }
        }}
        role="button"
        tabIndex={0}
        aria-label={`${order.isQuickSale ? 'Venda rápida' : order.modalidade} pedido ${humanOrderNumber(order)}, ver detalhes, ${badgeText}`}
        className={clsx(
          'orders-card orders-card--digital text-left cursor-pointer',
          order.isQuickSale && 'orders-card--quick-sale',
          `orders-card--fulfillment-${order.modalidade}`,
          `orders-card--source-${getDigitalOrderVisualKind(order)}`,
          urgency.kind === "scheduled" ? "is-normal" : sla.borderTopClass,
          `orders-card--age-${urgency.kind}`
        )}
      >
        {renderTopIndicators(`digital:${order.id}`, order)}
        {digitalOrderEdge(order)}
        <div className="orders-card__identity">
          {digitalOrderMark(order, orderNumber, Boolean(tableBlockLabel))}
          <div className="min-w-0">
            <strong className="orders-card__identity-title">
              {order.isQuickSale ? 'Venda rápida' : getDigitalOrderCustomerLabel(order)}
            </strong>
            {renderDigitalContact(order)}
          </div>
          <div className="orders-card__identity-side">
            <span className="orders-card__price">{formatCurrency(order.total)}</span>
            <span className={clsx('orders-card__age', urgency.kind === 'scheduled' ? 'orders-card__time is-normal' : sla.badgeClass)} data-urgency={urgency.kind}><span>{urgency.label}</span><span>{sla.label}</span></span>
          </div>
        </div>
        <div className="orders-card__identity-chips">
          {!(order.status === 'producao' && capability.action === 'mark_ready') && (
            <span className="orders-card__state" data-state={order.status}>{badgeText}</span>
          )}
          {order.firstPrintFailed && hasPrinting !== false && (
            <span className="orders-card__chip font-semibold text-koma-warning-text">Via de produção não enfileirada</span>
          )}
          {(order.scheduledFor || order.ifoodPreparationStartsAt) && (
            <span className="orders-card__chip font-semibold text-koma-warning-text">Agendado</span>
          )}
          {order.modalidade === 'delivery' && order.deliveredBy === 'marketplace' && (
            <span className="orders-card__chip">Entrega parceiro</span>
          )}
          {order.isQuickSale && (
            <span className="orders-card__chip">Balcão rápido</span>
          )}
          <span className="orders-card__payment" data-paid={Boolean(order.pago)}>{getDigitalOrderPaymentSummary(order)}</span>
        </div>
        {renderIfoodSync(order)}
        {renderScheduleWindow(order)}
        {destination && (
          <div className="orders-card__destination">
            <MapPin size={16} aria-hidden="true" />
            <span title={destination}>{destination}</span>
          </div>
        )}
        {renderCompactItemsList(order.detailItems?.length ? order.detailItems : order.itens, cardId, isExpanded, toggleCardExpansion, hasPrinting === false)}
        <div className="orders-card__controls">
          <button
            type="button"
            disabled={acceptance.stale || !capability.isAllowed}
            title={capability.disabledReason}
            onClick={(e) => {
              e.stopPropagation();
              if (!capability.isAllowed) return;
              if (capability.action === 'dispatch') actions.dispatchDelivery(String(order.id), selectedCourierId);
              else actions.advanceDigitalOrder(order);
            }}
            className={"orders-card__action w-full py-2 px-3 min-h-11 sm:min-h-9 font-bold text-xs sm:text-sm rounded-xl transition-all cursor-pointer uppercase tracking-wider flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"}
          >
            <Check size={13} />
            <span>{buttonText}</span>
          </button>
          {renderDigitalReceipt(order)}
        </div>
      </div>
    );
  };

  const renderTableClosing = ({ order, tableMovement, smartPosState, presentation }: CashierTableCard) => {
    const cardId = `ready-${order.id}`;
    const sla = getOrderSlaData(order, nowTimestamp);
    const urgency = getCardUrgency(sla.minutes, nowTimestamp);
    const isExpanded = !!expandedCardIds[cardId];
    const contaPedida = !!order.contaPedida;
    const badgeText = contaPedida ? 'Conta pedida' : 'Em atendimento';
    const totalVal = order.itens.reduce((sum: number, it: OrderItem & { preco_unit?: number }) => sum + (it.preco_unit || it.preco || 0), 0);
    const pendingTableItems = Number(order.itensEmPreparoCount || 0);
    const readyTableItems = order.itens.filter(item => item.status === 'pronto').length;
    const totalTableItems = contaPedida ? order.itens.length : readyTableItems + pendingTableItems;
    return (
      <div
        key={`close-${order.id}`}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          actions.inspectTableOrder(order);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            actions.inspectTableOrder(order);
          }
        }}
        data-layout="salon"
        role="button"
        tabIndex={0}
        aria-label={`${presentation.title}, ${badgeText.toLowerCase()}, ver detalhes`}
        className={clsx(
          'orders-card orders-card--closing text-left cursor-pointer',
          arrivals.has(`table:${order.id}`) && 'orders-card--arrived',
          urgency.kind === "scheduled" ? "is-normal" : sla.borderTopClass,
          `orders-card--age-${urgency.kind}`
        )}
      >
        {renderTopIndicators(`closing:${order.id}`, order)}
        <div className="orders-card__identity">
          <div className="orders-card__number is-table">
            <span className="orders-card__table-label">{order.mesaId > 0 ? 'Mesa' : 'Balcão'}</span>
            <strong>{order.mesaId > 0 ? String(order.mesaId).padStart(2, '0') : 'B'}</strong>
          </div>
          <div className="min-w-0">
            <strong className="orders-card__identity-title">
              {presentation.title}
            </strong>
            <span className="orders-card__identity-subtitle">
              {contaPedida
                ? `Conta solicitada · ${presentation.supportingLabel}`
                : pendingTableItems > 0
                ? `${readyTableItems} de ${totalTableItems} ${totalTableItems === 1 ? 'item pronto' : 'itens prontos'} · ${presentation.supportingLabel}`
                : presentation.supportingLabel}
            </span>
          </div>
          <div className="orders-card__identity-side">
            <span className="orders-card__price" title={pendingTableItems > 0 && !contaPedida ? 'Valor dos itens prontos' : 'Valor a receber'}>{formatCurrency(totalVal)}</span>
            <span className={clsx('orders-card__age', urgency.kind === 'scheduled' ? 'orders-card__time is-normal' : sla.badgeClass)} data-urgency={urgency.kind}><span>{urgency.label}</span><span>{sla.label}</span></span>
          </div>
        </div>
        {Number(order.valorPago || 0) > 0 && (
          <div className="orders-card__paid" aria-label={`Já recebido ${formatCurrency(Number(order.valorPago))}`}>
            <Check size={13} aria-hidden="true" /> Já recebido {formatCurrency(Number(order.valorPago))}
          </div>
        )}
        {pendingTableItems > 0 && (
          <div className="orders-card__partial flex items-center gap-2 rounded-lg border border-koma-warning-border bg-koma-warning-bg px-2.5 py-2 text-[11px] font-semibold text-koma-warning-text">
            <Clock size={13} className="shrink-0" />
            <span>
              {pendingTableItems === 1 ? 'Outro item continua em preparo.' : `Outros ${pendingTableItems} itens continuam em preparo.`}
            </span>
          </div>
        )}
        <div className="orders-card__identity-chips">
          <span className="orders-card__state" data-state={contaPedida ? "bill" : "ready"}>{badgeText}</span>
          {smartPosState && (
            <span className={clsx('orders-card__chip', smartPosState.chipClass)}>{smartPosState.label}</span>
          )}
          {tableMovement.transferredFromMesaIds.length > 0 && (
            <span className={"orders-card__chip is-muted"}>
              <ArrowRightLeft size={12} aria-hidden="true" /> Transferida da M{tableMovement.transferredFromMesaIds.join(', M')}
            </span>
          )}
          {tableMovement.mergedMesaIds.length > 0 && (
            <span className={"orders-card__chip is-muted"}>
              <Link2 size={12} aria-hidden="true" /> Mesclada com M{tableMovement.mergedMesaIds.join(', M')}
            </span>
          )}
        </div>
        {renderCompactItemsList(order.itens, cardId, isExpanded, toggleCardExpansion, hasPrinting === false)}
        <div className="orders-card__controls">
          <button
            type="button"
            disabled={isLoading}
            onClick={(e) => { e.stopPropagation(); actions.openTablePayment(order, true); }}
            className={"orders-card__action w-full py-2 px-3 min-h-11 sm:min-h-9 font-bold text-xs sm:text-sm rounded-xl transition-all cursor-pointer uppercase tracking-wider flex items-center justify-center gap-1.5"}
          >
            {smartPosState?.blocksPayment ? (
              <><Smartphone size={13} /><span>{smartPosState.ctaLabel}</span></>
            ) : (
              <><Check size={13} /><span>Receber mesa</span></>
            )}
          </button>
          {hasPrinting !== false ? (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); actions.printConference(order); }}
              className="orders-card__icon"
              title={order.projectionScope === 'launch' ? `Reimprimir ${presentation.title}` : 'Imprimir conferência da mesa'}
              aria-label={`Imprimir conferência da ${presentation.title}`}
            >
              <CashierPrintGlyph />
            </button>
          ) : (
            <DigitalReceiptAction
              compact
              order={{
                mesaId: order.mesaId,
                identificador: presentation.title,
                itens: order.itens,
                valorPago: order.valorPago,
                clientePhone: order.clientePhone,
              }}
              restaurantConfig={restaurantConfig}
              onToast={onToast}
            />
          )}
        </div>
      </div>
    );
  };

  const renderDigitalClosing = (order: DeliveryOrderView) => {
    const cardId = `transito-${order.id}`;
    const sla = getOrderSlaData(order, nowTimestamp);
    const urgency = getCardUrgency(sla.minutes, nowTimestamp, order.scheduledFor, order.ifoodPreparationStartsAt);
    const isExpanded = !!expandedCardIds[cardId];
    const isDeliveryOrder = order.modalidade === 'delivery';
    const destination = isDeliveryOrder && order.endereco ? getCardDestination(order) : '';
    const isReadyDelivery = isDeliveryOrder && order.status === 'pronto';
    const selectedCourierId = courierSelection(order);
    const isMutating = acceptance.pendingOrderIds.has(String(order.id));
    const capability = getDigitalOrderActionCapability(order, {
      isPendingMutation: isMutating,
      selectedCourierId,
      couriersLoaded: couriers.loadState === 'loaded',
      nowTimestamp,
    });
    const badgeText = deliveryStatusLabel(order.status, order.modalidade);
    const tableBlockLabel = getDigitalOrderTableBlockLabel(order);
    const orderNumber = humanOrderNumber(order);
    return (
      <div
        key={`transito-${order.id}`}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          actions.inspectDigitalOrder(order);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            actions.inspectDigitalOrder(order);
          }
        }}
        role="button"
        tabIndex={0}
        aria-label={`${order.isQuickSale ? 'Venda rápida' : order.modalidade} pedido ${humanOrderNumber(order)}, ver detalhes, ${badgeText}`}
        className={clsx(
          'orders-card orders-card--closing text-left cursor-pointer',
          arrivals.has(`digital:${order.id}`) && 'orders-card--arrived',
          order.isQuickSale && 'orders-card--quick-sale',
          `orders-card--fulfillment-${order.modalidade}`,
          `orders-card--source-${getDigitalOrderVisualKind(order)}`,
          urgency.kind === "scheduled" ? "is-normal" : sla.borderTopClass,
          `orders-card--age-${urgency.kind}`
        )}
      >
        {renderTopIndicators(`finalization:${order.id}`, order)}
        {digitalOrderEdge(order)}
        <div className="orders-card__identity">
          {digitalOrderMark(order, orderNumber, Boolean(tableBlockLabel))}
          <div className="min-w-0">
            <strong className="orders-card__identity-title">
              {order.isQuickSale ? 'Venda rápida' : getDigitalOrderCustomerLabel(order)}
            </strong>
            {renderDigitalContact(order)}
          </div>
          <div className="orders-card__identity-side">
            <span className="orders-card__price">{formatCurrency(order.total)}</span>
            <span className={clsx('orders-card__age', urgency.kind === 'scheduled' ? 'orders-card__time is-normal' : sla.badgeClass)} data-urgency={urgency.kind}><span>{urgency.label}</span><span>{sla.label}</span></span>
          </div>
        </div>
        {Number(order.amountPaid || 0) > 0 && Number(order.amountDue || 0) > 0 && (
          <div className="orders-card__paid"><Check size={13} aria-hidden="true" /> Já recebido {formatCurrency(Number(order.amountPaid))} · Falta {formatCurrency(Number(order.amountDue))}</div>
        )}
        <div className="orders-card__identity-chips">
          {!(order.status === 'producao' && capability.action === 'mark_ready') && (
            <span className="orders-card__state" data-state={order.status}>{badgeText}</span>
          )}
          {order.firstPrintFailed && hasPrinting !== false && (
            <span className="orders-card__chip font-semibold text-koma-warning-text">Via de produção não enfileirada</span>
          )}
          {(order.scheduledFor || order.ifoodPreparationStartsAt) && (
            <span className="orders-card__chip font-semibold text-koma-warning-text">Agendado</span>
          )}
          {order.modalidade === 'delivery' && order.deliveredBy === 'marketplace' && (
            <span className="orders-card__chip">Entrega parceiro</span>
          )}
          {order.isQuickSale && (
            <span className="orders-card__chip">Balcão rápido</span>
          )}
          <span className="orders-card__payment" data-paid={Boolean(order.pago)}>{getDigitalOrderPaymentSummary(order)}</span>
        </div>
        {renderIfoodSync(order)}
        {renderScheduleWindow(order)}
        {destination && (
          <div className="orders-card__destination">
            <MapPin size={16} aria-hidden="true" />
            <span title={destination}>{destination}</span>
          </div>
        )}
        {renderCompactItemsList(order.detailItems?.length ? order.detailItems : order.itens, cardId, isExpanded, toggleCardExpansion, hasPrinting === false)}
        {renderCourierControl(order, orderNumber)}
        {isDeliveryOrder && !isReadyDelivery && order.motoboyId && (
          <span className="text-xs text-koma-subtle">Entregador: {courierName(order.motoboyId) || `#${order.motoboyId}`}</span>
        )}
        <div className="orders-card__controls">
          <button
            type="button"
            disabled={acceptance.stale || !capability.isAllowed}
            onClick={(e) => {
              e.stopPropagation();
              if (!capability.isAllowed) return;
              if (capability.action === 'dispatch') actions.dispatchDelivery(String(order.id), selectedCourierId);
              else if (capability.action === 'finalize') actions.finalizeDigitalOrder(order);
            }}
            className={"orders-card__action w-full py-2 px-3 min-h-11 sm:min-h-9 font-bold text-xs sm:text-sm rounded-xl transition-all cursor-pointer uppercase tracking-wider flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"}
          >
            <Check size={13} />
            <span>{capability.label}</span>
          </button>
          {renderDigitalReceipt(order)}
        </div>
      </div>
    );
  };

  return (
    <div inert={blocked} className={"orders-workspace flex flex-col gap-4"}>
      <h1 id="orders-heading" className="sr-only">Pedidos</h1>
      {/* ALERTA DE PAGAMENTO PENDENTE EM DINHEIRO (GARÇOM) */}
      {pagamentosPendentes.length > 0 && (
        <div className={"orders-cash-pending bg-koma-card p-4 rounded-2xl space-y-3"}>
          <div className={"orders-cash-pending__heading flex items-center gap-2"}>
            <AlertTriangle size={14} />
            <span>Confirmação de Dinheiro Pendente ({pagamentosPendentes.length})</span>
          </div>
          <div className={"grid grid-cols-1 md:grid-cols-2 gap-3"}>
            {pagamentosPendentes.map((pag) => {
              const mesaNum = pag.mesaNum;
              return (
                <div key={pag.id} className={"bg-koma-canvas border border-koma-border p-3 rounded-xl flex justify-between items-center gap-4 text-[11px] text-left"}>
                  <div>
                    <span className={"text-koma-subtle block"}>Mesa {mesaNum}</span>
                    <span className={"font-bold text-koma-foreground block"}>{formatCurrency(pag.valor)} em Dinheiro</span>
                    <span className={"text-[9.5px] text-emerald-700 dark:text-emerald-400 block font-mono"}>Garçom solicitante: {pag.nome_cliente || 'Garçom'}</span>
                  </div>
                  <div className={"flex gap-2"}>
                    <button
                      type="button"
                      onClick={() => actions.confirmCashPayment(pag)}
                      className="orders-cash-pending__confirm px-3 py-1.5 rounded-lg text-xs font-bold"
                    >
                      Confirmar recebimento
                    </button>
                    <button
                      type="button"
                      onClick={() => actions.rejectCashPayment(pag)}
                      className={"orders-cash-pending__reject px-3 py-1.5 rounded-lg text-xs transition-all cursor-pointer"}
                    >
                      Rejeitar
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Controls bar with Search Input */}
      <div className="orders-toolbar sticky top-0 z-20" data-lane-count={ordersStages.length}>
        <div role="group" aria-label="Filtrar pedidos por atendimento" className="orders-desktop-filters orders-lane-filters">
          <button type="button" className="orders-filter-button" aria-pressed={!desktopFilter} onClick={() => onFilterChange?.(null)}>
            <OrderFilterContent lane="all" label="Todos" />
          </button>
          {ordersStages.map(stage => (
            <button key={stage.id} type="button" className="orders-filter-button" aria-pressed={desktopFilter?.id === stage.id}
              onClick={() => {
                setMobileOrdersStage(stage.id);
                onFilterChange?.(desktopFilter?.id === stage.id ? null : stage.id);
              }}>
              <OrderFilterContent lane={stage.id} label={stage.label} count={stage.count} />
            </button>
          ))}
        </div>
        <div className="orders-mobile-stages orders-lane-filters" style={{ gridTemplateColumns: `repeat(${ordersStages.length}, minmax(0, 1fr))` }} role="tablist" aria-label="Filas de atendimento">
          {ordersStages.map((stage, index) => (
            <button
              key={stage.id}
              type="button"
              role="tab"
              aria-label={`${stage.label} ${stage.count}`}
              aria-selected={effectiveMobileOrdersStage === stage.id}
              tabIndex={effectiveMobileOrdersStage === stage.id ? 0 : -1}
              onClick={() => selectLane(stage.id)}
              onKeyDown={(event) => {
                let next: number;
                switch (event.key) {
                  case 'ArrowLeft': next = (index + ordersStages.length - 1) % ordersStages.length; break;
                  case 'ArrowRight': next = (index + 1) % ordersStages.length; break;
                  case 'Home': next = 0; break;
                  case 'End': next = ordersStages.length - 1; break;
                  default: return;
                }
                event.preventDefault();
                selectLane(ordersStages[next].id);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}
              className="orders-mobile-stages__button orders-filter-button"
            >
              <span className="orders-mobile-filter-label" aria-hidden="true">{stage.label}</span>
              <strong aria-hidden="true">{stage.count}</strong>
            </button>
          ))}
        </div>
        {/* Search Bar Component */}
        <div className={clsx("orders-search relative", searchQuery && "has-query")}>
          <Search aria-hidden="true" className={"pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-koma-muted"} />
          <input
            type="search"
            aria-label="Buscar pedidos"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar mesa, cliente, telefone ou item"
            className="orders-search__input"
          />
          <span className="orders-search__compact-label" aria-hidden="true">Buscar pedidos</span>
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="orders-search__clear"
              title="Limpar busca"
              aria-label="Limpar busca"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {searchQuery.trim() !== '' && (
          <span className="orders-search__result" aria-live="polite">
            <span className="orders-desktop-result">
              {desktopFilter?.cards.length ?? totalResultadosBusca} {(desktopFilter?.cards.length ?? totalResultadosBusca) === 1 ? 'resultado' : 'resultados'}
            </span>
            <span className="orders-mobile-result">
              {totalResultadosBusca} {totalResultadosBusca === 1 ? 'resultado' : 'resultados'}
            </span>
          </span>
        )}
        <div className="orders-toolbar__actions">
          {pixConferenceTrigger}
          {acceptance.state === 'error' ? (
            <button type="button" className="orders-auto-accept" onClick={acceptance.onRetry}
              aria-label="Tentar consultar o aceite automático novamente">Rever aceite</button>
          ) : (
            <label
              className="orders-auto-accept"
              data-auto-accept={autoAccept === null ? 'unknown' : String(autoAccept)}
            >
              <input
                type="checkbox"
                checked={autoAccept ?? false}
                disabled={acceptance.stale || autoAccept === null || acceptance.state === 'loading' || acceptance.state === 'saving'}
                onChange={(e) => setAutoAccept(e.target.checked)}
                className="sr-only peer"
                aria-label="Aceitar pedidos online automaticamente"
              />
              <span className="orders-switch" aria-hidden="true"><span /></span>
              <span className="orders-auto-accept__label">
                <span>Aceite<span className="orders-auto-accept__suffix"> automático</span></span>
                <small aria-live="polite">
                  {acceptance.state === 'loading'
                    ? 'Lendo…'
                    : acceptance.state === 'saving'
                      ? 'Salvando…'
                      : autoAccept
                        ? 'Ativo'
                        : 'Manual'}
                </small>
              </span>
            </label>
          )}
          {/* Bell button — opens floating drawer */}
          <button
            type="button"
            onClick={() => { setIsDrawerOpen(true); }}
            className="orders-new-orders"
            aria-haspopup="dialog"
            aria-expanded={isDrawerOpen}
            data-has-orders={deliveryOrders.length > 0}
          >
            <img src="/brand/cashier/inbox-orders-v1.svg" alt="" aria-hidden="true" width="32" height="32" />
            <span>Novos pedidos</span>
            {deliveryOrders.length > 0 && (
              <span className="orders-new-orders__count">
                {deliveryOrders.length}
              </span>
            )}
          </button>
        </div>
      </div>
      {originFilter}
      {scheduledCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-koma-warning-border bg-koma-warning-bg px-3.5 py-2 text-xs text-koma-warning-text">
          <div className="flex items-center gap-2 font-semibold" style={{ fontVariantNumeric: 'tabular-nums' }}>
            <CalendarClock size={15} className="shrink-0" aria-hidden="true" />
            <span>
              {scheduledCount === 1
                ? '1 pedido agendado ou em janela de preparo no turno'
                : `${scheduledCount} pedidos agendados ou em janela de preparo no turno`}
            </span>
          </div>
          {onToggleScheduledOnly && (
            <button
              type="button"
              aria-pressed={scheduledOnly}
              onClick={onToggleScheduledOnly}
              className="inline-flex min-h-11 items-center rounded-xl border border-koma-warning-border bg-koma-panel px-3 py-1.5 text-xs font-bold text-koma-foreground hover:bg-koma-raised cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
            >
              {scheduledOnly ? 'Ver toda a fila' : `Filtrar agendados (${scheduledCount})`}
            </button>
          )}
        </div>
      )}
      <div className="orders-workspace__scroll-region">
      {/* ── FLOATING DRAWER: Pedidos Pendentes ─────────────────────────────── */}
      {isDrawerOpen && (
        <div
          className={"fixed inset-0 z-50 flex"}
          onClick={() => setIsDrawerOpen(false)}
        >
          {/* Backdrop */}
          <div className={"absolute inset-0 bg-black/60"} />
          {/* Drawer panel */}
          <div
            className={"orders-pending-drawer relative ml-auto h-full w-full max-w-sm bg-koma-panel border-l border-koma-border flex flex-col shadow-2xl"} role="dialog" aria-modal="true" aria-label="Novos pedidos"
            onClick={e => e.stopPropagation()}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); setIsDrawerOpen(false); }
              else trapOverlayTab(event);
            }}
          >
            {/* Drawer header */}
            <div className={"flex items-center justify-between px-5 py-4 border-b border-koma-border shrink-0"}>
              <div>
                <h2 className="orders-pending-title">Novos pedidos</h2>
                <p className="orders-pending-subtitle">
                  {autoAccept && deliveryOrders.length === 0 ? 'Aceite automático ativo' : 'Confira e aceite'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className={"orders-pending-close p-1.5 rounded-lg bg-koma-raised border border-koma-border text-koma-subtle hover:text-koma-foreground cursor-pointer"} aria-label="Fechar novos pedidos" autoFocus
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
              </button>
            </div>
            {/* Drawer body */}
            <div className={"flex-1 overflow-y-auto p-4 space-y-3"}>
              {deliveryOrders.length === 0 ? (
                autoAccept ? (
                  <div
                    data-testid="orders-pending-autoaccept-notice"
                    className="flex flex-col items-center justify-center rounded-2xl border p-5 text-center space-y-2.5"
                    style={{
                      background: 'var(--koma-accent-soft)',
                      borderColor: 'var(--koma-accent-border)',
                      color: 'var(--koma-text-primary)',
                    }}
                  >
                    <CheckCircle2 size={28} style={{ color: 'var(--koma-accent-text)' }} aria-hidden="true" />
                    <p className="text-sm font-bold">Aceite automático ativo</p>
                    <p className="text-xs leading-relaxed text-koma-secondary">
                      Pedidos online elegíveis, incluindo Pix confirmado, entram direto no Kanban. O som avisa quando chegam.
                    </p>
                  </div>
                ) : (
                  <div className={"flex flex-col items-center justify-center h-40 text-koma-muted text-xs"}>
                    <Bell size={28} className={"mb-3 opacity-50"} aria-hidden="true" />
                    Nenhum pedido pendente
                  </div>
                )
              ) : (
                deliveryOrders.map((order) => (
                  <div key={order.id} className={"orders-pending-card p-4 rounded-xl space-y-3"}>
                    {digitalOrderEdge(order)}
                    <div className="orders-pending-identity">
                      {digitalOrderMark(order, humanOrderNumber(order), Boolean(getDigitalOrderAssociation(order)))}
                      <div className="orders-pending-person"><strong>{getDigitalOrderCustomerLabel(order)}</strong>
                        {order.telefone && <span>{order.telefone}</span>}
                        {getDigitalOrderAssociation(order) && <span>{getDigitalOrderAssociation(order)}</span>}
                      </div>
                      <strong className="orders-pending-total">{formatCurrency(order.total)}</strong>
                    </div>
                    {renderScheduleWindow(order)}
                    {renderCompactItemsList(order.detailItems?.length ? order.detailItems : order.itens, `pending-${order.id}`, true, toggleCardExpansion, false, false)}
                    {order.endereco && (
                      <span className={"text-[10px] text-koma-subtle flex items-start gap-1"}>
                        <MapPin size={11} className={"shrink-0 text-emerald-600 dark:text-emerald-300/80 mt-0.5"} />
                        <span>{order.endereco}</span>
                      </span>
                    )}
                    {(order.paymentMethod || order.partner === 'ifood') && (
                      <div className="orders-pending-payment" aria-label="Pagamento do pedido">
                        {order.paymentMethod && <CheckoutPaymentArt method={isCashPayment(order.paymentMethod) ? 'dinheiro' : order.paymentMethod.toLowerCase().includes('pix') ? 'pix' : 'cartao_credito'} />}
                        <span>{getDigitalOrderPaymentSummary(order)}</span>
                      </div>
                    )}
                    <div className={"flex gap-2 pt-1"}>
                      <button
                        type="button"
                        onClick={() => actions.acceptDigitalOrder(order)}
                        disabled={acceptance.stale || pendingOrderIds.has(String(order.id))}
                        className="orders-pending-card__accept"
                      >
                        <Check size={16} aria-hidden="true" />
                        {pendingOrderIds.has(String(order.id)) ? 'Aguarde…' : 'Aceitar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => actions.rejectDigitalOrder(order)}
                        disabled={acceptance.stale || pendingOrderIds.has(String(order.id))}
                        className="orders-pending-card__reject"
                      >
                        Recusar
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {/* Kanban operacional universal: mesas, pedidos online e finalização. */}
      <div
        className={clsx("orders-board flex-1 gap-3 pb-3", withoutSalon && "orders-board--without-salon")}
        style={ordersBoardStyle}
      >
        {channelLanes.map(lane => (
          <section key={lane.id} aria-label={lane.title} className={clsx('orders-column flex flex-col overflow-hidden',
            'orders-column--' + lane.id, desktopFilter && lane.id !== desktopFilter.id && 'is-desktop-filtered', lane.cards.some(entry => entry.kind === 'finalization' && arrivals.has(`digital:${entry.card.id}`)) && 'orders-column--arrived', effectiveMobileOrdersStage === lane.id && 'is-mobile-active')}>
            <CashierColumnHeader kind={lane.id} title={lane.title} count={lane.count} />
            <div className="orders-column__body p-2.5 sm:p-3 flex-1 overflow-y-auto space-y-2.5">
              {lane.cards.map(entry => {
                switch (entry.kind) {
                  case 'salon': return renderTableProduction(entry.card);
                  case 'closing': return renderTableClosing(entry.card);
                  case 'digital': return renderDigitalProduction(entry.card);
                  case 'finalization': return renderDigitalClosing(entry.card);
                }
              })}
              {lane.count === 0 && <KomaCompactEmptyState titleAs="p" className="orders-empty-state"
                icon={<img width="40" height="40" alt="" src={lane.id === 'delivery' ? '/brand/cashier/detail-delivery-v2.svg' : '/brand/cashier/salon-empty-v1.svg'} />}
                title={searchQuery ? 'Nenhum resultado para a busca' : 'Nenhum pedido nesta fila'} />}
            </div>
          </section>
        ))}
      </div>
      </div>
    </div>
  );
}
