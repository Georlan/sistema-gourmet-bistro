import { createPrintActionRequests, postOrderReprint } from '../../../utils/printActionRequest';
import { createCoalescedRefresh } from '../../../utils/coalescedRefresh';
import { confirmKdsBatch, KDS_READY_BATCH_LIMIT } from '../kitchen/confirmKdsBatch';
import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { orderUpdateAffects } from '../../../utils/orderUpdate';
import React, { useEffect, useRef, useState } from 'react';
import { deriveProductionState } from '../../../domain/operationalState';
import { describeTableOrders } from '../../../domain/tableReadModel';
import type { Order } from '../../../types';
import type { CaixaPanelProps, CashierNotice } from '../cashierContracts';
import type { CashierTableCard, DeliveryOrderView } from '../orders/cashierWorkspaceTypes';
import {
  projectApiComandaToDeliveryView,
  isPendingDeliveryComanda,
  readActiveDeliveryStatus,
  reconcileDeliveryOrderAfterStatus,
} from './deliveryOrderProjection';
import {
  getDigitalOrderActionCapability,
  getCashierTableCustomerContext,
  isCashierTableOrder,
} from '../../../domain/cashierOrderProjection';

type Props = Pick<
  CaixaPanelProps,
  'initialDigitalSnapshot' | 'orders' | 'apiBaseUrl' | 'authHeaders' | 'onRefreshOrders' | 'onOptimisticUpdateItemStatus'
> & {
  nowTimestamp: number;
  reconcileDigital: boolean;
  showToast: CashierNotice;
  isLoading: boolean;
  setIsLoading: (value: boolean) => void;
};

type PendingDeliveryMutation = {
  status?: DeliveryOrderView['status'];
  requestId: number;
};

type PendingCourierAssignment = {
  value: string;
  previous: string;
  requestId: number;
};

/** Owns orders state, effects and actions; composition supplies only cross-feature dependencies. */
export function useCashierOrders({
  nowTimestamp,
  reconcileDigital,
  initialDigitalSnapshot,
  orders,
  apiBaseUrl,
  authHeaders,
  onRefreshOrders,
  onOptimisticUpdateItemStatus,
  showToast,
  isLoading,
  setIsLoading,
}: Props) {
  const [orderReprintRequests] = useState(createPrintActionRequests);
  const [selectedKanbanOrder, setSelectedKanbanOrder] = useState<any>(null);
  // An ACK from a previous operator/tenant must not mutate the new snapshot.
  const kitchenAuthScopeRef = useRef(authHeaders.Authorization);
  kitchenAuthScopeRef.current = authHeaders.Authorization;
  const tableReadyPendingRef = useRef(false);

  const [cancelConsumptionTarget, setCancelConsumptionTarget] = useState<{
    scope: 'order' | 'table' | 'digital';
    intent?: 'reject' | 'cancel';
    ifood?: boolean;
    mesaId: number;
    orderId?: string;
    comandas: number;
    itens: number;
    total: number;
    valorPago?: number;
    itemIds: string[];
  } | null>(null);

  const [cancelTableReason, setCancelTableReason] = useState('');
  const [isCancellingTable, setIsCancellingTable] = useState(false);
  const [tableTransferTargetId, setTableTransferTargetId] = useState('');
  const [isTransferringTable, setIsTransferringTable] = useState(false);

  const openCancelTableConfirmation = (mesaId: number) => {
    const tableOrders = orders.filter((order) => Number(order.mesaId) === Number(mesaId));
    const activeItems = tableOrders
      .flatMap((order) => order.itens || [])
      .filter((item) => (item.status as string) !== 'cancelado');
    setCancelConsumptionTarget({
      scope: 'table',
      intent: 'cancel',
      mesaId,
      comandas: tableOrders.length,
      itens: activeItems.length,
      total: activeItems.reduce((sum, item) => sum + (Number(item.preco) || 0), 0),
      valorPago: tableOrders.reduce((sum, order) => sum + (Number(order.valorPago) || 0), 0),
      itemIds: activeItems.map((item) => String(item.id)).filter(Boolean),
    });
    setCancelTableReason('');
    setSelectedKanbanOrder(null);
  };

  const openCancelOrderConfirmation = (order: any, intent: 'reject' | 'cancel' = 'cancel') => {
    let rawItems = Array.isArray(order?.itens)
      ? order.itens
      : Array.isArray(order?.detailItems)
        ? order.detailItems
        : [];
    let activeItems = rawItems.filter(
      (item: any) => String(item?.status || '').toLowerCase() !== 'cancelado' && item?.id
    );
    const mesaId = Number(order?.mesaId || 0);
    if (activeItems.length === 0 && mesaId > 0 && Array.isArray(orders)) {
      const fallbackItems = orders
        .filter((o: any) => Number(o?.mesaId) === mesaId && !o?.fechada)
        .flatMap((o: any) => o?.itens || [])
        .filter((item: any) => String(item?.status || '').toLowerCase() !== 'cancelado' && item?.id);
      if (fallbackItems.length > 0) {
        activeItems = fallbackItems;
      }
    }
    const hasTable = mesaId > 0;
    const isTraditionalTableOrder = hasTable && isCashierTableOrder({
      ...order,
      tipo: order?.tipo || order?.modalidade,
    });
    const isDigitalOrder = !isTraditionalTableOrder;
    const comandaIds = new Set(
      activeItems.map((item: any) => String(item.comandaId || order.comandaId || order.id)).filter(Boolean)
    );
    setCancelConsumptionTarget({
      scope: isDigitalOrder ? 'digital' : 'order',
      intent: isDigitalOrder ? intent : 'cancel',
      ifood: isDigitalOrder && (order.partner === 'ifood' || order.sourceChannel === 'ifood'),
      mesaId,
      orderId: isDigitalOrder ? String(order.id || order.comandaId || '') : undefined,
      comandas: isDigitalOrder ? 1 : comandaIds.size,
      itens: activeItems.length || Number(order.quantidadeItens || 0),
      total: Number(order.total) || activeItems.reduce((sum: number, item: any) => sum + (Number(item.preco_unit || item.preco || 0)), 0),
      itemIds: activeItems.map((item: any) => String(item.id)),
    });
    setCancelTableReason('');
    setSelectedKanbanOrder(null);
  };

  const handleCancelTableConsumption = async ({
    blockCustomer = false,
    blockDurationHours = null,
  }: {
    blockCustomer?: boolean;
    blockDurationHours?: 24 | 168 | 720 | null;
  } = {}) => {
    if (!cancelConsumptionTarget || cancelTableReason.trim().length < 3 || isCancellingTable) return;
    const rejectionId = cancelConsumptionTarget.scope === 'digital' ? String(cancelConsumptionTarget.orderId || '') : '';
    if (rejectionId && pendingDeliveryMutationRef.current[rejectionId]) return;
    setIsCancellingTable(true);
    if (rejectionId) {
      pendingDeliveryMutationRef.current[rejectionId] = { requestId: ++deliveryMutationSequenceRef.current };
      deliveryOrdersRequestRef.current += 1;
      setPendingDeliveryOrderIds((current) => new Set(current).add(rejectionId));
    }
    try {
      const isOrderScope = cancelConsumptionTarget.scope === 'order';
      const isDigitalScope = cancelConsumptionTarget.scope === 'digital';
      const isPendingRejection = isDigitalScope && cancelConsumptionTarget.intent === 'reject';
      const response = isDigitalScope
        ? await fetch(
            isPendingRejection
              ? `${apiBaseUrl}/api/online-orders/orders/${encodeURIComponent(cancelConsumptionTarget.orderId || '')}/reject`
              : `${apiBaseUrl}/comandas/${encodeURIComponent(cancelConsumptionTarget.orderId || '')}/delivery/status?status_novo=recusado`,
            {
              method: isPendingRejection ? 'POST' : 'PUT',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reason: cancelTableReason.trim(),
                block_customer: Boolean(isPendingRejection && blockCustomer),
                block_duration_hours: isPendingRejection && blockCustomer ? blockDurationHours : null,
              }),
            }
          )
        : await fetch(
            `${apiBaseUrl}/mesas/${cancelConsumptionTarget.mesaId}/${isOrderScope ? 'cancelar-itens' : 'cancelar-consumo'}`,
            {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                motivo: cancelTableReason.trim(),
                ...(isOrderScope ? { item_ids: cancelConsumptionTarget.itemIds } : {}),
              }),
            }
          );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409 && isDigitalScope) {
          setCancelConsumptionTarget(null);
          setCancelTableReason('');
          void onRefreshOrders();
        }
        throw new Error(typeof data?.detail === 'string' ? data.detail : data?.detail?.message || 'Não foi possível cancelar o pedido.');
      }

      const cancelledOrderId = cancelConsumptionTarget.orderId;
      const digitalIntent = cancelConsumptionTarget.intent || 'cancel';
      const customerWasBlocked = Boolean(data?.customer_block_id);
      setCancelConsumptionTarget(null);
      setCancelTableReason('');
      if (isDigitalScope) {
        setDeliveryOrders((current) => current.filter((order) => String(order.id) !== String(cancelledOrderId)));
        setPendingAcceptanceOrders((current) => current.filter((order) => String(order.id) !== String(cancelledOrderId)));
        void onRefreshOrders();
        window.dispatchEvent(new Event('koma_orders_updated'));
        if (digitalIntent === 'reject') {
          if (pendingAcceptanceOrders.length <= 1) {
            setIsDrawerOpen(false);
          }
          showToast(
            customerWasBlocked
              ? 'Pedido recusado, motivo enviado ao cliente e novos pedidos deste cliente bloqueados.'
              : 'Pedido recusado e motivo enviado ao cliente.',
            'success'
          );
        } else {
          showToast('Pedido cancelado e removido da operação ativa.', 'success');
        }
      } else {
        await onRefreshOrders();
        window.dispatchEvent(new Event('koma_orders_updated'));
        const manualPaymentsPreserved = Number(data?.pagamentos_manuais_preservados || 0);
        const manualPaymentsValue = Number(data?.valor_pagamentos_preservados || 0);
        const paidValuePreserved = Number(data?.valor_pago_preservado || 0);
        const pendingPaymentsCancelled = Number(data?.pagamentos_pendentes_cancelados || 0);
        showToast(
          isOrderScope
            ? `${data.itens_cancelados} item(ns) deste pedido cancelado(s).${data.mesa_liberada ? ` Mesa ${data.mesa_id} liberada.` : ' Os demais pedidos da mesa foram preservados.'}`
            : manualPaymentsPreserved > 0 || paidValuePreserved > 0
              ? `Mesa ${data.mesa_id} liberada. ${data.itens_cancelados} item(ns) cancelado(s). R$ ${Math.max(manualPaymentsValue, paidValuePreserved).toFixed(2).replace('.', ',')} já recebido(s) preservado(s); o restante não foi marcado como pago.${pendingPaymentsCancelled > 0 ? ` ${pendingPaymentsCancelled} pagamento(s) pendente(s) cancelado(s).` : ''}`
              : `Mesa ${data.mesa_id} liberada. ${data.itens_cancelados} item(ns) cancelado(s), sem lançamento no caixa.`,
          'success'
        );
      }
    } catch (error: any) {
      showToast(error?.message || 'Não foi possível cancelar o pedido.', 'error');
    } finally {
      if (rejectionId) {
        delete pendingDeliveryMutationRef.current[rejectionId];
        deliveryOrdersRequestRef.current += 1;
        setPendingDeliveryOrderIds((current) => {
          const next = new Set(current);
          next.delete(rejectionId);
          return next;
        });
        void fetchDeliveryOrders();
      }
      setIsCancellingTable(false);
    }
  };

  const handleTransferTableFromSalon = async (order: any) => {
    const sourceMesaId = Number(order?.mesaId || 0);
    const targetMesaId = Number(tableTransferTargetId || 0);
    const primaryComandaId = String(order?.comandaId || order?.id || '');
    if (!sourceMesaId || !targetMesaId || !primaryComandaId || isTransferringTable) return;
    setIsTransferringTable(true);
    try {
      const response = await fetch(`${apiBaseUrl}/comandas/${primaryComandaId}/transferir/${targetMesaId}`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) {
          setTableTransferTargetId('');
          // A concorrência pode ter alterado as mesas desde a seleção.
          // Preserve a explicação do conflito mesmo se a atualização falhar.
          try { await onRefreshOrders(); } catch { /* a próxima atualização pode recuperar */ }
        }
        throw new Error(data?.detail || 'Não foi possível transferir a mesa.');
      }
      setSelectedKanbanOrder(null);
      setTableTransferTargetId('');
      await onRefreshOrders();
      showToast(`Mesa ${sourceMesaId} transferida para a Mesa ${targetMesaId}.`, 'success');
    } catch (error: any) {
      showToast(error?.message || 'Não foi possível transferir a mesa.', 'error');
    } finally {
      setIsTransferringTable(false);
    }
  };

  const getTableMovementContext = (order: Order | any) => {
    const mesaId = Number(order?.mesaId || 0);
    if (mesaId <= 0) {
      return {
        mergedMesaIds: [] as number[],
        transferredFromMesaIds: [] as number[],
      };
    }

    const relatedOrders = (orders || []).filter((candidate) => {
      const normalizedType = String(candidate.tipo || '').toLowerCase();
      return (
        Number(candidate.mesaId) === mesaId &&
        !(candidate as any).fechada &&
        !['delivery', 'entrega', 'retirada'].includes(normalizedType)
      );
    });
    const movementSources = relatedOrders.length > 0 ? relatedOrders : [order];
    const mergedMesaIds = Array.from(
      new Set(
        movementSources
          .map((candidate) => Number(candidate.mesaOrigemId || 0))
          .filter((originId) => originId > 0 && originId !== mesaId)
      )
    ).sort((a, b) => a - b);
    const transferredFromMesaIds = Array.from(
      new Set(
        movementSources
          .map((candidate) => Number(candidate.mesaTransferidaDe || 0))
          .filter((originId) => originId > 0 && originId !== mesaId)
      )
    ).sort((a, b) => a - b);

    return { mergedMesaIds, transferredFromMesaIds };
  };

  const [deliveryOrders, setDeliveryOrders] = useState<DeliveryOrderView[]>(() => (initialDigitalSnapshot?.active || []).map(projectApiComandaToDeliveryView).filter((row): row is DeliveryOrderView => row !== null));
  const [pendingAcceptanceOrders, setPendingAcceptanceOrdersState] = useState<DeliveryOrderView[]>(() => (initialDigitalSnapshot?.pending || []).map(projectApiComandaToDeliveryView).filter((row): row is DeliveryOrderView => row !== null));
  const pendingAcceptanceOrdersRef = useRef<DeliveryOrderView[]>(pendingAcceptanceOrders);
  const setPendingAcceptanceOrders: React.Dispatch<React.SetStateAction<DeliveryOrderView[]>> = (update) => {
    const current = pendingAcceptanceOrdersRef.current;
    const next = typeof update === 'function' ? update(current) : update;
    pendingAcceptanceOrdersRef.current = next;
    setPendingAcceptanceOrdersState(next);
  };
  const [hasDeliverySnapshot, setHasDeliverySnapshot] = useState(Boolean(initialDigitalSnapshot));
  const [deliveryOrdersLoadState, setDeliveryOrdersLoadState] = useState<'loading' | 'loaded' | 'error'>(initialDigitalSnapshot ? 'loaded' : 'loading');
  const [pendingDeliveryOrderIds, setPendingDeliveryOrderIds] = useState<ReadonlySet<string>>(new Set());
  const deliveryOrdersRequestRef = useRef(0);
  const pendingDeliveryMutationRef = useRef<Record<string, PendingDeliveryMutation>>({});
  const deliveryMutationSequenceRef = useRef(0);

  // The dedicated server projection owns this queue. The shared Caixa snapshot
  // may be older than a confirmed acceptance and must never reinsert its rows.

  const [motoboys, setMotoboys] = useState<any[]>([]);
  const [motoboysLoadState, setMotoboysLoadState] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  // Keep an open detail synchronized when the existing courier request finishes.
  useEffect(() => {
    setSelectedKanbanOrder((current: any) => {
      if (!current?.courierAssignment) return current;
      return { ...current, courierAssignment: { ...current.courierAssignment,
        options: motoboys.filter((courier) => courier.ativo).map((courier) => ({ id: Number(courier.id), nome: String(courier.nome || `Entregador ${courier.id}`) })),
        loading: motoboysLoadState !== 'loaded', loadState: motoboysLoadState,
      } };
    });
  }, [motoboys, motoboysLoadState]);
  useEffect(() => {
    setSelectedKanbanOrder((current: any) => {
      if (!current?.deliveryStatus) return current;
      const order = deliveryOrders.find((row) => String(row.id) === String(current.id));
      if (!order) return current;
      const marketplaceChanged = current.marketplaceSyncDetail && (
        current.pendingExternalConfirm !== order.pendingExternalConfirm
        || current.hasSyncDivergence !== order.hasSyncDivergence
        || current.paymentNeedsReview !== order.paymentNeedsReview
        || current.paymentReviewReason !== order.paymentReviewReason
      );
      if (!marketplaceChanged && current.firstPrintFailed === order.firstPrintFailed) return current;
      return {
        ...current,
        firstPrintFailed: order.firstPrintFailed,
        ...(marketplaceChanged ? {
          pendingExternalConfirm: order.pendingExternalConfirm,
          hasSyncDivergence: order.hasSyncDivergence,
          paymentNeedsReview: order.paymentNeedsReview,
          paymentReviewReason: order.paymentReviewReason,
        } : {}),
      };
    });
  }, [deliveryOrders]);
  const motoboysRequestRef = useRef(0);

  const [selectedMotoboys, setSelectedMotoboysState] = useState<Record<string, string>>(() => Object.fromEntries(deliveryOrders.map(order => [String(order.id), order.motoboyId ? String(order.motoboyId) : ''])));
  const selectedMotoboysRef = useRef<Record<string, string>>(selectedMotoboys);
  const pendingCourierAssignmentRef = useRef<Record<string, PendingCourierAssignment>>({});
  const pendingCourierReassignmentRef = useRef<Set<string>>(new Set());
  const pendingFulfillmentConversionRef = useRef<Set<string>>(new Set());
  const courierAssignmentSequenceRef = useRef(0);

  const applySelectedMotoboysState = (next: Record<string, string>) => {
    selectedMotoboysRef.current = next;
    setSelectedMotoboysState(next);
  };

  const setSelectedMotoboys: React.Dispatch<React.SetStateAction<Record<string, string>>> = (update) => {
    const previous = selectedMotoboysRef.current;
    const next = typeof update === 'function' ? update(previous) : update;
    applySelectedMotoboysState(next);

    const changedOrderIds = new Set([...Object.keys(previous), ...Object.keys(next)]);
    changedOrderIds.forEach((orderId) => {
      const previousValue = previous[orderId] || '';
      const nextValue = next[orderId] || '';
      if (previousValue !== nextValue) {
        void handleAssignDeliveryCourier(orderId, nextValue, previousValue);
      }
    });
  };

  const [novoMotoboyNome, setNewMotoboyNome] = useState('');
  const [novoMotoboyTelefone, setNewMotoboyTelefone] = useState('');
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    const selected = selectedKanbanOrder;
    const mesaId = Number(selected?.mesaId || 0);
    // Explicit Kanban slices must not be promoted to the whole table after refresh.
    if (!selected || mesaId <= 0 || selected.contextoSalao || selected.projectionScope === 'table' || selected.projectionScope === 'launch') return;

    const tableOrders = (orders || []).filter((order) => {
      const normalizedType = String(order.tipo || '').toLowerCase();
      return (
        Number(order.mesaId) === mesaId &&
        !(order as any).fechada &&
        !['delivery', 'entrega', 'retirada'].includes(normalizedType)
      );
    });
    if (tableOrders.length === 0) return;

    setSelectedKanbanOrder({
      ...tableOrders[0],
      ...getCashierTableCustomerContext(tableOrders),
      projectionScope: 'table',
      contextoSalao: true,
      tableContext: describeTableOrders(tableOrders),
      itens: tableOrders.flatMap((order) => order.itens || []),
      comandaIds: tableOrders.map((order) => order.id),
    });
  }, [orders, selectedKanbanOrder]);

  const handleQuickPrintOrder = async (order: any, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (e && e.detail > 1) return;
    const recoveringFirstPrint = order.firstPrintFailed === true;
    try {
      let url = '';
      if (recoveringFirstPrint) {
        url = `${apiBaseUrl}/comandas/${encodeURIComponent(String(order.id))}/imprimir-recibo?recuperar_primeira_via=true`;
      } else if (order.mesaId && Number(order.mesaId) > 0 && order.projectionScope !== 'table') {
        url = `${apiBaseUrl}/comandas/lancamentos/${encodeURIComponent(String(order.id))}/reimprimir`;
      } else if (order.mesaId && Number(order.mesaId) > 0) {
        url = `${apiBaseUrl}/mesas/${order.mesaId}/imprimir-recibo?apenas_valores=false`;
      } else {
        url = `${apiBaseUrl}/comandas/${order.id}/imprimir-recibo`;
      }
      const response = url.includes('/mesas/')
        ? await fetch(url, { method: 'POST', headers: authHeaders })
        : await postOrderReprint(orderReprintRequests, authHeaders.Authorization, url, authHeaders);
      if (!response) return;
      if (response.ok) {
        if (recoveringFirstPrint) {
          deliveryOrdersRequestRef.current += 1;
          setDeliveryOrders(current => current.map(candidate =>
            String(candidate.id) === String(order.id) ? { ...candidate, firstPrintFailed: false } : candidate
          ));
          setSelectedKanbanOrder((current: any) => current && String(current.id) === String(order.id)
            ? { ...current, firstPrintFailed: false } : current);
          void fetchDeliveryOrders();
        }
        showToast(
          recoveringFirstPrint ? 'Via de produção registrada na fila.'
            : order.projectionScope === 'launch'
              ? `Pedido #${order.displayNumber || order.numeroPedido || ''} enviado para reimpressão.`
              : 'Impressão via de conferência enviada para a fila!',
          'success'
        );
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
      } else {
        const errData = await response.json().catch(() => null);
        showToast(
          typeof errData?.detail === 'string' ? errData.detail
            : recoveringFirstPrint ? 'Não foi possível recuperar a via de produção.' : 'Solicitação de impressão rápida concluída.',
          recoveringFirstPrint ? 'error' : 'info',
        );
      }
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Falha na comunicação com o servidor de impressão.', 'error');
    }
  };

  const mapComandaToDeliveryView = projectApiComandaToDeliveryView;


  const syncSelectedMotoboysFromServer = (mapped: DeliveryOrderView[]) => {
    const activeIds = new Set(mapped.map((order) => String(order.id)));
    const next = { ...selectedMotoboysRef.current };

    Object.keys(next).forEach((orderId) => {
      if (!activeIds.has(orderId) && !pendingCourierAssignmentRef.current[orderId]) {
        delete next[orderId];
      }
    });

    mapped.forEach((order) => {
      const orderId = String(order.id);
      const pending = pendingCourierAssignmentRef.current[orderId];
      next[orderId] = pending?.value ?? (order.motoboyId ? String(order.motoboyId) : '');
    });

    applySelectedMotoboysState(next);
  };

  const applyConfirmedPdvOrder = (comanda: unknown) => {
    const confirmed = projectApiComandaToDeliveryView(comanda);
    if (!confirmed) return;
    ++deliveryOrdersRequestRef.current;
    setDeliveryOrders(current => [confirmed, ...current.filter(order => String(order.id) !== String(confirmed.id))]);
    if (confirmed.status === 'pendente' || confirmed.status === 'analise') {
      setPendingAcceptanceOrders(current => [...current.filter(order => String(order.id) !== String(confirmed.id)), confirmed]);
    }
  };

  const digitalHintRef = useRef(0);
  const lastDigitalReadAt = useRef(Date.now());
  const readDeliveryOrders = async (trailing: boolean) => {
    lastDigitalReadAt.current = Date.now();
    const hintAtStart = digitalHintRef.current;
    const requestId = ++deliveryOrdersRequestRef.current;
    setDeliveryOrdersLoadState((current) => current === 'loaded' ? current : 'loading');
    try {
      // The pending queue is a strict subset of /delivery/ativos. Read one
      // authoritative snapshot instead of issuing two expensive projections.
      const res = await fetch(`${apiBaseUrl}/comandas/delivery/ativos`, { headers: authHeaders });
      if (res.ok) {
        const data = await res.json();
        if (!Array.isArray(data)) {
          if (requestId === deliveryOrdersRequestRef.current) {
            setDeliveryOrdersLoadState('error');
          }
          return;
        }
        // Local writes and disconnects always fence old reads. Remote hints
        // can suppress the leading read only: serialized trailing snapshots
        // must progress even if every request spans another notification.
        if (requestId !== deliveryOrdersRequestRef.current) return;
        if (!trailing && hintAtStart !== digitalHintRef.current) return;
        const pendingData = data.filter(isPendingDeliveryComanda);
        const mapped = data
          .map(mapComandaToDeliveryView)
          .filter((order: DeliveryOrderView | null): order is DeliveryOrderView => order !== null)
          .map((order: DeliveryOrderView) => {
            const pending = pendingDeliveryMutationRef.current[String(order.id)];
            const pendingCourier = pendingCourierAssignmentRef.current[String(order.id)];
            const statusProjectedOrder = pending?.status ? { ...order, status: pending.status } : order;
            return {
              ...statusProjectedOrder,
              ...(pendingCourier ? { motoboyId: pendingCourier.value ? Number(pendingCourier.value) : null } : {}),
            };
          });
        setDeliveryOrders((current) => {
          const previousById = new Map(current.map((order) => [String(order.id), order]));
          return mapped.map((order: DeliveryOrderView) => {
            const previous = previousById.get(String(order.id));
            return previous ? reconcileDeliveryOrderAfterStatus(previous, order) : order;
          });
        });
        const pendingMapped = pendingData
          .map(mapComandaToDeliveryView)
          .filter((order: DeliveryOrderView | null): order is DeliveryOrderView => order !== null)
          .filter((order: DeliveryOrderView) => !pendingDeliveryMutationRef.current[String(order.id)]);
        setPendingAcceptanceOrders(Array.from(new Map<string, DeliveryOrderView>(
          pendingMapped.map((order: DeliveryOrderView) => [String(order.id), order] as const)
        ).values()));
        syncSelectedMotoboysFromServer(mapped);
        setHasDeliverySnapshot(true);
        setDeliveryOrdersLoadState('loaded');
      } else if (requestId === deliveryOrdersRequestRef.current) {
        setDeliveryOrdersLoadState('error');
      }
    } catch (err) {
      if (requestId === deliveryOrdersRequestRef.current) {
        setDeliveryOrdersLoadState('error');
        console.error('Error fetching delivery orders', err);
      }
    }
  };

  const deliveryReadRef = useRef(readDeliveryOrders);
  deliveryReadRef.current = readDeliveryOrders;
  const deliveryRefreshRef = useRef<ReturnType<typeof createCoalescedRefresh> | null>(null);
  if (!deliveryRefreshRef.current) deliveryRefreshRef.current = createCoalescedRefresh(trailing => deliveryReadRef.current(trailing));
  const fetchDeliveryOrders = deliveryRefreshRef.current;

  // A connected socket cannot prove that every order event arrived. Reuse the
  // SLA clock and serialized reader. The disconnected fallback has its own owner.
  useEffect(() => {
    if (!reconcileDigital || document.hidden || !navigator.onLine) return;
    const age = Date.now() - lastDigitalReadAt.current;
    if (age >= 0 && age < 60_000) return;
    void fetchDeliveryOrders();
  }, [nowTimestamp, reconcileDigital, fetchDeliveryOrders]);

  const handleAssociateTableToOrder = async (order: any) => {
    const targetMesaId = Number(tableTransferTargetId || 0);
    const primaryComandaId = String(order?.comandaId || order?.id || '');
    const normalizedType = String(order?.modalidade || order?.tipo || '').trim().toLowerCase();
    const isDelivery = ['delivery', 'entrega'].includes(normalizedType);
    if (!targetMesaId || !primaryComandaId || isTransferringTable) return false;
    if (isDelivery) {
      showToast('Pedidos de delivery não podem ser associados a uma mesa.', 'error');
      return false;
    }

    setIsTransferringTable(true);
    try {
      const response = await fetch(
        `${apiBaseUrl}/comandas/${encodeURIComponent(primaryComandaId)}/associar-mesa/${targetMesaId}`,
        {
          method: 'POST',
          headers: authHeaders,
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.detail || 'Não foi possível associar o pedido à mesa.');

      setDeliveryOrders((current) =>
        current.map((candidate) =>
          String(candidate.id) === primaryComandaId
            ? { ...candidate, mesaId: targetMesaId }
            : candidate,
        ),
      );
      setSelectedKanbanOrder(null);
      setTableTransferTargetId('');
      await Promise.allSettled([onRefreshOrders(), fetchDeliveryOrders()]);
      showToast(`Pedido associado à Mesa ${targetMesaId}.`, 'success');
      return true;
    } catch (error: any) {
      showToast(error?.message || 'Não foi possível associar o pedido à mesa.', 'error');
      return false;
    } finally {
      setIsTransferringTable(false);
    }
  };

  const fetchMotoboys = async () => {
    const requestId = ++motoboysRequestRef.current;
    setMotoboysLoadState((current) => current === 'loaded' ? current : 'loading');
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/motoboys/lista`, { headers: authHeaders });
      if (!res.ok) {
        if (requestId === motoboysRequestRef.current) {
          setMotoboysLoadState((current) => current === 'loaded' ? current : 'error');
        }
        return;
      }
      const data = await res.json();
      if (requestId !== motoboysRequestRef.current) return;
      if (!Array.isArray(data)) {
        setMotoboysLoadState((current) => current === 'loaded' ? current : 'error');
        return;
      }
      setMotoboys(data);
      setMotoboysLoadState('loaded');
    } catch (err) {
      if (requestId === motoboysRequestRef.current) {
        console.error('Error fetching motoboys', err);
        setMotoboysLoadState((current) => current === 'loaded' ? current : 'error');
      }
    }
  };

  useEffect(() => {
    const handleDeliveryUpdate = (event: Event) => {
      if (!orderUpdateAffects(event, 'digital')) return;
      ++digitalHintRef.current;
      void fetchDeliveryOrders();
    };
    const handleTeamUpdate = () => {
      void fetchMotoboys();
    };
    const handleOffline = () => {
      ++deliveryOrdersRequestRef.current;
      setDeliveryOrdersLoadState('error');
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('koma_orders_updated', handleDeliveryUpdate);
    window.addEventListener('koma_team_updated', handleTeamUpdate);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('koma_orders_updated', handleDeliveryUpdate);
      window.removeEventListener('koma_team_updated', handleTeamUpdate);
    };
  }, [apiBaseUrl]);

  async function handleAssignDeliveryCourier(orderId: string, nextMotoboyId: string, previousMotoboyId: string) {
    const orderKey = String(orderId);
    if (!orderKey || orderKey.startsWith('temp-')) return false;

    const requestId = ++courierAssignmentSequenceRef.current;
    pendingCourierAssignmentRef.current[orderKey] = {
      value: nextMotoboyId,
      previous: previousMotoboyId,
      requestId,
    };

    const optimisticMotoboyId = nextMotoboyId ? Number(nextMotoboyId) : null;
    setDeliveryOrders((current) => current.map((order) =>
      String(order.id) === orderKey ? { ...order, motoboyId: optimisticMotoboyId } : order
    ));
    setSelectedKanbanOrder((current: any) => {
      if (!current || String(current.id) !== orderKey || !current.courierAssignment) return current;
      return {
        ...current,
        courierAssignment: { ...current.courierAssignment, value: optimisticMotoboyId },
      };
    });

    try {
      const response = await fetch(`${apiBaseUrl}/comandas/${encodeURIComponent(orderKey)}/delivery/entregador`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motoboy_id: nextMotoboyId ? Number(nextMotoboyId) : null }),
      });
      const data = await response.json().catch(() => ({}));
      const pending = pendingCourierAssignmentRef.current[orderKey];
      if (!pending || pending.requestId !== requestId) return response.ok;

      if (!response.ok) {
        delete pendingCourierAssignmentRef.current[orderKey];
        const rollback = { ...selectedMotoboysRef.current };
        rollback[orderKey] = previousMotoboyId;
        applySelectedMotoboysState(rollback);
        setDeliveryOrders((current) => current.map((order) =>
          String(order.id) === orderKey
            ? { ...order, motoboyId: previousMotoboyId ? Number(previousMotoboyId) : null }
            : order
        ));
        setSelectedKanbanOrder((current: any) => {
          if (!current || String(current.id) !== orderKey || !current.courierAssignment) return current;
          return {
            ...current,
            courierAssignment: {
              ...current.courierAssignment,
              value: previousMotoboyId ? Number(previousMotoboyId) : null,
            },
          };
        });
        showToast(data?.detail || 'Não foi possível atribuir o entregador.', 'error');
        void fetchDeliveryOrders();
        return false;
      }

      delete pendingCourierAssignmentRef.current[orderKey];
      const serverMotoboyId = data?.motoboy_id ? String(data.motoboy_id) : '';
      const confirmedSelection = { ...selectedMotoboysRef.current, [orderKey]: serverMotoboyId };
      applySelectedMotoboysState(confirmedSelection);
      // Assignment responses contain the check header, not its items or totals.
      setDeliveryOrders((current) => current.map((order) => String(order.id) === orderKey
        ? { ...order, motoboyId: data?.motoboy_id ?? null }
        : order));
      setSelectedKanbanOrder((current: any) => {
        if (!current || String(current.id) !== orderKey || !current.courierAssignment) return current;
        return {
          ...current,
          courierAssignment: {
            ...current.courierAssignment,
            value: data?.motoboy_id ?? null,
          },
        };
      });
      showToast(serverMotoboyId ? 'Entregador atribuído ao pedido.' : 'Entregador removido do pedido.', 'success');
      void onRefreshOrders();
      window.dispatchEvent(new Event('koma_orders_updated'));
      return true;
    } catch (error) {
      const pending = pendingCourierAssignmentRef.current[orderKey];
      if (!pending || pending.requestId !== requestId) return false;
      delete pendingCourierAssignmentRef.current[orderKey];
      const rollback = { ...selectedMotoboysRef.current, [orderKey]: previousMotoboyId };
      applySelectedMotoboysState(rollback);
      setDeliveryOrders((current) => current.map((order) =>
        String(order.id) === orderKey
          ? { ...order, motoboyId: previousMotoboyId ? Number(previousMotoboyId) : null }
          : order
      ));
      showToast('Erro de conexão ao atribuir o entregador.', 'error');
      void fetchDeliveryOrders();
      return false;
    }
  }

  const handleReassignDeliveryCourier = async (
    orderId: string,
    nextMotoboyId: string,
    reason: string,
  ): Promise<boolean> => {
    const orderKey = String(orderId);
    if (!orderKey || !nextMotoboyId || pendingCourierReassignmentRef.current.has(orderKey)) {
      return false;
    }

    pendingCourierReassignmentRef.current.add(orderKey);
    try {
      const response = await fetch(
        `${apiBaseUrl}/comandas/${encodeURIComponent(orderKey)}/delivery/entregador/reassign`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            motoboy_id: Number(nextMotoboyId),
            motivo: reason.trim(),
          }),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        showToast(data?.detail || 'Não foi possível trocar o entregador.', 'error');
        return false;
      }

      const projected = mapComandaToDeliveryView(data);
      if (projected) {
        setDeliveryOrders((current) => current.map((order) =>
          String(order.id) === orderKey
            ? reconcileDeliveryOrderAfterStatus(order, projected, data?.valor_pago != null)
            : order
        ));
      }
      const confirmedSelection = {
        ...selectedMotoboysRef.current,
        [orderKey]: data?.motoboy_id ? String(data.motoboy_id) : nextMotoboyId,
      };
      applySelectedMotoboysState(confirmedSelection);
      showToast('Entregador da corrida alterado com motivo registrado.', 'success');
      void Promise.allSettled([fetchDeliveryOrders(), onRefreshOrders()]);
      window.dispatchEvent(new Event('koma_orders_updated'));
      return true;
    } catch (error) {
      console.error(error);
      showToast('Erro de conexão ao trocar o entregador.', 'error');
      void fetchDeliveryOrders();
      return false;
    } finally {
      pendingCourierReassignmentRef.current.delete(orderKey);
    }
  };

  const handleConvertDeliveryToPickup = async (
    orderId: string,
    reason: string,
    conversionPayload?: Record<string, unknown>,
  ): Promise<boolean> => {
    const orderKey = String(orderId);
    if (!orderKey || pendingFulfillmentConversionRef.current.has(orderKey)) return false;

    pendingFulfillmentConversionRef.current.add(orderKey);
    try {
      const response = await fetch(
        `${apiBaseUrl}/comandas/${encodeURIComponent(orderKey)}/${conversionPayload ? 'modalidade' : 'delivery/converter-retirada'}`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...conversionPayload, motivo: reason.trim() }),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        showToast(data?.detail || 'Não foi possível alterar o tipo do pedido.', 'error');
        await Promise.allSettled([fetchDeliveryOrders(), onRefreshOrders()]);
        return false;
      }

      // Snapshot completo confirmado pelo servidor, antes da revalidação.
      const confirmed = conversionPayload ? mapComandaToDeliveryView(data) : null;
      if (confirmed) {
        setDeliveryOrders(current => current.map(order => String(order.id) === orderKey ? confirmed : order));
      }

      const nextSelections = { ...selectedMotoboysRef.current };
      delete nextSelections[orderKey];
      applySelectedMotoboysState(nextSelections);
      setSelectedKanbanOrder(null);

      // A leitura dedicada é a autoridade para recompor total, taxa e modalidade.
      // O broadcast do backend faz o mesmo em outros terminais.
      await Promise.allSettled([fetchDeliveryOrders(), onRefreshOrders()]);
      window.dispatchEvent(new Event('koma_orders_updated'));
      showToast('Tipo do pedido alterado. Etapa de preparo preservada.', 'success');
      return true;
    } catch (error) {
      console.error(error);
      showToast('Erro de conexão. Confira o estado atualizado do pedido antes de tentar novamente.', 'error');
      await Promise.allSettled([fetchDeliveryOrders(), onRefreshOrders()]);
      return false;
    } finally {
      pendingFulfillmentConversionRef.current.delete(orderKey);
    }
  };

  const openDeliveryOrderDetails = (order: DeliveryOrderView) => {
    const fullComanda = orders.find((o) => o.id === order.id);
    const itemsMapped = fullComanda
      ? fullComanda.itens.map((it: any) => ({
          id: it.id,
          comandaId: fullComanda.id,
          nome: it.produto?.nome || it.nome || 'Item',
          preco_unit: it.preco_unit ?? it.preco ?? 0,
          preco: it.preco_unit ?? it.preco ?? 0,
          observacao: it.observacao || '',
          modificadores: it.modificadores || [],
          composicao_agrupada: Boolean(it.composicao_agrupada),
          cliente_nome: it.cliente_nome || it.clienteNome || 'Consumo Geral',
          status: it.status,
          pago: it.pago,
          lancamentoId: it.lancamentoId || it.lancamento_id,
        }))
      : order.detailItems || order.itens.split(' + ').map((itStr: string) => {
          const match = itStr.match(/^(\d+)x\s+(.+)$/);
          return {
            nome: match ? match[2] : itStr,
            observacao: '',
            cliente_nome: 'Consumo Geral',
            status: order.status === 'pronto' ? 'pronto' : order.status === 'transito' ? 'entregue' : 'preparando',
            lancamentoId: undefined,
          };
        });

    const orderId = String(order.id);
    const currentCourierId = selectedMotoboysRef.current[orderId]
      || (order.motoboyId ? String(order.motoboyId) : '')
      || (fullComanda?.motoboyId ? String(fullComanda.motoboyId) : '');
    const courierOptions = motoboys
      .filter((motoboy) => motoboy.ativo)
      .map((motoboy) => ({ id: Number(motoboy.id), nome: String(motoboy.nome || `Entregador ${motoboy.id}`) }));

    const changeCourierFromKanban = (motoboyId: string) => {
      setSelectedMotoboys((current) => ({ ...current, [orderId]: motoboyId }));
      setSelectedKanbanOrder((current: any) => {
        if (!current || String(current.id) !== orderId || !current.courierAssignment) return current;
        return {
          ...current,
          courierAssignment: {
            ...current.courierAssignment,
            value: motoboyId ? Number(motoboyId) : null,
          },
        };
      });
    };

    const fullComandaDiscounts =
      (Number((fullComanda as any)?.valor_desconto_cupom) || 0) +
      (Number((fullComanda as any)?.valor_desconto_cashback) || 0) +
      (Number(fullComanda?.discountTotal) || 0);

    setSelectedKanbanOrder({
      id: order.id,
      comandaId: order.id,
      mesaId: order.mesaId || 0,
      quantidadeItens: order.quantidadeItens,
      identificador: order.cliente,
      itens: itemsMapped,
      total: order.total,
      subtotal: order.subtotal,
      prepaidPlatformFee: order.prepaidPlatformFee,
      deliveryFee: Number((fullComanda as any)?.delivery_taxa ?? fullComanda?.deliveryTax ?? order.deliveryFee ?? 0),
      discountAmount: order.discountAmount ?? fullComandaDiscounts,
      amountPaid: order.amountPaid,
      approvalWithoutPayment: order.approvalWithoutPayment,
      amountDue: order.amountDue,
      onlinePaymentStatus: order.onlinePaymentStatus,
      confirmedPaymentMethod: order.confirmedPaymentMethod,
      numeroPedido: order.numeroPedido,
      origemOperacional: order.origemOperacional,
      isQuickSale: order.isQuickSale,
      modalidade: order.modalidade,
      deliveryStatus: order.status,
      marketplaceSyncDetail: Boolean(order.sourceChannel),
      firstPrintFailed: order.firstPrintFailed,
      pendingExternalConfirm: order.pendingExternalConfirm,
      hasSyncDivergence: order.hasSyncDivergence,
      paymentNeedsReview: order.paymentNeedsReview,
      paymentReviewReason: order.paymentReviewReason,
      canal: order.canal,
      partner: order.partner,
      telefone: order.telefone,
      endereco: order.endereco,
      paymentMethod: order.paymentMethod,
      changeFor: order.changeFor,
      criadoEm: order.criadoEm,
      created_at: order.created_at,
      garcomNome: order.garcomNome,
      lancamentoId: itemsMapped.find((item: any) => item.lancamentoId)?.lancamentoId,
      courierAssignment: order.modalidade === 'delivery'
        ? {
            value: currentCourierId ? Number(currentCourierId) : null,
            options: courierOptions,
            loading: motoboysLoadState !== 'loaded',
            loadState: motoboysLoadState,
            onChange: changeCourierFromKanban,
          }
        : undefined,
    });
  };

  const handleUpdateDeliveryStatus = async (orderId: string, statusNovo: string) => {
    const orderKey = String(orderId);
    if (pendingDeliveryMutationRef.current[orderKey]) return false;

    const previousPendingOrder = pendingAcceptanceOrdersRef.current.find((order) => String(order.id) === orderKey);
    const previousIndex = deliveryOrders.findIndex((order) => String(order.id) === orderKey);
    const previousOrder = previousIndex >= 0 ? deliveryOrders[previousIndex] : undefined;
    const optimisticStatus = readActiveDeliveryStatus(statusNovo) || undefined;
    const requestId = ++deliveryMutationSequenceRef.current;

    pendingDeliveryMutationRef.current[orderKey] = { status: optimisticStatus, requestId };
    setPendingDeliveryOrderIds((current) => new Set(current).add(orderKey));
    deliveryOrdersRequestRef.current += 1;

    if (optimisticStatus) {
      if (optimisticStatus !== 'pendente') {
        setPendingAcceptanceOrders((current) => current.filter((order) => String(order.id) !== orderKey));
      }
      if ((optimisticStatus === 'producao' || optimisticStatus === 'aceito')) {
        setDeliveryOrders((current) =>
          current.map((order) => String(order.id) === orderKey ? { ...order, status: optimisticStatus } : order)
        );
      }
    }

    const finishCurrentMutation = () => {
      if (pendingDeliveryMutationRef.current[orderKey]?.requestId !== requestId) return false;
      delete pendingDeliveryMutationRef.current[orderKey];
      setPendingDeliveryOrderIds((current) => {
        const next = new Set(current);
        next.delete(orderKey);
        return next;
      });
      deliveryOrdersRequestRef.current += 1;
      return true;
    };

    const rollbackCurrentMutation = () => {
      if (!finishCurrentMutation()) return false;
      if (previousPendingOrder) {
        setPendingAcceptanceOrders((current) => current.some((order) => String(order.id) === orderKey)
          ? current : [...current, previousPendingOrder]);
      }
      if (previousOrder && (optimisticStatus === 'producao' || optimisticStatus === 'aceito')) {
        setDeliveryOrders((current) => {
          const existingIndex = current.findIndex((order) => String(order.id) === orderKey);
          if (existingIndex >= 0) {
            return current.map((order) => String(order.id) === orderKey ? previousOrder : order);
          }
          const restored = [...current];
          restored.splice(Math.min(previousIndex, restored.length), 0, previousOrder);
          return restored;
        });
      }
      void fetchDeliveryOrders();
      return true;
    };

    try {
      const res = await fetch(`${apiBaseUrl}/comandas/${orderId}/delivery/status?status_novo=${statusNovo}`, {
        method: 'PUT',
        headers: authHeaders,
      });
      if (res.ok) {
        const updatedComanda = await res.json().catch(() => null);
        if (!finishCurrentMutation()) return true;
        if (updatedComanda) {
          const projected = mapComandaToDeliveryView(updatedComanda);
          setDeliveryOrders((current) =>
            projected
              ? current.map((order) => (
                  String(order.id) === orderKey
                    ? reconcileDeliveryOrderAfterStatus(order, projected, updatedComanda.valor_pago != null)
                    : order
                ))
              : current.filter((order) => String(order.id) !== orderKey)
          );
        }
        void Promise.all([fetchDeliveryOrders(), onRefreshOrders()]);
        const warnings: string[] = [];
        if (previousPendingOrder && updatedComanda?.impressao_primeira_via_falhou === true) {
          warnings.push('A via de produção não entrou na fila. Use a recuperação no cartão, sem aceitar de novo.');
        }
        const estoqueAlertas = Array.isArray(updatedComanda?.estoque_alertas)
          ? updatedComanda.estoque_alertas
          : [];
        if (statusNovo === 'producao' && estoqueAlertas.length > 0) {
          const nomes = estoqueAlertas
            .map((alerta: any) => String(alerta?.nome || '').trim())
            .filter(Boolean);
          const resumo = nomes.slice(0, 2).join(', ') || 'ingrediente';
          const restantes = nomes.length > 2 ? ` +${nomes.length - 2}` : '';
          warnings.push(`Estoque indica ${resumo}${restantes} zerado/negativo; confira o estoque físico.`);
        }
        if (warnings.length) showToast(`Pedido aceito. ${warnings.join(' ')}`, 'info');
        return true;
      }

      const errorData = await res.json().catch(() => ({}));
      rollbackCurrentMutation();
      showToast(typeof errorData?.detail === 'string' ? errorData.detail : errorData?.detail?.message || 'Erro ao atualizar status do pedido.', 'error');
      return false;
    } catch (err) {
      console.error(err);
      rollbackCurrentMutation();
      showToast('Erro de conexão ao atualizar status.', 'error');
      return false;
    }
  };

  const handleDespacharKanban = async (orderId: string, selectedMotoboyId: string) => {
    const targetOrder = deliveryOrders.find((o) => String(o.id) === String(orderId));
    if (!selectedMotoboyId && targetOrder?.deliveredBy === 'marketplace') {
      await handleUpdateDeliveryStatus(orderId, 'transito');
      return;
    }
    if (!selectedMotoboyId) {
      showToast('Selecione um entregador para despachar o pedido!', 'info');
      return;
    }
    const orderKey = String(orderId);
    if (pendingDeliveryOrderIds.has(orderKey)) return;
    setPendingDeliveryOrderIds((current) => new Set(current).add(orderKey));
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/${orderId}/delivery/despachar`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motoboy_id: Number(selectedMotoboyId) }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data) {
          setDeliveryOrders((current) => current.map((order) => String(order.id) === String(orderId)
            ? { ...order, status: 'transito', motoboyId: data.motoboy_id ?? Number(selectedMotoboyId) }
            : order));
          const confirmedSelection = {
            ...selectedMotoboysRef.current,
            [String(orderId)]: data.motoboy_id ? String(data.motoboy_id) : selectedMotoboyId,
          };
          applySelectedMotoboysState(confirmedSelection);
        }
        setSelectedKanbanOrder(null);
        void fetchDeliveryOrders();
        void onRefreshOrders();
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.detail ? `Erro ao despachar: ${err.detail}` : 'Erro ao despachar pedido.', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro de conexão ao despachar.', 'error');
    } finally {
      setPendingDeliveryOrderIds((current) => {
        const next = new Set(current);
        next.delete(orderKey);
        return next;
      });
    }
  };

  const handleGerarLinkMotoboy = async (selectedMotoboyId: string) => {
    if (!selectedMotoboyId) {
      showToast('Selecione um entregador para gerar o link!', 'info');
      return;
    }
    const mb = motoboys.find((m) => String(m.id) === String(selectedMotoboyId));
    if (!mb) {
      showToast('Entregador não encontrado.', 'error');
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/motoboys/${selectedMotoboyId}/gerar-link`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json().catch(() => ({}));
      const linkToCopy = data?.link_publico || data?.link;
      if (res.ok && linkToCopy) {
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(linkToCopy).catch(() => {});
        }
        showToast(`Link de acesso de '${mb.nome}' copiado!`, 'success');
      } else {
        showToast(data?.detail || 'Não foi possível gerar o link de acesso.', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro ao gerar link de acesso.', 'error');
    }
  };

  const handleRevogarAcessoMotoboy = async (selectedMotoboyId: string) => {
    if (!selectedMotoboyId) {
      showToast('Selecione um entregador para revogar o acesso!', 'info');
      return;
    }
    const mb = motoboys.find((m) => String(m.id) === String(selectedMotoboyId));
    if (!mb) {
      showToast('Entregador não encontrado.', 'error');
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/motoboys/${selectedMotoboyId}/revogar-link`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (res.ok) showToast(`Acesso do entregador '${mb.nome}' revogado com sucesso!`, 'success');
      else showToast('Não foi possível revogar o acesso.', 'error');
    } catch (err) {
      console.error(err);
      showToast('Erro ao tentar revogar o acesso.', 'error');
    }
  };

  const handleCloseDigitalOrder = async (orderId: string): Promise<boolean> => {
    const orderKey = String(orderId);
    if (pendingDeliveryOrderIds.has(orderKey)) return false;
    setPendingDeliveryOrderIds((current) => new Set(current).add(orderKey));
    try {
      const number = deliveryOrders.find(order => String(order.id) === orderKey)?.numeroPedido;
      const res = await fetch(`${apiBaseUrl}/comandas/${orderId}/fechar`, { method: 'PUT', headers: authHeaders });
      if (res.ok) {
        setSelectedKanbanOrder(null);
        showToast(number ? `Pedido #${number} finalizado.` : 'Pedido finalizado.', 'success', 'operation');
        setDeliveryOrders((current) => current.filter((order) => String(order.id) !== String(orderId)));
        void Promise.all([fetchDeliveryOrders(), onRefreshOrders()]);
        return true;
      }
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao fechar comanda.', 'error');
      return false;
    } catch (err) {
      console.error(err);
      showToast('Erro de conexão ao finalizar pedido.', 'error');
      return false;
    } finally {
      setPendingDeliveryOrderIds((current) => {
        const next = new Set(current);
        next.delete(orderKey);
        return next;
      });
    }
  };

  const handleRecusarPedido = async (orderId: string) => {
    await handleUpdateDeliveryStatus(orderId, 'recusado');
  };
  const handleFinalizarPedido = async (orderId: string) => handleCloseDigitalOrder(orderId);

  const handleAddMotoboy = async (e: React.FormEvent, newMotoboyNome: string, newMotoboyTelefone: string) => {
    e.preventDefault();
    if (!newMotoboyNome.trim() || !newMotoboyTelefone.trim()) return;
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/motoboys/cadastro`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: newMotoboyNome.trim(), telefone: newMotoboyTelefone.trim(), ativo: true }),
      });
      if (res.ok) {
        showToast('Entregador cadastrado e integrado à equipe com sucesso!');
        await fetchMotoboys();
        window.dispatchEvent(new CustomEvent('koma_team_updated'));
        setNewMotoboyNome('');
        setNewMotoboyTelefone('');
      } else {
        const errorData = await res.json().catch(() => ({}));
        showToast(errorData.detail || 'Erro ao cadastrar entregador.', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro de conexão ao cadastrar entregador.', 'error');
    }
  };

  /** ACK first, local confirmed state immediately, background snapshot later.
   * A stalled full-comandas GET must never hold the next item button hostage. */
  const handleUpdateItemStatus = async (itemId: string, newStatus: 'preparando' | 'pronto' | 'entregue') => {
    const scope = authHeaders.Authorization;
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/itens/${itemId}/status?status=${newStatus}${newStatus === 'pronto' ? '&avancar_pedido=true' : ''}`, {
        method: 'PUT', headers: authHeaders,
      });
      if (!res.ok) {
        showToast('Não foi possível confirmar este item. Confira o pedido.', 'error');
        void onRefreshOrders();
        return false;
      }
      if (scope !== kitchenAuthScopeRef.current) return false;
      onOptimisticUpdateItemStatus?.(itemId, newStatus); // server-confirmed, not speculative
      void onRefreshOrders();
      return true;
    } catch (error) {
      console.error('KDS status confirmation failed', error);
      showToast('Sem conexão para confirmar o preparo. Tente novamente.', 'error');
      void onRefreshOrders();
      return false;
    }
  };

  /** A whole-ticket operation makes one transaction and one snapshot request. */
  const handleConfirmTicketReady = async (itemIds: string[]): Promise<boolean> => {
    const scope = authHeaders.Authorization;
    try {
      const confirmed = await confirmKdsBatch({ apiBaseUrl, authHeaders, itemIds });
      if (scope !== kitchenAuthScopeRef.current) return false;
      onOptimisticUpdateItemStatus?.(confirmed, 'pronto');
      void onRefreshOrders();
      return true;
    } catch (error) {
      console.error('KDS ticket confirmation failed', error);
      showToast('Não foi possível confirmar o preparo. Confira o lançamento antes de tentar de novo.', 'error');
      void onRefreshOrders();
      return false;
    }
  };

  const handleAcceptPendingDeliveryOrder = async (order: DeliveryOrderView) => {
    const accepted = await handleUpdateDeliveryStatus(order.id, 'aceito');
    // Read the live queue after confirmation, including arrivals while the request ran.
    if (accepted && pendingAcceptanceOrdersRef.current.length === 0
      && Object.keys(pendingDeliveryMutationRef.current).length === 0) setIsDrawerOpen(false);
  };

  const handleRejectPendingDeliveryOrder = (order: DeliveryOrderView) => {
    if (!pendingDeliveryMutationRef.current[String(order.id)]) openCancelOrderConfirmation(order, 'reject');
  };

  const handleMarkTableItemsReady = async (order: CashierTableCard['order']) => {
    if (isLoading || tableReadyPendingRef.current) return;
    const ids = deriveProductionState(order.itens).preparingItems.map((item) => item.id);
    if (!ids.length) return;
    tableReadyPendingRef.current = true;
    setIsLoading(true);
    try {
      for (let offset = 0; offset < ids.length; offset += KDS_READY_BATCH_LIMIT) {
        const confirmed = await handleConfirmTicketReady(ids.slice(offset, offset + KDS_READY_BATCH_LIMIT));
        if (!confirmed) break;
      }
    } finally {
      tableReadyPendingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleAdvanceDigitalOrder = async (order: DeliveryOrderView) => {
    const orderKey = String(order.id);
    if (pendingDeliveryOrderIds.has(orderKey)) return;
    const capability = getDigitalOrderActionCapability(order, {
      isPendingMutation: false,
    });
    if (!capability.isAllowed || (capability.action !== 'mark_ready' && capability.action !== 'start_preparation')) return;
    await handleUpdateDeliveryStatus(order.id, capability.targetStatus!);
  };

  const handleAdvanceSelectedKanbanOrder = async (selectedMotoboyId?: string) => {
    const isDelivery = selectedKanbanOrder.modalidade === 'delivery';
    const currentStatus = String(selectedKanbanOrder.deliveryStatus || '').toLowerCase();

    if (isDelivery && currentStatus === 'pronto') {
      const orderId = String(selectedKanbanOrder.id);
      const targetOrder = deliveryOrders.find((o) => String(o.id) === orderId);
      if (targetOrder?.deliveredBy === 'marketplace') {
        const updated = await handleUpdateDeliveryStatus(orderId, 'transito');
        if (updated) setSelectedKanbanOrder(null);
        return;
      }
      const courierId = selectedMotoboyId
        || selectedMotoboysRef.current[orderId]
        || (selectedKanbanOrder.courierAssignment?.value ? String(selectedKanbanOrder.courierAssignment.value) : '');
      if (!courierId) {
        showToast('Selecione um entregador antes de iniciar a rota.', 'info');
        return;
      }
      await handleDespacharKanban(orderId, courierId);
      return;
    }

    if (!['aceito', 'producao'].includes(currentStatus)) return;
    const detailOrder = deliveryOrders.find((o) => String(o.id) === String(selectedKanbanOrder.id));
    const capability = detailOrder ? getDigitalOrderActionCapability(detailOrder) : null;
    if (capability && !capability.isAllowed) return;
    const updated = await handleUpdateDeliveryStatus(selectedKanbanOrder.id, capability?.targetStatus ?? 'pronto');
    if (updated) setSelectedKanbanOrder(null);
  };

  const handleReprintSelectedKanbanProduction = async (launchId?: string) => {
    if (!launchId && selectedKanbanOrder?.firstPrintFailed) {
      await handleQuickPrintOrder(selectedKanbanOrder);
      return;
    }
    try {
      const projectedLaunchId = selectedKanbanOrder.projectionScope === 'launch'
        && selectedKanbanOrder.id !== selectedKanbanOrder.comandaId
        ? selectedKanbanOrder.id : undefined;
      const selectedLaunchId = launchId || selectedKanbanOrder.lancamentoId || projectedLaunchId;
      const printUrl = selectedLaunchId
        ? `${apiBaseUrl}/comandas/lancamentos/${encodeURIComponent(String(selectedLaunchId))}/reimprimir`
        : `${apiBaseUrl}/comandas/${selectedKanbanOrder.comandaId || selectedKanbanOrder.id}/imprimir-recibo`;
      const res = await postOrderReprint(
        orderReprintRequests, authHeaders.Authorization, printUrl, authHeaders,
      );
      if (!res) return;
      if (res.ok) {
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
        if (launchId) {
          const label = selectedKanbanOrder.tableContext?.launches.find((launch: any) => launch.id === launchId)?.displayNumber;
          showToast(`Pedido #${label || launchId} enviado para reimpressão.`, 'success');
        } else setSelectedKanbanOrder(null);
      } else showToast('Erro ao solicitar reimpressão.', 'error');
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Erro ao solicitar reimpressão.', 'error');
    }
  };

  const handlePrintSelectedKanbanTable = async () => {
    try {
      const printUrl = Number(selectedKanbanOrder.mesaId) > 0
        ? `${apiBaseUrl}/mesas/${selectedKanbanOrder.mesaId}/imprimir-recibo?apenas_valores=false`
        : `${apiBaseUrl}/comandas/${encodeURIComponent(selectedKanbanOrder.comandaId || selectedKanbanOrder.id)}/imprimir-recibo`;
      const response = Number(selectedKanbanOrder.mesaId) > 0
        ? await fetch(printUrl, { method: 'POST', headers: authHeaders })
        : await postOrderReprint(orderReprintRequests, authHeaders.Authorization, printUrl, authHeaders);
      if (!response) return;
      if (response.ok) {
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
        setSelectedKanbanOrder(null);
      } else {
        const errD = await response.json();
        showToast(`Erro: ${errD.detail}`, 'error');
      }
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Erro ao imprimir comanda inteira.', 'error');
    }
  };

  const handlePrintSelectedKanbanValues = async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/mesas/${selectedKanbanOrder.mesaId}/imprimir-recibo?apenas_valores=true`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (response.ok) {
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
        setSelectedKanbanOrder(null);
      } else {
        const errD = await response.json();
        showToast(`Erro: ${errD.detail}`, 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro ao imprimir Conta da Mesa.', 'error');
    }
  };

  const handleInspectSalonTable = (tableOrders: Order[]) =>
    tableOrders[0] &&
    setSelectedKanbanOrder({
      ...tableOrders[0],
      ...getCashierTableCustomerContext(tableOrders),
      projectionScope: 'table',
      contextoSalao: true,
      tableContext: describeTableOrders(tableOrders),
      itens: tableOrders.flatMap((order) => order.itens || []),
      comandaIds: tableOrders.map((order) => order.id),
    });

  const handleMergeSelectedKanbanTable = async () => {
    const sourceId = Number(selectedKanbanOrder?.mesaId || 0);
    const targetId = Number(tableTransferTargetId || 0);
    if (!sourceId || !targetId || sourceId === targetId || isTransferringTable) return;
    setIsTransferringTable(true);
    try {
      const response = await fetch(`${apiBaseUrl}/comandas/mesclar?mesa_origem_id=${sourceId}&mesa_destino_id=${targetId}`, {
        method: 'POST', headers: authHeaders,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível mesclar as mesas.');
      setSelectedKanbanOrder(null);
      setTableTransferTargetId('');
      await onRefreshOrders();
      showToast(`Mesas ${sourceId} e ${targetId} unidas.`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Não foi possível mesclar.', 'error');
    } finally { setIsTransferringTable(false); }
  };

  const handleTransferSelectedKanbanTable = () => handleTransferTableFromSalon(selectedKanbanOrder);
  const handleAssociateSelectedKanbanTable = () => handleAssociateTableToOrder(selectedKanbanOrder);
  const handleCancelSelectedKanbanConsumption = () =>
    selectedKanbanOrder.contextoSalao
      ? openCancelTableConfirmation(Number(selectedKanbanOrder.mesaId))
      : openCancelOrderConfirmation(selectedKanbanOrder);
  const handleCancelSelectedKanbanOrder = () => openCancelOrderConfirmation(selectedKanbanOrder);

  const removingItemIds = useRef(new Set<string>());
  const removeOrderItem = async (itemId: string) => {
    const source = selectedKanbanOrder?.itens?.find((item: any) => String(item.id) === itemId);
    if (!source || source.pago || selectedKanbanOrder.amountPaid > 0 || ['approved', 'pending', 'pending_released'].includes(selectedKanbanOrder.onlinePaymentStatus || '')) {
      throw new Error('Confira o pagamento antes de retirar este item.');
    }
    if (removingItemIds.current.has(itemId)) return;
    const scope = authHeaders.Authorization;
    const detailId = selectedKanbanOrder.id;
    removingItemIds.current.add(itemId);
    try {
      const response = await fetch(`${apiBaseUrl}/comandas/itens/${encodeURIComponent(itemId)}/cancelar`, {
        method: 'PUT', headers: authHeaders,
      });
      const data = await response.json().catch(() => ({}));
      if (kitchenAuthScopeRef.current !== scope) return;
      if (!response.ok) throw new Error(response.status === 400 && typeof data.detail === 'string' && data.detail.includes('único item')
        ? 'Este é o último item da conta. Use a ação de cancelar o pedido ou a mesa.'
        : typeof data.detail === 'string' ? data.detail : 'Não foi possível retirar o item.');
      // Re-read the canonical totals instead of subtracting a guessed unit price.
      setSelectedKanbanOrder((current: any) => current?.id === detailId ? null : current);
      showToast('Item retirado do pedido.', 'success');
      await Promise.allSettled([onRefreshOrders(), fetchDeliveryOrders()]);
    } finally { removingItemIds.current.delete(itemId); }
  };

  const saveItemObservation = async (itemId: string, observation: string) => {
    const response = await fetch(`${apiBaseUrl}/comandas/itens/${encodeURIComponent(itemId)}`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ observacao: observation }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || 'Não foi possível salvar a observação.');
    setSelectedKanbanOrder((current: any) => current ? { ...current, itens: current.itens.map((item: any) =>
      String(item.id) === itemId ? { ...item, observacao: data.observacao } : item) } : current);
    await onRefreshOrders();
  };

  return {
    applyConfirmedPdvOrder,
    selectedKanbanOrder,
    saveItemObservation,
    removeOrderItem,
    setSelectedKanbanOrder,
    cancelConsumptionTarget,
    setCancelConsumptionTarget,
    cancelTableReason,
    setCancelTableReason,
    isCancellingTable,
    tableTransferTargetId,
    setTableTransferTargetId,
    isTransferringTable,
    openCancelTableConfirmation,
    openCancelOrderConfirmation,
    handleCancelTableConsumption,
    handleTransferTableFromSalon,
    getTableMovementContext,
    deliveryOrders,
    deliveryOrdersLoadState,
    hasDeliverySnapshot,
    motoboys,
    motoboysLoadState,
    selectedMotoboys,
    setSelectedMotoboys,
    novoMotoboyNome,
    setNewMotoboyNome,
    novoMotoboyTelefone,
    setNewMotoboyTelefone,
    isDrawerOpen,
    setIsDrawerOpen,
    handleQuickPrintOrder,
    fetchDeliveryOrders,
    fetchMotoboys,
    openDeliveryOrderDetails,
    handleUpdateDeliveryStatus,
    handleAssignDeliveryCourier,
    handleReassignDeliveryCourier,
    handleConvertDeliveryToPickup,
    handleDespacharKanban,
    handleGerarLinkMotoboy,
    handleRevogarAcessoMotoboy,
    handleCloseDigitalOrder,
    handleRecusarPedido,
    handleFinalizarPedido,
    handleAddMotoboy,
    handleUpdateItemStatus,
    handleConfirmTicketReady,
    handleAcceptPendingDeliveryOrder,
    pendingAcceptanceOrders,
    pendingDeliveryOrderIds,
    handleRejectPendingDeliveryOrder,
    handleMarkTableItemsReady,
    handleAdvanceDigitalOrder,
    handleAdvanceSelectedKanbanOrder,
    handleReprintSelectedKanbanProduction,
    handlePrintSelectedKanbanTable,
    handlePrintSelectedKanbanValues,
    handleInspectSalonTable,
    handleTransferSelectedKanbanTable,
    handleMergeSelectedKanbanTable,
    handleAssociateSelectedKanbanTable,
    handleCancelSelectedKanbanConsumption,
    handleCancelSelectedKanbanOrder,
  };
}
