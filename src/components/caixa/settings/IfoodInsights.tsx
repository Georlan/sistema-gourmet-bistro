import React, { useEffect, useRef, useState } from 'react';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  module: 'reviews' | 'analytics';
}

interface Review {
  id: string;
  status: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  score: number | null;
  comment: string | null;
  suggested_reply: string | null;
}

interface KPI {
  sales_channel: string;
  order_status: string;
  orders: number;
  gmv: number | null;
}

interface Result {
  environment: string;
  checked_at: string;
  page: number;
  pages: number;
  reference_date: string | null;
  period: string | null;
  rows: (Review | KPI)[];
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const button = 'min-h-11 rounded-xl border border-koma-border px-3 font-semibold disabled:opacity-50';
const statuses: Record<string, string> = {
  NOT_REPLIED: 'Sem resposta', REPLIED: 'Respondida', PUBLISHED: 'Publicada', CREATED: 'Recebida',
  DISCARDED: 'Descartada', INVALID: 'Inválida', CONCLUDED: 'Concluídos', CANCELLED: 'Cancelados',
};

function valid(data: Result, reviews: boolean, page: number) {
  return data.environment === 'test' && Number.isFinite(Date.parse(data.checked_at))
    && data.page === page && Number.isInteger(data.pages) && data.pages >= 0
    && (reviews || (data.period === 'D-1' && /^\d{4}-\d\d-\d\d$/.test(data.reference_date || '')))
    && Array.isArray(data.rows) && data.rows.every(row => reviews
      ? 'id' in row && typeof row.id === 'string' && typeof row.status === 'string'
        && ['PUBLIC', 'PRIVATE'].includes(row.visibility) && (row.score === null || Number.isFinite(row.score))
        && (row.comment === null || typeof row.comment === 'string')
        && (row.suggested_reply === null || typeof row.suggested_reply === 'string')
      : 'orders' in row && Number.isInteger(row.orders) && row.orders >= 0
        && typeof row.sales_channel === 'string' && typeof row.order_status === 'string'
        && (row.gmv === null || Number.isFinite(row.gmv)));
}

export function IfoodInsights({ apiBaseUrl, authHeaders, module }: Props) {
  const reviews = module === 'reviews';
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function load(page: number) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(apiBaseUrl + '/api/integracoes/canais/ifood/' + module + '?page=' + page, {
        headers: authHeaders, cache: 'no-store', signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setResult(null);
        setError('Confira a autorização da unidade e do módulo no iFood.');
        return;
      }
      if (response.status === 429) {
        setError('Limite de consultas atingido. Aguarde e tente novamente.');
        return;
      }
      if (!response.ok) throw new Error();
      const data: Result = await response.json();
      if (!valid(data, reviews, page)) throw new Error();
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setError('Não foi possível atualizar. Tente novamente.');
    } finally {
      current.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const title = reviews ? 'Avaliações' : 'Vendas por canal · D-1';
  return (
    <section aria-label={title} aria-busy={busy}
      className="space-y-2 border-t border-koma-border pt-3 text-sm text-koma-foreground [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">{title} · Teste</h4>
        <button type="button" disabled={busy} className={button} onClick={() => void load(1)}>
          {busy ? 'Consultando…' : result ? 'Atualizar' : reviews ? 'Consultar avaliações' : 'Consultar vendas'}
        </button>
      </div>
      {reviews ? (
        <a className="inline-flex min-h-11 items-center underline" rel="noopener noreferrer" target="_blank"
          href="https://portal.ifood.com.br/evaluation-policies">Política de avaliações do iFood</a>
      ) : <p className="text-koma-muted">Amostra do iFood para consulta do dia anterior. O GMV indica vendas brutas, sem confirmar repasses.</p>}
      {error && <p role="alert">{error}</p>}
      {result && <>
        <p role="status" className="text-koma-muted">
          {!reviews && result.reference_date && 'Dia consultado ' + result.reference_date.split('-').reverse().join('/') + ' · '}
          Última consulta em {new Date(result.checked_at).toLocaleString('pt-BR')}
        </p>
        {!result.rows.length && <p>{reviews ? 'Nenhuma avaliação na loja de teste.' : 'Nenhum indicador disponível.'}</p>}
        <ul className="divide-y divide-koma-border">
          {result.rows.map((row, index) => 'id' in row ? (
            <li key={row.id} className="space-y-1 py-3">
              <strong>{row.score === null ? 'Sem nota' : row.score + '/5'} · {row.visibility === 'PRIVATE' ? 'Privada' : 'Pública'}</strong>
              <span> · {statuses[row.status] || 'Estado desconhecido'}</span>
              <p>{row.comment || 'Sem comentário'}</p>
              {row.suggested_reply && row.status === 'NOT_REPLIED' && row.visibility === 'PUBLIC' &&
                <details>
                  <summary className="min-h-11 cursor-pointer py-3 font-semibold">Ver sugestão de resposta</summary>
                  <p>{row.suggested_reply}</p>
                  <p className="mt-1 text-koma-muted">Rascunho para revisão. Nada será publicado.</p>
                </details>}
            </li>
          ) : (
            <li key={index} className="flex flex-wrap justify-between gap-2 py-3 tabular-nums">
              <span>{row.sales_channel} · {statuses[row.order_status] || row.order_status}</span>
              <strong>{row.orders} {row.orders === 1 ? 'pedido' : 'pedidos'} · {row.gmv === null ? 'GMV indisponível' : 'GMV ' + money.format(row.gmv)}</strong>
            </li>
          ))}
        </ul>
        {result.pages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button className={button} type="button" disabled={busy || result.page <= 1} onClick={() => void load(result.page - 1)}>Anterior</button>
            <span>{result.page} de {result.pages}</span>
            <button className={button} type="button" disabled={busy || result.page >= result.pages} onClick={() => void load(result.page + 1)}>Próxima</button>
          </div>
        )}
      </>}
    </section>
  );
}
