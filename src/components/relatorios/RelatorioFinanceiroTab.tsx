import { ReportPeriodButton } from './ReportPeriodButton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeftRight, CalendarCheck2, RefreshCw, WalletCards } from 'lucide-react';
import { OperationalBanner } from '../shared/OperationalBanner';
import { fetchReportJson, useReportRealtimeRefresh } from './useReportRealtimeRefresh';
import { PeriodoCalendarioModal } from './PeriodoCalendarioModal';
import { ReportActionBar } from './ReportActionBar';
import { ReportDataLoading } from './ReportDataLoading';
import { clearReceiptFocus, readReceiptFocus, useSharedReportPeriod } from './useSharedReportPeriod';

interface RelatorioFinanceiroTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
}

import { receiptLabels } from '../caixa/hoje/CashierHojeDistribuicao';

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatMoney = (value: number | null | undefined) => money.format(Number(value) || 0);
const formatDate = (value: string) => value.split('-').reverse().join('/');

export const RelatorioFinanceiroTab: React.FC<RelatorioFinanceiroTabProps> = ({
  apiBaseUrl,
  authHeaders,
}) => {
  const { dataInicio, dataFim, applyPeriod } = useSharedReportPeriod();
  const [receiptFocus] = useState(readReceiptFocus);
  const focusScrolled = useRef(false);
  const [isLoading, setIsLoading] = useState(true);
  const reportScope = JSON.stringify([apiBaseUrl, authHeaders.Authorization, dataInicio, dataFim]);
  const [snapshot, setSnapshot] = useState<{ scope: string; value: any } | null>(null);
  const stats = snapshot?.scope === reportScope ? snapshot.value : null;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const requestRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);

  const fetchFinanceiroData = useCallback(async () => {
    const requestId = ++requestRef.current;
    reportAbortRef.current?.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const nextStats = await fetchReportJson<any>(
        `${apiBaseUrl}/comandas/estatisticas/geral?data_inicio=${dataInicio}&data_fim=${dataFim}&incluir_origens=true`,
        authHeaders,
        controller.signal,
      );
      if (requestRef.current === requestId) setSnapshot({ scope: reportScope, value: nextStats });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      if (requestRef.current === requestId) setErrorMsg('Não foi possível carregar a conciliação financeira.');
    } finally {
      if (requestRef.current === requestId) setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders, dataFim, dataInicio, reportScope]);

  useEffect(() => {
    void fetchFinanceiroData();
    return () => { requestRef.current += 1; reportAbortRef.current?.abort(); };
  }, [fetchFinanceiroData]);

  useReportRealtimeRefresh(fetchFinanceiroData);
  useEffect(() => {
    if (!stats || !receiptFocus || focusScrolled.current) return;
    const heading = receiptFocus.kind === 'origem' ? 'receipt-origins-heading' : 'payment-methods-heading';
    const element = document.getElementById(heading);
    if (element) {
      focusScrolled.current = true;
      clearReceiptFocus();
      element.scrollIntoView({ block: 'start' });
      element.focus({ preventScroll: true });
    }
  }, [stats, receiptFocus]);

  const gross = Number(stats?.vendas_brutas || 0);
  const refunds = Number(stats?.estornos || 0);
  const net = Number(stats?.vendas_liquidas ?? stats?.faturamento ?? 0);
  const todayNet = Number(stats?.faturamento_hoje || 0);
  const totalAccounts = Number(stats?.total_pedidos || 0);
  const netAverageTicket = Number(stats?.ticket_medio || 0);
  const grossBreakdown = stats?.breakdown_bruto || {};
  const refundBreakdown = stats?.breakdown_estornos || {};
  const netBreakdown = stats?.breakdown_pagamentos || {};
  const comparison = stats?.comparativo_anterior || {};
  const hasPrevious = Boolean(comparison.tem_base_anterior);
  const netDelta = Number(comparison.variacao_recebido_pct || 0);

  const methods = useMemo(() => [
    { key: 'pix', name: 'Pix', gross: Number(grossBreakdown.pix || 0), refunds: Number(refundBreakdown.pix || 0), net: Number(netBreakdown.pix || 0) },
    { key: 'cartao', name: 'Cartão', gross: Number(grossBreakdown.cartao || 0), refunds: Number(refundBreakdown.cartao || 0), net: Number(netBreakdown.cartao || 0) },
    { key: 'dinheiro', name: 'Dinheiro', gross: Number(grossBreakdown.dinheiro || 0), refunds: Number(refundBreakdown.dinheiro || 0), net: Number(netBreakdown.dinheiro || 0) },
  ], [grossBreakdown, refundBreakdown, netBreakdown]);

  const operationalRange = stats?.dia_operacional_inicio && stats?.dia_operacional_fim
    ? `${formatDate(stats.dia_operacional_inicio)} a ${formatDate(stats.dia_operacional_fim)}`
    : `${formatDate(dataInicio)} a ${formatDate(dataFim)}`;

  return (
    <div className="space-y-5 text-left animate-fade-in">
      <OperationalBanner
        id="reports-financial-heading"
        eyebrow="CONCILIAÇÃO FINANCEIRA POR PERÍODO"
        title="Recebimentos"
        accent="por período"
        description={`Pagamentos aprovados e estornos conciliados pela data do evento financeiro (${operationalRange}) — independente do fechamento de turno do Caixa.`}
        metrics={[
          { label: 'recebido após estornos', value: stats ? formatMoney(net) : '—' },
          { label: 'pagamentos aprovados', value: stats ? formatMoney(gross) : '—' },
          { label: 'valor devolvido', value: stats ? formatMoney(refunds) : '—', valueClassName: refunds > 0 ? 'text-rose-700 dark:text-rose-300' : undefined },
          { label: 'média por conta', value: stats && totalAccounts ? formatMoney(netAverageTicket) : '—' },
        ]}
      />

      {/* Separação explícita entre Conciliação por Período vs. Fechamento de Turno do Caixa */}
      <section
        aria-label="Diferença entre conciliação por período e fechamento de turno"
        className="grid gap-3 rounded-2xl border border-koma-border bg-koma-panel p-4 text-xs sm:grid-cols-2"
      >
        <div className="flex items-start gap-2.5">
          <CalendarCheck2 size={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
          <div>
            <strong className="block text-koma-foreground">Esta tela: Conciliação por período</strong>
            <p className="mt-0.5 leading-relaxed text-koma-muted">
              Soma pagamentos aprovados e devoluções pela data de liquidação/evento no intervalo escolhido, para conferência com Pix, adquirente e banco.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5 border-t border-koma-border pt-3 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <ArrowLeftRight size={16} className="mt-0.5 shrink-0 text-koma-secondary" aria-hidden="true" />
          <div>
            <strong className="block text-koma-foreground">Aba Caixa: Fechamento de turno</strong>
            <p className="mt-0.5 leading-relaxed text-koma-muted">
              Confere gaveta física em dinheiro, suprimentos, sangrias e totais do turno aberto/fechado pelo operador. Para resultado de competência, use o DRE Gerencial.
            </p>
          </div>
        </div>
      </section>

      <ReportActionBar info={(
        stats ? <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
          <span><strong className="text-koma-foreground">{totalAccounts}</strong> {totalAccounts === 1 ? 'conta recebida' : 'contas recebidas'}</span>
          <span>Hoje: <strong className="text-emerald-700 dark:text-emerald-300">{formatMoney(todayNet)}</strong></span>
          {hasPrevious && <span className={netDelta < 0 ? 'font-bold text-rose-700 dark:text-rose-300' : 'font-bold text-emerald-700 dark:text-emerald-300'}>Recebido {netDelta >= 0 ? '+' : ''}{netDelta.toLocaleString('pt-BR')}% vs. período anterior</span>}
        </div> : <span>{errorMsg ? 'Recebimentos indisponíveis' : 'Carregando recebimentos…'}</span>
      )}>
          <ReportPeriodButton inicio={dataInicio} fim={dataFim} onClick={() => setShowCalendarModal(true)} />
          <button type="button" onClick={() => void fetchFinanceiroData()} className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-xl border border-koma-border bg-koma-raised p-2 text-koma-subtle transition-all hover:text-koma-foreground" title="Atualizar relatório" aria-label="Atualizar relatório financeiro">
            <RefreshCw size={14} className={isLoading ? 'motion-safe:animate-spin' : ''} aria-hidden="true" />
          </button>
      </ReportActionBar>

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-2xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
          <AlertCircle size={16} className="shrink-0" aria-hidden="true" /> {errorMsg}{stats && ' Última leitura disponível.'}
        </div>
      )}

      {!stats && !errorMsg && <ReportDataLoading label="Carregando recebimentos" variant="receipts" />}
      {stats && <>
      <section className="overflow-hidden rounded-3xl border border-koma-border bg-koma-panel shadow-xs" aria-labelledby="payment-methods-heading">
        <div className="flex flex-col gap-1 border-b border-koma-border p-4 sm:flex-row sm:items-end sm:justify-between sm:p-5">
          <div>
            <h3 id="payment-methods-heading" tabIndex={-1} className="flex items-center gap-2 font-serif text-sm font-bold text-koma-foreground">
              <WalletCards size={16} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" /> Conciliação por meio de pagamento
            </h3>
            <p className="mt-1 text-[11px] text-koma-muted">Participação no líquido do período com conferência direta de bruto e estornos.</p>
          </div>
          <strong className="font-mono tabular-nums text-sm text-emerald-700 dark:text-emerald-300">{formatMoney(net)}</strong>
        </div>

        <div className="divide-y divide-koma-border">
          {methods.map((method) => {
            const share = net > 0 ? Math.max(0, Math.min(100, (method.net / net) * 100)) : 0;
            return (
              <article key={method.key} className={`grid gap-3 p-4 hover:bg-koma-raised/40 sm:grid-cols-[minmax(8rem,0.8fr)_minmax(12rem,2fr)_repeat(3,minmax(7rem,0.8fr))] sm:items-center sm:px-5 ${receiptFocus?.kind === 'pagamento' && receiptFocus.id === method.key ? 'bg-koma-raised' : ''}`}>
                <div className="flex items-center justify-between sm:block">
                  <strong className="text-xs text-koma-foreground">{method.name}</strong>
                  <span className="font-mono tabular-nums text-[11px] font-bold text-koma-muted sm:hidden">{share.toFixed(0)}%</span>
                </div>
                <div className="space-y-1.5">
                  <div className="h-2 overflow-hidden rounded-full bg-koma-input">
                    <div className="h-full rounded-full bg-emerald-600 transition-all duration-500" style={{ width: `${share}%` }} />
                  </div>
                  <span className="hidden font-mono tabular-nums text-[10px] text-koma-muted sm:block">{share.toFixed(0)}% da receita líquida</span>
                </div>
                <div className="flex justify-between gap-2 sm:block sm:text-right"><span className="text-[10px] uppercase text-koma-muted">Bruto</span><strong className="block font-mono tabular-nums text-xs text-koma-foreground">{formatMoney(method.gross)}</strong></div>
                <div className="flex justify-between gap-2 sm:block sm:text-right"><span className="text-[10px] uppercase text-koma-muted">Estornos</span><strong className="block font-mono tabular-nums text-xs text-rose-700 dark:text-rose-300">− {formatMoney(method.refunds)}</strong></div>
                <div className="flex justify-between gap-2 sm:block sm:text-right"><span className="text-[10px] uppercase text-koma-muted">Líquido</span><strong className="block font-mono tabular-nums text-xs text-emerald-700 dark:text-emerald-300">{formatMoney(method.net)}</strong></div>
              </article>
            );
          })}
        </div>

        <div className="flex flex-col gap-1 border-t border-koma-border bg-koma-raised px-4 py-3 text-xs font-bold text-koma-foreground sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <span>Conferência do período ({operationalRange})</span>
          <span className="font-mono tabular-nums">{formatMoney(gross)} − {formatMoney(refunds)} = {formatMoney(net)}</span>
        </div>
      </section>

      {Array.isArray(stats?.origens_detalhe) && (
        <section className="overflow-hidden rounded-lg border border-koma-border bg-koma-panel" aria-labelledby="receipt-origins-heading">
          <h3 id="receipt-origins-heading" tabIndex={-1} className="border-b border-koma-border px-4 py-3 text-sm font-semibold">Recebimentos por origem</h3>
          <p className="px-4 py-2 text-xs text-koma-muted">Alocações financeiras do período; origem não comprovada permanece identificada como desconhecida.</p>
          <div className="divide-y divide-koma-border">
            {stats.origens_detalhe.map((row: {id:string;bruto:number;estornos:number;liquido:number}) => (
              <article key={row.id} className={`grid grid-cols-2 gap-2 px-4 py-3 tabular-nums sm:grid-cols-4 ${receiptFocus?.kind === 'origem' && receiptFocus.id === row.id ? 'bg-koma-raised' : ''}`}>
                <strong className="text-sm text-koma-foreground">{receiptLabels[row.id] ?? 'Outros'}</strong>
                <span className="text-xs text-koma-secondary">Bruto <strong className="block text-sm text-koma-foreground">{formatMoney(row.bruto)}</strong></span>
                <span className="text-xs text-koma-secondary">Estornos <strong className="block text-sm text-koma-foreground">{formatMoney(row.estornos)}</strong></span>
                <span className="text-xs text-koma-secondary">Líquido <strong className="block text-sm text-koma-foreground">{formatMoney(row.liquido)}</strong></span>
              </article>))}
            {!stats.origens_detalhe.length && <p className="px-4 py-3 text-sm text-koma-muted">Nenhuma origem de recebimento neste período.</p>}
          </div>
        </section>
      )}

      <div className="flex items-start gap-2 rounded-2xl border border-koma-border bg-koma-panel p-3.5 text-[11px] leading-relaxed text-koma-muted">
        <AlertCircle size={14} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
        <span><strong className="text-koma-foreground">Sobre o valor exibido:</strong> taxas da maquininha, antecipação e delivery ainda não são descontadas automaticamente. O total reflete pagamentos aprovados menos devoluções registradas no período.</span>
      </div>

      </>}
      {showCalendarModal && (
        <PeriodoCalendarioModal
          onClose={() => setShowCalendarModal(false)}
          dataInicio={dataInicio}
          dataFim={dataFim}
          onApply={applyPeriod}
        />
      )}
    </div>
  );
};
