import { authFetch, authFetchJson } from '../../../utils/authRequest';
import { formatCurrency } from '../cashierPresentation';

export const providers = { mercado_pago: 'Mercado Pago', pagbank: 'PagBank', direct_pix: 'Pix Direto' };
export const statuses = {
  created: 'Criada', pending: 'Aguardando pagamento', approved: 'Confirmada', rejected: 'Recusada',
  cancelled: 'Cancelada', expired: 'Expirada', error: 'Erro',
};
export const periods = { today: 'Hoje', shift: 'Turno', '7d': '7 dias', '30d': '30 dias', custom: 'Personalizado' };
export type Period = keyof typeof periods;
export type ReceiptSelection = { comanda_id?: string; order_number?: string; start?: string; end?: string };
export type Filters = ReceiptSelection & {
  period: Period; provider?: string; status?: string; page: number;
};
type ProviderEvidence = {
  fee_amount?: string | null; net_amount?: string | null; released_at?: string | null;
};
export type Receipt = ProviderEvidence & {
  id: string; comanda_id: string; order_number: number | null;
  provider: keyof typeof providers; status: keyof typeof statuses;
  amount: string; created_at: string; confirmed_at: string | null;
  refunded_amount: string; refunds: { amount: string; confirmed_at: string; actor?: string | null }[];
  shift_id?: number | null; channel?: string | null;
  external_ref: string | null; refund_payment_id?: string | null;
};
export type ReceiptDetail = Receipt & {
  timezone: string; customer: string | null; items: {name: string; quantity: number}[];
  terminal_at: string | null; reason: string | null; external_id: string | null;
  events: {label: string; at: string; actor: string | null}[];
};
export type Metric = { amount: string; count: number };
export type Receipts = {
  connection: {
    provider: keyof typeof providers | null;
    state: 'active' | 'disconnected' | 'incomplete' | 'error' | 'manual';
    account: string | null; last_confirmation_at: string | null;
  };
  timezone: string; can_export: boolean;
  summary: Record<'confirmed' | 'awaiting' | 'refunded' | 'cancelled', Metric> & {
    by_provider?: (Metric & {provider: keyof typeof providers})[];
    fee_amount?: string | null; net_amount?: string | null; fee_count?: number;
  };
  items: Receipt[]; page: number; page_size: number; total: number;
};

export function receiptsQuery(filters: Filters, csv = false) {
  const query = new URLSearchParams({ period: filters.period });
  const { start, end, provider, status, order_number } = filters;
  if (filters.period === 'custom' && start && end) {
    query.set('start', start);
    query.set('end', end);
  }
  if (provider) query.set('provider', provider);
  if (status) query.set('status', status);
  if (filters.comanda_id) query.set('comanda_id', filters.comanda_id);
  else if (order_number) query.set('order_number', order_number);
  if (!csv) {
    query.set('page', String(filters.page));
    query.set('page_size', '20');
  }
  return query.toString();
}

export function money(amount?: string | null, hidden = false) {
  if (hidden) return '••••';
  return amount != null && String(amount).trim() && Number.isFinite(Number(amount))
    ? formatCurrency(Number(amount)) : '—';
}

export function receiptStatus(item: Receipt) {
  if (Number(item.refunded_amount) > 0) {
    return Number(item.refunded_amount) < Number(item.amount) ? 'Estorno parcial' : 'Estornada';
  }
  if (item.status === 'approved') return item.confirmed_at ? 'Confirmada' : 'Aprovada · conferir';
  return statuses[item.status] ?? 'Indisponível';
}

export function confirmationDuration(item: Receipt) {
  if (!item.confirmed_at) return null;
  const seconds = Math.floor((Date.parse(item.confirmed_at) - Date.parse(item.created_at)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (!seconds) return 'menos de 1 s';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`, seconds % 60 && `${seconds % 60} s`].filter(Boolean).join(' ');
}

type TimelineEntry = { at: string; title: string; amount?: string; actor?: string | null };

export function receiptEvents(item: Receipt, detail?: ReceiptDetail | null) {
  const events: TimelineEntry[] = [
    { at: item.created_at, title: 'Cobrança criada', amount: item.amount },
    ...(item.confirmed_at ? [{
      at: item.confirmed_at,
      title: item.provider === 'direct_pix' ? 'Confirmação manual' : 'Pagamento confirmado',
      amount: item.amount,
    }] : []),
    ...item.refunds.map(r => ({ at: r.confirmed_at, title: 'Estorno confirmado', amount: r.amount, actor: r.actor })),
  ];
  if (detail?.terminal_at && ['cancelled', 'expired', 'rejected', 'error'].includes(item.status)) {
    if (!detail.events?.some(event => event.at === detail.terminal_at && event.label === detail.reason)) {
      events.push({ at: detail.terminal_at, title: `${statuses[item.status]} · encerramento no KÔMA` });
    }
  }
  for (const entry of detail?.events ?? []) {
    if (entry.at) events.push({ at: entry.at, actor: entry.actor, title: entry.label });
  }
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export async function fetchReceiptDetail(base: string, headers: Record<string, string>, id: string, signal: AbortSignal) {
  const { response, data } = await authFetchJson(`${base}/payments/pix-receipts/${encodeURIComponent(id)}/detail`,
    { headers, signal, cache: 'no-store' });
  const receipt = data as ReceiptDetail;
  if (!response.ok || receipt?.id !== id || !Array.isArray(receipt.items) || !Array.isArray(receipt.refunds)) {
    throw new Error('Não foi possível consultar os detalhes deste recebimento.');
  }
  return receipt;
}

export class NoOpenShift extends Error {}

export async function fetchReceipts(base: string, headers: Record<string, string>, filters: Filters, signal: AbortSignal) {
  const { response, data } = await authFetchJson(`${base}/payments/pix-receipts?${receiptsQuery(filters)}`,
    { headers, signal, cache: 'no-store' });
  if (response.status === 409 && filters.period === 'shift') throw new NoOpenShift();
  if (response.status === 403) throw new Error('Seu perfil não tem acesso aos recebimentos.');
  if (response.status === 422) throw new Error('Confira os filtros e selecione até 366 dias.');
  const result = data as Receipts;
  if (!response.ok || !result?.summary || !result.connection || !Array.isArray(result.items)
    || !Number.isInteger(result.total) || !result.timezone) {
    throw new Error('Não foi possível consultar os recebimentos.');
  }
  return result;
}

export async function downloadReceipts(base: string, headers: Record<string, string>, filters: Filters, signal: AbortSignal) {
  const response = await authFetch(`${base}/payments/pix-receipts.csv?${receiptsQuery(filters, true)}`,
    { headers, signal, cache: 'no-store' });
  if (response.status === 403) throw new Error('Seu perfil não pode exportar recebimentos.');
  if (response.status === 422) throw new Error('Reduza o intervalo ou filtre até 10.000 registros.');
  if (!response.ok || !response.headers.get('content-type')?.includes('text/csv')) {
    throw new Error('Não foi possível exportar o histórico. Tente novamente.');
  }
  const blob = await response.blob();
  if (signal.aborted) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'recebimentos-pix.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export type PixExportAudit = { at: string; actor: string; rows: number | null };

export async function fetchExportAudit(base: string, headers: Record<string, string>, signal: AbortSignal) {
  const { response, data } = await authFetchJson(`${base}/payments/pix-receipts/audit`, { headers, signal, cache: 'no-store' });
  const audit = data as { items: PixExportAudit[] };
  if (!response.ok || !Array.isArray(audit?.items)) throw new Error('Não foi possível consultar as exportações.');
  return audit.items.slice(0, 3);
}
