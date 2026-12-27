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
  const [data, setData] = useState<Status>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function refresh() {
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(apiBaseUrl + '/api/integracoes/canais/ifood/merchant', {
        headers: { Authorization: authorization }, cache: 'no-store', signal: controller.signal,
      });
      if (response.status === 403) {
        setData(undefined);
        setError('Confira a autorização Merchant da unidade de teste no portal.');
      } else if (response.status === 429) {
        setError('Limite de consultas atingido. Aguarde para tentar novamente.');
      } else if (!response.ok) {
        setError('Não foi possível consultar o iFood.');
      } else {
        const result = await response.json();
        if (!controller.signal.aborted) setData(result);
      }
    } catch {
      if (!controller.signal.aborted) setError('Sem resposta do iFood. Confira a conexão.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="space-y-1 px-3 pb-2 text-sm text-koma-secondary">
      <p>Loja de teste · A pausa do cardápio próprio não altera o iFood.</p>
      <button type="button" className="min-h-11 font-bold underline" disabled={busy} onClick={refresh}>
        {busy ? 'Consultando…' : error ? 'Tentar novamente' : data ? 'Atualizar disponibilidade' : 'Consultar disponibilidade no iFood'}
      </button>
      {error && <p role="alert">{error}</p>}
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
            <p>Para alterar, use o Portal do Parceiro.</p>
          </details>
        </div>
      )}
    </div>
  );
}
