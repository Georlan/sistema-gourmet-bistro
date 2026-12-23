import React, { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../../config/api';
import { Table } from '../../../types';
import { snapshotFetch } from '../../../utils/snapshotFetch';

import type {
  OperationalRequestContext,
  OperationalErrorSink,
  OperationalNotice,
} from '../operationalContracts';
type BoundaryProps = OperationalRequestContext & OperationalErrorSink & {
  showToast: OperationalNotice;
  scopeKey: string;
};

const TABLES_REQUEST_TIMEOUT_MS = 6_000;

/** Owns the shared table snapshot, loading state and catalog mutations. Operational meanings are unchanged. */
export function useOperationalTables({
  setFetchError,
  getAuthHeaders,
  handleLogout,
  showToast,
  scopeKey,
}: BoundaryProps) {
  const [salonTables, setSalonTables] = useState<Table[]>([]);
  const [loadedScopeKey, setLoadedScopeKey] = useState('');

  const fetchTablesAbortControllerRef = useRef<AbortController | null>(null);
  const fetchTablesDirtyRef = useRef(false);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  useEffect(() => {
    fetchTablesAbortControllerRef.current?.abort();
    fetchTablesAbortControllerRef.current = null;
    fetchTablesDirtyRef.current = false;
    setSalonTables([]);
    setLoadedScopeKey('');
  }, [scopeKey]);

  const fetchTables = async () => {
    if (!scopeKey) return;
    if (fetchTablesAbortControllerRef.current) {
      // Realtime can invalidate tables several times while a previous snapshot
      // is still in flight. Keep that request useful and collapse the burst into
      // one follow-up read instead of creating client-aborted 499 traffic.
      fetchTablesDirtyRef.current = true;
      return;
    }
    const controller = new AbortController();
    const requestScopeKey = scopeKey;
    const requestHeaders = getAuthHeaders();
    let timedOut = false;
    const timeoutId = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TABLES_REQUEST_TIMEOUT_MS);
    fetchTablesAbortControllerRef.current = controller;

    try {
      setFetchError(null);
      const res = await snapshotFetch(`${API_BASE_URL}/mesas/`, {
        headers: requestHeaders,
        signal: controller.signal,
      }, { retryConnectionError: loadedScopeKey !== requestScopeKey });
      if (requestScopeKey !== scopeKeyRef.current
        || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (requestScopeKey !== scopeKeyRef.current
          || requestHeaders.Authorization !== getAuthHeaders().Authorization) return;
        setSalonTables(data);
        setLoadedScopeKey(requestScopeKey);
      } else {
        setFetchError(`Erro HTTP mesas ${res.status}: ${res.statusText}`);
      }
    } catch (err: any) {
      if (err.name === 'AbortError') {
        if (timedOut && requestScopeKey === scopeKeyRef.current) {
          setFetchError('A leitura das mesas demorou demais. O KÔMA tentará novamente automaticamente.');
        }
      } else {
        console.error('Error fetching tables', err);
        setFetchError(err.message || String(err));
      }
    } finally {
      globalThis.clearTimeout(timeoutId);
      if (fetchTablesAbortControllerRef.current === controller) {
        fetchTablesAbortControllerRef.current = null;
      }
      if (
        fetchTablesDirtyRef.current
        && requestScopeKey === scopeKeyRef.current
        && requestHeaders.Authorization === getAuthHeaders().Authorization
      ) {
        fetchTablesDirtyRef.current = false;
        queueMicrotask(() => { void fetchTables(); });
      }
    }
  };

  const handleCreateMesa = async (id: number, capacidade: number, nome?: string) => {
    try {
      const res = await fetch(`${API_BASE_URL}/mesas/`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ id, capacidade, nome }),
      });
      if (res.ok) {
        await fetchTables();
      } else {
        const payload = await res.json().catch(() => null);
        throw new Error(payload?.detail || res.statusText || 'Não foi possível criar a mesa.');
      }
    } catch (err: any) {
      console.error(err);
      showToast(`Erro ao criar mesa: ${err.message || 'falha de conexão'}`, 'error');
      throw err;
    }
  };

  const handleCreateMesas = async (first: number, last: number, capacity: number) => {
    const requestScope = scopeKey;
    const headers = getAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/mesas/lote`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ first_number: first, last_number: last, capacity }),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(typeof payload?.detail === 'string' ? payload.detail : 'Não foi possível criar as mesas. Tente novamente.');
    if (requestScope !== scopeKeyRef.current || headers.Authorization !== getAuthHeaders().Authorization) {
      throw new Error('A loja ativa mudou. Volte à loja original para conferir as mesas criadas.');
    }
    await fetchTables();
    return payload as { created_ids: number[]; preserved_count: number; total_after: number };
  };

  const handleUpdateMesa = async (id: number, capacidade?: number, nome?: string) => {
    try {
      const res = await fetch(`${API_BASE_URL}/mesas/${id}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ capacidade, nome }),
      });
      if (res.ok) {
        await fetchTables();
      } else {
        const payload = await res.json().catch(() => null);
        throw new Error(payload?.detail || res.statusText || 'Não foi possível atualizar a mesa.');
      }
    } catch (err: any) {
      console.error(err);
      showToast(`Erro ao atualizar mesa: ${err.message || 'falha de conexão'}`, 'error');
      throw err;
    }
  };

  const handleDeleteMesa = async (id: number) => {
    try {
      const res = await fetch(`${API_BASE_URL}/mesas/${id}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        await fetchTables();
      } else {
        const payload = await res.json().catch(() => null);
        throw new Error(payload?.detail || res.statusText || 'Não foi possível excluir a mesa.');
      }
    } catch (err: any) {
      console.error(err);
      showToast(`Erro ao excluir mesa: ${err.message || 'falha de conexão'}`, 'error');
      throw err;
    }
  };

  const isTablesLoaded = Boolean(scopeKey) && loadedScopeKey === scopeKey;
  return {
    salonTables,
    setSalonTables,
    fetchTables,
    handleCreateMesa,
    handleCreateMesas,
    handleUpdateMesa,
    handleDeleteMesa,
    isTablesLoaded,
  };
}
