import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  AlertCircle,
  ArrowRight,
  Clock3,
  Download,
  Filter,
  RefreshCw,
  Search,
  Truck,
  Wallet,
} from 'lucide-react';
import { localCalendarDate, parseBackendTimestamp } from '../../../utils/dateTime';
import { KomaEmptyState } from '../../shared/KomaEmptyState';
import { OperationalBanner } from '../../shared/OperationalBanner';
import { PeriodoCalendarioModal } from '../../relatorios/PeriodoCalendarioModal';
import { ReportActionBar } from '../../relatorios/ReportActionBar';
import { ReportPeriodButton } from '../../relatorios/ReportPeriodButton';
import { fetchReportJson, useReportRealtimeRefresh } from '../../relatorios/useReportRealtimeRefresh';
import { useSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import type { CourierPerson } from '../team/EquipeEntregadoresTab';
import type { DeliveryOrderView } from '../orders/cashierWorkspaceTypes';

interface ClosedDeliveryApiOrder {
  id: string;
  tipo?: string | null;
  identificador?: string | null;
  numero_pedido?: number | null;
  fechada?: boolean;
  criado_em?: string | null;
  fechado_em?: string | null;
  valor_pago?: number | null;
  valor_desconto_cupom?: number | null;
  valor_desconto_cashback?: number | null;
  delivery_status?: string | null;
  delivery_telefone?: string | null;
  delivery_endereco?: string | null;
  delivery_taxa?: number | null;
  delivery_forma_pagamento?: string | null;
  confirmed_payment_method?: string | null;
  online_payment_status?: string | null;
  motoboy_id?: number | null;
  itens?: Array<{
    status?: string | null;
    preco_unit?: number | null;
    preco?: number | null;
  }>;
}

interface RelatoriosEntregasTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  deliveryOrders: DeliveryOrderView[];
  motoboys?: CourierPerson[];
  showToast: (msg: string) => void;
  onOpenDeliveriesOperation?: () => void;
}

type PaymentBucket = 'dinheiro' | 'cartao' | 'pix' | 'outros';

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatMoney = (value: number | null | undefined) => money.format(Number(value) || 0);
const formatDate = (value: string) => value.split('-').reverse().join('/');
const formatClock = (raw?: string | null) => {
  const parsed = parseBackendTimestamp(raw);
  return parsed ? parsed.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—';
};
const formatDayAndClock = (raw?: string | null) => {
  const parsed = parseBackendTimestamp(raw);
  if (!parsed) return '—';
  return `${parsed.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${parsed.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};

function isDeliveryTipo(tipo?: string | null): boolean {
  const normalized = String(tipo || '').trim().toLowerCase();
  return normalized === 'delivery' || normalized === 'entrega' || normalized.includes('delivery');
}

function classifyPaymentBucket(method?: string | null): PaymentBucket {
  const normalized = String(method || '').trim().toLowerCase();
  if (normalized.includes('dinheiro')) return 'dinheiro';
  if (normalized.includes('pix') || normalized.includes('online')) return 'pix';
  if (normalized.includes('cart') || normalized.includes('cred') || normalized.includes('deb') || normalized.includes('maqu')) {
    return 'cartao';
  }
  return 'outros';
}

function paymentLabel(method?: string | null): string {
  const bucket = classifyPaymentBucket(method);
  if (bucket === 'dinheiro') return 'Dinheiro';
  if (bucket === 'pix') return 'Pix / Online';
  if (bucket === 'cartao') return 'Cartão';
  return method ? String(method) : 'Não informado';
}

function computeOrderTotal(order: ClosedDeliveryApiOrder): number {
  const activeItems = (order.itens || []).filter((item) => item.status !== 'cancelado');
  if (activeItems.length === 0) return Math.max(0, Number(order.valor_pago || 0));
  const itemsTotal = activeItems.reduce((sum, item) => sum + Number(item.preco_unit ?? item.preco ?? 0), 0);
  const discounts = Number(order.valor_desconto_cupom || 0) + Number(order.valor_desconto_cashback || 0);
  return Math.max(0, itemsTotal + Number(order.delivery_taxa || 0) - discounts);
}

function computeDurationMinutes(createdRaw?: string | null, closedRaw?: string | null): number | null {
  const created = parseBackendTimestamp(createdRaw);
  const closed = parseBackendTimestamp(closedRaw);
  if (!created || !closed) return null;
  const diff = closed.getTime() - created.getTime();
  if (!Number.isFinite(diff) || diff < 0) return null;
  return Math.round(diff / 60_000);
}

export function RelatoriosEntregasTab({
  apiBaseUrl,
  authHeaders,
  deliveryOrders,
  motoboys: initialMotoboys = [],
  showToast,
  onOpenDeliveriesOperation,
}: RelatoriosEntregasTabProps) {
  const { dataInicio, dataFim, applyPeriod } = useSharedReportPeriod();
  const [closedOrders, setClosedOrders] = useState<ClosedDeliveryApiOrder[]>([]);
  const [couriers, setCouriers] = useState<CourierPerson[]>(initialMotoboys);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [selectedCourierFilter, setSelectedCourierFilter] = useState<string>('todos');
  const [search, setSearch] = useState('');
  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const fetchDeliveryReport = useCallback(async () => {
    const requestId = ++requestRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [ordersPayload, couriersPayload] = await Promise.all([
        fetchReportJson<ClosedDeliveryApiOrder[]>(
          `${apiBaseUrl}/comandas/detalhes/todos?fechada=true`,
          authHeaders,
          controller.signal,
        ),
        fetchReportJson<CourierPerson[]>(
          `${apiBaseUrl}/comandas/motoboys/lista`,
          authHeaders,
          controller.signal,
        ).catch(() => initialMotoboys),
      ]);
      if (requestRef.current === requestId) {
        setClosedOrders(Array.isArray(ordersPayload) ? ordersPayload : []);
        if (Array.isArray(couriersPayload)) setCouriers(couriersPayload);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Erro ao carregar relatório de entregas:', error);
      if (requestRef.current === requestId) {
        setErrorMsg('Não foi possível carregar o histórico de entregas do período.');
      }
    } finally {
      if (requestRef.current === requestId) setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void fetchDeliveryReport();
    return () => {
      requestRef.current += 1;
      abortRef.current?.abort();
    };
  }, [fetchDeliveryReport]);

  useReportRealtimeRefresh(fetchDeliveryReport);

  const couriersById = useMemo(() => {
    const map = new Map<string, CourierPerson>();
    for (const courier of couriers) {
      map.set(String(courier.id), courier);
    }
    return map;
  }, [couriers]);

  const courierDisplayName = useCallback((motoboyId?: number | null) => {
    if (!motoboyId) return 'Sem entregador vinculado';
    return couriersById.get(String(motoboyId))?.nome || `Entregador #${motoboyId}`;
  }, [couriersById]);

  const periodDeliveries = useMemo(() => {
    return closedOrders
      .filter((order) => isDeliveryTipo(order.tipo))
      .map((order) => {
        const refDate = parseBackendTimestamp(order.fechado_em || order.criado_em);
        const calendarDay = refDate ? localCalendarDate(refDate) : '';
        const status = String(order.delivery_status || '').trim().toLowerCase();
        const rejected = status === 'recusado';
        const total = computeOrderTotal(order);
        const fee = Number(order.delivery_taxa || 0);
        const duration = rejected ? null : computeDurationMinutes(order.criado_em, order.fechado_em);
        const method = order.confirmed_payment_method || order.delivery_forma_pagamento;
        const paymentBucket = classifyPaymentBucket(method);
        return {
          ...order,
          calendarDay,
          rejected,
          total,
          fee,
          duration,
          paymentBucket,
          paymentLabel: paymentLabel(method),
          courierKey: order.motoboy_id ? String(order.motoboy_id) : 'sem_entregador',
          courierName: courierDisplayName(order.motoboy_id),
        };
      })
      .filter((order) => order.calendarDay && order.calendarDay >= dataInicio && order.calendarDay <= dataFim)
      .sort((a, b) => {
        const bMs = parseBackendTimestamp(b.fechado_em || b.criado_em)?.getTime() ?? 0;
        const aMs = parseBackendTimestamp(a.fechado_em || a.criado_em)?.getTime() ?? 0;
        return bMs - aMs;
      });
  }, [closedOrders, courierDisplayName, dataFim, dataInicio]);

  const activeDeliveries = useMemo(
    () => deliveryOrders.filter((order) => order.modalidade === 'delivery'),
    [deliveryOrders],
  );

  const filteredPeriodDeliveries = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('pt-BR').replace(/^#/, '');
    return periodDeliveries.filter((order) => {
      if (selectedCourierFilter !== 'todos' && order.courierKey !== selectedCourierFilter) {
        return false;
      }
      if (!term) return true;
      const haystack = [
        order.numero_pedido ? String(order.numero_pedido) : '',
        order.id,
        order.identificador || '',
        order.delivery_endereco || '',
        order.courierName,
      ].join(' ').toLocaleLowerCase('pt-BR');
      return haystack.includes(term);
    });
  }, [periodDeliveries, search, selectedCourierFilter]);

  const completedDeliveries = useMemo(
    () => filteredPeriodDeliveries.filter((order) => !order.rejected),
    [filteredPeriodDeliveries],
  );

  const durations = useMemo(
    () => completedDeliveries.map((order) => order.duration).filter((value): value is number => value !== null),
    [completedDeliveries],
  );

  const summary = useMemo(() => {
    const avgMinutes = durations.length > 0
      ? Math.round(durations.reduce((sum, val) => sum + val, 0) / durations.length)
      : null;
    const minMinutes = durations.length > 0 ? Math.min(...durations) : null;
    const maxMinutes = durations.length > 0 ? Math.max(...durations) : null;
    const totalRevenue = completedDeliveries.reduce((sum, order) => sum + order.total, 0);
    const totalFees = completedDeliveries.reduce((sum, order) => sum + order.fee, 0);
    const cashSettlement = completedDeliveries
      .filter((order) => order.paymentBucket === 'dinheiro')
      .reduce((sum, order) => sum + order.total, 0);
    const openPending = activeDeliveries.filter((order) =>
      selectedCourierFilter === 'todos'
        || (order.motoboyId ? String(order.motoboyId) : 'sem_entregador') === selectedCourierFilter,
    );
    const pendingToCollect = openPending
      .filter((order) => !order.pago)
      .reduce((sum, order) => sum + Math.max(0, Number(order.amountDue ?? order.total) || 0), 0);

    return {
      completedCount: completedDeliveries.length,
      rejectedCount: filteredPeriodDeliveries.length - completedDeliveries.length,
      avgMinutes,
      minMinutes,
      maxMinutes,
      totalRevenue,
      totalFees,
      cashSettlement,
      openPendingCount: openPending.length,
      pendingToCollect,
    };
  }, [activeDeliveries, completedDeliveries, durations, filteredPeriodDeliveries.length, selectedCourierFilter]);

  const courierPerformance = useMemo(() => {
    const rows = new Map<string, {
      key: string;
      nome: string;
      ativo: boolean | null;
      concluidas: number;
      abertas: number;
      durationSum: number;
      durationCount: number;
      totalDelivered: number;
      totalFees: number;
      dinheiro: number;
      cartao: number;
      pix: number;
      outros: number;
      pendenteAcerto: number;
    }>();

    const ensureRow = (key: string, nome: string, ativo: boolean | null) => {
      const existing = rows.get(key);
      if (existing) return existing;
      const created = {
        key,
        nome,
        ativo,
        concluidas: 0,
        abertas: 0,
        durationSum: 0,
        durationCount: 0,
        totalDelivered: 0,
        totalFees: 0,
        dinheiro: 0,
        cartao: 0,
        pix: 0,
        outros: 0,
        pendenteAcerto: 0,
      };
      rows.set(key, created);
      return created;
    };

    for (const order of completedDeliveries) {
      const courier = order.motoboy_id ? couriersById.get(String(order.motoboy_id)) : undefined;
      const row = ensureRow(order.courierKey, order.courierName, courier ? courier.ativo : null);
      row.concluidas += 1;
      row.totalDelivered += order.total;
      row.totalFees += order.fee;
      row[order.paymentBucket] += order.total;
      if (order.duration !== null) {
        row.durationSum += order.duration;
        row.durationCount += 1;
      }
    }

    for (const active of activeDeliveries) {
      const key = active.motoboyId ? String(active.motoboyId) : 'sem_entregador';
      if (selectedCourierFilter !== 'todos' && key !== selectedCourierFilter) continue;
      const courier = active.motoboyId ? couriersById.get(String(active.motoboyId)) : undefined;
      const row = ensureRow(key, courierDisplayName(active.motoboyId), courier ? courier.ativo : null);
      row.abertas += 1;
      if (!active.pago) {
        row.pendenteAcerto += Math.max(0, Number(active.amountDue ?? active.total) || 0);
      }
    }

    return [...rows.values()].sort((a, b) =>
      b.concluidas - a.concluidas
      || b.totalDelivered - a.totalDelivered
      || a.nome.localeCompare(b.nome, 'pt-BR'),
    );
  }, [activeDeliveries, completedDeliveries, courierDisplayName, couriersById, selectedCourierFilter]);

  const handleExportCsv = () => {
    if (!filteredPeriodDeliveries.length) return;
    let csv = '\uFEFFPedido;Cliente;Entregador;CriadoEm;FechadoEm;TempoMin;TaxaEntrega;Total;Pagamento;Status\n';
    for (const order of filteredPeriodDeliveries) {
      const pedido = order.numero_pedido ? `#${order.numero_pedido}` : order.id;
      const status = order.rejected ? 'Recusado' : 'Entregue';
      csv += `"${pedido}";"${order.identificador || 'Cliente sem nome'}";"${order.courierName}";"${order.criado_em || ''}";"${order.fechado_em || ''}";"${order.duration ?? ''}";${order.fee.toFixed(2)};${order.total.toFixed(2)};"${order.paymentLabel}";"${status}"\n`;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `entregas_${dataInicio}_a_${dataFim}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('Relatório de entregas exportado.');
  };

  return (
    <div id="reports-deliveries-workspace" className="space-y-5 text-left animate-fade-in">
      <OperationalBanner
        id="reports-deliveries-heading"
        eyebrow="ENTREGAS"
        title="Histórico e acertos"
        accent="por período"
        description={`Entregas de ${formatDate(dataInicio)} a ${formatDate(dataFim)} com tempos reais e conferência por entregador.`}
        metrics={[
          { label: summary.completedCount === 1 ? 'entrega concluída' : 'entregas concluídas', value: summary.completedCount },
          { label: 'tempo médio', value: summary.avgMinutes !== null ? `${summary.avgMinutes} min` : '—' },
          { label: 'taxas de entrega', value: formatMoney(summary.totalFees) },
          { label: 'acerto em dinheiro', value: formatMoney(summary.cashSettlement) },
        ]}
      />

      <ReportActionBar
        info={(
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1" style={{ fontVariantNumeric: 'tabular-nums' }}>
            <span>
              Total entregue: <strong className="text-koma-foreground">{formatMoney(summary.totalRevenue)}</strong>
            </span>
            {summary.minMinutes !== null && summary.maxMinutes !== null && (
              <span>
                Faixa de tempo: <strong className="text-koma-foreground">{summary.minMinutes}–{summary.maxMinutes} min</strong>
              </span>
            )}
            {summary.openPendingCount > 0 && (
              <span className="font-semibold text-koma-warning-text">
                {summary.openPendingCount} em aberto ({formatMoney(summary.pendingToCollect)} a receber)
              </span>
            )}
          </div>
        )}
      >
        <div className="relative flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-input px-3 py-2">
          <Filter size={13} className="shrink-0 text-koma-accent" aria-hidden="true" />
          <select
            aria-label="Filtrar por entregador"
            value={selectedCourierFilter}
            onChange={(event) => setSelectedCourierFilter(event.target.value)}
            className="bg-transparent pr-1 text-xs font-bold text-koma-foreground outline-none cursor-pointer"
          >
            <option value="todos" className="bg-koma-card text-koma-foreground">Todos os entregadores</option>
            {couriers.map((courier) => (
              <option key={courier.id} value={String(courier.id)} className="bg-koma-card text-koma-foreground">
                {courier.nome}{!courier.ativo ? ' (Inativo)' : ''}
              </option>
            ))}
            <option value="sem_entregador" className="bg-koma-card text-koma-foreground">Sem entregador vinculado</option>
          </select>
        </div>

        <ReportPeriodButton inicio={dataInicio} fim={dataFim} onClick={() => setShowCalendarModal(true)} />

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={!filteredPeriodDeliveries.length}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3.5 py-2 text-xs font-bold text-koma-secondary transition-colors hover:bg-koma-card hover:text-koma-foreground disabled:opacity-50 cursor-pointer"
        >
          <Download size={14} aria-hidden="true" />
          <span>Exportar</span>
        </button>

        <button
          type="button"
          onClick={() => void fetchDeliveryReport()}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-koma-border bg-koma-raised p-2 text-koma-subtle transition-colors hover:text-koma-foreground cursor-pointer"
          title="Atualizar relatório de entregas"
          aria-label="Atualizar relatório de entregas"
        >
          <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} aria-hidden="true" />
        </button>

        {onOpenDeliveriesOperation && (
          <button
            type="button"
            onClick={onOpenDeliveriesOperation}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3.5 py-2 text-xs font-bold text-koma-foreground transition-colors hover:bg-koma-raised cursor-pointer"
          >
            <span>Operação do turno</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
      </ReportActionBar>

      {errorMsg && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
          <span className="flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
            {errorMsg}
          </span>
          <button
            type="button"
            onClick={() => void fetchDeliveryReport()}
            className="min-h-11 rounded-xl border border-koma-border bg-koma-card px-3 py-1.5 font-bold text-koma-foreground cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      <section className="overflow-hidden rounded-3xl border border-koma-border bg-koma-panel shadow-xs" aria-labelledby="courier-settlement-heading">
        <div className="flex flex-col gap-1 border-b border-koma-border p-4 sm:flex-row sm:items-end sm:justify-between sm:p-5">
          <div>
            <h3 id="courier-settlement-heading" className="flex items-center gap-2 font-serif text-sm font-bold text-koma-foreground">
              <Wallet size={16} className="text-koma-accent shrink-0" aria-hidden="true" />
              <span>Desempenho e acertos por entregador</span>
            </h3>
            <p className="mt-1 text-xs text-koma-muted">
              Separa dinheiro a acertar na volta da rota, pagamentos digitais e taxas de entrega no período.
            </p>
          </div>
          <span className="text-xs font-bold text-koma-foreground" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {courierPerformance.length} {courierPerformance.length === 1 ? 'entregador com movimento' : 'entregadores com movimento'}
          </span>
        </div>

        {courierPerformance.length === 0 ? (
          <div className="p-5">
            <KomaEmptyState
              title="Sem entregas no período selecionado"
              description="Altere o período ou o filtro para consultar entregas concluídas, tempos e acertos."
            />
          </div>
        ) : (
          <div className="divide-y divide-koma-border">
            {courierPerformance.map((row) => {
              const avgCourierTime = row.durationCount > 0 ? Math.round(row.durationSum / row.durationCount) : null;
              return (
                <article key={row.key} className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(12rem,1.4fr)_repeat(5,minmax(6.5rem,1fr))] lg:items-center sm:px-5" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="truncate text-sm text-koma-foreground">{row.nome}</strong>
                      {row.ativo === false && (
                        <span className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase bg-koma-danger-bg text-koma-danger-text">
                          Inativo
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-koma-muted">
                      {row.concluidas} {row.concluidas === 1 ? 'concluída' : 'concluídas'}
                      {row.abertas > 0 ? ` · ${row.abertas} em andamento` : ''}
                    </p>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Tempo médio</span>
                    <strong className="text-xs text-koma-foreground">{avgCourierTime !== null ? `${avgCourierTime} min` : '—'}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Taxas</span>
                    <strong className="text-xs text-koma-foreground">{formatMoney(row.totalFees)}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Dinheiro (acerto)</span>
                    <strong className="text-xs text-koma-success-text">{formatMoney(row.dinheiro)}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Pix / Cartão</span>
                    <strong className="text-xs text-koma-foreground">{formatMoney(row.pix + row.cartao)}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Total / Em aberto</span>
                    <strong className="block text-xs text-koma-foreground">{formatMoney(row.totalDelivered)}</strong>
                    {row.pendenteAcerto > 0 && (
                      <span className="text-[11px] font-semibold text-koma-warning-text">
                        A receber: {formatMoney(row.pendenteAcerto)}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-3xl border border-koma-border bg-koma-panel shadow-xs" aria-labelledby="delivery-history-heading">
        <div className="flex flex-col gap-3 border-b border-koma-border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h3 id="delivery-history-heading" className="flex items-center gap-2 font-serif text-sm font-bold text-koma-foreground">
              <Truck size={16} className="text-koma-accent shrink-0" aria-hidden="true" />
              <span>Histórico do período</span>
            </h3>
            <p className="mt-1 text-xs text-koma-muted">
              Lista cronológica das entregas encerradas entre {formatDate(dataInicio)} e {formatDate(dataFim)}.
            </p>
          </div>
          <label className="relative w-full sm:w-72">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" />
            <span className="sr-only">Buscar no histórico de entregas</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar pedido, cliente ou endereço..."
              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input py-2 pl-9 pr-3 text-xs text-koma-foreground outline-none focus:border-emerald-500"
            />
          </label>
        </div>

        {filteredPeriodDeliveries.length === 0 ? (
          <div className="p-5 text-center text-xs text-koma-muted">
            {isLoading ? 'Carregando entregas do período...' : 'Nenhuma entrega encontrada para os filtros atuais.'}
          </div>
        ) : (
          <div className="divide-y divide-koma-border">
            {filteredPeriodDeliveries.map((order) => (
              <article key={order.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5" style={{ fontVariantNumeric: 'tabular-nums' }}>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm text-koma-foreground">
                      Pedido {order.numero_pedido ? `#${order.numero_pedido}` : order.id}
                    </strong>
                    <span
                      className={clsx(
                        'rounded-lg px-2 py-0.5 text-[10px] font-bold uppercase',
                        order.rejected
                          ? 'bg-koma-danger-bg text-koma-danger-text'
                          : 'bg-koma-success-bg text-koma-success-text',
                      )}
                    >
                      {order.rejected ? 'Recusado' : 'Entregue'}
                    </span>
                    <span className="text-xs font-semibold text-koma-secondary">{order.courierName}</span>
                  </div>
                  <p className="truncate text-xs text-koma-secondary">
                    {order.identificador || 'Cliente sem nome'}
                    {order.delivery_endereco ? ` · ${order.delivery_endereco}` : ''}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-koma-muted">
                    <span>Pedido: {formatDayAndClock(order.criado_em)}</span>
                    <span>Conclusão: {formatClock(order.fechado_em)}</span>
                    {order.duration !== null && (
                      <span className="inline-flex items-center gap-1 font-semibold text-koma-foreground">
                        <Clock3 size={12} aria-hidden="true" />
                        {order.duration} min
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 flex-row items-baseline justify-between gap-4 sm:flex-col sm:items-end">
                  <strong className="text-sm font-bold text-koma-foreground">{formatMoney(order.total)}</strong>
                  <span className="text-[11px] text-koma-muted">
                    {order.paymentLabel}{order.fee > 0 ? ` · taxa ${formatMoney(order.fee)}` : ''}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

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
}
