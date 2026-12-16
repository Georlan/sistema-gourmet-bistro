import { useEffect, useState, type ReactNode } from 'react';
import { formatBackendDateTime } from '../../../utils/dateTime';

type Section = 'ativos' | 'concluidos' | 'cancelados';

const SECTIONS: ReadonlyArray<[Section, string]> = [
  ['ativos', 'Ativos'],
  ['concluidos', 'Concluídos'],
  ['cancelados', 'Cancelados'],
];

interface HistoryRow {
  id: string;
  numero_pedido: number;
  mesa_id: number | null;
  tipo: string | null;
  fechado_em: string;
}

interface HistoryData {
  turno: { id: number; aberto_em: string } | null;
  pedidos: HistoryRow[];
  mais_resultados: boolean;
}

interface Props {
  apiBaseUrl: string;
  authorization?: string;
  isShiftOpen: boolean;
  children: ReactNode;
}

export function CashierShiftOrderHistory({ apiBaseUrl, authorization, isShiftOpen, children }: Props) {
  const [section, setSection] = useState<Section>('ativos');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; result: HistoryData | 'error' }>();
  const requestKey = `${section}:${attempt}`;

  useEffect(() => {
    if (section === 'ativos' || !authorization || !isShiftOpen) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBaseUrl}/comandas/turno-atual/${section}`, {
          headers: { Authorization: authorization },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Histórico indisponível');
        const payload = await response.json() as HistoryData;
        if (!Array.isArray(payload?.pedidos)) throw new Error('Histórico inválido');
        if (!controller.signal.aborted) setState({ key: requestKey, result: payload });
      } catch {
        if (!controller.signal.aborted) setState({ key: requestKey, result: 'error' });
      }
    })();
    return () => controller.abort();
  }, [apiBaseUrl, authorization, isShiftOpen, requestKey, section]);

  const result = state?.key === requestKey ? state.result : undefined;
  return (
    <>
      <nav aria-label="Visualização de pedidos do turno" className="flex flex-wrap items-center gap-1.5">
        {SECTIONS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={section === value}
            className={`min-h-11 rounded-lg border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 ${section === value ? 'border-koma-accent bg-koma-accent/10 text-koma-primary' : 'border-koma-border text-koma-secondary hover:text-koma-primary'}`}
            onClick={() => {
              if (value === section) return;
              setState(undefined);
              setSection(value);
            }}
          >
            {label}
          </button>
        ))}
        <span className="px-1 text-xs text-koma-secondary">Histórico do turno atual</span>
      </nav>

      <div className={section === 'ativos' ? 'contents' : 'hidden'}>{children}</div>
      {section !== 'ativos' && (
        <section aria-label={section === 'concluidos' ? 'Pedidos concluídos' : 'Pedidos cancelados'} className="min-h-40 rounded-xl border border-koma-border bg-koma-card p-3 sm:p-4">
          {!isShiftOpen || (result && result !== 'error' && !result.turno) ? <p role="status">Sem turno aberto.</p>
            : result === 'error' ? (
              <div role="alert">
                <p>Não foi possível carregar o histórico do turno.</p>
                <button type="button" className="min-h-11 px-2 underline" onClick={() => setAttempt(count => count + 1)}>Tentar novamente</button>
              </div>
            ) : !result ? <p role="status">Carregando histórico do turno…</p>
              : (
                <>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
                    <p className="text-sm text-koma-secondary">Turno aberto em {formatBackendDateTime(result.turno.aberto_em)}.</p>
                    <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => setAttempt(count => count + 1)}>Atualizar histórico</button>
                  </div>
                  {section === 'cancelados' && <p className="mb-3 text-xs text-koma-secondary">Apenas cancelamentos integrais e pedidos recusados.</p>}
                  {result.pedidos.length === 0 ? <p role="status">{section === 'concluidos' ? 'Nenhum pedido concluído neste turno.' : 'Nenhum pedido cancelado neste turno.'}</p>
                    : (
                      <ul className="divide-y divide-koma-border">
                        {result.pedidos.map(row => (
                          <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
                            <div>
                              <p className="font-semibold text-koma-primary">{row.mesa_id && row.tipo === 'Consumo no Local' ? `Mesa ${row.mesa_id} · Comanda #${row.numero_pedido}` : `Pedido #${row.numero_pedido}`}</p>
                              <p className="text-xs text-koma-secondary">{row.tipo ?? 'Modalidade não registrada'}</p>
                            </div>
                            <time className="text-xs text-koma-secondary" dateTime={row.fechado_em}>{formatBackendDateTime(row.fechado_em)}</time>
                          </li>
                        ))}
                      </ul>
                    )}
                  {result.mais_resultados && <p className="mt-3 text-xs text-koma-secondary">Exibindo os 50 registros mais recentes do turno.</p>}
                </>
              )}
        </section>
      )}
    </>
  );
}
