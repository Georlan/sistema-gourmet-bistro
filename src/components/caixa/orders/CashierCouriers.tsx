import { CalendarClock, Users } from 'lucide-react';
import { BoardLane, BoardSearch, BoardSync, FulfillmentTicket, matchesSearch } from './FulfillmentBoard';
import { useIdleReconciliation } from '../realtime/useIdleReconciliation';
import { useCallback, useMemo, useRef, useState } from 'react';

import { getDigitalOrderActionCapability } from '../../../domain/cashierOrderProjection';
import { formatBackendDateTime, localCalendarDate, parseBackendTimestamp } from '../../../utils/dateTime';
import type { useCashierOrders } from './useCashierOrders';
import type { DeliveryOrderView } from './cashierWorkspaceTypes';
import { bucketCourierDeliveryOrders } from './deliveryOrderProjection';
import { getDigitalOrderPaymentSummary, getDigitalOrderSourceLabel } from './digitalOrderPresentation';

type BoundaryProps = Pick<
  ReturnType<typeof useCashierOrders>,
  | 'deliveryOrders'
  | 'deliveryOrdersLoadState'
  | 'selectedMotoboys'
  | 'setSelectedMotoboys'
  | 'motoboys'
  | 'motoboysLoadState'
  | 'handleDespacharKanban'
  | 'handleAcceptPendingDeliveryOrder'
  | 'handleRejectPendingDeliveryOrder'
  | 'handleAdvanceDigitalOrder'
  | 'openDeliveryOrderDetails'
> & {
  query: string;
  setQuery: (value: string) => void;
  activeSubTab: string;
  hasDeliverySnapshot?: boolean;
  onRetry?: () => void;
  isWsConnected?: boolean;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  now: number;
  handleFinalizarPedido: (orderId: string) => Promise<boolean>;
  onRequestCourierReassignment: (order: DeliveryOrderView) => void;
  onRequestFulfillmentConversion: (order: DeliveryOrderView) => void;
  onOpenCourierTeam?: () => void;
};

type CompletedDeliveryApiOrder = {
  id: string;
  identificador?: string | null;
  numero_pedido?: number | null;
  delivery_telefone?: string | null;
  delivery_endereco?: string | null;
  delivery_taxa?: number | null;
  delivery_forma_pagamento?: string | null;
  delivery_troco_para?: number | null;
  motoboy_id?: number | null;
  fechado_em?: string | null;
  valor_pago?: number | null;
  itens?: Array<{
    status?: string | null;
    preco_unit?: number | null;
    preco?: number | null;
    nome?: string | null;
    produto?: { nome?: string | null } | null;
  }>;
};

const money = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value || 0);

const clock = (raw?: string | null) => {
  const date = parseBackendTimestamp(raw);
  return date ? date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—';
};

const completedTotal = (order: CompletedDeliveryApiOrder) => {
  const itemTotal = (order.itens || [])
    .filter((item) => item.status !== 'cancelado')
    .reduce((sum, item) => sum + Number(item.preco_unit ?? item.preco ?? 0), 0);
  return itemTotal + Number(order.delivery_taxa || 0);
};

/** Delivery operational queue; courier registration lives in Equipe -> Entregadores. */
export function CashierCouriers({
  query, setQuery, activeSubTab, hasDeliverySnapshot, onRetry,
  isWsConnected = false,
  deliveryOrders,
  deliveryOrdersLoadState,
  selectedMotoboys,
  setSelectedMotoboys,
  motoboys,
  motoboysLoadState,
  handleDespacharKanban,
  handleFinalizarPedido,
  handleAcceptPendingDeliveryOrder,
  handleRejectPendingDeliveryOrder,
  handleAdvanceDigitalOrder,
  openDeliveryOrderDetails,
  apiBaseUrl,
  authHeaders,
  now,
  onRequestCourierReassignment,
  onRequestFulfillmentConversion,
  onOpenCourierTeam,
}: BoundaryProps) {
  const courierBuckets = useMemo(
    () => bucketCourierDeliveryOrders(deliveryOrders),
    [deliveryOrders],
  );
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [scheduledOnly, setScheduledOnly] = useState(false);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const [completedRecent, setCompletedRecent] = useState<CompletedDeliveryApiOrder[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState(false);

  const isDeliveriesTab = activeSubTab === 'entregas' || activeSubTab === 'entregadores';

  const courierName = (motoboyId?: number | null) => {
    if (!motoboyId) return null;
    return motoboys.find((motoboy) => Number(motoboy.id) === Number(motoboyId))?.nome || null;
  };

  const authHeadersRef = useRef(authHeaders);
  authHeadersRef.current = authHeaders;

  const refreshCompleted = useCallback(async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/comandas/delivery/entregas/concluidas-recentes`, {
        headers: authHeadersRef.current,
      });
      if (!response.ok) throw new Error('delivery-history');
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error('invalid-history');
      setCompletedRecent(payload);
      setHistoryLoaded(true);
      setHistoryError(false);
    } catch {
      setHistoryError(true);
    }
  }, [apiBaseUrl, authHeaders.Authorization]);

  useIdleReconciliation({
    enabled: historyOpen && isDeliveriesTab,
    isWsConnected,
    eventName: 'koma_orders_updated',
    refresh: refreshCompleted,
  });

  const completedToday = useMemo(() => {
    const today = localCalendarDate(new Date(now));
    return completedRecent.filter((order) => {
      const closedAt = parseBackendTimestamp(order.fechado_em);
      return Boolean(closedAt && localCalendarDate(closedAt) === today);
    });
  }, [completedRecent, now]);

  const shiftSettlementSummary = useMemo(() => {
    const unpaidInRoute = courierBuckets.inTransit.filter((order) => !order.pago);
    const awaitingSettlement = courierBuckets.awaitingPayment;
    const inRouteAmount = unpaidInRoute.reduce((sum, order) => sum + Math.max(0, Number(order.amountDue ?? order.total) || 0), 0);
    const awaitingAmount = awaitingSettlement.reduce((sum, order) => sum + Math.max(0, Number(order.amountDue ?? order.total) || 0), 0);
    return {
      inRouteCount: unpaidInRoute.length,
      inRouteAmount,
      awaitingCount: awaitingSettlement.length,
      awaitingAmount,
    };
  }, [courierBuckets.awaitingPayment, courierBuckets.inTransit]);

  const scheduledCount = useMemo(
    () => [
      ...courierBuckets.preparing,
      ...courierBuckets.ready,
      ...courierBuckets.inTransit,
      ...courierBuckets.awaitingPayment,
    ].filter((order) => Boolean(order.scheduledFor || order.ifoodPreparationStartsAt)).length,
    [courierBuckets.awaitingPayment, courierBuckets.inTransit, courierBuckets.preparing, courierBuckets.ready],
  );
  const effectiveScheduledOnly = scheduledOnly && scheduledCount > 0;

  if (!isDeliveriesTab) return null;

  const setPending = (orderId: string, pending: boolean) => {
    const next = new Set(pendingIdsRef.current);
    if (pending) next.add(orderId);
    else next.delete(orderId);
    pendingIdsRef.current = next;
    setPendingIds(next);
  };

  const runOrderAction = async (orderId: string, action: () => Promise<unknown> | unknown) => {
    if (pendingIdsRef.current.has(orderId)) return;
    setPending(orderId, true);
    try {
      await action();
    } finally {
      setPending(orderId, false);
    }
  };

  const renderCourierSelect = (order: DeliveryOrderView, label: string) => {
    const selectedId = selectedMotoboys[order.id] || (order.motoboyId ? String(order.motoboyId) : '');
    return (
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-koma-secondary">
        {label}
        <select
          aria-label={`Entregador do pedido ${order.numeroPedido || order.id}`}
          value={selectedId}
          disabled={motoboysLoadState !== 'loaded' || pendingIds.has(order.id)}
          onChange={(event) => setSelectedMotoboys((current) => ({
            ...current,
            [order.id]: event.target.value,
          }))}
          className="min-h-11 rounded-xl border border-koma-border bg-koma-card px-3 text-sm font-semibold text-koma-foreground outline-none focus:border-emerald-500/60 disabled:opacity-60"
        >
          <option value="">
            {motoboysLoadState === 'error' ? 'Falha ao carregar entregadores' : motoboysLoadState === 'loaded' ? 'Selecionar entregador...' : 'Sincronizando entregadores...'}
          </option>
          {motoboys
            .filter((motoboy) => motoboy.ativo || String(motoboy.id) === selectedId)
            .map((motoboy) => (
              <option key={motoboy.id} value={motoboy.id}>
                {motoboy.nome}{!motoboy.ativo ? ' (Inativo)' : ''}
              </option>
            ))}
        </select>
      </label>
    );
  };

  const snapshot = hasDeliverySnapshot ?? (deliveryOrdersLoadState === 'loaded' || deliveryOrders.length > 0);
  const visible = (orders: DeliveryOrderView[]) => orders.filter(order => (
    (!effectiveScheduledOnly || Boolean(order.scheduledFor || order.ifoodPreparationStartsAt))
    && matchesSearch(query, [
      order.numeroPedido, order.id, order.cliente, order.telefone, order.itens, order.endereco, courierName(order.motoboyId),
    ])
  ));
  const stages = [
    { title: 'Aguardando e em preparo', kind: 'digital', rows: courierBuckets.preparing, empty: 'Nenhuma entrega aguardando preparo.' },
    { title: 'Prontos para sair', kind: 'closing', rows: courierBuckets.ready, empty: 'Nenhuma entrega aguardando saída.' },
    { title: 'Em rota', kind: 'salon', rows: courierBuckets.inTransit, empty: 'Nenhum pedido em rota.' },
  ] as const;
  const renderTicket = (order: DeliveryOrderView) => {
    const pending = pendingIds.has(order.id);
    const acceptance = order.status === 'analise' || order.status === 'pendente';
    const transit = order.status === 'transito';
    const delivered = order.status === 'finalizado';
    const ready = order.status === 'pronto';
    const isMarketplaceDelivery = order.deliveredBy === 'marketplace';
    const motoboyId = selectedMotoboys[order.id] || (order.motoboyId ? String(order.motoboyId) : '');
    const capability = getDigitalOrderActionCapability(order, {
      isPendingMutation: pending,
      selectedCourierId: motoboyId,
      couriersLoaded: motoboysLoadState === 'loaded',
      nowTimestamp: now,
    });
    const waitingPrepWindow = capability.action === 'start_preparation' && !capability.isAllowed;
    const status = delivered ? 'Entregue · falta receber' : transit ? 'Em rota' : ready ? 'Pronto' : acceptance ? 'Aguardando aceite' : order.status === 'aceito' ? 'Aceito · aguardando preparo' : 'Em preparo';
    const sourceLabel = getDigitalOrderSourceLabel(order);
    const hasMetaDetails = transit || delivered || isMarketplaceDelivery || Boolean(order.scheduledFor || order.ifoodPreparationStartsAt);

    return <FulfillmentTicket key={order.id} order={order} status={status} customer={order.cliente} payment={getDigitalOrderPaymentSummary(order)}
      meta={hasMetaDetails ? (
        <div className="space-y-1.5">
          {(transit || delivered || isMarketplaceDelivery) && (
            <p className="fulfillment-meta">
              {isMarketplaceDelivery
                ? `${sourceLabel} · Entrega pelo parceiro`
                : `Entregador: ${courierName(order.motoboyId) || (order.motoboyId ? `#${order.motoboyId}` : 'não identificado')}`}
            </p>
          )}
          {(order.scheduledFor || order.ifoodPreparationStartsAt) && (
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
          )}
        </div>
      ) : undefined}>
      {ready && !isMarketplaceDelivery && renderCourierSelect(order, 'Entregador')}
      <button type="button" onClick={() => openDeliveryOrderDetails(order)}>Ver pedido</button>
      {!transit && !delivered && <button type="button" disabled={pending} onClick={() => onRequestFulfillmentConversion(order)}>Alterar para retirada</button>}
      {transit && !isMarketplaceDelivery && <button type="button" disabled={pending} onClick={() => onRequestCourierReassignment(order)}>Trocar entregador</button>}
      {acceptance && <button type="button" disabled={pending} onClick={() => void runOrderAction(order.id, () => handleRejectPendingDeliveryOrder(order))}>Recusar</button>}
      {transit || delivered ? <button type="button" className="primary" disabled={pending} onClick={() => void runOrderAction(order.id, () => handleFinalizarPedido(order.id))}>{delivered ? 'Receber saldo' : order.pago ? 'Marcar entregue' : 'Receber e marcar entregue'}</button>
       : ready ? (
         isMarketplaceDelivery ? (
           <button type="button" className="primary" disabled={pending} onClick={() => void runOrderAction(order.id, () => handleDespacharKanban(order.id, ''))}>
             {pending ? 'Despachando…' : 'Entregar ao parceiro'}
           </button>
         ) : (
           <button type="button" className="primary" disabled={pending || !motoboyId || motoboysLoadState !== 'loaded'} onClick={() => void runOrderAction(order.id, () => handleDespacharKanban(order.id, motoboyId))}>Despachar pedido</button>
         )
       )
       : (
         <button type="button" className="primary" disabled={pending || waitingPrepWindow} title={waitingPrepWindow ? capability.disabledReason : undefined} onClick={() => void runOrderAction(order.id, () => acceptance ? handleAcceptPendingDeliveryOrder(order) : handleAdvanceDigitalOrder(order))}>
           {waitingPrepWindow ? (capability.disabledReason || 'Aguarde o horário de preparo') : acceptance ? 'Aceitar pedido' : 'Marcar como pronto'}
         </button>
       )}
    </FulfillmentTicket>;
  };
  const completedVisible = completedToday.filter(order => matchesSearch(query, [
    order.identificador, order.numero_pedido, order.id, order.delivery_endereco, order.delivery_telefone,
    courierName(order.motoboy_id), ...(order.itens || []).map(item => item.produto?.nome || item.nome),
  ]));
  const balances = visible(courierBuckets.awaitingPayment);
  return <div className="fulfillment-board" id="cashier-deliveries-workspace">
    <BoardSearch title="Entregas do turno" query={query} onChange={setQuery} placeholder="Buscar pedido, cliente, endereço ou entregador" />
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-koma-border bg-koma-panel px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-koma-secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {shiftSettlementSummary.awaitingCount > 0 ? (
          <span className="font-semibold text-koma-warning-text">
            Entregues a acertar: {shiftSettlementSummary.awaitingCount} ({money(shiftSettlementSummary.awaitingAmount)})
          </span>
        ) : null}
        {shiftSettlementSummary.inRouteCount > 0 ? (
          <span>
            Em rota a cobrar: <strong className="text-koma-foreground">{shiftSettlementSummary.inRouteCount}</strong> ({money(shiftSettlementSummary.inRouteAmount)})
          </span>
        ) : null}
        {shiftSettlementSummary.awaitingCount === 0 && shiftSettlementSummary.inRouteCount === 0 ? (
          <span>Sem pendências de acerto de entrega no turno.</span>
        ) : null}
        {scheduledCount > 0 && (
          <span className="inline-flex items-center gap-1.5 font-semibold text-koma-warning-text">
            <CalendarClock size={14} aria-hidden="true" />
            <span>{scheduledCount} agendada(s)</span>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {scheduledCount > 0 && (
          <button
            type="button"
            aria-pressed={effectiveScheduledOnly}
            onClick={() => setScheduledOnly((current) => !current)}
            className="inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-semibold text-koma-secondary transition-colors hover:bg-koma-raised hover:text-koma-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] cursor-pointer"
          >
            {effectiveScheduledOnly ? 'Ver todas' : 'Filtrar agendadas'}
          </button>
        )}
        {onOpenCourierTeam && (
          <button
            type="button"
            onClick={onOpenCourierTeam}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-semibold text-koma-secondary transition-colors hover:bg-koma-raised hover:text-koma-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] cursor-pointer"
          >
            <Users size={14} aria-hidden="true" />
            <span>Gerenciar entregadores</span>
          </button>
        )}
      </div>
    </div>
    <BoardSync snapshot={snapshot} state={deliveryOrdersLoadState} label="entregas" retry={onRetry} />
    {snapshot && <>
      <div className="fulfillment-lanes">{stages.map(stage => {
        const rows = visible(stage.rows);
        return <BoardLane key={stage.title} title={stage.title} kind={stage.kind} count={rows.length} empty={query ? 'Nenhum resultado nesta etapa.' : stage.empty}>{rows.map(renderTicket)}</BoardLane>;
      })}</div>
      {balances.length > 0 && <BoardLane title="Entregues a receber" kind="closing" count={balances.length} empty="">{balances.map(renderTicket)}</BoardLane>}
    </>}
    <details className="fulfillment-history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>Entregas concluídas hoje {historyOpen && historyLoaded && ` · ${completedVisible.length}`}</summary>
      {!historyLoaded && !historyError && <p role="status">Buscando histórico…</p>}
      {historyError && (
        <div className="mb-3 rounded-xl border border-koma-warning-border bg-koma-warning-bg px-3 py-2 text-sm text-koma-warning-text">
          Não foi possível atualizar o histórico agora. As entregas ativas continuam disponíveis normalmente.
        </div>
      )}

      {historyLoaded && completedVisible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-koma-border py-9 text-center text-sm text-koma-muted">
          Nenhuma entrega concluída hoje.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {completedVisible.map((order) => (
            <article key={order.id} className="rounded-xl border border-koma-border bg-koma-panel/45 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <strong className="text-sm text-koma-foreground">Pedido {order.numero_pedido ? `#${order.numero_pedido}` : order.id}</strong>
                  <p className="mt-1 text-sm font-bold text-koma-secondary">
                    {order.identificador || 'Cliente sem nome'}{order.delivery_telefone ? ` · ${order.delivery_telefone}` : ''}
                  </p>
                  <p className="mt-1 truncate text-sm text-koma-muted">{order.delivery_endereco || 'Endereço não informado'}</p>
                  {order.motoboy_id && (
                    <p className="mt-1 text-sm text-koma-muted">Entregador: {courierName(order.motoboy_id) || `#${order.motoboy_id}`}</p>
                  )}
                </div>
                <div className="shrink-0 text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  <span className="block text-sm font-extrabold uppercase text-koma-success-text">Entregue</span>
                  <span className="mt-1 block font-mono text-sm text-koma-muted">{clock(order.fechado_em)}</span>
                  <span className="mt-1 block text-sm font-bold text-koma-foreground">{money(completedTotal(order))}</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </details>
  </div>;
}
