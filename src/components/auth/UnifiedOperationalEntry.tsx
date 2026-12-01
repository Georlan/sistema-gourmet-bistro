import React, { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../config/api';
import {
  applyKomaTheme,
  KOMA_THEME_CHANGED_EVENT,
  nextKomaTheme,
  persistKomaTheme,
  readKomaTheme,
  type KomaTheme,
} from '../../config/theme';
import { parseStaffLogin } from '../../utils/staffDestination';
import { useOperatorSessionToken } from './useOperatorSessionToken';
import { requestCourierAccess, persistCourierAccess, clearCourierAccess } from '../../utils/courierAccessSession';
import { releaseTabSessionOwnershipForNavigation } from '../../utils/tabSessionOwnership';
import { waitForInstalledOperatorSessionWrite } from '../../utils/installedOperatorSession';
import { operatorBrowserSessionEnabled, operatorBrowserSessionResume, operatorBrowserSessionForget } from '../../utils/operatorBrowserSession';
import { authFetchJson, authRequestErrorMessage } from '../../utils/authRequest';
import {
  clearOperatorSession,
  getPersistedOperationalPortal,
  saveOperatorSession,
  type OperationalPortal,
} from '../../utils/authSession';
import { identifyOperator, resetAnalytics } from '../../analytics';
import { KomaLoading } from '../app/KomaLoading';
import { OnboardingOperationalBoundary } from '../onboarding/OnboardingOperationalBoundary';
import { OperationalLogin, type LoginRestaurantOption } from './OperationalLogin';
import { clearPendingDeepLink, hasRequestedDeepLink, readRequestedDeepLink, stripGoParamFromUrl } from '../../utils/deepLinkStorage';

const loadOperationalApp = () => import('../../App');
const OperationalApp = React.lazy(loadOperationalApp);

function OperationalAppBridge({ portal }: { portal: OperationalPortal }) {
  return (
    <React.Suspense fallback={<KomaLoading label="Preparando operação…" />}>
      <OperationalApp initialPortal={portal} />
    </React.Suspense>
  );
}

export default function UnifiedOperationalEntry() {
  // A URL continua sendo única, mas a aba guarda qual portal está operando.
  // Caixa e Garçom podem coexistir em abas diferentes sem um login substituir
  // a identidade operacional da outra aba.
  useOperatorSessionToken();
  const activePortal = getPersistedOperationalPortal();
  const [unavailableSupportLink, setUnavailableSupportLink] = useState(false);
  useEffect(() => {
    if (activePortal !== 'garcom') {
      setUnavailableSupportLink(false);
      return;
    }
    const search = window.location.search;
    if (hasRequestedDeepLink(search, window.location.pathname) || readRequestedDeepLink(search, window.location.pathname)) {
      clearPendingDeepLink();
      stripGoParamFromUrl();
      setUnavailableSupportLink(true);
    }
  }, [activePortal]);
  const [rememberBrowser, setRememberBrowser] = useState(false);
  const [checkingBrowser, setCheckingBrowser] = useState(operatorBrowserSessionEnabled && !activePortal);
  const [browserEndpointEnabled, setBrowserEndpointEnabled] = useState(false);
  const [browserChoices, setBrowserChoices] = useState<Array<{ id: string; label: string; tenantId: number }>>([]);
  const [browserError, setBrowserError] = useState('');
  const probe = useRef<Promise<unknown> | null>(null);

  function acceptBrowserResume(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const result = value as { kind?: string; options?: Array<{ id: string; label: string; tenantId: number }> };
    if (result.kind === 'session') {
      const { token, user, destination } = parseStaffLogin(result);
      if (destination === 'caixa') saveOperatorSession(token, user);
    } else if (result.kind === 'choose' && Array.isArray(result.options)) {
      setBrowserChoices(result.options);
    }
  }

  useEffect(() => {
    if (!operatorBrowserSessionEnabled || activePortal || !checkingBrowser) return;
    let current = true;
    probe.current ??= operatorBrowserSessionResume();
    void probe.current.then(value => {
      if (!current) return;
      setCheckingBrowser(false);
      probe.current = null;
      if (value) setBrowserEndpointEnabled(true);
      if (!getPersistedOperationalPortal()) acceptBrowserResume(value);
    }).catch(() => {
      if (current) setBrowserError('Não foi possível retomar a sessão neste navegador.');
    }).finally(() => {
      if (current) setCheckingBrowser(false);
    });
    return () => { current = false; };
  }, [activePortal, checkingBrowser]);

  async function chooseBrowserSession(id: string) {
    // No tenant ID is taken from the link. The server resolves this fresh opaque choice.
    setBrowserChoices([]);
    try { acceptBrowserResume(await operatorBrowserSessionResume(id)); }
    catch { setBrowserError('Não foi possível retomar a sessão neste navegador.'); }
  }

  const loginRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { loginRequest.current?.abort(); loginRequest.current = null; }, []);
  const [theme, setTheme] = useState<KomaTheme>(() => readKomaTheme());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const pendingLogin = useRef(false);
  const [restaurantOptions, setRestaurantOptions] = useState<LoginRestaurantOption[]>([]);
  const [restaurantId, setRestaurantId] = useState('');

  // The local/public entry can initialize a different theme before this owner mounts.
  useEffect(() => { applyKomaTheme(theme); }, [theme]);

  useEffect(() => {
    const syncTheme = () => setTheme(readKomaTheme());
    window.addEventListener('storage', syncTheme);
    window.addEventListener(KOMA_THEME_CHANGED_EVENT, syncTheme);
    // Warm the operational shell while thelogin screen is open so a deploy
    // before submitting credentials does not fail on the post-login transition.
    const warmTimer = window.setTimeout(() => {
      void loadOperationalApp().catch(() => null);
    }, 300);
    return () => {
      window.clearTimeout(warmTimer);
      window.removeEventListener('storage', syncTheme);
      window.removeEventListener(KOMA_THEME_CHANGED_EVENT, syncTheme);
    };
  }, []);

  const resetRestaurantSelection = () => {
    setRestaurantOptions([]);
    setRestaurantId('');
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pendingLogin.current) return;
    pendingLogin.current = true;
    setError('');
    setIsLoggingIn(true);
    const controller = new AbortController();
    loginRequest.current = controller;

    const requestPayload: Record<string, unknown> = {
      username: username.trim().toLowerCase(),
      password,
    };
    if (browserEndpointEnabled) requestPayload.remember_browser = rememberBrowser;
    if (restaurantId) requestPayload.restaurante_id = Number(restaurantId);

    try {
      const { response, data } = await authFetchJson(browserEndpointEnabled ? '/api/operator-browser/login' : `${API_BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (browserEndpointEnabled && [404, 502, 503, 504].includes(response.status)) {
          setBrowserEndpointEnabled(false);
          setRememberBrowser(false);
          void operatorBrowserSessionForget();
          setError('Não foi possível lembrar este navegador. Toque em Entrar novamente para usar o acesso normal.');
          return;
        }
        const detail = (data as { detail?: unknown } | null)?.detail;
        const detailRecord = detail && typeof detail === 'object'
          ? detail as Record<string, any>
          : null;
        const options = response.status === 409
          && detailRecord?.code === 'restaurant_selection_required'
          && Array.isArray(detailRecord.restaurantes)
          ? detailRecord.restaurantes
              .map((item: any) => ({
                id: Number(item?.id),
                nome: String(item?.nome || `Restaurante ${item?.id || ''}`).trim(),
              }))
              .filter((item: LoginRestaurantOption) => Number.isInteger(item.id) && item.id > 0)
          : [];

        if (options.length > 0) {
          setRestaurantOptions(options);
          setRestaurantId('');
          setError(
            typeof detailRecord?.message === 'string'
              ? detailRecord.message
              : 'Selecione o estabelecimento para continuar.',
          );
          return;
        }

        setError(
          typeof detail === 'string'
            ? detail
            : typeof detailRecord?.message === 'string'
              ? detailRecord.message
              : 'Usuário ou senha incorretos.',
        );
        return;
      }

      const { token, user, destination } = parseStaffLogin(data);
      if (controller.signal.aborted) return;
      if (destination === 'entregador') {
        clearPendingDeepLink();
        const access = await requestCourierAccess(API_BASE_URL, token, controller.signal);
        if (controller.signal.aborted) return;
        persistCourierAccess(access);
        clearOperatorSession();
        resetAnalytics();
        releaseTabSessionOwnershipForNavigation();
        window.location.replace('/entregador');
        return;
      }
      // O login substitui a identidade apenas desta aba e vincula seu portal.
      clearCourierAccess();
      saveOperatorSession(token, user);
      // Uma primeira instalação não deve perder o login se a janela for fechada
      // logo depois de entrar; o save continua opcional no navegador comum.
      await waitForInstalledOperatorSessionWrite();
      identifyOperator({
        id: user.id,
        role: user.role,
        cargo: user.cargo,
        restaurante_id: user.restaurante_id,
      });

      setUsername('');
      setPassword('');
      setRestaurantOptions([]);
      setRestaurantId('');

    } catch (loginError) {
      if (controller.signal.aborted) return;
      if (browserEndpointEnabled) {
        setBrowserEndpointEnabled(false);
        setRememberBrowser(false);
        void operatorBrowserSessionForget();
        setError('Não foi possível lembrar este navegador. Toque em Entrar novamente para usar o acesso normal.');
        return;
      }
      setError(authRequestErrorMessage(loginError, 'Erro ao conectar ao servidor do backend.'));
    } finally {
      if (loginRequest.current === controller) {
        loginRequest.current = null;
        pendingLogin.current = false;
        setIsLoggingIn(false);
      }
    }
  };

  if (activePortal) {
    return (
      <OnboardingOperationalBoundary portal={activePortal}>
        {unavailableSupportLink && (
          <p role="status" className="bg-koma-panel px-4 py-2 text-sm text-koma-foreground">
            Este link abre uma área do Caixa que não está disponível para o seu perfil.
          </p>
        )}
        <OperationalAppBridge key={activePortal} portal={activePortal} />
      </OnboardingOperationalBoundary>
    );
  }

  if (checkingBrowser) return <KomaLoading label="Conferindo sessão…" />;
  if (browserChoices.length) return (
    <main className="p-5">
      <h1>Escolha a conta para continuar</h1>
      {browserChoices.map(choice => <button className="block p-3" key={choice.id} type="button"
        onClick={() => void chooseBrowserSession(choice.id)}>{choice.label} · unidade {choice.tenantId}</button>)}
      <button className="block p-3" type="button" onClick={() => void operatorBrowserSessionForget().then(ok => {
        setBrowserChoices([]);
        if (!ok) setBrowserError('Não foi possível esquecer as contas deste navegador.');
      })}>Entrar com outra conta</button>
    </main>
  );
  return (
    <OperationalLogin
      portal="unified"
      theme={theme}
      username={username}
      password={password}
      error={error || browserError}
      browserRemember={browserEndpointEnabled ? { checked: rememberBrowser, set: setRememberBrowser } : undefined}
      isLoggingIn={isLoggingIn}
      restaurantOptions={restaurantOptions}
      restaurantId={restaurantId}
      onRestaurantChange={setRestaurantId}
      onToggleTheme={() => setTheme(persistKomaTheme(nextKomaTheme(theme)))}
      onUsernameChange={(value) => {
        setError('');
        setUsername(value);
        resetRestaurantSelection();
      }}
      onPasswordChange={(value) => {
        setError('');
        setPassword(value);
        resetRestaurantSelection();
      }}
      onSubmit={handleSubmit}
    />
  );
}
