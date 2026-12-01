import { useEffect, useState } from 'react';

type Route = { destination: string; agent_id: string; printer_endpoint_id: string };
type Endpoint = Omit<Route, 'destination'> & { label: string; online: boolean; eligible: boolean; transport?: string; port_label?: string; reason?: string };
type Snapshot = {
  revision: string | number;
  routes: Route[];
  endpoints: Endpoint[];
  available_destinations: string[];
};

const titles: Record<string, string> = { CAIXA: 'Caixa', FECHAMENTO: 'Fechamento', COZINHA: 'Cozinha', BAR: 'Bar', ENTREGA: 'Entrega', PADRAO: 'Padrão' };
const endpointKey = ({ agent_id, printer_endpoint_id }: Endpoint | Route) => JSON.stringify([agent_id, printer_endpoint_id]);
const isSnapshot = (value: Partial<Snapshot> | null): value is Snapshot =>
  !!value && (typeof value.revision === 'string' || typeof value.revision === 'number')
  && Array.isArray(value.routes) && Array.isArray(value.endpoints) && Array.isArray(value.available_destinations);

export function PrintDestinationRouting({ apiBaseUrl, authHeaders, enabled }: {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  enabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)} className="border-b border-koma-border px-4 py-3 sm:px-5">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-koma-foreground">
        Impressoras por destino
      </summary>
      {open && enabled && <RouteForm apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />}
    </details>
  );
}

function RouteForm({ apiBaseUrl, authHeaders }: { apiBaseUrl: string; authHeaders: Record<string, string> }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    setSnapshot(null);
    setSaved(false);
    setError('');
    void fetch(`${apiBaseUrl}/api/print-agents/destination-routes`, {
      headers: authHeaders, signal, cache: 'no-store',
    }).then(async response => {
      const data = await response.json().catch(() => null);
      if (!active) return;
      if (!response.ok || !isSnapshot(data)) {
        setError(response.status === 403
          ? 'Apenas quem administra a impressão pode configurar destinos.'
          : 'Não foi possível carregar as impressoras por destino.');
        return;
      }
      setSnapshot(data);
      setSelected(Object.fromEntries(data.routes.map(route => [route.destination, endpointKey(route)])));
    }).catch(() => { if (active) setError('Não foi possível carregar as impressoras por destino.'); });
    return () => { active = false; controller.abort(); };
  }, [apiBaseUrl, authHeaders, reload]);

  const destinations = snapshot?.available_destinations ?? [];
  const entries = snapshot?.endpoints ?? [];
  const initial = Object.fromEntries((snapshot?.routes ?? []).map(route => [route.destination, endpointKey(route)]));
  const changed = destinations.some(destination => (selected[destination] ?? '') !== (initial[destination] ?? ''));
  const valid = destinations.every(destination => !selected[destination] || selected[destination] === initial[destination]
    || entries.some(entry => endpointKey(entry) === selected[destination] && entry.eligible));

  const save = async () => {
    if (!snapshot || !changed || !valid || saving) return;
    setSaving(true);
    setError('');
    setSaved(false);
    const routes = destinations.flatMap(destination => {
      const key = selected[destination];
      if (!key) return [];
      const original = snapshot.routes.find(route => route.destination === destination && endpointKey(route) === key);
      const endpoint = entries.find(entry => endpointKey(entry) === key && entry.eligible);
      const binding = endpoint ?? original;
      return binding ? [{ destination, agent_id: binding.agent_id, printer_endpoint_id: binding.printer_endpoint_id }] : [];
    });
    try {
      const response = await fetch(`${apiBaseUrl}/api/print-agents/destination-routes`, {
        method: 'PUT', headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: snapshot.revision, routes }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível salvar as impressoras.');
      }
      if (!isSnapshot(data)) {
        setReload(value => value + 1);
        return;
      }
      setSnapshot(data);
      setSelected(Object.fromEntries(data.routes.map(route => [route.destination, endpointKey(route)])));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error && e.name === 'Error' ? e.message : 'Não foi possível confirmar. Confira a configuração antes de repetir.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 pb-2 text-sm text-koma-muted">
      <p>Escolha a impressora de cada área. Se uma impressora configurada ficar indisponível, a comanda aguarda sem sair em outra.</p>
      {snapshot && !entries.some(entry => entry.eligible) && <p>Nenhuma impressora compatível está pronta. Confira a conexão e a versão do agente.</p>}
      {entries.some(entry => entry.reason === 'paper_profile_unsupported') && (
        <p>A configuração por destino está disponível para filas com perfil de 80 mm reconhecido. As outras impressoras continuam na configuração anterior.</p>
      )}
      {snapshot && <div className="grid gap-3 sm:grid-cols-2">
        {destinations.map(destination => {
          const value = selected[destination] ?? '';
          const available = entries.filter(entry => entry.eligible || endpointKey(entry) === value);
          const selectedEndpoint = available.find(entry => endpointKey(entry) === value);
          return (
            <label key={destination} className="grid gap-1 font-medium text-koma-foreground">
              <span>{titles[destination] ?? destination}</span>
              <select value={value} disabled={saving}
                onChange={event => {
                  setSaved(false);
                  setSelected(current => ({ ...current, [destination]: event.target.value }));
                }}
                className="min-h-11 rounded-lg border border-koma-border bg-koma-panel px-2">
                <option value="">Usar a configuração padrão</option>
                {value && !selectedEndpoint && <option value={value}>Impressora configurada (indisponível)</option>}
                {available.map(entry => <option key={endpointKey(entry)} value={endpointKey(entry)}>
                  {entry.label} ({entry.agent_id}){entry.port_label ? ` · ${entry.port_label}`
                    : available.some(other => endpointKey(other) !== endpointKey(entry)
                      && other.agent_id === entry.agent_id && other.label === entry.label)
                      ? ` · ${entry.printer_endpoint_id.slice(-8)}` : ''}{entry.eligible ? '' : ' · indisponível'}
                </option>)}
              </select>
            </label>
          );
        })}
      </div>}
      {error && <p role="alert" className="text-koma-foreground">{error}</p>}
      {saved && <p role="status">Impressoras por destino salvas.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setReload(value => value + 1)} disabled={saving}
          className="min-h-11 rounded-lg border border-koma-border px-3 font-semibold text-koma-foreground">Conferir impressoras</button>
        {snapshot && <button type="button" onClick={() => void save()} disabled={!changed || !valid || saving}
          className="min-h-11 rounded-lg border border-koma-border px-3 font-semibold text-koma-foreground disabled:opacity-50">
          {saving ? 'Salvando…' : 'Salvar impressoras'}
        </button>}
      </div>
    </div>
  );
}
