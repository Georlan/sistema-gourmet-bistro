import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import React, { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../../config/api';
import { Order, Product } from '../../../types';
import type { OperationalRequestContext, OperationalErrorSink } from '../operationalContracts';
import {
  mapBackendComandaToOperationalOrder,
  mergeOperationalSnapshotPreservingOptimisticOrders,
  preserveOptimisticOrderIdentity,
} from './operationalOrderMapping';

type BoundaryProps = OperationalRequestContext & OperationalErrorSink & {
  liveProdutos: Product[];
  scopeKey: string;
};

type OptimisticItemStatus = {
  previousStatus?: Order['itens'][number]['status'];
  status: 'preparando' | 'pronto' | 'entregue';
  ts: number;
};

type OptimisticOrderReconcileDetail = {
  tempId?: string;
  comanda?: unknown;
};

type OptimisticOrderRemoveDetail = {
  orderId?: string;
};

/** Owns the shared order snapshot, response mapping, targeted refresh and optimistic overlays. */
export function useOperationalOrders({
  liveProdutos,
  getAuthHeaders,
  handleLogout,
  setFetchError,
  scopeKey,
}: BoundaryProps) {
  const fetchOrdersAbortControllerRef = useRef<AbortController | null>(null);
  const fetchOrdersDirtyRef = useRef(false);
  const timeoutRetriesRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Protocol IDs are data, never property names on a prototype-bearing object.
  const targetedOrderRequestRef = useRef(new Map<string, number>());

  const optimisticItemStatusRef = useRef<Map<string, OptimisticItemStatus>>(new Map());

  const [loadedScopeKey, setLoadedScopeKey] = useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const ordersRef = useRef<Order[]>(orders);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  useEffect(() => {
    ordersRef.current = orders;
  }, [orders]);

  useEffect(() => {
    fetchOrdersAbortControllerRef.current?.abort();
    fetchOrdersAbortControllerRef.current = null;
    fetchOrdersDirtyRef.current = false;
    timeoutRetriesRef.current = 0;
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    targetedOrderRequestRef.current.clear();
    optimisticItemStatusRef.current.clear();
    setOrders([]);
    setLoadedScopeKey('');
    return () => {
      fetchOrdersAbortControllerRef.current?.abort();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [scopeKey]);

  useEffect(() => {
    const removeOptimisticOrder = (rawOrderId: unknown) => {
      const orderId = String(rawOrderId || '').trim();
      if (!orderId.startsWith('temp-')) return;
      setOrders((current) => current.filter((order) => String(order.id) !== orderId));
    };

    const handleOptimisticRemove = (event: Event) => {
      const detail = (event as CustomEvent<OptimisticOrderRemoveDetail>).detail;
      removeOptimisticOrder(detail?.orderId);
    };

    const handleOptimisticReconcile = (event: Event) => {
      const detail = (event as CustomEvent<OptimisticOrderReconcileDetail>).detail;
      const tempId = String(detail?.tempId || '').trim();
      const comanda = detail?.comanda as any;
      if (!tempId.startsWith('temp-') || !comanda?.id) return;

      const mappedOrder = mapBackendComandaToOperationalOrder({ comanda, liveProdutos });
      setOrders((current) => {
        const optimisticOrder = current.find((order) => String(order.id) === tempId);
        const reconciledOrder = preserveOptimisticOrderIdentity(optimisticOrder, mappedOrder);
        return [
          reconciledOrder,
          ...current.filter(
            (order) => String(order.id) !== tempId && String(order.id) !== String(mappedOrder.id),
          ),
        ];
      });
      setFetchError(null);
    };

    window.addEventListener('koma_optimistic_order_remove', handleOptimisticRemove);
    window.addEventListener('koma_optimistic_order_reconcile', handleOptimisticReconcile);
    return () => {
      window.removeEventListener('koma_optimistic_order_remove', handleOptimisticRemove);
      window.removeEventListener('koma_optimistic_order_reconcile', handleOptimisticReconcile);
    };
  }, [liveProdutos, setFetchError]);

  const mapBackendComandaToOrder = (comanda: any, now = Date.now()): Order => {
    const mapped = mapBackendComandaToOperationalOrder({ comanda, liveProdutos });
    return {
      ...mapped,
      itens: mapped.itens.map((item) => {
        const opt = optimisticItemStatusRef.current.get(String(item.id));
        if (!opt || now - opt.ts >= 8000) return item;
        if (opt.status === item.status) {
          optimisticItemStatusRef.current.delete(String(item.id));
          return item;
        }
        return { ...item, status: opt.status };
      }),
    };
  };

  const fetchOrdersFromAPI = async () => {
    if (!scopeKey) return;
    if (fetchOrdersAbortControllerRef.current) {
      // Realtime can emit several order/table events while one slow snapshot is
      // already crossing the network. Aborting and restarting each request
      // creates a 499 storm and keeps the backend busy without producing a
      // fresher usable snapshot. Coalesce the burst into one follow-up read.
      fetchOrdersDirtyRef.current = true;
      return;
    }
    const controller = new AbortController();
    const requestScopeKey = scopeKey;
    const requestHeaders = getAuthHeaders();
    fetchOrdersAbortControllerRef.current = controller;
    let timedOut = false;
    const timeout = globalThis.setTimeout(() => { timedOut = true; controller.abort(); }, 10000);

    try {
      const response = await fetch(`${API_BASE_URL}/comandas/detalhes/todos?fechada=false`, {
        headers: requestHeaders,
        signal: controller.signal,
      }, { retryConnectionError: loadedScopeKey !== requestScopeKey });
      if (requestScopeKey !== scopeKeyRef.current
        || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      if (response.status === 401) {
        handleLogout();
        return;
      }
      if (!response.ok) {
        console.error('Failed to fetch comandas from backend');
        setFetchError(`Erro HTTP comandas ${response.status}: ${response.statusText}`);
        return;
      }
      const comandas = await response.json();
      if (requestScopeKey !== scopeKeyRef.current
          || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      const now = Date.now();

      const mappedOrders = comandas.map((comanda: any) => mapBackendComandaToOrder(comanda, now));

      // A leitura completa pode chegar antes da resposta do POST/WS que confirma
      // um lançamento novo. Nunca inferimos que um temp foi confirmado apenas
      // porque já existe alguma comanda na mesma mesa: em mesa ocupada isso
      // apagava o card "Pedido em envio" até o próximo refresh.
      setOrders((prevOrders) =>
        mergeOperationalSnapshotPreservingOptimisticOrders(mappedOrders, prevOrders)
      );
      timeoutRetriesRef.current = 0;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      setFetchError(current => current?.includes('comandas') || current?.startsWith('A leitura dos pedidos') ? null : current);
      setLoadedScopeKey(requestScopeKey);
      // Only valid rows from a fresh, authenticated read can prove closure.
      if (Array.isArray(comandas) && comandas.every((row) =>
        row && typeof row.id === 'string' && row.fechada === false &&
        (row.mesa_id === null || Number.isInteger(row.mesa_id)),
      )) return mappedOrders as readonly Order[];
    } catch (err: any) {
      if (timedOut && requestScopeKey === scopeKeyRef.current) {
        const retry = timeoutRetriesRef.current < 2;
        setFetchError(retry ? 'A leitura dos pedidos demorou demais. O KÔMA tentará novamente automaticamente.' : 'A leitura dos pedidos demorou demais. Tente atualizar novamente.');
        if (retry && !retryTimerRef.current) {
          timeoutRetriesRef.current += 1;
          const jitterMs = 2000 + Math.floor(Math.random() * 1000);
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            if (requestScopeKey === scopeKeyRef.current && requestHeaders.Authorization === getAuthHeaders().Authorization) void fetchOrdersFromAPI();
          }, jitterMs);
        }
      } else if (err.name !== 'AbortError') {
        console.error('Connection error to backend:', err);
        setFetchError(`Erro de conexão comandas: ${err.message || String(err)}`);
      }
    } finally {
      globalThis.clearTimeout(timeout);
      if (fetchOrdersAbortControllerRef.current === controller) {
        fetchOrdersAbortControllerRef.current = null;
      }
      if (
        fetchOrdersDirtyRef.current
        && requestScopeKey === scopeKeyRef.current
        && requestHeaders.Authorization === getAuthHeaders().Authorization
      ) {
        fetchOrdersDirtyRef.current = false;
        queueMicrotask(() => { void fetchOrdersFromAPI(); });
      }
    }
  };

  const fetchOrderByIdFromAPI = async (comandaId: string) => {
    const normalizedId = String(comandaId || '').trim();
    if (!normalizedId) {
      fetchOrdersFromAPI();
      return;
    }
    if (!scopeKey) return;

    const requestScopeKey = scopeKey;
    const requestHeaders = getAuthHeaders();
    const requestVersion = (targetedOrderRequestRef.current.get(normalizedId) || 0) + 1;
    targetedOrderRequestRef.current.set(normalizedId, requestVersion);

    try {
      const response = await fetch(`${API_BASE_URL}/comandas/${encodeURIComponent(normalizedId)}`, {
        headers: requestHeaders,
        cache: 'no-store',
        signal: new AbortController().signal,
      });
      if (requestScopeKey !== scopeKeyRef.current
        || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      if (response.status === 401) {
        handleLogout();
        return;
      }
      if (requestScopeKey !== scopeKeyRef.current
          || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      if (response.status === 404) {
        if (targetedOrderRequestRef.current.get(normalizedId) === requestVersion) {
          setOrders((prevOrders) => prevOrders.filter((order) => String(order.id) !== normalizedId));
        }
        return;
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const mappedOrder = mapBackendComandaToOrder(await response.json());
      if (
        requestScopeKey !== scopeKeyRef.current ||
        requestHeaders.Authorization !== getAuthHeaders().Authorization ||
        targetedOrderRequestRef.current.get(normalizedId) !== requestVersion
      ) return;

      setOrders((prevOrders) => {
        // Um refresh direcionado prova a versão da comanda consultada, não que
        // todo lançamento otimista da mesma mesa já foi materializado nela.
        // O temp só sai pelo evento explícito de reconcile/remove do submit.
        const nextOrders = prevOrders.filter(
          (order) => String(order.id) !== String(mappedOrder.id),
        );
        return [...nextOrders, mappedOrder].sort((a, b) => a.timestamp - b.timestamp);
      });
      // A targeted fetch proves only one check. It must never mark the full operational
      // snapshot as ready; readiness is established exclusively by fetchOrdersFromAPI.
      setFetchError(null);
    } catch (err) {
      if (requestScopeKey !== scopeKeyRef.current
          || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      console.warn('Falha no refresh direcionado da comanda; reconciliando snapshot completo.', err);
      fetchOrdersFromAPI();
    }
  };

  const handleOptimisticUpdateItemStatus = (
    itemId: string | string[],
    newStatus: 'preparando' | 'pronto' | 'entregue',
  ) => {
    const itemIds = Array.isArray(itemId) ? itemId : [itemId];
    const now = Date.now();
    itemIds.forEach((id) => {
      const previousStatus = optimisticItemStatusRef.current.get(String(id))?.previousStatus
        ?? ordersRef.current.flatMap(order => order.itens).find(item => item.id === id)?.status;
      optimisticItemStatusRef.current.set(String(id), { status: newStatus, ts: now, previousStatus });
    });
    setOrders((prevOrders) =>
      prevOrders.map((order) => ({
        ...order,
        itens: order.itens.map((item) => (itemIds.includes(item.id) ? { ...item, status: newStatus } : item)),
      })),
    );
  };

  const rollbackOptimisticItemStatus = (itemId: string) => {
    const optimistic = optimisticItemStatusRef.current.get(String(itemId));
    optimisticItemStatusRef.current.delete(String(itemId));
    if (!optimistic?.previousStatus) return;
    setOrders(current => current.map(order => ({ ...order,
      itens: order.itens.map(item => item.id === itemId && item.status === optimistic.status
        ? { ...item, status: optimistic.previousStatus! } : item),
    })));
  };

  const handleOptimisticAddOrder = (newOrder: Order) => {
    setOrders((prev) => [newOrder, ...prev]);
  };

  const handleTransferTableOptimistic = (sourceTableId: number, targetTableId: number) => {
    setOrders((prev) => prev.map((o) => (o.mesaId === sourceTableId && o.tipo === 'Consumo no Local' ? { ...o, mesaId: targetTableId } : o)));
  };

  const isOrdersLoaded = Boolean(scopeKey) && loadedScopeKey === scopeKey;
  return {
    orders,
    setOrders,
    ordersRef,
    isOrdersLoaded,
    fetchOrdersFromAPI,
    fetchOrderByIdFromAPI,
    handleOptimisticUpdateItemStatus,
    rollbackOptimisticItemStatus,
    handleOptimisticAddOrder,
    handleTransferTableOptimistic,
  };
}
