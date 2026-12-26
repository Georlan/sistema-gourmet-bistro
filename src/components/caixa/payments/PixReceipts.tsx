import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowUpRight, CalendarDays, ChevronRight, Download, Search, X } from 'lucide-react';
import pagbankLogo from '../../../assets/brand/payments/pagbank.ico';
import mercadoPagoLogo from '../../../assets/brand/payments/mercado-pago.svg';
import { authRequestErrorMessage } from '../../../utils/authRequest';
import { EstornoModal } from '../EstornoModal';
import { FinancialPendingCenter } from './FinancialPendingCenter';
import type { FinancialPendingSummary } from './paymentPendingClient';
import {
  downloadReceipts, fetchReceipts, money, periods, providers, receiptEvents, receiptStatus, statuses,
  type Filters, type Metric, type Period, type Receipt, type Receipts,
} from './pixReceiptsClient';
import './pixReceipts.css';

type Props = {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onManage?: () => void;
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
        <label>De<input type="date" required name="start" /></label>
        <label>Até<input type="date" required name="end" /></label>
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
      <strong>{provider ? providers[provider] : 'Recebimento Pix'}{account && ` · ${account}`}</strong>
      <span data-state={state}>{states[state]}</span>
    </div>
    {last_confirmation_at && <p>Última confirmação via {provider && providers[provider]} <b>{date(last_confirmation_at)}</b></p>}
    {onManage && <button type="button" onClick={onManage}>Gerenciar conexão <ArrowUpRight size={16} aria-hidden /></button>}
  </div>;
}

function Figure({ title, metric, basis }: { title: string; metric?: Metric; basis: string }) {
  return <div>
    <dt>{title}</dt>
    <dd>{money(metric?.amount)}</dd>
    <dd>{metric ? `${metric.count} · ${basis}` : 'Dados indisponíveis'}</dd>
  </div>;
}

function Figures({ summary, review }: { summary: Receipts['summary']; review: FinancialPendingSummary | null }) {
  return <section aria-label="Resumo de recebimentos" className="pix-summary">
    <dl>
      <Figure title="Confirmado bruto" metric={summary.confirmed} basis="por confirmação" />
      <Figure title="Aguardando pagamento" metric={summary.awaiting} basis="por criação" />
      <Figure title="Para conferir" metric={review && { amount: review.blocking_total_amount, count: review.blocking_count }} basis="todos os turnos" />
      <Figure title="Estornado" metric={summary.refunded} basis="por estorno confirmado" />
      <Figure title="Tentativas canceladas" metric={summary.cancelled} basis="por criação" />
    </dl>
    <p>Confirmação não indica liquidação bancária. A fila de conferência pode incluir cobranças já contadas.</p>
  </section>;
}

type HistoryActions = Pick<Props, 'onOpenOrder' | 'canOpenOrder'> & { onRefund: (paymentId: string) => void };

function ReceiptDetails({ item, date, onOpenOrder, canOpenOrder, onRefund, onDismiss, origin }: HistoryActions & {
  item: Receipt; date: (at: string) => string; onDismiss: () => void; origin: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const originButton = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (originButton instanceof HTMLElement) originButton.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="pix-detail" aria-labelledby="pix-detail-title"
    style={{ transformOrigin: `right ${origin}px` }}
    onCancel={onDismiss} onClick={event => {
      if (event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) onDismiss();
    }}>
    <header className="pix-toolbar">
      <h3 id="pix-detail-title">Pedido {item.order_number == null ? 'sem número' : `#${item.order_number}`}</h3>
      <button type="button" aria-label="Fechar detalhes" onClick={onDismiss}><X size={20} /></button>
    </header>
    <strong>{money(item.amount)}</strong>
    <p>{receiptStatus(item)} · {providers[item.provider]}</p>
    {item.external_ref && <p>Referência externa {item.external_ref}</p>}
    <h4>Movimentações</h4>
    <ol>
      {receiptEvents(item).map((event, i) => <li key={i}>
        <b>{event.title}</b> <span>{money(event.amount)}</span>
        <time dateTime={event.at}>{date(event.at)}</time>
      </li>)}
    </ol>
    {item.provider === 'mercado_pago' && item.refund_payment_id && <button type="button"
      onClick={() => { dialog.current?.close(); onDismiss(); onRefund(item.refund_payment_id); }}>Abrir estorno</button>}
    {item.comanda_id && canOpenOrder(item.comanda_id) && <button className="pix-primary" type="button"
      onClick={() => { dialog.current?.close(); onDismiss(); onOpenOrder(item.comanda_id); }}>Ver pedido</button>}
  </dialog>;
}

function History({ data, date, ...actions }: HistoryActions & {
  data: Receipts; date: (at: string) => string;
}) {
  const [detail, setDetail] = useState<{ item: Receipt; origin: number } | null>(null);
  if (!data.items.length) return <p role="status" className="pix-empty">Nenhum recebimento com esses filtros.</p>;
  return <>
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
              setDetail({ item, origin: event.currentTarget.getBoundingClientRect().top });
            }}>{order}</button></td>
          <td className="pix-provider">{providers[item.provider]}</td>
          <td className="pix-number pix-amount">{money(item.amount)}</td>
          <td className="pix-status"><span data-state={item.confirmed_at && !Number(item.refunded_amount) ? 'active' : item.status}
            title={item.confirmed_at ? 'Confirmação registrada no KÔMA' : 'Sem confirmação registrada'}>{receiptStatus(item)}</span></td>
          <td>{item.confirmed_at ? date(item.confirmed_at) : '—'}</td>
          <td className="pix-number">{Number(item.refunded_amount) > 0 ? money(item.refunded_amount) : '—'}</td>
          <td className="pix-reference">{item.external_ref || '—'}</td>
          <td className="pix-chevron"><ChevronRight size={16} aria-hidden /></td>
        </tr>;
      })}</tbody>
    </table>
    {detail && <ReceiptDetails {...detail} date={date} onDismiss={() => setDetail(null)} {...actions} />}
  </>;
}

export function PixReceipts({ apiBaseUrl, authHeaders, onOpenOrder, canOpenOrder, onManage }: Props) {
  const [refundId, setRefundId] = useState<string | null>(null);
  const closeRefund = useCallback(() => setRefundId(null), []);
  const [filters, setFilters] = useState<Filters>({ period: 'today', page: 1 });
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Receipts | null>(null);
  const [review, setReview] = useState<FinancialPendingSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [order, setOrder] = useState('');
  const searchPending = order !== (filters.order_number || '');
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const exportRef = useRef<AbortController | null>(null);
  const date = useMemo(() => dateInZone(data?.timezone ?? 'UTC'), [data?.timezone]);
  useEffect(() => {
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
        .then(result => { if (!signal.aborted) setData(result); })
        .catch(reason => {
          if (signal.aborted) return;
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
  }, [apiBaseUrl, authHeaders, filters, refresh]);

  const change = (patch: Partial<Filters>) => setFilters(prev => ({ ...prev, page: 1, ...patch }));
  const reload = () => setRefresh(value => value + 1);
  const exportCsv = async () => {
    if (loading || exportRef.current || !data?.can_export || searchPending) return;
    const controller = new AbortController();
    exportRef.current = controller;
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
        <PeriodPicker filters={filters} change={change} />
      </header>
      {data && <Connection connection={data.connection} date={date} onManage={onManage} />}
      {loading && !data && <div className="pix-loading-connection" aria-hidden><i /><i /><i /></div>}
      <FinancialPendingCenter mode="embedded" open pixOnly apiBaseUrl={apiBaseUrl} authHeaders={authHeaders}
        onOpenOrder={onOpenOrder} canOpenOrder={canOpenOrder} onReviewChange={setReview} onResolved={reload} />
      {error && <div role="alert" className="pix-toolbar">{error}
        <button type="button" onClick={reload}>Tentar novamente</button></div>}
      {loading && !data && <div className="pix-summary pix-loading-summary" aria-hidden>
        <dl>{Array.from({ length: 5 }, (_, index) => <div key={index}><dt><i /></dt><dd><i /></dd><dd><i /></dd></div>)}</dl>
        <p><i /></p>
      </div>}
      {data && <div aria-busy={loading}>
        {loading && <p role="status" className="pix-refresh">Atualizando… Os valores exibidos são da última consulta.</p>}
        <Figures summary={data.summary} review={review} />
      </div>}
      <section className="pix-history" aria-busy={loading}>
        <div className="pix-toolbar">
          <h3>Histórico por pedido</h3>
          {data?.can_export && <button type="button" disabled={loading || exporting || !data.total || searchPending} onClick={exportCsv}>
            <Download size={16} aria-hidden />{exporting ? 'Exportando…' : 'Exportar CSV'}
          </button>}
        </div>
        {feedback && <p role="status">{feedback}</p>}
        <p>Criações, confirmações e estornos no período · Horário da loja</p>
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
          <select aria-label="Status" value={filters.status || ''} onChange={event => change({ status: event.target.value })}>
            <option value="">Todos os status</option>
            {Object.entries({ ...statuses, refunded: 'Com estorno' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        {loading && !data && <div role="status" className="pix-loading-rows">
          <span>Carregando recebimentos…</span>
          {Array.from({ length: 5 }, (_, index) => <div key={index} aria-hidden><i /><i /><i /><i /></div>)}
        </div>}
        {data && <div>
          <div inert={loading}>
            <History data={data} date={date} onOpenOrder={onOpenOrder} canOpenOrder={canOpenOrder} onRefund={setRefundId} />
          </div>
          <footer className="pix-toolbar">
            <span>{data.total} {data.total === 1 ? 'registro' : 'registros'}</span>
            {(data.total > data.page_size || data.page > 1) && <>
              <button type="button" aria-label="Página anterior" disabled={loading || data.page === 1} onClick={() => change({ page: data.page - 1 })}>Anterior</button>
              <span>{data.page} / {Math.max(1, Math.ceil(data.total / data.page_size))}</span>
              <button type="button" aria-label="Próxima página" disabled={loading || data.page * data.page_size >= data.total} onClick={() => change({ page: data.page + 1 })}>Próxima</button>
            </>}
          </footer>
        </div>}
      </section>
    </div>
    {refundId && <EstornoModal pixOnly initialPaymentId={refundId} onClose={closeRefund} onSuccess={reload} />}
  </>;
}
