import { useEffect, useState } from 'react';
import { authFetchJson } from '../../../utils/authRequest';
import { openPixReceipts } from './pixNavigation';
import { providers, type Receipts } from './pixReceiptsClient';

type Connection = Receipts['connection'];
const states: Record<Connection['state'], string> = {
  active: 'Confirmação automática', manual: 'Conferência manual no extrato',
  error: 'Erro de conexão', incomplete: 'Configuração incompleta', disconnected: 'Sem conexão ativa',
};

export function connectionLabel(connection: Omit<Connection, 'account'>) {
  const { provider, state, last_confirmation_at: last } = connection;
  // Preserve the restaurant's local date and time from the API.
  const parts = last?.match(/^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  const stamp = parts && parts[2] + '/' + parts[1] + ', ' + parts[3];
  return [provider && providers[provider], states[state], stamp && 'Última confirmação em ' + stamp].filter(Boolean).join(' · ');
}

export function PixConnectionLink({ apiBaseUrl, authorization, refreshKey }: {
  apiBaseUrl: string; authorization: string; refreshKey?: unknown;
}) {
  const [label, setLabel] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLabel('');
    queueMicrotask(async () => {
      if (!authorization || signal.aborted) return;
      try {
        const { response, data } = await authFetchJson(apiBaseUrl + '/payments/pix-receipts/connection', {
          headers: { Authorization: authorization }, cache: 'no-store', signal,
        });
        const current = data as Connection | undefined;
        if (!response.ok || !current?.state || !Object.hasOwn(states, current.state)) throw new Error();
        if (!signal.aborted) setLabel(connectionLabel(current));
      } catch {
        if (!signal.aborted) setLabel('Não foi possível verificar a conexão Pix.');
      }
    });
    return () => controller.abort();
  }, [apiBaseUrl, authorization, refreshKey]);

  return <div className="flex flex-wrap items-center gap-x-3 text-sm text-koma-secondary">
    <span>{label || 'Verificando conexão Pix…'}</span>
    <button type="button" className="min-h-11 font-bold text-koma-foreground underline underline-offset-4" onClick={() => openPixReceipts()}>
      Recebimentos Pix
    </button>
  </div>;
}
