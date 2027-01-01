import React, { useEffect, useMemo, useState } from 'react';
import { Clock3, RefreshCw, ShieldAlert, ArrowRight } from 'lucide-react';

const AUTHORIZATION_LABELS = {
  not_connected: 'Sem vínculo',
  pending: 'Aguardando autorização',
  authorized_inactive: 'Autorizado, vínculo inativo',
  authorized: 'Autorizado',
  action_required: 'Revisar autorização',
  ambiguous: 'Mais de um vínculo',
  changed: 'Vínculo alterado',
} as const;

type AuthorizationState = keyof typeof AUTHORIZATION_LABELS;
type Queue = {
  pending_count: number;
  retry_pending_count: number;
  processing_count: number;
  needs_review_count: number;
  dead_letter_count: number;
  oldest_pending_age_seconds: number | null;
};
export type IfoodOperationalSnapshot = {
  authorization_state: AuthorizationState;
  binding_environment: 'test' | 'production' | null;
  worker_status: 'not_proven';
  evidence_environment: 'unverified';
  checked_at: string;
  last_received_at: string | null;
  last_acknowledged_at: string | null;
  last_reference_at: string | null;
  last_linked_order_at: string | null;
  queue: Queue | null;
  window_metrics: { sampled_count: number; sample_limit: number; sample_truncated: boolean; window_hours: number } | null;
  binding_issue_reported?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isStamp = (value: unknown): boolean =>
  value === null || (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)));

export function parseIfoodOperationalSnapshot(value: unknown): IfoodOperationalSnapshot | null {
  if (!isRecord(value)
    || typeof value.authorization_state !== 'string'
    || !Object.hasOwn(AUTHORIZATION_LABELS, value.authorization_state)
    || ![null, 'test', 'production'].includes(value.binding_environment as string | null)
    || value.worker_status !== 'not_proven'
    || value.evidence_environment !== 'unverified'
    || value.checked_at === null
    || !isStamp(value.checked_at)
    || !['last_received_at', 'last_acknowledged_at', 'last_reference_at', 'last_linked_order_at'].every(key => isStamp(value[key]))) return null;
  if (value.authorization_state !== 'authorized') {
    if (value.queue !== null || value.window_metrics !== null ||
      ['last_received_at', 'last_acknowledged_at', 'last_reference_at', 'last_linked_order_at'].some(key => value[key] !== null)) return null;
  } else {
    if (value.binding_environment === null || !isRecord(value.queue) || !isRecord(value.window_metrics)) return null;
    const queue = value.queue;
    const metrics = value.window_metrics;
    if (!['pending_count', 'retry_pending_count', 'processing_count', 'needs_review_count', 'dead_letter_count'].every(key => isCount(queue[key]))
      || Number(queue.retry_pending_count) > Number(queue.pending_count)
      || !(queue.oldest_pending_age_seconds === null || isCount(queue.oldest_pending_age_seconds))
      || !isCount(metrics.sampled_count) || !isCount(metrics.sample_limit) || !isCount(metrics.window_hours)
      || metrics.sampled_count > metrics.sample_limit || typeof metrics.sample_truncated !== 'boolean') return null;
  }
  if (value.binding_issue_reported !== undefined && typeof value.binding_issue_reported !== 'boolean') return null;
  return value as unknown as IfoodOperationalSnapshot;
}

export function formatIfoodQueueAge(seconds: number | null): string {
  if (seconds === null) return 'Sem pendência';
  if (seconds < 60) return 'Menos de 1 min';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60 ? `${minutes % 60} min` : ''}`.trim();
  const days = Math.floor(hours / 24);
  return `${days} d ${hours % 24 ? `${hours % 24} h` : ''}`.trim();
}

function dateLabel(stamp: string | null): string {
  return stamp ? new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(stamp)) : 'Sem registro';
}

type SnapshotViewProps = {
  snapshot: IfoodOperationalSnapshot;
  onBackToPreview?: () => void;
};

export function IfoodOperationalReadinessView({ snapshot, onBackToPreview }: SnapshotViewProps) {
  const { queue } = snapshot;
  const outstanding = Boolean(queue && (queue.pending_count || queue.processing_count || queue.needs_review_count || queue.dead_letter_count));
  const authorized = snapshot.authorization_state === 'authorized';
  const environment = snapshot.binding_environment === 'test' ? 'TESTE' :
    snapshot.binding_environment === 'production' ? 'Comercial' : 'Não definido';

  return <div className="min-w-0 space-y-4" data-testid="ifood-operational-snapshot">
    <dl className="grid grid-cols-2 gap-3">
      <div className="min-w-0"><dt className="text-xs text-koma-secondary">Autorização</dt>
        <dd className="font-semibold text-koma-foreground">{AUTHORIZATION_LABELS[snapshot.authorization_state]}</dd></div>
      <div className="min-w-0"><dt className="text-xs text-koma-secondary">Ambiente do vínculo</dt>
        <dd className="font-semibold text-koma-foreground">{environment}</dd></div>
    </dl>
    <div className="rounded-xl border p-3 flex gap-2 items-start text-sm" style={{background:'var(--koma-warning-bg)', borderColor:'var(--koma-warning-border)'}}>
      <ShieldAlert aria-hidden="true" size={19} className="mt-0.5 shrink-0 text-koma-warning-text" />
      <div className="min-w-0">
        <p className="font-semibold text-koma-foreground">Motor não comprovado</p>
        <p className="text-koma-secondary mt-1">A autorização não confirma que os pedidos estão sendo recebidos agora. O histórico não identifica o ambiente de cada evento.</p>
      </div>
    </div>
    {!authorized && <div className="text-sm text-koma-secondary space-y-2">
      <p>{snapshot.authorization_state === 'ambiguous' ? 'Confira a unidade correta antes de consultar a fila.' :
        snapshot.authorization_state === 'changed' ? 'Atualize a consulta: o vínculo mudou durante a leitura.' :
          'A fila fica indisponível até existir um vínculo ativo e autorizado.'}</p>
      {onBackToPreview && <button type="button" onClick={onBackToPreview}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-koma-border bg-koma-panel px-3 font-semibold text-koma-foreground">
        Conferir prévia de preparação <ArrowRight aria-hidden="true" size={15} />
      </button>}
    </div>}
    {authorized && queue && <>
      {(outstanding || snapshot.binding_issue_reported) && <p role="status" className="text-sm font-semibold text-koma-warning-text flex items-start gap-2">
        <Clock3 aria-hidden="true" size={16} className="shrink-0 mt-0.5"/>
        {snapshot.binding_issue_reported ? 'O vínculo tem um alerta registrado. Confira as pendências.' : 'Há eventos que ainda precisam de processamento ou revisão.'}
      </p>}
      <section aria-label="Fila local de eventos" className="space-y-2">
        <h4 className="font-semibold text-sm text-koma-foreground">Fila local de eventos</h4>
        <dl className="grid grid-cols-1 sm:grid-cols-2 sm:gap-x-5 rounded-xl border border-koma-border px-3">
          {[
            ['Pendentes', queue.pending_count],
            ['Já tentados (dos pendentes)', queue.retry_pending_count],
            ['Marcados em processamento', queue.processing_count],
            ['Precisam de revisão', queue.needs_review_count],
            ['Falhas sem nova tentativa', queue.dead_letter_count],
          ].map(([label, count]) => <div className="flex items-center justify-between gap-3 border-b border-koma-border py-2.5" key={label}>
            <dt className="text-sm text-koma-secondary min-w-0">{label}</dt>
            <dd className="text-base font-semibold text-koma-foreground tabular-nums shrink-0">{count}</dd>
          </div>)}
          <div className="flex justify-between gap-3 py-2.5"><dt className="text-sm text-koma-secondary">Pendente mais antigo</dt>
            <dd className="text-sm font-semibold text-koma-foreground text-right">{formatIfoodQueueAge(queue.oldest_pending_age_seconds)}</dd></div>
        </dl>
      </section>
      <section aria-label="Registros persistidos" className="space-y-2">
        <h4 className="font-semibold text-sm text-koma-foreground">Últimos registros persistidos</h4>
        <dl className="grid grid-cols-2 gap-3">
          {[
            ['Evento recebido', snapshot.last_received_at],
            ['Confirmação de recebimento (ACK)', snapshot.last_acknowledged_at],
            ['Referência de pedido', snapshot.last_reference_at],
            ['Comanda vinculada', snapshot.last_linked_order_at],
          ].map(([label, stamp]) => <div className="min-w-0" key={label}>
            <dt className="text-xs text-koma-secondary">{label}</dt>
            <dd className="text-sm font-semibold text-koma-foreground">{dateLabel(stamp)}</dd>
          </div>)}
        </dl>
        <p className="text-xs text-koma-secondary">Comanda vinculada no banco não confirma exibição no Kanban.</p>
        {snapshot.window_metrics && <p className="text-xs text-koma-secondary">Últimas {snapshot.window_metrics.window_hours} h: {snapshot.window_metrics.sampled_count} eventos na amostra{snapshot.window_metrics.sample_truncated ? ' (amostra limitada)' : ''}.</p>}
      </section>
    </>}
    <p className="text-xs text-koma-muted">Consultado em {dateLabel(snapshot.checked_at)} (hora local)</p>
  </div>;
}

type Props = {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onBackToPreview?: () => void;
};

type RequestScope = { apiBaseUrl: string; headers: Record<string, string> };
type RequestState = { scope: RequestScope; version: number; data: IfoodOperationalSnapshot | null; error: boolean };

export function IfoodOperationalReadiness({ apiBaseUrl, authHeaders, onBackToPreview }: Props) {
  // The same session headers can be reconstructed by parents on each render.
  // A new scope hides the old snapshot immediately, before the loading effect.
  const headerKey = JSON.stringify(Object.entries(authHeaders).sort(([a], [b]) => a.localeCompare(b)));
  const scope = useMemo<RequestScope>(() => ({ apiBaseUrl, headers: Object.fromEntries(JSON.parse(headerKey)) }), [apiBaseUrl, headerKey]);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<RequestState | null>(null);
  const matching = result?.scope === scope && result.version === version ? result : null;
  const loading = !matching;

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${scope.apiBaseUrl}/api/integracoes/canais/ifood/operacao`, {
          method: 'GET', headers: scope.headers, cache: 'no-store', signal: abort.signal,
        });
        if (!response.ok) throw new Error('read_failed');
        const data = parseIfoodOperationalSnapshot(await response.json());
        if (!data) throw new Error('invalid_contract');
        if (!abort.signal.aborted) setResult({ scope, version, data, error: false });
      } catch {
        if (!abort.signal.aborted) setResult({ scope, version, data: null, error: true });
      }
    }
    void load();
    return () => abort.abort();
  }, [scope, version]);

  return <section aria-labelledby="ifood-operation-heading" className="min-w-0 rounded-2xl border border-koma-border bg-koma-panel p-3 sm:p-5 space-y-4">
    <header className="flex justify-between items-start gap-2">
      <h3 id="ifood-operation-heading" className="font-display font-bold text-base text-koma-foreground min-w-0">Situação dos pedidos iFood</h3>
      <button type="button" disabled={loading} onClick={() => setVersion(current => current + 1)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-panel px-2.5 text-sm font-semibold text-koma-foreground shrink-0"
        aria-label="Atualizar situação dos pedidos">
        <RefreshCw size={16} aria-hidden="true" /><span className="hidden sm:inline">Atualizar</span>
      </button>
    </header>
    {loading && <p role="status" className="text-sm text-koma-secondary">Consultando registros locais…</p>}
    {matching?.error && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-sm text-koma-foreground">Não foi possível consultar a situação. Atualize para tentar novamente.</p>}
    {matching?.data && <IfoodOperationalReadinessView snapshot={matching.data} onBackToPreview={onBackToPreview}/>}
  </section>;
}
