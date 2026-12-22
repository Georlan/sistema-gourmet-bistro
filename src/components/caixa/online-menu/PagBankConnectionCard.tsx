import { PaymentConnectionCard, type ReceiverCoordinationProps } from './PaymentConnectionCard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authFetch, authRequestErrorMessage } from '../../../utils/authRequest';
import { forgetPagBankState, matchesPagBankState, rememberPagBankState } from '../../../utils/pagbankOAuthState';
import { parsePaymentBlockError, type PaymentBlockError } from '../payments/paymentPendingClient';

interface Props extends ReceiverCoordinationProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
}

type PaymentAccountStatus = {
  provider: 'pagbank';
  configured?: boolean;
  environment?: string;
  connected: boolean;
  status: 'active' | 'disconnected' | 'error' | string;
  provider_user_id: string | null;
  token_expires_at: string | null;
};

type Feedback = {
  type: 'success' | 'error' | 'info';
  text: string;
};

const disconnectedStatus: PaymentAccountStatus = {
  provider: 'pagbank',
  connected: false,
  status: 'disconnected',
  provider_user_id: null,
  token_expires_at: null,
};

export function PagBankConnectionCard({ apiBaseUrl, authHeaders, connectBlockedReason, refreshKey, onStatusChange, onBusyChange, onConnectionChange, onOpenPendingReview }: Props) {
  const [account, setAccount] = useState<PaymentAccountStatus>(disconnectedStatus);
  const [statusFailed, setStatusFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isConnecting, setIsConnecting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [blockDetail, setBlockDetail] = useState<PaymentBlockError | null>(null);
  const completionStarted = useRef(false);
  const busyRef = useRef(false);
  const leavingForPagBank = useRef(false);
  const setConnecting = useCallback((value: boolean) => {
    busyRef.current = value;
    setIsConnecting(value);
    onBusyChange?.(value);
  }, [onBusyChange]);

  useEffect(() => {
    // Returning with the back button may restore a frozen document, including
    // its busy state. A restored document must allow a new explicit attempt.
    const restoreAfterBank = (event: PageTransitionEvent) => {
      if (event.persisted && leavingForPagBank.current) {
        leavingForPagBank.current = false;
        setConnecting(false);
      }
    };
    window.addEventListener('pageshow', restoreAfterBank);
    return () => window.removeEventListener('pageshow', restoreAfterBank);
  }, [setConnecting]);

  const loadStatus = useCallback(async () => {
    setIsLoading(true);
    setStatusFailed(false);
    setBlockDetail(null);
    onStatusChange?.(null);
    try {
      const response = await authFetch(`${apiBaseUrl}/payments/pagbank/status`, {
        headers: authHeaders,
        cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(response.status === 404 ? 'A conexão PagBank está temporariamente indisponível. Tente atualizar mais tarde.' : 'Não foi possível consultar o PagBank. Tente novamente.');
      }
      if (typeof payload.connected !== 'boolean'
        || (payload.receiver_provider != null && typeof payload.receiver_provider !== 'string')
        || (payload.connection_blocked !== undefined && typeof payload.connection_blocked !== 'boolean')) {
        throw new Error('Não foi possível consultar o PagBank. Tente novamente.');
      }
      const confirmed = payload.configured === true && payload.connected === true
        && !payload.connection_blocked && (!payload.receiver_provider || payload.receiver_provider === 'pagbank');
      setFeedback(current => (!confirmed && current?.text.startsWith('PagBank conectado')) || current?.text === 'A conexão PagBank está temporariamente indisponível. Tente atualizar mais tarde.' || current?.text === 'Não foi possível consultar o PagBank. Tente novamente.' ? null : current);
      setAccount({
        provider: 'pagbank',
        configured: payload.configured === true,
        environment: String(payload.environment || 'sandbox'),
        connected: payload.connected === true,
        status: String(payload.status || 'disconnected'),
        provider_user_id:
          typeof payload.provider_user_id === 'string' ? payload.provider_user_id : null,
        token_expires_at:
          typeof payload.token_expires_at === 'string' ? payload.token_expires_at : null,
      });
      onStatusChange?.({ connected: payload.connected === true, receiverProvider: typeof payload.receiver_provider === 'string' ? payload.receiver_provider : payload.connected === true ? 'pagbank' : null, connectionBlocked: payload.connection_blocked === true, testOnly: payload.environment !== 'production' });
      return confirmed ? (payload.environment === 'production' ? 'production' : 'sandbox') : null;
    } catch (error) {
      setStatusFailed(true);
      setAccount(current => ({ ...current, configured: false, connected: false }));
      setFeedback({
        type: 'error',
        text: authRequestErrorMessage(error, 'Não foi possível consultar o PagBank.'),
      });
    } finally {
      setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders, onStatusChange]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oauthResult = params.get('pagbank');

    const code = params.get('code');
    const state = params.get('state');
    if (oauthResult) {
      params.delete('pagbank');
      params.delete('tab');
      params.delete('code');
      params.delete('state');
      const query = params.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    if (oauthResult === 'authorized' && !completionStarted.current) {
      completionStarted.current = true;
      if (!code || !state || !matchesPagBankState(state)) {
        setFeedback({ type: 'error', text: 'Autorização inválida. Inicie a conexão novamente neste navegador.' });
        void loadStatus();
        return;
      }
      setConnecting(true);
      void (async () => {
        let changed = false;
        try {
          const response = await authFetch(`${apiBaseUrl}/payments/pagbank/complete`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ code, state }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.detail || 'Não foi possível concluir a conexão PagBank.');
          changed = payload.status === 'connected';
          if (payload.status === 'sandbox_evidence_captured') {
            setFeedback({ type: 'success', text: 'OAuth Sandbox validado e evidência registrada. Nenhuma conta foi conectada para receber Pix.' });
          } else if (!changed) {
            throw new Error('Não foi possível confirmar a conexão do PagBank. Atualize o status antes de continuar.');
          }
        } catch (error) {
          setFeedback({ type: 'error', text: authRequestErrorMessage(error, 'Não foi possível concluir a conexão PagBank.') });
        } finally {
          forgetPagBankState(state);
          const confirmed = await loadStatus();
          setConnecting(false);
          if (changed && confirmed) {
            setFeedback({ type: 'success', text: confirmed === 'sandbox'
              ? 'PagBank conectado em ambiente de testes. Pix de teste habilitado no cardápio online.'
              : 'PagBank conectado. Pix habilitado no cardápio online.' });
            onConnectionChange?.();
          } else if (changed && confirmed === null) {
            setFeedback({ type: 'error', text: 'Não foi possível confirmar a conexão do PagBank. Atualize o status antes de continuar.' });
          }
        }
      })();
      return;
    }
    if (oauthResult === 'expired' || oauthResult === 'retry') {
      setFeedback({
        type: 'error',
        text: oauthResult === 'expired'
          ? 'A autorização do PagBank expirou. Use Conectar PagBank para iniciar uma nova tentativa.'
          : 'Não foi possível concluir esta autorização. Volte a conectar o PagBank para tentar novamente.',
      });
    }
    if (oauthResult === 'cancelled') {
      forgetPagBankState();
      setFeedback({ type: 'info', text: 'Conexão com PagBank cancelada. Nenhuma conta foi alterada.' });
    }
    void loadStatus();
  }, [loadStatus, apiBaseUrl, authHeaders, setConnecting, onConnectionChange, refreshKey]);


  const connect = async () => {
    if (connectBlockedReason || busyRef.current) return;
    setConnecting(true);
    setFeedback(null);
    setBlockDetail(null);
    try {
      const response = await authFetch(`${apiBaseUrl}/payments/pagbank/connect`, {
        headers: authHeaders,
        cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const parsed = parsePaymentBlockError(payload.detail, 'Não foi possível iniciar a conexão com PagBank.');
        setBlockDetail(parsed.blockingCount > 0 ? parsed : null);
        throw new Error(parsed.message);
      }
      if (typeof payload.authorization_url !== 'string' || !payload.authorization_url) {
        throw new Error('O backend não retornou a autorização do PagBank.');
      }

      const authorizationUrl = new URL(payload.authorization_url);
      if (authorizationUrl.protocol !== 'https:' || !['connect.pagbank.com.br', 'connect.sandbox.pagbank.com.br'].includes(authorizationUrl.hostname)) {
        throw new Error('URL de autorização do PagBank inválida.');
      }
      const oauthState = authorizationUrl.searchParams.get('state');
      if (!oauthState) throw new Error('Estado de autorização PagBank ausente.');
      rememberPagBankState(oauthState);
      leavingForPagBank.current = true;
      window.location.assign(authorizationUrl.toString());
    } catch (error) {
      leavingForPagBank.current = false;
      setFeedback({
        type: 'error',
        text: authRequestErrorMessage(error, 'Não foi possível conectar o PagBank.'),
      });
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    if (busyRef.current) return;
    setConnecting(true);
    setBlockDetail(null);
    try {
      const response = await authFetch(`${apiBaseUrl}/payments/pagbank/disconnect`, { method: 'POST', headers: authHeaders });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const parsed = parsePaymentBlockError(payload.detail, 'Não foi possível desconectar o PagBank.');
        setBlockDetail(parsed.blockingCount > 0 ? parsed : null);
        throw new Error(parsed.message);
      }
      setBlockDetail(null);
      setFeedback({ type: 'info', text: 'PagBank desconectado. Novos Pix não serão gerados nessa conta.' });
      await loadStatus();
      onConnectionChange?.();
    } catch (error) {
      setFeedback({ type: 'error', text: authRequestErrorMessage(error, 'Não foi possível desconectar o PagBank.') });
    } finally {
      setConnecting(false);
    }
  };

  return <PaymentConnectionCard name="PagBank" headingId="pagbank-heading" connected={account.connected}
    failed={statusFailed} loading={isLoading} busy={isConnecting} available={account.configured === true} testOnly={account.environment !== 'production'}
    connectBlockedReason={connectBlockedReason}
    onConnect={() => void connect()} onRefresh={() => void loadStatus()} onDisconnect={() => void disconnect()} feedback={feedback}
    blockDetail={blockDetail} onOpenPendingReview={onOpenPendingReview}>
    {!isLoading && account.configured && account.environment === 'sandbox' && <p className="text-sm text-koma-secondary">Ambiente de testes: esta conexão não recebe dinheiro real.</p>}
  </PaymentConnectionCard>;
}
