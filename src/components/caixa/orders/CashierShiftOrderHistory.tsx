import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatBackendDateTime } from '../../../utils/dateTime';
import './cashierShiftOrderHistory.css';

type Section = 'concluidos' | 'cancelados';

const SECTIONS: ReadonlyArray<[Section, string]> = [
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
}

export function CashierShiftOrderHistory({ apiBaseUrl, authorization, isShiftOpen }: Props) {
  const [section, setSection] = useState<Section>('concluidos');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; result: HistoryData | 'error' }>();
  const requestKey = `${section}:${attempt}`;

  useEffect(() => {
    if (!authorization || !isShiftOpen) return;
    const controller = new AbortController();
    void (async () => {
      // Skip a request if this mount is already being cleaned up (e.g. StrictMode).
      await Promise.resolve();
      if (controller.signal.aborted) return;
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
  const payload = result && result !== 'error' ? result : undefined;
  const loading = isShiftOpen && !result;
  const title = section === 'concluidos' ? 'Pedidos concluídos' : 'Pedidos cancelados';
  const refresh = () => setAttempt(count => count + 1);

  return (
    <div className="cashier-shift-history">
      <header className="cashier-shift-history__header">
        <h1>Histórico do turno</h1>
        <p>{payload?.turno ? <>Turno aberto em <time dateTime={payload.turno.aberto_em}>{formatBackendDateTime(payload.turno.aberto_em)}</time></> : 'Turno atual'}</p>
      </header>

      <section aria-label={title} aria-busy={loading} className="cashier-shift-history__panel">
        <div className="cashier-shift-history__bar">
          <nav aria-label="Situação no histórico do turno" className="cashier-shift-history__switcher">
            {SECTIONS.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={section === value} onClick={() => {
                if (value === section) return;
                setState(undefined);
                setSection(value);
              }}>{label}</button>
            ))}
          </nav>
          <button type="button" className="cashier-shift-history__refresh" aria-label="Atualizar histórico"
            title="Atualizar histórico" disabled={!isShiftOpen || loading} onClick={refresh}>
            <RefreshCw size={16} aria-hidden="true" /><span>Atualizar</span>
          </button>
        </div>

        {!isShiftOpen || (payload && !payload.turno) ? (
          <p className="cashier-shift-history__status" role="status">Sem turno aberto.</p>
        ) : result === 'error' ? (
          <div className="cashier-shift-history__status" role="alert">
            <p>Não foi possível carregar o histórico do turno.</p>
            <button type="button" className="cashier-shift-history__retry" onClick={refresh}>Tentar novamente</button>
          </div>
        ) : loading ? (
          <p className="cashier-shift-history__status" role="status">Carregando histórico do turno…</p>
        ) : payload ? (
          <>
            {payload.pedidos.length === 0 ? (
              <p className="cashier-shift-history__status" role="status">{section === 'concluidos' ? 'Nenhum pedido concluído neste turno.' : 'Nenhum pedido cancelado neste turno.'}</p>
            ) : (
              <table className="cashier-shift-history__table" aria-label={title}>
                <thead><tr><th scope="col">Pedido</th><th scope="col">Atendimento</th><th scope="col">Encerrado em</th></tr></thead>
                <tbody>{payload.pedidos.map(row => (
                  <tr key={row.id}>
                    <th scope="row">{row.mesa_id != null && row.tipo === 'Consumo no Local'
                      ? <>Mesa {row.mesa_id}<span>Comanda #{row.numero_pedido}</span></>
                      : <>Pedido #{row.numero_pedido}</>}</th>
                    <td>{row.tipo ?? 'Não registrado'}</td>
                    <td><time dateTime={row.fechado_em}>{formatBackendDateTime(row.fechado_em)}</time></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
            {(section === 'cancelados' || payload.mais_resultados) && (
              <footer className="cashier-shift-history__footer">
                {section === 'cancelados' && <p>Apenas cancelamentos integrais e pedidos recusados.</p>}
                {payload.mais_resultados && <p>Exibindo os 50 registros mais recentes do turno.</p>}
              </footer>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
