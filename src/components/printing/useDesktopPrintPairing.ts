import type { useActionDialog } from '../shared/useActionDialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE_URL } from '../../config/api';

export function useDesktopPrintPairing(isAuthenticated: boolean, operationalScopeKey: string,
  activeRestaurantId: number, supportSessionActive: () => boolean, dialogs: Pick<ReturnType<typeof useActionDialog>, 'ask' | 'notify'>) {
  const { ask, notify } = dialogs;
  const printPairingStartedRef = useRef(false);
  const [pairingProgressScope, setPairingProgressScope] = useState<string | null>(null);
  const pairingSession = useMemo(() => ({ scope: operationalScopeKey }), [operationalScopeKey]);
  const latestPairingSession = useRef(pairingSession);
  latestPairingSession.current = pairingSession;
  const pairingMounted = useRef(true);
  useEffect(() => {
    pairingMounted.current = true;
    return () => { pairingMounted.current = false; };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const nonce = params.get('pair_print_agent');
    const portText = params.get('agent_port');
    if (!nonce || !portText || !isAuthenticated || printPairingStartedRef.current) return;

    const port = Number(portText);
    if (!Number.isInteger(port) || port < 17654 || port > 17664) return;

    printPairingStartedRef.current = true;

    const authorizePrintAgent = async () => {
      const jwt = sessionStorage.getItem('koma_caixa_token');
      if (!jwt) {
        printPairingStartedRef.current = false;
        return;
      }

      if (supportSessionActive()) {
        notify('Abra o Caixa com a conta da loja para autorizar este computador.');
        return;
      }
      const currentSession = () => pairingMounted.current && pairingSession === latestPairingSession.current
        && sessionStorage.getItem('koma_caixa_token') === jwt && !supportSessionActive();
      if (!currentSession()) return;
      try {
        const registerResponse = await fetch(`${API_BASE_URL}/api/print-agents/register`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            agent_id: `desktop-${nonce.slice(0, 12)}`
          })
        });
        const registration = await registerResponse.json().catch(() => null);
        if (!currentSession()) return;
        if (!registerResponse.ok || !registration?.agent_token || !registration.agent_id
          || !Number.isInteger(registration.restaurante_id) || registration.restaurante_id <= 0
          || (activeRestaurantId > 0 && activeRestaurantId !== registration.restaurante_id)) {
          throw new Error('Não foi possível configurar a impressão neste computador.');
        }

        const localResponse = await fetch(`http://127.0.0.1:${port}/pair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nonce,
            token: registration.agent_token,
            agent_id: registration.agent_id
          })
        });
        if (!localResponse.ok) {
          throw new Error('Não foi possível concluir a configuração da impressão.');
        }

        if (!currentSession()) return;
        params.delete('pair_print_agent');
        params.delete('agent_port');
        const query = params.toString();
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
        );
        if (registration.is_primary === false) {
          setPairingProgressScope(pairingSession.scope);
          const { finishWindowsPairing } = await import('./computerReplacement');
          const result = await finishWindowsPairing(API_BASE_URL, { Authorization: `Bearer ${jwt}` },
            registration.restaurante_id, registration.agent_id, currentSession, ask);
          if (currentSession() && result) notify(result);
        } else {
          notify('Impressão configurada. O teste já pode ser enviado.');
        }
      } catch (error) {
        printPairingStartedRef.current = false;
        const message = error instanceof Error
          ? error.message
          : 'Não foi possível configurar a impressão.';
        if (currentSession()) notify(message);
      } finally {
        if (pairingMounted.current) setPairingProgressScope(null);
      }
    };

    void authorizePrintAgent();
  }, [isAuthenticated, pairingSession, activeRestaurantId, supportSessionActive, ask, notify]);

  return pairingProgressScope !== null && pairingProgressScope === operationalScopeKey;
}
