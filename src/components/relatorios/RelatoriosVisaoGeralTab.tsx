import { snapshotFetch as fetch } from '../../utils/snapshotFetch';
import { ReportPeriodButton } from './ReportPeriodButton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  TrendingUp,
  TrendingDown,
  Target,
  Calendar as CalendarIcon,
  Download,
  Eye,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip
} from 'recharts';
import { PeriodoCalendarioModal } from './PeriodoCalendarioModal';
import { VendasDetalhesDrawer, VendaDetalheItem } from './VendasDetalhesDrawer';
import { MoneyInput } from '../MoneyInput';
import { KomaCompactEmptyState } from '../shared/KomaCompactEmptyState';
import { OperationalBanner } from '../shared/OperationalBanner';
import { fetchReportJson, useReportRealtimeRefresh } from './useReportRealtimeRefresh';
import { ReportActionBar } from './ReportActionBar';
import { ReportDataLoading } from './ReportDataLoading';
import { MonthlyGoal } from './MonthlyGoal';
import { calendarGoalPace, economicVariance } from './monthlyGoalPace';
import { PriorReceipts, ReportSparklines, priorReportPeriod } from './ReportComparisons';
import { useSharedReportPeriod } from './useSharedReportPeriod';

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatMoney = (value: number | null | undefined) => money.format(Number(value) || 0);
const formatDate = (value: string) => value.split('-').reverse().join('/');

interface RelatoriosVisaoGeralTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  showToast: (msg: string) => void;
}

const CustomChartTooltip = ({ active, payload, label }: any) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-koma-panel border border-koma-border p-3 rounded-2xl shadow-xl text-left font-sans space-y-1 z-50">
        <p className="text-[10px] font-bold text-koma-subtle">{label}</p>
        {payload.map((entry: any, index: number) => (
          <p key={index} className="text-xs font-bold font-mono" style={{ color: entry.color }}>
            {entry.name}: {typeof entry.value === 'number' && (entry.name.toLowerCase().includes('faturam') || entry.name.toLowerCase().includes('total') || entry.name.toLowerCase().includes('recebido')) ? formatMoney(entry.value) : entry.value}
          </p>
        ))}
      </div>
    );
  }
  return null;
};

export const RelatoriosVisaoGeralTab: React.FC<RelatoriosVisaoGeralTabProps> = ({
  apiBaseUrl,
  authHeaders,
  showToast,
}) => {
  const { dataInicio, dataFim, applyPeriod } = useSharedReportPeriod();
  const [isLoading, setIsLoading] = useState(true);
  const [dailyMetric, setDailyMetric] = useState<'faturamento' | 'pedidos'>('faturamento');

  // Modals & Drawers
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [vendasDrawerScope, setVendasDrawerScope] = useState<string | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [newMetaInput, setNewMetaInput] = useState<number | ''>('');

  const reportScope = JSON.stringify([apiBaseUrl, authHeaders.Authorization, dataInicio, dataFim]);
  const [snapshot, setSnapshot] = useState<{ scope: string; value: any } | null>(null);
  const data = snapshot?.scope === reportScope ? snapshot.value : null;
  const [hasError, setHasError] = useState(false);
  const [vendasDetalhes, setVendasDetalhes] = useState<VendaDetalheItem[]>([]);
  const [isLoadingVendas, setIsLoadingVendas] = useState(false);
  const [hasVendasError, setHasVendasError] = useState(false);
  const vendasAbortRef = useRef<AbortController | null>(null);
  const requestRef = useRef(0);
  const reportAbortRef = useRef<AbortController | null>(null);

  const fetchVisaoGeral = useCallback(async (inicio = dataInicio, fim = dataFim) => {
    const requestId = ++requestRef.current;
    reportAbortRef.current?.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;
    setIsLoading(true);
    setHasError(false);
    try {
      const json = await fetchReportJson<any>(
        `${apiBaseUrl}/relatorios/visao-geral?data_inicio=${inicio}&data_fim=${fim}`,
        authHeaders,
        controller.signal,
      );
      if (requestRef.current === requestId) setSnapshot({ scope: JSON.stringify([apiBaseUrl, authHeaders.Authorization, inicio, fim]), value: json });
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Erro ao buscar visão geral:', err);
      if (requestRef.current === requestId) setHasError(true);
    } finally {
      if (requestRef.current === requestId) setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders, dataFim, dataInicio]);

  const fetchVendasDetalhes = async (inicio: string, fim: string) => {
    vendasAbortRef.current?.abort();
    const controller = new AbortController();
    vendasAbortRef.current = controller;
    setVendasDetalhes([]);
    setHasVendasError(false);
    setIsLoadingVendas(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/relatorios/vendas-detalhes?data_inicio=${inicio}&data_fim=${fim}`,
        { headers: authHeaders, signal: controller.signal },
      );
      if (!res.ok) throw new Error(`Falha ao carregar vendas (${res.status}).`);
      const json: VendaDetalheItem[] = await res.json();
      if (!controller.signal.aborted) setVendasDetalhes(json);
    } catch (err) {
      if (!controller.signal.aborted) setHasVendasError(true);
    } finally {
      if (!controller.signal.aborted) setIsLoadingVendas(false);
    }
  };
  useEffect(() => {
    setVendasDrawerScope(null);
    return () => vendasAbortRef.current?.abort();
  }, [reportScope]);

  useEffect(() => {
    void fetchVisaoGeral();
    return () => { requestRef.current += 1; reportAbortRef.current?.abort(); };
  }, [fetchVisaoGeral]);

  useReportRealtimeRefresh(fetchVisaoGeral);

  const handleApplyPeriod = (inicio: string, fim: string) => {
    applyPeriod(inicio, fim);
  };

  const handleSaveMeta = async () => {
    const val = Number(newMetaInput);
    if (newMetaInput === '' || !Number.isFinite(val) || val < 0) {
      showToast('Por favor insira um valor válido de meta.');
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/relatorios/meta-mensal`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ meta_mensal: val }),
      });
      if (res.ok) {
        showToast('Meta mensal atualizada com sucesso!');
        setEditingMeta(false);
        fetchVisaoGeral(dataInicio, dataFim);
      }
    } catch (err) {
      showToast('Erro ao salvar meta mensal.');
    }
  };

  const handleExportCsv = () => {
    if (!data) return;
    const goal = calendarGoalPace(data.corte_local, data.meta_realizada, data.meta_mensal, data.meta_historico);
    let csv = `Período;${formatDate(dataInicio)} a ${formatDate(dataFim)}\nCritério;Data do pagamento e do estorno\nMétrica;Valor\n`;
    csv += `Recebimentos Líquidos (R$);${data.faturamento_total}\n`;
    csv += `Contas únicas;${data.total_pedidos}\n`;
    csv += `Ticket Médio (R$);${data.total_pedidos > 0 ? data.ticket_medio : '—'}\n`;
    csv += `Clientes Ativos;${data.clientes_ativos}\n`;
    csv += `Meta Mensal (R$);${data.meta_mensal}\n`;
    csv += `Meta Realizada (R$);${data.meta_realizada}\n`;
    csv += `Meta Restante (R$);${data.meta_restante}\n`;
    csv += `Progresso Meta (%);${data.meta_percentual}%\n`;
    csv += `Corte da meta;${data.corte_local ?? '—'}\n`;
    csv += `Projeção linear (R$);${goal?.projection?.toFixed(2) ?? '—'}\n`;
    csv += `Média Diária Necessária (R$);${goal?.neededDaily.toFixed(2) ?? '—'}\n`;

    csv += '\nData;Contas com recebimento por Dia;Recebido (R$)\n';
    (data.vendas_por_dia || []).forEach((v: any) => {
      csv += `"${v.data}";${v.quantidade_pedidos};${v.total.toFixed(2)}\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `relatorio_visao_geral_${dataInicio}_a_${dataFim}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Process data for charts
  const vendasPorDiaChartData = (data?.vendas_por_dia || []).map((item: any) => ({
    data: item.data ? item.data.split('-').slice(1).reverse().join('/') : '',
    faturamento: item.total || 0,
    pedidos: item.quantidade_pedidos || 0,
  }));

  const horariosPicoChartData = (data?.entrada_pedidos_por_hora || [])
    .filter((h: any) => h.total_pedidos > 0)
    .map((h: any) => ({
      hora: h.hora,
      pedidos: h.total_pedidos,
    }));

  const quickRead = useMemo(() => {
    const comparison = data?.comparativo_anterior || {};
    const hasPrevious = comparison.faturamento_anterior > 0 && Number.isFinite(data?.faturamento_total);
    const revenueDelta = hasPrevious ? economicVariance(data.faturamento_total, comparison.faturamento_anterior).percent : null;
    const ordersDelta = comparison.pedidos_anteriores > 0 ? comparison.variacao_pedidos_pct : null;
    const peak = [...(data?.entrada_pedidos_por_hora || [])]
      .filter((row: any) => Number(row.total_pedidos || 0) > 0)
      .sort((a: any, b: any) => Number(b.total_pedidos || 0) - Number(a.total_pedidos || 0))[0];
    const gross = Number(data?.vendas_brutas || 0);
    const refunds = Number(data?.estornos || 0);
    return {
      hasPrevious,
      revenueDelta,
      ordersDelta,
      peak,
      refundRate: gross > 0 ? (refunds / gross) * 100 : null,
      refundChange: Number.isFinite(comparison.estornos_anteriores)
        ? economicVariance(refunds, comparison.estornos_anteriores, 'cost') : null,
      refunds,
    };
  }, [data]);

  return (
    <div className={"space-y-6 text-left animate-fade-in"}>
      <OperationalBanner
        id="reports-overview-heading"
        screenTitle="Relatórios — Visão geral"
        eyebrow="VISÃO GERAL"
        title="Decisões"
        accent="em uma leitura"
        description={`Resultados de ${formatDate(dataInicio)} a ${formatDate(dataFim)}, atualizados pela operação.`}
        metrics={[
          { label: 'recebido líquido', value: data ? formatMoney(data.faturamento_total) : '—' },
          { label: 'contas únicas', value: data?.total_pedidos ?? '—' },
          { label: 'média por conta', value: data?.total_pedidos > 0 ? formatMoney(data.ticket_medio) : '—' },
          { label: data?.clientes_ativos === 1 ? 'cliente cadastrado' : 'clientes cadastrados', value: data?.clientes_ativos ?? '—' },
        ]}
      />

      <ReportActionBar info={(
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={clsx('h-2 w-2 rounded-full', isLoading ? 'motion-safe:animate-pulse bg-amber-500' : hasError ? 'bg-koma-danger-text' : 'bg-emerald-500')} />
          <span>{isLoading || !data && !hasError ? 'Atualizando indicadores…' : hasError ? data ? 'Última leitura disponível' : 'Indicadores indisponíveis' : 'Recebido no dia do pagamento, menos estornos do período'}</span>
          <PriorReceipts start={dataInicio} end={dataFim} current={data?.faturamento_total} base={data?.comparativo_anterior?.faturamento_anterior}/>
        </div>
      )}>
          <button
            type="button"
            disabled={!data || hasError}
            onClick={() => {
              setVendasDrawerScope(reportScope);
              fetchVendasDetalhes(dataInicio, dataFim);
            }}
            className="px-3.5 py-2 bg-emerald-500/15 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 rounded-xl text-[10px] font-extrabold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1.5 shadow-sm"
          >
            <Eye size={14} />
            Ver vendas
          </button>

          <ReportPeriodButton inicio={dataInicio} fim={dataFim} onClick={() => setShowCalendarModal(true)} />

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!data || isLoading || hasError}
            className="px-3 py-2 bg-koma-raised hover:bg-koma-card border border-koma-border text-koma-muted hover:text-koma-foreground rounded-xl text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            title="Exportar CSV"
          >
            <Download size={14} />
            Exportar
          </button>
      </ReportActionBar>

      {hasError && !isLoading && (
        <div className="bg-koma-panel border border-koma-danger-border rounded-3xl p-8 text-center space-y-4 max-w-md mx-auto my-6 animate-fade-in">
          <div className="w-12 h-12 rounded-full bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
            <span className="font-bold text-lg">!</span>
          </div>
          <div className="space-y-1">
            <h3 className="text-koma-foreground font-bold text-sm">Não foi possível carregar os dados</h3>
            <p className="text-koma-subtle text-xs">Ocorreu uma falha ao comunicar com o servidor. Por favor, tente novamente.</p>
          </div>
          <button
            type="button"
            onClick={() => fetchVisaoGeral(dataInicio, dataFim)}
            className="koma-btn-success min-h-11 px-4 py-2 font-bold text-xs rounded-xl transition-all cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {!hasError && data && (
        <section className="grid grid-cols-1 gap-3 lg:grid-cols-3" aria-label="Leitura rápida para decisão">
          <article className={clsx('rounded-2xl border p-4', quickRead.hasPrevious && quickRead.revenueDelta < 0 ? 'border-rose-500/30 bg-rose-500/10' : 'border-koma-border bg-koma-panel')}>
            <div className="flex items-start gap-3">
              {quickRead.revenueDelta !== null && quickRead.revenueDelta !== 0 && (quickRead.revenueDelta < 0
                ? <TrendingDown size={17} className="mt-0.5 shrink-0 text-koma-danger-text" />
                : <TrendingUp size={17} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300" />)}
              <div>
                <strong className="block text-xs text-koma-foreground">
                  {quickRead.hasPrevious
                    ? quickRead.revenueDelta === 0 ? 'Recebido estável' : `Recebido ${quickRead.revenueDelta > 0 ? 'subiu' : 'caiu'} ${Math.abs(quickRead.revenueDelta).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
                    : 'Sem base positiva para comparar o recebido'}
                </strong>
                <span className="mt-1 block text-[10px] text-koma-muted">
                  {Number.isFinite(quickRead.ordersDelta) && `Contas ${quickRead.ordersDelta >= 0 ? '+' : ''}${quickRead.ordersDelta.toLocaleString('pt-BR')}% · `}Base de {priorReportPeriod(dataInicio, dataFim)}
                </span>
              </div>
            </div>
          </article>

          <article className="rounded-2xl border border-koma-border bg-koma-panel p-4">
            <div className="flex items-start gap-3">
              <Clock size={17} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300" />
              <div>
                <strong className="block text-xs text-koma-foreground">{quickRead.peak ? `Pico de movimento às ${quickRead.peak.hora}` : Array.isArray(data?.entrada_pedidos_por_hora) ? 'Sem horário de pico' : 'Horário de pico indisponível'}</strong>
                <span className="mt-1 block text-[10px] text-koma-muted">
                  {quickRead.peak ? `${quickRead.peak.total_pedidos} pedido${quickRead.peak.total_pedidos === 1 ? ' entrou' : 's entraram'} nessa faixa; planeje a equipe para esse momento.` : Array.isArray(data?.entrada_pedidos_por_hora) ? 'Ainda não há entradas de pedidos no período para orientar a escala.' : 'A leitura por entrada ainda não está disponível nesta atualização.'}
                </span>
              </div>
            </div>
          </article>

          <article className="rounded-2xl border border-koma-border bg-koma-panel p-4">
            <div className="flex items-start gap-3">
              <ShieldCheck size={17} className="mt-0.5 shrink-0 text-koma-secondary" />
              <div>
                <strong className="block text-xs text-koma-foreground">
                  Estornos · {formatMoney(quickRead.refunds)} {quickRead.refundRate !== null && `(${quickRead.refundRate.toFixed(1).replace('.', ',')}% do bruto)`}
                </strong>
                {quickRead.refundChange && <span className="mt-1 block text-xs text-koma-secondary">
                  <strong className={quickRead.refundChange.impact < 0 ? 'text-koma-danger-text' : quickRead.refundChange.impact > 0 ? 'text-koma-success-text' : ''}>
                    {quickRead.refundChange.difference > 0 ? '+' : ''}{formatMoney(quickRead.refundChange.difference)}
                  </strong> vs. {priorReportPeriod(dataInicio, dataFim)}
                </span>}
              </div>
            </div>
          </article>
        </section>
      )}

      {!data && !hasError && <ReportDataLoading label="Carregando relatório" />}
      {data && <>
      {/* Visão Gráfica: Evolução Diária & Horários de Pico */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        <div className="bg-koma-panel border border-koma-border p-4 rounded-lg space-y-4 lg:col-span-6">
          <div className="flex flex-wrap justify-between items-center gap-3 border-b border-koma-border pb-3">
            <div className="flex items-center gap-2">
              <TrendingUp size={16} className="text-emerald-700 dark:text-emerald-400" />
                <span className="font-serif font-bold text-sm text-koma-foreground">{dailyMetric === 'faturamento' ? 'Recebimentos líquidos por dia' : 'Contas com recebimento por dia'}</span>
            </div>
            <div className="flex gap-1" role="group" aria-label="Métrica diária">
              {([['faturamento', 'Recebido'], ['pedidos', 'Contas']] as const).map(([metric, label]) => <button key={metric} type="button" aria-pressed={dailyMetric === metric} onClick={() => setDailyMetric(metric)} className={clsx('cursor-pointer rounded-lg px-2 py-1 text-xs font-bold', dailyMetric === metric ? 'bg-[var(--koma-accent-soft)] text-[var(--koma-accent-text)]' : 'text-koma-muted hover:bg-koma-raised')}>{label}</button>)}
            </div>
          </div>

          <div className={clsx("w-full pt-2", vendasPorDiaChartData.length > 0 && "h-64")}>
            {vendasPorDiaChartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={vendasPorDiaChartData} margin={{ top: 10, right: 10, left: 12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--koma-border-default)" vertical={false} opacity={0.6} />
                  <XAxis dataKey="data" stroke="var(--koma-text-muted)" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="var(--koma-text-muted)" fontSize={11} width={58} tickLine={false} axisLine={false} allowDecimals={dailyMetric === 'faturamento'} tickFormatter={(v) => dailyMetric === 'faturamento' ? Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }) : String(v)} />
                  <Tooltip content={<CustomChartTooltip />} cursor={{ stroke: '#059669', strokeWidth: 1, strokeDasharray: '3 3' }} />
                  <Area isAnimationActive={false} type="linear" dataKey={dailyMetric} name={dailyMetric === 'faturamento' ? 'Recebido (R$)' : 'Contas'} stroke="var(--koma-text-secondary)" strokeWidth={2} fillOpacity={0.12} fill="var(--koma-text-secondary)" baseValue={0} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <KomaCompactEmptyState title="Sem dados no período" titleAs="p" />
            )}
          </div>
        </div>

        <div className="bg-koma-panel border border-koma-border p-4 rounded-lg space-y-4 lg:col-span-6">
          <div className="flex items-center gap-2 border-b border-koma-border pb-3">
            <Clock size={16} className="text-emerald-700 dark:text-emerald-400" />
            <span className="font-serif font-bold text-sm text-koma-foreground">Entrada de pedidos por horário</span>
          </div>

          <p className="text-xs text-koma-muted">Pela entrada, incluindo pedidos abertos e depois cancelados. Cada pedido conta uma vez.</p>
          <div className={clsx("w-full pt-2", horariosPicoChartData.length > 0 && "h-64")}>
            {horariosPicoChartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={horariosPicoChartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--koma-border-default)" vertical={false} opacity={0.6} />
                  <XAxis dataKey="hora" stroke="var(--koma-text-muted)" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="var(--koma-text-muted)" fontSize={11} width={28} tickLine={false} axisLine={false} />
                  <Tooltip content={<CustomChartTooltip />} cursor={{ fill: 'var(--koma-border-default)', opacity: 0.3 }} />
                  <Bar isAnimationActive={false} dataKey="pedidos" name="Pedidos que entraram" fill="var(--koma-text-secondary)" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <KomaCompactEmptyState title="Nenhum pedido registrado nos horários" titleAs="p" />
            )}
          </div>
        </div>
      </div>

      {/* Meta Mensal Block */}
      <div className="bg-koma-panel border border-koma-border p-5 rounded-3xl space-y-4 shadow-xs">
        <div className="flex flex-wrap gap-2 justify-between items-center border-b border-koma-border pb-3">
          <div className="flex items-center gap-2">
            <Target size={18} className="text-emerald-700 dark:text-emerald-400" />
            <span className="font-serif font-bold text-sm text-koma-foreground">Meta do mês atual</span>
          </div>
          {editingMeta ? (
            <div className="flex items-center gap-2">
              <MoneyInput
                placeholder="0,00"
                value={newMetaInput}
                onValueChange={setNewMetaInput}
                selectOnFocus
                aria-label="Meta mensal"
                className="px-2.5 py-1 bg-koma-input border border-koma-border rounded-xl text-koma-foreground font-mono text-[10px] w-28 outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={handleSaveMeta}
                className="px-3 py-1 koma-btn-success rounded-lg text-[9px] font-extrabold uppercase transition-all cursor-pointer shadow-xs"
              >
                Salvar
              </button>
              <button
                type="button"
                onClick={() => setEditingMeta(false)}
                className="px-2 py-1 bg-koma-raised text-koma-muted hover:text-koma-foreground rounded-lg text-[9px] font-bold"
              >
                X
              </button>
            </div>
          ) : (
            (data?.meta_mensal || 0) > 0 && (
              <button
                type="button"
                onClick={() => {
                  setNewMetaInput(Number(data?.meta_mensal || 0));
                  setEditingMeta(true);
                }}
                className="px-3 py-1 bg-koma-raised hover:bg-koma-card border border-koma-border text-koma-muted hover:text-koma-foreground rounded-lg text-[9px] font-bold uppercase tracking-wider transition-all cursor-pointer"
              >
                Configurar Meta
              </button>
            )
          )}
        </div>

        {(data?.meta_mensal || 0) <= 0 && !editingMeta ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-koma-muted font-medium">Defina uma meta para acompanhar o ritmo do mês.</p>
            <button
              type="button"
              onClick={() => {
                setNewMetaInput('');
                setEditingMeta(true);
              }}
              className="px-5 py-2.5 koma-btn-success rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer inline-flex items-center gap-2 shadow-xs"
            >
              <Target size={15} />
              <span>Definir Meta Mensal</span>
            </button>
          </div>
        ) : (
          <MonthlyGoal cutoff={data.corte_local} month={{
            recebido: data.meta_realizada, pedidos: data.meta_quantidade_pedidos,
            historico: data.meta_historico ?? [], meta: { valor: data.meta_mensal },
          }}/>
        )}
      </div>

      <details className="group overflow-hidden rounded-3xl border border-koma-border bg-koma-panel shadow-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between p-4 text-sm font-bold text-koma-foreground transition-colors hover:bg-koma-raised/60">
          <span>Ver detalhamento em tabelas</span>
          <span className="text-[10px] font-medium text-koma-muted group-open:hidden">Abrir</span>
          <span className="hidden text-[10px] font-medium text-koma-muted group-open:inline">Recolher</span>
        </summary>
      <div className="grid grid-cols-1 gap-4 border-t border-koma-border p-3 sm:p-4 lg:grid-cols-2">
        <div className="bg-koma-panel border border-koma-border p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl space-y-3 sm:space-y-4 shadow-xs">
          <div className="flex justify-between items-center border-b border-koma-border pb-2">
            <span className="font-serif font-bold text-sm text-koma-foreground">Contas e recebimentos por dia</span>
          </div>
          <ReportSparklines days={data.vendas_por_dia ?? []} cutoff={data.corte_local}/>

          <div className="overflow-x-auto border border-koma-border rounded-xl sm:rounded-2xl">
            <table className="w-full text-left text-[10px]">
              <thead className="bg-koma-raised border-b border-koma-border text-koma-subtle uppercase tracking-wider font-bold sticky top-0">
                <tr>
                  <th className="p-2.5 sm:p-3">Data</th>
                  <th className="p-2.5 sm:p-3 font-mono text-center">Qtd Pedidos</th>
                  <th className="p-2.5 sm:p-3 font-mono text-right">Recebido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border">
                {(data?.vendas_por_dia || []).map((v: any) => {
                  const parts = (v.data || '').split('-');
                  const formattedDate = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : v.data;
                  return (
                    <tr key={v.data} className="hover:bg-koma-raised/50 transition-colors">
                      <td className="p-2.5 sm:p-3 font-mono font-semibold text-koma-foreground">{formattedDate}</td>
                      <td className="p-2.5 sm:p-3 font-mono text-center font-bold text-koma-foreground">{v.quantidade_pedidos}</td>
                      <td className="p-2.5 sm:p-3 font-mono text-right font-extrabold text-koma-foreground">
                        {formatMoney(v.total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-koma-panel border border-koma-border p-5 rounded-3xl space-y-4">
          <div className="flex items-center gap-2 border-b border-koma-border pb-2">
            <Clock size={16} className="text-emerald-700 dark:text-emerald-400" />
            <span className="font-serif font-bold text-sm text-koma-foreground">Detalhamento por Faixa Horária</span>
          </div>

          <div className="overflow-x-auto border border-koma-border rounded-2xl">
            <table className="w-full text-left text-[10px]">
              <thead className="bg-koma-raised border-b border-koma-border text-koma-subtle uppercase tracking-wider font-bold sticky top-0">
                <tr>
                  <th className="p-3">Horário</th>
                  <th className="p-3 font-mono text-center">Pedidos que entraram</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border">
                {(data?.entrada_pedidos_por_hora || [])
                  .filter((h: any) => h.total_pedidos > 0)
                  .map((h: any) => (
                    <tr key={h.hora} className="hover:bg-koma-raised/50 transition-colors">
                      <td className="p-3 font-mono font-bold text-koma-foreground">{h.hora}</td>
                      <td className="p-3 font-mono text-center text-koma-foreground font-bold">{h.total_pedidos}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      </details>

      </>}
      {showCalendarModal && (
        <PeriodoCalendarioModal
          onClose={() => setShowCalendarModal(false)}
          dataInicio={dataInicio}
          dataFim={dataFim}
          onApply={handleApplyPeriod}
        />
      )}

      {vendasDrawerScope === reportScope && (
        <VendasDetalhesDrawer
          onClose={() => { vendasAbortRef.current?.abort(); setVendasDrawerScope(null); }}
          vendas={vendasDetalhes}
          isLoading={isLoadingVendas}
          hasError={hasVendasError}
          onRetry={() => void fetchVendasDetalhes(dataInicio, dataFim)}
          dataInicio={dataInicio}
          dataFim={dataFim}
        />
      )}
    </div>
  );
};
