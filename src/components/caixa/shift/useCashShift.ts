import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { createVisibleRefresh } from '../../../utils/visibleRefresh';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CaixaMovimentacao, CaixaTurno, FechamentoCaixaResult } from '../../../types';
import type { CaixaPanelProps, CashierNotice } from '../cashierContracts';

type Props = Pick<CaixaPanelProps, 'apiBaseUrl' | 'authHeaders' | 'onRefreshTurnoResumo'> & {
  movementsVisible: boolean;
  showToast: CashierNotice;
  setErrorMsg: (value: string) => void;
  setIsLoading: (value: boolean) => void;
};

export type CashShiftLoadState = 'loading' | 'loaded' | 'error';

/** Owns shift state, effects and actions; composition supplies only cross-feature dependencies. */
export function useCashShift({
  apiBaseUrl,
  authHeaders,
  onRefreshTurnoResumo,
  movementsVisible,
  showToast,
  setErrorMsg,
  setIsLoading,
}: Props) {
  // Turno & Sync state. null means "no open shift" only after turnoLoadState=loaded;
  // before that it means "unknown", never "closed".
  const [turno, setTurno] = useState<CaixaTurno | null>(null);
  const [turnoLoadState, setTurnoLoadState] = useState<CashShiftLoadState>('loading');
  const turnoRequestIdRef = useRef(0);

  const [showAbrirModal, setShowAbrirModal] = useState(false);
  const [caixaMovimentacoes, setCaixaMovimentacoes] = useState<CaixaMovimentacao[]>([]);
  // A lista vazia só é autoritativa depois da primeira leitura concluir.
  const [isCaixaMovimentacoesLoading, setIsCaixaMovimentacoesLoading] = useState(true);
  const caixaMovimentacoesRequestRef = useRef(0);
  const movementsVisibleRef = useRef(movementsVisible);
  movementsVisibleRef.current = movementsVisible;
  const [fechamentoResult, setFechamentoResult] = useState<FechamentoCaixaResult | null>(null);
  const [showSangriaModal, setShowSangriaModal] = useState<boolean>(false);
  const [showSuprimentoModal, setShowSuprimentoModal] = useState<boolean>(false);
  const [saldoInicial, setSaldoInicial] = useState<number | ''>(100);
  const [isOpeningShift, setIsOpeningShift] = useState(false);
  const [movimentacoesError, setMovimentacoesError] = useState<string | null>(null);
  const isOpeningShiftRef = useRef(false);
  const isMovingCashRef = useRef(false);
  const isClosingShiftRef = useRef(false);

  const fetchTurno = async () => {
    const requestId = ++turnoRequestIdRef.current;
    try {
      // Depois da primeira leitura, uma reconciliação de foco/realtime não deve
      // apagar um estado já conhecido. Mantemos o último snapshot válido até a
      // nova resposta chegar; "loading" é reservado ao bootstrap inicial.
      setTurnoLoadState((current) => (current === 'loaded' ? current : 'loading'));
      setIsLoading(true);
      const res = await fetch(`${apiBaseUrl}/caixa/turno/atual`, { headers: authHeaders });
      if (!res.ok) {
        if (requestId === turnoRequestIdRef.current) {
          setTurnoLoadState((current) => (current === 'loaded' ? current : 'error'));
        }
        return;
      }
      const data = await res.json();
      if (requestId !== turnoRequestIdRef.current) return;
      setTurno(data);
      setTurnoLoadState('loaded');
    } catch (err) {
      if (requestId === turnoRequestIdRef.current) {
        console.error('Error fetching shift status', err);
        setTurnoLoadState((current) => (current === 'loaded' ? current : 'error'));
      }
    } finally {
      if (requestId === turnoRequestIdRef.current) setIsLoading(false);
    }
  };

  const fetchTurnoResumo = onRefreshTurnoResumo;

  const fetchCaixaMovimentacoes = useCallback(async () => {
    const requestId = ++caixaMovimentacoesRequestRef.current;
    setIsCaixaMovimentacoesLoading(true);
    setMovimentacoesError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/movimentacoes`, { headers: authHeaders });
      if (!res.ok) throw new Error(`Falha ao consultar movimentações (${res.status})`);
      const data: CaixaMovimentacao[] = await res.json();
      if (requestId === caixaMovimentacoesRequestRef.current) {
        setCaixaMovimentacoes(data);
        setMovimentacoesError(null);
      }
    } catch (error) {
      if (requestId === caixaMovimentacoesRequestRef.current) {
        console.error('Erro ao buscar movimentações de caixa:', error);
        setMovimentacoesError(error instanceof Error ? error.message : 'Não foi possível carregar as movimentações.');
      }
    } finally {
      if (requestId === caixaMovimentacoesRequestRef.current) setIsCaixaMovimentacoesLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  // History is a secondary read model. Do not scan it on every cash event
  // while the operator works in orders, dashboard or another financial tab.
  useEffect(() => {
    if (!movementsVisible) return;
    const refresh = createVisibleRefresh(fetchCaixaMovimentacoes,
      () => !document.hidden && navigator.onLine);
    refresh.resume();
    window.addEventListener('koma_cash_updated', refresh.invalidate);
    window.addEventListener('focus', refresh.resume);
    window.addEventListener('online', refresh.invalidate);
    document.addEventListener('visibilitychange', refresh.resume);
    return () => {
      refresh.stop();
      ++caixaMovimentacoesRequestRef.current;
      window.removeEventListener('koma_cash_updated', refresh.invalidate);
      window.removeEventListener('focus', refresh.resume);
      window.removeEventListener('online', refresh.invalidate);
      document.removeEventListener('visibilitychange', refresh.resume);
    };
  }, [movementsVisible, fetchCaixaMovimentacoes]);

  const handleRegistrarSangria = async (payload: { valor: number; motivo: string; observacao: string }) => {
    if (isMovingCashRef.current) return;
    isMovingCashRef.current = true;
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/sangria`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Erro ao registrar sangria.');
      }
      showToast('Sangria registrada com sucesso!');
      await fetchTurnoResumo();
      if (movementsVisibleRef.current) await fetchCaixaMovimentacoes();
    } finally {
      isMovingCashRef.current = false;
    }
  };

  const handleRegistrarSuprimento = async (payload: { valor: number; motivo: string; observacao: string }) => {
    if (isMovingCashRef.current) return;
    isMovingCashRef.current = true;
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/suprimento`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Erro ao registrar suprimento.');
      }
      showToast('Suprimento registrado com sucesso!');
      await fetchTurnoResumo();
      if (movementsVisibleRef.current) await fetchCaixaMovimentacoes();
    } finally {
      isMovingCashRef.current = false;
    }
  };

  const handleConfirmarFechamento = async (payload: {
    declarado_dinheiro: number;
    declarado_cartao: number;
    declarado_pix: number;
    observacao: string;
  }) => {
    if (isClosingShiftRef.current) return;
    isClosingShiftRef.current = true;
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/fechamento`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Erro ao fechar caixa.');
      }
      const resultData = await res.json();
      // A confirmação do servidor é autoritativa; invalida leituras anteriores
      // para que uma resposta atrasada não restaure o turno já encerrado.
      ++turnoRequestIdRef.current;
      setTurno(null);
      setTurnoLoadState('loaded');
      setIsLoading(false);
      setFechamentoResult(resultData);
      showToast('Turno de caixa encerrado com sucesso!');
      await fetchTurnoResumo();
    } finally {
      isClosingShiftRef.current = false;
    }
  };

  const handleAbrirCaixa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOpeningShiftRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg('Sem conexão com a internet. Reconecte antes de abrir o caixa.');
      return;
    }
    setErrorMsg('');
    isOpeningShiftRef.current = true;
    setIsOpeningShift(true);
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/turno/abrir`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ saldo_inicial: Number(saldoInicial || 0) }),
      });
      if (res.ok) {
        setShowAbrirModal(false);
        void fetchTurno();
        void fetchTurnoResumo();
      } else {
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.detail || 'Erro ao abrir caixa');
      }
    } catch (err) {
      setErrorMsg('Erro de conexão ao servidor.');
    } finally {
      isOpeningShiftRef.current = false;
      setIsOpeningShift(false);
    }
  };

  return {
    turno,
    turnoLoadState,
    showAbrirModal,
    setShowAbrirModal,
    caixaMovimentacoes,
    isCaixaMovimentacoesLoading,
    movimentacoesError,
    isOpeningShift,
    fechamentoResult,
    setFechamentoResult,
    showSangriaModal,
    setShowSangriaModal,
    showSuprimentoModal,
    setShowSuprimentoModal,
    saldoInicial,
    setSaldoInicial,
    fetchTurno,
    fetchTurnoResumo,
    fetchCaixaMovimentacoes,
    handleRegistrarSangria,
    handleRegistrarSuprimento,
    handleConfirmarFechamento,
    handleAbrirCaixa,
  };
}
