import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowUpRight, CalendarDays, ChevronRight, Download, Eye, EyeOff, Search } from 'lucide-react';
import pagbankLogo from '../../../assets/brand/payments/pagbank.ico';
import mercadoPagoLogo from '../../../assets/brand/payments/mercado-pago.svg';
import { authRequestErrorMessage } from '../../../utils/authRequest';
import { EstornoModal } from '../EstornoModal';
import { FinancialPendingCenter } from './FinancialPendingCenter';
import type { FinancialPendingSummary } from './paymentPendingClient';
import {
  downloadReceipts, fetchExportAudit, fetchReceipts, money, periods, providers, receiptStatus, statuses, NoOpenShift,
  type PixExportAudit, type Filters, type Metric, type Period, type Receipt, type Receipts,
} from './pixReceiptsClient';
import { PixReceiptDetail, type ReceiptTarget } from './PixReceiptDetail';
import './pixReceipts.css';

type Props = {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onManage?: () => void;
  onOpenShift?: () => void;
  shiftOpen?: boolean;
  initialFilters?: Partial<Filters>;
  onFiltersChange?: (filters: Filters) => void;
  onReports?: () => void;
  onOpenOrder: (comandaId: string) => void;
  canOpenOrder: (comandaId: string) => boolean;
};

function dateInZone(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone,
  });
  return (iso: string) => formatter.format(new Date(iso));
}

function PeriodPicker({ filters, change }: { filters: Filters; change: (patch: Partial<Filters>) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rangeError, setRangeError] = useState('');
  const keys = Object.keys(periods) as Period[];
  const custom = filters.period === 'custom';
  return <>
    <div role="group" aria-label="Período dos recebimentos" className="pix-period"
      style={{ '--period-index': keys.indexOf(filters.period) } as CSSProperties}>
      {keys.map(key => <button key={key} type="button" title={periods[key]} aria-label={periods[key]} aria-pressed={filters.period === key}
        onClick={() => {
          if (key !== 'custom') change({ period: key });
          else { setRangeError(''); dialog.current?.showModal(); }
        }}>
        {key === 'custom' ? <CalendarDays size={17} aria-hidden /> : periods[key]}
      </button>)}
    </div>
    {custom && <span>{filters.start?.split('-').reverse().join('/')} – {filters.end?.split('-').reverse().join('/')}</span>}
    <dialog className="pix-range" aria-label="Período personalizado" ref={dialog}>
      <form onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const start = String(values.get('start'));
        const end = String(values.get('end'));
        if (end < start || Date.parse(end) - Date.parse(start) > 365 * 86400000) {
          setRangeError('Escolha de 1 a 366 dias, em ordem cronológica.');
          return;
        }
        dialog.current?.close();
        change({ period: 'custom', start, end });
      }}>
        <h3>Período personalizado</h3>
        <label>De<input type="date" required name="start" defaultValue={filters.start} /></label>
        <label>Até<input type="date" required name="end" defaultValue={filters.end} /></label>
        {rangeError && <p role="alert">{rangeError}</p>}
        <div className="pix-toolbar">
          <button type="button" onClick={() => dialog.current?.close()}>Cancelar</button>
          <button className="pix-primary">Aplicar período</button>
        </div>
      </form>
    </dialog>
  </>;
}

const states = {
  active: 'Conectado · confirmação automática', manual: 'Confirmação manual no extrato',
  error: 'Erro de conexão', disconnected: 'Sem conexão ativa', incomplete: 'Configuração incompleta',
};

function Connection({ connection, date, onManage }: {
  connection: Receipts['connection']; date: (at: string) => string; onManage?: Props['onManage'];
}) {
  const { provider, state, account, last_confirmation_at } = connection;
  const logo = provider === 'pagbank' ? pagbankLogo : provider === 'mercado_pago' ? mercadoPagoLogo : null;
  return <div className="pix-connection">
    {logo && <img src={logo} alt="" />}
    <div>
      <strong>{provider ? providers[provider] : 'Recebimentos Pix'}{account && ` · ${account}`}</strong>
      <span data-state={state}>{states[state]}</span>
    </div>
    {last_confirmation_at && <p>Última confirmação via {provider && providers[provider]} <b>{date(last_confirmation_at)}</b></p>}
    {onManage && <button type="button" onClick={onManage}>Gerenciar conexão <ArrowUpRight size={16} aria-hidden /></button>}
    {state !== 'active' && <p className="pix-connection-note">
      {state === 'manual' ? 'Confirme o crédito no extrato do banco. O comprovante do cliente não basta.' : 'Revise a configuração em Integrações.'}
      {' '}Histórico e pendências permanecem no provedor de origem.
    </p>}
  </div>;
}

function Figure({ title, metric, basis, hidden, onClick }: {
  title: string; metric?: Metric; basis: string; hidden: boolean; onClick?: () => void;
}) {
  return <div>
    <dt>{onClick ? <button type="button" aria-label="Ver fila para conferir" onClick={onClick}>
      {title} <ArrowUpRight size={14} aria-hidden /></button> : title}</dt>
    <dd>{money(metric?.amount, hidden)}</dd>
    <dd>{metric ? `${metric.count} · ${basis}` : 'Dados indisponíveis'}</dd>
  </div>;
}

function Figures({ summary, review, hidden, onReview, onReports }: {
  summary: Receipts['summary']; review: FinancialPendingSummary | null; hidden: boolean;
  onReview: () => void; onReports?: Props['onReports'];
}) {
  return <section aria-label="Resumo de recebimentos" className="pix-summary">
    <div className="pix-toolbar">
      <h3>Resumo do período · sem filtros do histórico</h3>
      {onReports && <button type="button" onClick={onReports}>Ver relatórios <ArrowUpRight size={14} aria-hidden /></button>}
    </div>
    <dl>
      <Figure hidden={hidden} title="Confirmado bruto" metric={summary.confirmed} basis="por confirmação" />
      <Figure hidden={hidden} title="Aguardando pagamento" metric={summary.awaiting} basis="por criação" />
      <Figure hidden={hidden} title="Para conferir" onClick={onReview}
        metric={review && { amount: review.blocking_total_amount, count: review.blocking_count }} basis="todos os turnos" />
      <Figure hidden={hidden} title="Estornado" metric={summary.refunded} basis="por estorno confirmado" />
      <Figure hidden={hidden} title="Tentativas canceladas" metric={summary.cancelled} basis="por criação" />
    </dl>
    <p><b>Confirmação não indica liquidação bancária.</b> A fila de conferência pode incluir cobranças já contadas.</p>
    {summary.confirmed.count > 0 && <details className="pix-breakdown">
      <summary>Confirmado por provedor e taxas</summary>
      <div>
        {summary.by_provider?.map(entry => <span key={entry.provider}>
          {providers[entry.provider]} · {entry.count} · <b>{money(entry.amount, hidden)}</b>
        </span>)}
      </div>
      {summary.fee_count ? <p>
        Dados informados pelos provedores para {summary.fee_count} de {summary.confirmed.count} confirmações.{' '}
        Taxas <b>{money(summary.fee_amount, hidden)}</b> · Líquido <b>{money(summary.net_amount, hidden)}</b>
      </p> : <p>Taxas e líquido não informados pelos provedores.</p>}
    </details>}
  </section>;
}

function ExportAudit({ apiBaseUrl, authHeaders, date }: Pick<Props, 'apiBaseUrl' | 'authHeaders'> & {
  date: (iso: string) => string;
}) {
  const [rows, setRows] = useState<PixExportAudit[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(() => {
      if (signal.aborted) return;
      void fetchExportAudit(apiBaseUrl, authHeaders, signal)
        .then(items => { if (!signal.aborted) setRows(items); })
        .catch(() => { if (!signal.aborted) setFailed(true); });
    });
    return () => controller.abort();
  }, [apiBaseUrl, authHeaders]);
  return <div id="pix-export-audit" role="status">
    {failed ? 'Não foi possível consultar as exportações. Feche e abra a lista para tentar de novo.' :
      !rows ? 'Consultando exportações…' : rows.length === 0 ? 'Nenhuma exportação registrada.' :
      <ul>{rows.map((row, i) => <li key={i}>
        <time dateTime={row.at}>{date(row.at)}</time> · {row.actor || 'Operador não registrado'}
        {row.rows != null && ` · ${row.rows} ${row.rows === 1 ? 'registro' : 'registros'}`}
      </li>)}</ul>}
  </div>;
}

function History({ data, date, hidden, onDetail }: {
  data: Receipts; date: (at: string) => string; hidden: boolean; onDetail: (detail: ReceiptTarget) => void;
}) {
  return (
    <table aria-label="Histórico de recebimentos Pix">
      <thead><tr>
        <th>Criação</th><th>Pedido</th><th>Provedor</th><th className="pix-number">Valor</th>
        <th>Status</th><th>Confirmação</th><th className="pix-number">Estorno</th>
        <th className="pix-reference">Ref. externa</th><th aria-label="Detalhes" />
      </tr></thead>
      <tbody>{data.items.map(item => {
        const order = item.order_number == null ? 'Sem número' : `#${item.order_number}`;
        return <tr key={item.id}>
          <td className="pix-when">{date(item.created_at)}</td>
          <td className="pix-order"><button type="button" aria-label={`Abrir recebimento do pedido ${order}`}
            onClick={event => {
              event.currentTarget.focus({ preventScroll: true });
              onDetail({ id: item.id, item, origin: event.currentTarget.getBoundingClientRect().top });
            }}>{order}</button>
            {item.shift_id != null && <small>Turno #{item.shift_id}</small>}
          </td>
          <td className="pix-provider">{providers[item.provider]}
            {item.channel && <small>{item.channel}</small>}
          </td>
          <td className="pix-number pix-amount">{money(item.amount, hidden)}
            {item.fee_amount != null && <small>Taxa {money(item.fee_amount, hidden)}</small>}
          </td>
          <td className="pix-status"><span data-state={item.confirmed_at && !Number(item.refunded_amount) ? 'active' : item.status}
            title={item.confirmed_at ? 'Confirmação registrada no KÔMA' : 'Sem confirmação registrada'}>{receiptStatus(item)}</span></td>
          <td>{item.confirmed_at ? date(item.confirmed_at) : '—'}</td>
          <td className="pix-number">{Number(item.refunded_amount) > 0 ? money(item.refunded_amount, hidden) : '—'}</td>
          <td className="pix-reference">{item.external_ref || '—'}</td>
          <td className="pix-chevron"><ChevronRight size={16} aria-hidden /></td>
        </tr>;
      })}</tbody>
    </table>
  );
}

export function PixReceipts({
  apiBaseUrl, authHeaders, onOpenOrder, canOpenOrder, onManage, initialFilters, onFiltersChange,
  shiftOpen, onOpenShift, onReports,
}: Props) {
  const [hidden, setHidden] = useState(false);
  const [detail, setDetail] = useState<ReceiptTarget | null>(null);
  const autoOpen = useRef(initialFilters?.comanda_id);
  const queue = useRef<HTMLElement>(null);
  const history = useRef<HTMLElement>(null);
  const [shiftNotice, setShiftNotice] = useState(false);
  const [refundId, setRefundId] = useState<string | null>(null);
  const closeRefund = useCallback(() => setRefundId(null), []);
  const [filters, setFilters] = useState<Filters>(() => ({
    ...initialFilters,
    period: initialFilters?.period ?? (initialFilters?.start && initialFilters.end ? 'custom' : 'today'),
    page: initialFilters?.page ?? 1,
  }));
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Receipts | null>(null);
  const [review, setReview] = useState<FinancialPendingSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [order, setOrder] = useState(initialFilters?.order_number || '');
  const searchPending = order !== (filters.order_number || '');
  const [showAudit, setShowAudit] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const exportRef = useRef<AbortController | null>(null);
  const date = useMemo(() => dateInZone(data?.timezone ?? 'UTC'), [data?.timezone]);
  const noShift = filters.period === 'shift' && shiftOpen === false;
  const hasFilters = Boolean(filters.comanda_id || filters.order_number || filters.provider || filters.status || order);
  const focusQueue = () => {
    queue.current?.scrollIntoView({ block: 'start' });
    queue.current?.focus({ preventScroll: true });
  };
  useEffect(() => { onFiltersChange?.(filters); }, [filters, onFiltersChange]);
  useEffect(() => {
    if (noShift) {
      setShiftNotice(true);
      setFilters(prev => ({ ...prev, period: 'today', page: 1 }));
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    setFeedback('');
    setExporting(false);
    // Ignora montagens imediatamente descartadas pelo StrictMode.
    queueMicrotask(() => {
      if (signal.aborted) return;
      void fetchReceipts(apiBaseUrl, authHeaders, filters, signal)
        .then(result => {
          if (signal.aborted) return;
          if (result.page > 1 && result.total <= (result.page - 1) * result.page_size) {
            setFilters(prev => ({ ...prev, page: 1 }));
            return;
          }
          setData(result);
          if (autoOpen.current && filters.comanda_id === autoOpen.current) {
            autoOpen.current = undefined;
            history.current?.scrollIntoView({ block: 'start' });
            if (result.total === 1 && result.items.length === 1) {
              setDetail({ id: result.items[0].id, item: result.items[0], origin: 0 });
            }
          }
        })
        .catch(reason => {
          if (signal.aborted) return;
          if (reason instanceof NoOpenShift) {
            setShiftNotice(true);
            setFilters(prev => ({ ...prev, period: 'today', page: 1 }));
            return;
          }
          setError(authRequestErrorMessage(reason, 'Erro ao consultar o histórico.'));
          setData(null);
        })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    });
    return () => {
      controller.abort();
      exportRef.current?.abort();
      exportRef.current = null;
    };
  }, [apiBaseUrl, authHeaders, filters, refresh, noShift]);

  const change = (patch: Partial<Filters>) => {
    if (patch.period === 'shift' && shiftOpen === false) {
      setShiftNotice(true);
      return;
    }
    if (patch.period) setShiftNotice(false);
    const clearSelection = Boolean(filters.comanda_id && (patch.period || 'order_number' in patch));
    if (clearSelection && patch.period) setOrder('');
    setFilters(prev => ({
      ...prev, page: 1, ...(clearSelection && { comanda_id: undefined, order_number: undefined }), ...patch,
    }));
  };
  const clearHistory = () => {
    setOrder('');
    change({ comanda_id: undefined, order_number: '', provider: '', status: '' });
  };
  const reload = () => setRefresh(value => value + 1);
  const exportCsv = async () => {
    if (hidden || loading || exportRef.current || !data?.can_export || searchPending) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setShowAudit(false);
    setExporting(true);
    setFeedback('');
    try {
      await downloadReceipts(apiBaseUrl, authHeaders, filters, controller.signal);
      if (!controller.signal.aborted) setFeedback('Download iniciado.');
    } catch (reason) {
      if (!controller.signal.aborted) setFeedback(authRequestErrorMessage(reason, 'Falha na exportação.'));
    } finally {
      if (exportRef.current === controller) {
        setExporting(false);
        exportRef.current = null;
      }
    }
  };

  return <>
    <div className="pix-receipts">
      <header className="pix-toolbar">
        <h2>Recebimentos Pix</h2>
        <button type="button" aria-label={hidden ? 'Mostrar valores' : 'Ocultar valores'}
          title={hidden ? 'Mostrar valores' : 'Ocultar valores'} onClick={() => setHidden(value => !value)}>
          {hidden ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        </button>
        <PeriodPicker filters={filters} change={change} />
      </header>
      {data && <Connection connection={data.connection} date={date} onManage={onManage} />}
      {loading && !data && <div className="pix-loading-connection" aria-hidden><i /><i /><i /></div>}
      {shiftNotice && <div role="status" className="pix-toolbar">
        <span>Não há turno aberto. Escolha outro período{onOpenShift ? ' ou abra o caixa' : ''}.</span>
        {onOpenShift && <button type="button" onClick={onOpenShift}>Abrir caixa</button>}
        <button type="button" onClick={() => setShiftNotice(false)}>Entendi</button>
      </div>}
      <section ref={queue} tabIndex={-1} aria-label="Fila para conferir" className="pix-queue">
        <FinancialPendingCenter mode="embedded" open pixOnly apiBaseUrl={apiBaseUrl} authHeaders={authHeaders}
          hideAmounts={hidden} onOpenReceipt={id => setDetail({ id, origin: 0 })}
          onOpenOrder={onOpenOrder} canOpenOrder={canOpenOrder} onReviewChange={setReview} onResolved={reload} />
      </section>
      {error && <div role="alert" className="pix-toolbar">{error}
        <button type="button" onClick={reload}>Tentar novamente</button></div>}
      {loading && !data && <div className="pix-summary pix-loading-summary" aria-hidden>
        <dl>{Array.from({ length: 5 }, (_, index) => <div key={index}><dt><i /></dt><dd><i /></dd><dd><i /></dd></div>)}</dl>
        <p><i /></p>
      </div>}
      {data && <div aria-busy={loading}>
        {loading && <p role="status" className="pix-refresh">Atualizando… Os valores exibidos são da última consulta.</p>}
        <Figures summary={data.summary} review={review} hidden={hidden} onReview={focusQueue} onReports={onReports} />
      </div>}
      <section ref={history} className="pix-history" aria-busy={loading}>
        <div className="pix-toolbar">
          <h3>Histórico por pedido</h3>
          {data?.can_export && <button type="button" aria-expanded={showAudit} aria-controls="pix-export-audit"
            disabled={loading || exporting} onClick={() => setShowAudit(open => !open)}>Exportações recentes</button>}
          {data?.can_export && <button type="button" disabled={hidden || loading || exporting || !data.total || searchPending} onClick={exportCsv}>
            <Download size={16} aria-hidden />{exporting ? 'Exportando…' : 'Exportar CSV'}
          </button>}
        </div>
        {data?.can_export && showAudit && <ExportAudit apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} date={date} />}
        {feedback && <p role="status">{feedback}</p>}
        <p>{filters.comanda_id ? 'Todas as tentativas do pedido selecionado, em qualquer período' :
          'Criações, confirmações e estornos no período'} · Horário da loja</p>
        {filters.comanda_id && <p>O período acima vale apenas para o resumo. Troque o período para sair deste pedido.</p>}
        <div className="pix-filters">
          <form onSubmit={event => { event.preventDefault(); change({ order_number: order }); }}>
            <input type="search" aria-label="Número do pedido" placeholder="Nº do pedido" inputMode="numeric"
              pattern="[0-9]+" maxLength={10} value={order} onChange={event => {
                setOrder(event.target.value);
                if (!event.target.value && filters.order_number) change({ order_number: '' });
              }} />
            <button aria-label="Buscar pedido"><Search size={17} /></button>
          </form>
          <select aria-label="Provedor" value={filters.provider || ''} onChange={event => change({ provider: event.target.value })}>
            <option value="">Todos os provedores</option>
            {Object.entries(providers).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="Status" value={filters.status || ''} onChange={event => {
            if (event.target.value === 'review') focusQueue();
            else change({ status: event.target.value });
          }}>
            <option value="">Todos os status</option>
            <option value="review">Para conferir · ver fila</option>
            {Object.entries({ ...statuses, refunded: 'Com estorno' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          {hasFilters && <button type="button" onClick={clearHistory}>Limpar filtros</button>}
        </div>
        {loading && !data && <div role="status" className="pix-loading-rows">
          <span>Carregando recebimentos…</span>
          {Array.from({ length: 5 }, (_, index) => <div key={index} aria-hidden><i /><i /><i /><i /></div>)}
        </div>}
        {data && <div>
          <div inert={loading}>
            {data.items.length ? <History data={data} date={date} hidden={hidden} onDetail={setDetail} /> :
              <p role="status" className="pix-empty">
                {hasFilters ? 'Nenhum recebimento com esses filtros. Limpe os filtros para ver o período completo.' :
                  filters.period === 'today' && shiftOpen === false ? 'Caixa fechado. Nenhuma cobrança Pix registrada hoje. Consulte outro período.' :
                  'Nenhum recebimento no período selecionado.'}
              </p>}
          </div>
          {!loading && <footer className="pix-toolbar">
            <span>{data.total} {data.total === 1 ? 'registro' : 'registros'}</span>
            {(data.total > data.page_size || data.page > 1) && <>
              <button type="button" aria-label="Página anterior" disabled={loading || data.page === 1} onClick={() => change({ page: data.page - 1 })}>Anterior</button>
              <span>{data.page} / {Math.max(1, Math.ceil(data.total / data.page_size))}</span>
              <button type="button" aria-label="Próxima página" disabled={loading || data.page * data.page_size >= data.total} onClick={() => change({ page: data.page + 1 })}>Próxima</button>
            </>}
          </footer>}
        </div>}
      </section>
      {detail && <PixReceiptDetail key={detail.id} {...detail} date={date} hidden={hidden}
        apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} onDismiss={() => setDetail(null)}
        onOpenOrder={onOpenOrder} canOpenOrder={canOpenOrder} onRefund={setRefundId} />}
    </div>
    {refundId && <EstornoModal pixOnly initialPaymentId={refundId} onClose={closeRefund} onSuccess={reload} />}
  </>;
}
