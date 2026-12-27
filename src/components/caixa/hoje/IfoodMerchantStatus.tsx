import { useEffect, useRef, useState } from 'react';

interface Status {
  operations: Array<{
    operation: string;
    salesChannel: string;
    state: string;
    available: boolean;
    validations: Array<{ state: string; message?: { title: string } | null }>;
  }>;
  hours: Array<{ dayOfWeek: string; start: string; duration: number }>;
  pauses: Array<{ id: string; description: string; start: string; end: string }>;
  revision: string;
  can_edit: boolean;
  checked_at: string;
}

const days: Record<string, string> = {
  MONDAY: 'Seg', TUESDAY: 'Ter', WEDNESDAY: 'Qua', THURSDAY: 'Qui',
  FRIDAY: 'Sex', SATURDAY: 'Sáb', SUNDAY: 'Dom',
};
const modes: Record<string, string> = { DELIVERY: 'Entrega', TAKEOUT: 'Retirada', INDOOR: 'No local' };
const states: Record<string, string> = {
  OK: 'Normal', WARNING: 'Com restrições', ERROR: 'Com erro', CLOSED: 'Fechado', UNAVAILABLE: 'Indisponível',
};
function endTime(start: string, duration: number) {
  const minutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5)) + duration;
  const hh = String(Math.floor(minutes / 60) % 24).padStart(2, "0");
  return hh + ":" + String(minutes % 60).padStart(2, "0") + (minutes >= 1440 ? " (+1 dia)" : "");
}
const localTime = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export function IfoodMerchantStatus({ apiBaseUrl, authorization }: { apiBaseUrl: string; authorization: string }) {
  return <Unit key={apiBaseUrl} apiBaseUrl={apiBaseUrl} authorization={authorization} />;
}

function Unit({ apiBaseUrl, authorization }: { apiBaseUrl: string; authorization: string }) {
  const [data, setData] = useState<Status>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeUncertain, setWriteUncertain] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setData(undefined);
    setError('');
    setBusy(false);
    setWriteUncertain(false);
    return () => pending.current?.abort();
  }, [authorization]);

  async function refresh(proposal?: Proposal) {
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(apiBaseUrl + '/api/integracoes/canais/ifood/merchant', {
        method: proposal ? 'POST' : 'GET',
        body: proposal ? JSON.stringify({ ...proposal.payload, revision: data?.revision, confirm: 'sandbox' }) : undefined,
        headers: { Authorization: authorization, 'Content-Type': 'application/json' }, cache: 'no-store', signal: controller.signal,
      });
      if (response.status === 403) {
        setData(undefined);
        setError('Confira a autorização Merchant da unidade de teste no portal.');
      } else if (response.status === 409 || response.status === 422) {
        setError('Confira os intervalos e atualize a agenda antes de tentar novamente.');
      } else if (response.status === 429) {
        setError('Limite de consultas atingido. Aguarde para tentar novamente.');
      } else if (!response.ok) {
        if (proposal) setWriteUncertain(true);
        setError('Sem confirmação. Atualize e confira a agenda antes de repetir.');
      } else {
        const result = await response.json();
        if (!controller.signal.aborted) setData(result);
      }
    } catch {
      if (!controller.signal.aborted) {
        if (proposal) setWriteUncertain(true);
        setError('Sem resposta do iFood. Confira a conexão.');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="space-y-1 px-3 pb-2 text-sm text-koma-secondary">
      <p>Loja de teste · A pausa do cardápio próprio não altera o iFood.</p>
      <button type="button" className="min-h-11 font-bold underline" disabled={busy} onClick={() => refresh()}>
        {busy ? 'Consultando…' : error ? 'Tentar novamente' : data ? 'Atualizar disponibilidade' : 'Consultar disponibilidade no iFood'}
      </button>
      {error && <p role="alert">{error}</p>}
      {writeUncertain && <p role="alert">Alteração não confirmada. Não repita o envio; confira a agenda no Portal do Parceiro antes de reabrir esta tela.</p>}
      {data && (
        <div aria-live="polite" className="space-y-1">
          <p>{error ? 'Última leitura válida' : 'Consulta'} · {localTime(data.checked_at)}</p>
          {!data.operations.length && <p>Sem modalidade informada.</p>}
          {data.operations.map((op, index) => (
            <div key={index}>
              <strong>{modes[op.operation.toUpperCase()] ?? op.operation} · {op.salesChannel === "ifood-app" ? "App iFood" : op.salesChannel}</strong>
              <p>{states[op.state] ?? op.state} · {op.available ? 'Disponível' : 'Indisponível'}</p>
              {op.validations.filter(v => v.state !== 'OK').map((v, i) => <p key={i}>{v.message?.title || 'Confira a situação no Portal do Parceiro.'}</p>)}
            </div>
          ))}
          <details>
            <summary className="cursor-pointer py-2 font-bold">Horários e pausas</summary>
            {!data.hours.length && <p>Sem horários informados.</p>}
            {data.hours.map((h, i) => <p key={i}>{days[h.dayOfWeek]} · {h.start.slice(0, 5)} às {endTime(h.start, h.duration)}</p>)}
            {!data.pauses.length && <p>Sem pausas vigentes ou futuras.</p>}
            {data.pauses.map(p => <p key={p.id}>{p.description} · {localTime(p.start)} até {localTime(p.end)}</p>)}
            {!data.can_edit && <p>Para alterar, use o Portal do Parceiro.</p>}
            {data.can_edit && !error && !busy && !writeUncertain && <Schedule data={data} submit={refresh} />}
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
  const button = 'min-h-11 font-bold underline px-2 disabled:opacity-50';
  const field = 'min-h-11 w-full rounded border p-2 bg-transparent';
  if (proposal) return (
    <div className="space-y-2 rounded border p-3">
      <strong>Revisar alteração no iFood de teste</strong>
      <p>{proposal.summary}</p>
      <button className={button} type="button" onClick={() => setProposal(undefined)}>Voltar</button>
      <button className={button} type="button" onClick={() => submit(proposal)}>Confirmar no teste</button>
    </div>
  );
  return (
    <div className="space-y-2">
      {data.pauses.map(p => (
        <button key={p.id} className={button} type="button" onClick={() => setProposal({
          summary: 'Encerrar ' + p.description + ' de ' + localTime(p.start) + ' a ' + localTime(p.end) + '. Outros bloqueios podem manter a loja fechada.',
          payload: { action: 'resume', pause_id: p.id },
        })}>Encerrar pausa · {p.description}</button>
      ))}
      <details>
        <summary className="cursor-pointer py-3 font-bold">Agendar pausa</summary>
        <p>Horário deste dispositivo · {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
        <label>Motivo<input className={field} maxLength={255} value={description} onChange={e => setDescription(e.target.value)} /></label>
        <label>Início<input type="datetime-local" className={field} value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>Fim<input type="datetime-local" className={field} value={end} onChange={e => setEnd(e.target.value)} /></label>
        <button type="button" className={button} disabled={!description.trim() || !start || !end || end <= start}
          onClick={() => setProposal({
            summary: description.trim() + ' · ' + localTime(start) + ' até ' + localTime(end),
            payload: { action: 'pause', pause: { description: description.trim(), start: new Date(start).toISOString(), end: new Date(end).toISOString() } },
          })}>Revisar pausa</button>
      </details>
      <details>
        <summary className="cursor-pointer py-3 font-bold">Editar horários</summary>
        <label>Dia da semana<select className={field} value={day} onChange={e => {
          setDay(e.target.value);
          setShifts(data.hours.filter(h => h.dayOfWeek === e.target.value));
        }}>{Object.entries(days).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {shifts.map((shift, i) => (
          <div key={i} className="grid grid-cols-2 gap-1 pt-2">
            <label>Abre às<input type="time" className={field} value={shift.start.slice(0, 5)} onChange={e =>
              setShifts(shifts.map((s, index) => index === i ? { ...s, start: e.target.value } : s))} /></label>
            <label>Minutos<input type="number" className={field} min={1} max={1440} value={shift.duration || ''} onChange={e =>
              setShifts(shifts.map((s, index) => index === i ? { ...s, duration: Number(e.target.value) } : s))} /></label>
            <button className={button} type="button" onClick={() => setShifts(shifts.filter((_, index) => index !== i))}>Excluir turno</button>
          </div>
        ))}
        <button type="button" className={button} onClick={() => setShifts([...shifts, { dayOfWeek: day, start: '09:00', duration: 60 }])}>Adicionar turno</button>
        <button type="button" className={button} disabled={shifts.some(h => !h.start || !Number.isInteger(h.duration) || h.duration < 1 || h.duration > 1440)}
          onClick={() => setProposal({
            summary: days[day] + ' · ' + (shifts.map(h => h.start.slice(0, 5) + ' às ' + endTime(h.start, h.duration)).join(', ') || 'Remover todos os turnos deste dia') + '. Demais dias preservados.',
            payload: { action: 'hours', day, shifts },
          })}>Revisar horários</button>
      </details>
    </div>
  );
}
