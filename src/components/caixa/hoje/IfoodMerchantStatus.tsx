import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  PauseCircle,
  Plus,
  RefreshCw,
  Store,
  Trash2,
} from 'lucide-react';

interface MerchantAddress {
  streetName?: string;
  streetNumber?: string;
  district?: string;
  city?: string;
  state?: string;
  postalCode?: string;
}

interface MerchantDetails {
  id: string;
  name?: string;
  corporateName?: string;
  status?: string;
  type?: string;
  address?: MerchantAddress | null;
}

interface ValidationMessage {
  title?: string;
  subtitle?: string;
  description?: string;
}

interface Status {
  merchant?: MerchantDetails | null;
  operations: Array<{
    operation: string;
    salesChannel: string;
    state: string;
    available: boolean;
    message?: ValidationMessage | null;
    validations: Array<{ id?: string; code?: string; state: string; message?: ValidationMessage | null }>;
  }>;
  hours: Array<{ dayOfWeek: string; start: string; duration: number }>;
  pauses: Array<{ id: string; description: string; start: string; end: string }>;
  revision: string;
  can_edit: boolean;
  checked_at: string;
  min_poll_interval_seconds?: number;
  hours_reconciliation?: { id: string; status: 'sending' | 'pending' | 'matched' | 'rejected' | 'uncertain' | 'conflict'; updated_at: string } | null;
  pause_reconciliation?: { id: string; action: 'pause' | 'resume'; status: 'sending' | 'pending' | 'matched' | 'rejected' | 'uncertain' | 'conflict' | 'expired_unconfirmed'; updated_at: string } | null;
}

const DAY_ORDER = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;

const days: Record<string, string> = {
  MONDAY: 'Seg',
  TUESDAY: 'Ter',
  WEDNESDAY: 'Qua',
  THURSDAY: 'Qui',
  FRIDAY: 'Sex',
  SATURDAY: 'Sáb',
  SUNDAY: 'Dom',
};

const modes: Record<string, string> = {
  DELIVERY: 'Entrega',
  TAKEOUT: 'Retirada',
  INDOOR: 'No local',
};

const states: Record<string, string> = {
  OK: 'Normal',
  WARNING: 'Com restrições',
  ERROR: 'Com erro',
  CLOSED: 'Fechado',
  UNAVAILABLE: 'Indisponível',
};

function formatChannel(channel: string) {
  if (channel === 'ifood-app') return 'App iFood';
  if (channel.toUpperCase() === 'MARKETPLACE') return 'Marketplace';
  return channel;
}

function formatAddress(addr?: MerchantAddress | null) {
  if (!addr) return '';
  const line1 = [addr.streetName, addr.streetNumber].filter(Boolean).join(', ');
  const line2 = [addr.district, [addr.city, addr.state].filter(Boolean).join('/')].filter(Boolean).join(' · ');
  return [line1, line2].filter(Boolean).join(' — ');
}

// Compare the entire intended week, ignoring only ordering and optional :00.
function hoursKey(hours: Status['hours']) {
  return JSON.stringify(hours.map(h => [h.dayOfWeek, h.start.slice(0, 5), h.duration]).sort());
}

function endTime(start: string, duration: number) {
  const minutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5)) + duration;
  const hh = String(Math.floor(minutes / 60) % 24).padStart(2, '0');
  return hh + ':' + String(minutes % 60).padStart(2, '0') + (minutes >= 1440 ? ' (+1 dia)' : '');
}

const localTime = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function pausePhase(startIso: string, endIso: string, referenceIso: string): 'active' | 'scheduled' {
  const refMs = Date.parse(referenceIso);
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isNaN(refMs) && !Number.isNaN(startMs) && !Number.isNaN(endMs) && startMs <= refMs && refMs < endMs) {
    return 'active';
  }
  return 'scheduled';
}

export function IfoodMerchantStatus({ apiBaseUrl, authorization }: { apiBaseUrl: string; authorization: string }) {
  return <Unit key={apiBaseUrl} apiBaseUrl={apiBaseUrl} authorization={authorization} />;
}

function writeWarning(code?: string, seconds?: number): string {
  switch (code) {
    case 'readback_mismatch': return 'Alteração recebida. A agenda ainda diverge.';
    case 'readback_failed': return 'Alteração recebida. A consulta falhou.';
    case 'readback_timeout': return 'Alteração recebida. A consulta demorou demais.';
    case 'readback_rate_limited':
      return 'Alteração recebida. O iFood limitou a consulta.' +
        (typeof seconds === 'number' && seconds > 0 ? ` Aguarde ${seconds}s.` : '');
    case 'write_timeout': return 'O envio excedeu o tempo de espera.';
    default: return 'Envio sem confirmação.';
  }
}

function Unit({ apiBaseUrl, authorization }: { apiBaseUrl: string; authorization: string }) {
  const [data, setData] = useState<Status>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeUncertain, setWriteUncertain] = useState('');
  const pendingHours = data?.hours_reconciliation;
  const hoursBlocked = pendingHours && ['sending', 'pending', 'uncertain', 'conflict'].includes(pendingHours.status);
  const pendingPause = data?.pause_reconciliation;
  const pauseBlocked = pendingPause && ['sending','pending','uncertain','conflict','expired_unconfirmed'].includes(pendingPause.status);
  const agendaBlocked = hoursBlocked || pauseBlocked;
  const pending = useRef<AbortController | null>(null);
  const uncertainPauseAfter = useRef<{ previousId: string | null; action: 'pause' | 'resume'; target: { description?: string; start?: string; end?: string; id?: string } } | undefined>(undefined);
  const uncertainHoursAfter = useRef<{ previousId: string | null; target: string } | undefined>(undefined);

  useEffect(() => {
    setData(undefined);
    setError('');
    setBusy(false);
    setWriteUncertain('');
    uncertainHoursAfter.current = undefined;
    uncertainPauseAfter.current = undefined;
    return () => pending.current?.abort();
  }, [authorization]);

  async function refresh(proposal?: Proposal) {
    if (pending.current && !pending.current.signal.aborted) return;
    if (proposal && (writeUncertain || agendaBlocked)) return;
    const rememberUncertainHours = () => {
      if (!data || !proposal) return;
      if (proposal.payload.action === 'pause') {
        const target = proposal.payload.pause as { description: string; start: string; end: string };
        uncertainPauseAfter.current = { previousId: pendingPause?.id ?? null, action: 'pause', target };
      } else if (proposal.payload.action === 'resume') {
        const target = data.pauses.find(p => p.id === proposal.payload.pause_id);
        if (target) uncertainPauseAfter.current = { previousId: pendingPause?.id ?? null, action: 'resume', target };
      }
      if (!Array.isArray(proposal.payload.shifts)) return;
      const { action, day, shifts } = proposal.payload;
      if (action !== 'hours' && action !== 'week_hours') return;
      const target = action === 'hours'
        ? [...data.hours.filter(h => h.dayOfWeek !== day), ...shifts as Status['hours']]
        : shifts as Status['hours'];
      uncertainHoursAfter.current = { previousId: pendingHours?.id ?? null, target: hoursKey(target) };
    };
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(apiBaseUrl + '/api/integracoes/canais/ifood/merchant', {
        method: proposal ? 'POST' : 'GET',
        body: proposal ? JSON.stringify({ ...proposal.payload, revision: data?.revision, confirm: 'sandbox' }) : undefined,
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 403) {
        setData(undefined);
        setError('Confira a autorização Merchant da unidade de teste no portal.');
      } else if (response.status === 400 || response.status === 409 || response.status === 422) {
        let detail = '';
        try {
          const body = await response.json();
          if (typeof body?.detail === 'string') detail = body.detail;
        } catch {
          // ignore malformed error body
        }
        if (controller.signal.aborted) return;
        setError(detail || 'Confira os intervalos e atualize a agenda antes de tentar novamente.');
      } else if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        setError(
          retryAfter
            ? `Limite de consultas atingido. Aguarde ${retryAfter}s para tentar novamente.`
            : 'Limite de consultas atingido. Aguarde para tentar novamente.',
        );
      } else if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!proposal) setError('Não foi possível consultar a agenda.');
        else if (body?.code === 'preflight_failed') setError('Falha ao consultar a loja. Nada foi enviado.');
        else {
          rememberUncertainHours();
          setWriteUncertain(writeWarning(body?.code, body?.retry_after_seconds));
        }
      } else {
        const result = await response.json();
        if (!controller.signal.aborted) {
          setData(result);
          // A different operator may have reconciled a different schedule.
          // Require both a newer confirmed receipt and the intended week.
          const uncertain = uncertainHoursAfter.current;
          if (uncertain && result.hours_reconciliation?.status === 'matched'
            && result.hours_reconciliation.id !== uncertain.previousId
            && hoursKey(result.hours) === uncertain.target) {
            setWriteUncertain('');
            uncertainHoursAfter.current = undefined;
          }
          const uncertainPause = uncertainPauseAfter.current;
          if (uncertainPause && result.pause_reconciliation?.status === 'matched'
            && result.pause_reconciliation.action === uncertainPause.action
            && result.pause_reconciliation.id !== uncertainPause.previousId) {
            const t = uncertainPause.target;
            const confirmed = uncertainPause.action === 'resume'
              ? !result.pauses.some((p: Status['pauses'][number]) => p.id === t.id)
              : result.pauses.filter((p: Status['pauses'][number]) => p.description === t.description
                && Math.floor(Date.parse(p.start)/1000) === Math.floor(Date.parse(t.start ?? '')/1000)
                && Math.floor(Date.parse(p.end)/1000) === Math.floor(Date.parse(t.end ?? '')/1000)).length === 1;
            if (confirmed) {setWriteUncertain(''); uncertainPauseAfter.current = undefined;}
          }
        }
      }
    } catch {
      if (!controller.signal.aborted) {
        if (proposal) {
          rememberUncertainHours();
          setWriteUncertain(writeWarning());
        }
        else setError('Sem resposta do iFood. Confira a conexão.');
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const minPollSeconds = data?.min_poll_interval_seconds ?? 30;
  const addressText = formatAddress(data?.merchant?.address);

  return (
    <div
      className="space-y-3 rounded-lg border px-3 py-3 text-sm"
      style={{
        backgroundColor: 'var(--koma-surface-raised)',
        borderColor: 'var(--koma-border-default)',
        color: 'var(--koma-text-secondary)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs" style={{ color: 'var(--koma-text-muted)' }}>
          Loja de teste · A pausa do cardápio próprio não altera o iFood.
        </p>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-50"
          style={{
            backgroundColor: 'var(--koma-surface-card)',
            borderColor: 'var(--koma-border-strong)',
            color: 'var(--koma-text-primary)',
          }}
          disabled={busy}
          onClick={() => refresh()}
        >
          <RefreshCw size={15} className={busy ? 'animate-spin' : ''} aria-hidden="true" />
          <span>
            {busy
              ? 'Aguarde…'
              : writeUncertain || agendaBlocked
                ? 'Conferir agenda'
                : error
                  ? 'Tentar novamente'
                  : data
                    ? 'Atualizar disponibilidade'
                    : 'Consultar disponibilidade no iFood'}
          </span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm"
          style={{
            backgroundColor: 'var(--koma-surface-card)',
            borderColor: 'var(--koma-border-strong)',
            color: 'var(--koma-text-primary)',
          }}
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p>{error}</p>
        </div>
      )}

      {hoursBlocked && (
        <div role="status" className="flex items-start gap-2 rounded-md border p-3 text-sm" style={{ borderColor: 'var(--koma-border-strong)', color: 'var(--koma-text-primary)' }}>
          <Clock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p>{pendingHours.status === 'pending'
            ? 'Horário enviado ao iFood. A agenda abaixo ainda é a última leitura da loja. Aguarde e clique em Conferir agenda. Não envie novamente.'
            : 'Alteração de horário sem confirmação segura. Não envie novamente. Confira a agenda e solicite revisão do suporte.'}</p>
        </div>
      )}

      {pauseBlocked && (
        <div role="status" className="flex items-start gap-2 rounded-md border p-3 text-sm" style={{ borderColor: 'var(--koma-border-strong)', color: 'var(--koma-text-primary)' }}>
          <Clock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p>{pendingPause.status === 'pending'
            ? (pendingPause.action === 'resume' ? 'Encerramento da pausa enviado ao iFood.' : 'Pausa enviada ao iFood.') + ' A lista ainda é a última leitura. Aguarde e clique em Conferir agenda. Não envie novamente.'
            : pendingPause.status === 'expired_unconfirmed'
              ? (pendingPause.action === 'resume' ? 'A pausa venceu antes da confirmação do encerramento.' : 'O intervalo da pausa venceu antes da confirmação da criação.') + ' Solicite revisão; não envie novamente.'
              : 'Alteração de pausa sem confirmação segura. Não envie novamente. Confira a agenda e solicite revisão.'}</p>
        </div>
      )}
      {pendingPause?.status === 'matched' && !writeUncertain && (
        <p role="status" className="text-xs font-medium" style={{ color: 'var(--koma-text-primary)' }}>
          Última alteração de pausa confirmada no iFood · {localTime(pendingPause.updated_at)}
        </p>
      )}

      {pendingHours?.status === 'matched' && !writeUncertain && (
        <p role="status" className="text-xs font-medium" style={{ color: 'var(--koma-text-primary)' }}>
          Último envio de horário confirmado no iFood · {localTime(pendingHours.updated_at)}
        </p>
      )}

      {writeUncertain && !agendaBlocked && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm font-medium"
          style={{
            backgroundColor: 'var(--koma-surface-card)',
            borderColor: 'var(--koma-border-strong)',
            color: 'var(--koma-text-primary)',
          }}
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p>
            {writeUncertain} Não repita o envio. Confira no Portal do Parceiro.
          </p>
        </div>
      )}

      {data && (
        <div aria-live="polite" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: 'var(--koma-text-muted)' }}>
            <span>
              {error ? 'Última leitura válida' : 'Consulta'} · {localTime(data.checked_at)}
            </span>
            <span>Intervalo mínimo entre consultas: {minPollSeconds}s</span>
          </div>

          {data.merchant && (data.merchant.name || data.merchant.corporateName || addressText) && (
            <div
              className="space-y-1 rounded-md border px-3 py-2"
              style={{
                backgroundColor: 'var(--koma-surface-card)',
                borderColor: 'var(--koma-border-subtle)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--koma-text-primary)' }}>
                  <Store size={15} aria-hidden="true" />
                  <span>{data.merchant.name || 'Unidade iFood'}</span>
                </div>
                {data.merchant.status && (
                  <span className="text-xs font-medium" style={{ color: 'var(--koma-text-muted)' }}>
                    {data.merchant.status}
                  </span>
                )}
              </div>
              {data.merchant.corporateName && data.merchant.corporateName !== data.merchant.name && (
                <p className="text-xs" style={{ color: 'var(--koma-text-muted)' }}>
                  {data.merchant.corporateName}
                </p>
              )}
              {addressText && (
                <p className="flex items-start gap-1.5 text-xs" style={{ color: 'var(--koma-text-muted)' }}>
                  <MapPin size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{addressText}</span>
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            {!data.operations.length && (
              <p className="text-sm" style={{ color: 'var(--koma-text-muted)' }}>
                Sem modalidade informada.
              </p>
            )}
            {data.operations.map((op, index) => {
              const issues = op.validations.filter(v => v.state !== 'OK');
              return (
                <div
                  key={`${op.operation}-${op.salesChannel}-${index}`}
                  className="space-y-1 rounded-md border px-3 py-2"
                  style={{
                    backgroundColor: 'var(--koma-surface-card)',
                    borderColor: 'var(--koma-border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong style={{ color: 'var(--koma-text-primary)' }}>
                      {modes[op.operation.toUpperCase()] ?? op.operation} · {formatChannel(op.salesChannel)}
                    </strong>
                    <span
                      className="inline-flex items-center gap-1 text-xs font-semibold"
                      style={{
                        color: op.available ? 'var(--koma-accent-text)' : 'var(--koma-text-muted)',
                      }}
                    >
                      {op.available ? (
                        <CheckCircle2 size={14} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={14} aria-hidden="true" />
                      )}
                      <span>
                        {states[op.state] ?? op.state} · {op.available ? 'Disponível' : 'Indisponível'}
                      </span>
                    </span>
                  </div>
                  {op.message?.title && (
                    <p className="text-xs" style={{ color: 'var(--koma-text-secondary)' }}>
                      {op.message.title}
                    </p>
                  )}
                  {issues.map((v, i) => (
                    <div key={v.id || v.code || i} className="text-xs" style={{ color: 'var(--koma-text-secondary)' }}>
                      <p className="font-medium">{v.message?.title || 'Confira a situação no Portal do Parceiro.'}</p>
                      {v.message?.subtitle && (
                        <p style={{ color: 'var(--koma-text-muted)' }}>{v.message.subtitle}</p>
                      )}
                      {v.message?.description && (
                        <p style={{ color: 'var(--koma-text-muted)' }}>{v.message.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          <details
            className="rounded-md border px-3 py-2"
            style={{
              backgroundColor: 'var(--koma-surface-card)',
              borderColor: 'var(--koma-border-subtle)',
            }}
          >
            <summary
              className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold"
              style={{ color: 'var(--koma-text-primary)' }}
            >
              <Clock size={15} aria-hidden="true" />
              <span>Horários e pausas</span>
            </summary>

            <div className="space-y-3 pt-2">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--koma-text-muted)' }}>
                  Semana completa
                </p>
                {!data.hours.length ? (
                  <p className="text-sm" style={{ color: 'var(--koma-text-muted)' }}>
                    Sem horários informados.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {DAY_ORDER.map(dayKey => {
                      const dayShifts = data.hours.filter(h => h.dayOfWeek === dayKey);
                      return (
                        <div
                          key={dayKey}
                          className="flex flex-wrap items-baseline justify-between gap-2 rounded border px-2.5 py-1.5 text-xs"
                          style={{ borderColor: 'var(--koma-border-subtle)' }}
                        >
                          <strong style={{ color: 'var(--koma-text-primary)' }}>{days[dayKey]}</strong>
                          <span style={{ color: dayShifts.length ? 'var(--koma-text-secondary)' : 'var(--koma-text-muted)' }}>
                            {dayShifts.length
                              ? dayShifts.map(h => `${h.start.slice(0, 5)} às ${endTime(h.start, h.duration)}`).join(', ')
                              : 'Fechado'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--koma-text-muted)' }}>
                  Pausas e interrupções
                </p>
                {!data.pauses.length && (
                  <p className="text-sm" style={{ color: 'var(--koma-text-muted)' }}>
                    Sem pausas vigentes ou futuras.
                  </p>
                )}
                {data.pauses.map(p => {
                  const phase = pausePhase(p.start, p.end, data.checked_at);
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs"
                      style={{ borderColor: 'var(--koma-border-subtle)' }}
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--koma-text-primary)' }}>
                          <PauseCircle size={14} aria-hidden="true" />
                          <span>{p.description || 'Pausa programada'}</span>
                        </div>
                        <p style={{ color: 'var(--koma-text-muted)' }}>
                          {localTime(p.start)} até {localTime(p.end)}
                        </p>
                      </div>
                      <span
                        className="rounded border px-2 py-0.5 text-xs font-semibold"
                        style={{
                          backgroundColor: phase === 'active' ? 'var(--koma-accent-soft)' : 'var(--koma-surface-raised)',
                          borderColor: phase === 'active' ? 'var(--koma-accent-border)' : 'var(--koma-border-default)',
                          color: phase === 'active' ? 'var(--koma-accent-text)' : 'var(--koma-text-secondary)',
                        }}
                      >
                        {phase === 'active' ? 'Em andamento' : 'Agendada'}
                      </span>
                    </div>
                  );
                })}
              </div>

              {!data.can_edit && !agendaBlocked && (
                <p className="text-xs" style={{ color: 'var(--koma-text-muted)' }}>
                  Para alterar, use o Portal do Parceiro.
                </p>
              )}
              {data.can_edit && !agendaBlocked && !error && !busy && !writeUncertain && <Schedule data={data} submit={refresh} />}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

type Proposal = { summary: string; payload: Record<string, unknown> };

function Schedule({ data, submit }: { data: Status; submit: (proposal: Proposal) => void }) {
  const [day, setDay] = useState('MONDAY');
  const [shifts, setShifts] = useState(data.hours.filter(h => h.dayOfWeek === day));
  const [proposal, setProposal] = useState<Proposal>();
  const [description, setDescription] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  const secondaryBtn =
    'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-50';
  const primaryBtn =
    'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-semibold disabled:opacity-50';
  const field = 'min-h-11 w-full rounded-md border px-3 py-2 text-sm';

  if (proposal) {
    return (
      <div
        className="space-y-3 rounded-md border p-3"
        style={{
          backgroundColor: 'var(--koma-surface-raised)',
          borderColor: 'var(--koma-border-strong)',
        }}
      >
        <strong className="block text-sm" style={{ color: 'var(--koma-text-primary)' }}>
          Revisar alteração no iFood de teste
        </strong>
        <p className="text-sm" style={{ color: 'var(--koma-text-secondary)' }}>
          {proposal.summary}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            className={secondaryBtn}
            style={{
              backgroundColor: 'var(--koma-surface-card)',
              borderColor: 'var(--koma-border-default)',
              color: 'var(--koma-text-primary)',
            }}
            type="button"
            onClick={() => setProposal(undefined)}
          >
            Voltar
          </button>
          <button
            className={primaryBtn}
            style={{
              backgroundColor: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
            type="button"
            onClick={() => submit(proposal)}
          >
            Confirmar no teste
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--koma-border-subtle)' }}>
      {data.pauses.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {data.pauses.map(p => (
            <button
              key={p.id}
              className={secondaryBtn}
              style={{
                backgroundColor: 'var(--koma-surface-raised)',
                borderColor: 'var(--koma-border-default)',
                color: 'var(--koma-text-primary)',
              }}
              type="button"
              onClick={() =>
                setProposal({
                  summary:
                    'Encerrar ' +
                    (p.description || 'pausa') +
                    ' de ' +
                    localTime(p.start) +
                    ' a ' +
                    localTime(p.end) +
                    '. Outros bloqueios podem manter a loja fechada.',
                  payload: { action: 'resume', pause_id: p.id },
                })
              }
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Encerrar pausa · {p.description || p.id}</span>
            </button>
          ))}
        </div>
      )}

      <details className="rounded-md border px-3 py-2" style={{ borderColor: 'var(--koma-border-subtle)' }}>
        <summary className="min-h-11 cursor-pointer py-2 font-semibold" style={{ color: 'var(--koma-text-primary)' }}>
          Agendar pausa
        </summary>
        <div className="space-y-2.5 pt-2">
          <p className="text-xs" style={{ color: 'var(--koma-text-muted)' }}>
            Horário deste dispositivo · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>
          <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
            <span>Motivo</span>
            <input
              className={field}
              style={{
                backgroundColor: 'var(--koma-surface-input)',
                borderColor: 'var(--koma-border-default)',
                color: 'var(--koma-text-primary)',
              }}
              maxLength={255}
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
              <span>Início</span>
              <input
                type="datetime-local"
                className={field}
                style={{
                  backgroundColor: 'var(--koma-surface-input)',
                  borderColor: 'var(--koma-border-default)',
                  color: 'var(--koma-text-primary)',
                }}
                value={start}
                onChange={e => setStart(e.target.value)}
              />
            </label>
            <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
              <span>Fim</span>
              <input
                type="datetime-local"
                className={field}
                style={{
                  backgroundColor: 'var(--koma-surface-input)',
                  borderColor: 'var(--koma-border-default)',
                  color: 'var(--koma-text-primary)',
                }}
                value={end}
                onChange={e => setEnd(e.target.value)}
              />
            </label>
          </div>
          <button
            type="button"
            className={primaryBtn}
            style={{
              backgroundColor: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
            disabled={!description.trim() || !start || !end || end <= start}
            onClick={() =>
              setProposal({
                summary: description.trim() + ' · ' + localTime(start) + ' até ' + localTime(end),
                payload: {
                  action: 'pause',
                  pause: {
                    description: description.trim(),
                    start: new Date(start).toISOString(),
                    end: new Date(end).toISOString(),
                  },
                },
              })
            }
          >
            Revisar pausa
          </button>
        </div>
      </details>

      <details className="rounded-md border px-3 py-2" style={{ borderColor: 'var(--koma-border-subtle)' }}>
        <summary className="min-h-11 cursor-pointer py-2 font-semibold" style={{ color: 'var(--koma-text-primary)' }}>
          Editar horários
        </summary>
        <div className="space-y-2.5 pt-2">
          <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
            <span>Dia da semana</span>
            <select
              className={field}
              style={{
                backgroundColor: 'var(--koma-surface-input)',
                borderColor: 'var(--koma-border-default)',
                color: 'var(--koma-text-primary)',
              }}
              value={day}
              onChange={e => {
                setDay(e.target.value);
                setShifts(data.hours.filter(h => h.dayOfWeek === e.target.value));
              }}
            >
              {DAY_ORDER.map(key => (
                <option key={key} value={key}>
                  {days[key]}
                </option>
              ))}
            </select>
          </label>
          {shifts.map((shift, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3 sm:items-end">
              <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
                <span>Abre às</span>
                <input
                  type="time"
                  className={field}
                  style={{
                    backgroundColor: 'var(--koma-surface-input)',
                    borderColor: 'var(--koma-border-default)',
                    color: 'var(--koma-text-primary)',
                  }}
                  value={shift.start.slice(0, 5)}
                  onChange={e =>
                    setShifts(shifts.map((s, index) => (index === i ? { ...s, start: e.target.value } : s)))
                  }
                />
              </label>
              <label className="block space-y-1 text-xs font-medium" style={{ color: 'var(--koma-text-secondary)' }}>
                <span>Minutos</span>
                <input
                  type="number"
                  className={field}
                  style={{
                    backgroundColor: 'var(--koma-surface-input)',
                    borderColor: 'var(--koma-border-default)',
                    color: 'var(--koma-text-primary)',
                  }}
                  min={1}
                  max={1440}
                  value={shift.duration || ''}
                  onChange={e =>
                    setShifts(shifts.map((s, index) => (index === i ? { ...s, duration: Number(e.target.value) } : s)))
                  }
                />
              </label>
              <button
                className={secondaryBtn}
                style={{
                  backgroundColor: 'var(--koma-surface-raised)',
                  borderColor: 'var(--koma-border-default)',
                  color: 'var(--koma-text-primary)',
                }}
                type="button"
                onClick={() => setShifts(shifts.filter((_, index) => index !== i))}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Excluir turno</span>
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              className={secondaryBtn}
              style={{
                backgroundColor: 'var(--koma-surface-raised)',
                borderColor: 'var(--koma-border-default)',
                color: 'var(--koma-text-primary)',
              }}
              onClick={() => setShifts([...shifts, { dayOfWeek: day, start: '09:00', duration: 60 }])}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Adicionar turno</span>
            </button>
            <button
              type="button"
              className={primaryBtn}
              style={{
                backgroundColor: 'var(--koma-action-bg)',
                color: 'var(--koma-action-text)',
              }}
              disabled={shifts.some(
                h => !h.start || !Number.isInteger(h.duration) || h.duration < 1 || h.duration > 1440,
              )}
              onClick={() =>
                setProposal({
                  summary:
                    days[day] +
                    ' · ' +
                    (shifts.map(h => h.start.slice(0, 5) + ' às ' + endTime(h.start, h.duration)).join(', ') ||
                      'Remover todos os turnos deste dia') +
                    '. Demais dias preservados.',
                  payload: { action: 'hours', day, shifts },
                })
              }
            >
              Revisar horários
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
