import { isPresencialEnabled } from './domain/operationalOrderTypes';
import { useActionDialog } from './components/shared/useActionDialog';
import { isLocalKdsReadyEvent } from './components/caixa/kitchen/confirmKdsBatch';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import './components/shared/operationalHeader.css';
import './components/shared/operationalWorkspace.css';
import './components/mesas/waiterOperational.css';
import { useDesktopPrintPairing } from './components/printing/useDesktopPrintPairing';
import { snapshotFetch } from './utils/snapshotFetch';
import { createPrintActionRequests, postOrderReprint } from './utils/printActionRequest';
import { fetchCaixaConfiguracoes, invalidateCaixaConfiguracoesCache } from './utils/caixaConfigClient';
import { invalidateCardapioDigitalConfigCache } from './components/caixa/online-menu/cardapioDigitalConfigClient';
import { invalidateOnlineOrdersControlCache } from './components/caixa/online-menu/onlineOrdersControlClient';
import { SlidersHorizontal } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { capturePendingDeepLink, readRequestedDeepLink } from './utils/deepLinkStorage';
import { useOperationalCatalog } from './components/app/data/useOperationalCatalog';
import {
  cancelOperationalItem,
  isLocalItemCancellationEvent,
  closeOperationalComandas,
  transferOperationalItems,
  updateOperationalItemDetails,
} from './components/app/data/operationalOrderCommands';
import { useCashierBootstrap } from './components/app/data/useCashierBootstrap';
import { useOperationalOrders } from './components/app/data/useOperationalOrders';
import { useOperationalTables } from './components/app/data/useOperationalTables';
import { openWaiterHistory } from './components/app/waiterHistoryEvents';
import { useOperationalDrafts } from './components/app/drafts/useOperationalDrafts';
import { OperationalSnapshotLoading } from './components/app/OperationalSnapshotLoading';
import { confirmKdsBatch } from './components/caixa/kitchen/confirmKdsBatch';
import { KomaLogo } from './components/KomaLogo';
import { AppRouteBoundary } from './components/app/AppRouteBoundary';
import type { OperationalDrawerProps } from './components/app/OperationalDrawer';
import { FeatureErrorBoundary } from './components/shared/FeatureErrorBoundary';
import { SupportSessionBanner } from './components/app/SupportSessionBanner';
import { OperationalLogin } from './components/auth/OperationalLogin';
import { WaiterServiceArtwork } from './components/mesas/WaiterServiceArtwork';
import { API_BASE_URL, WS_BASE_URL } from './config/api';
import {
  DEFAULT_KOMA_THEME,
  KOMA_THEME_CHANGED_EVENT,
  applyKomaTheme,
  isMatchingThemeChangedEvent,
  isMatchingThemeStorageEvent,
  nextKomaTheme,
  persistScopedKomaTheme,
  readScopedKomaTheme,
  resetKomaThemeToNeutral,
  resolveThemeStorageKey,
  type KomaTheme,
  type KomaThemeScope,
} from './config/theme';
import {
  KOMA_TEXT_SCALES,
  KOMA_TEXT_SIZE_EVENT,
  persistKomaTextSize,
  readKomaTextSize,
  type KomaTextSize,
} from './config/textSize';
import { RESTAURANT_CONFIG } from './data';
import { countWaiterSalonTables, projectWaiterSalonTables } from './domain/waiterSalonProjection';
import { isCentralSupportOperationalBridge, resolveKomaHost } from './domain/komaHost';
import { AppRole, AppSettings, CaixaTurnoResumo } from './types';
import { authFetch, authRequestErrorMessage } from './utils/authRequest';
import { clearOperatorSession, getOperatorSession, saveOperatorSession, type OperationalPortal } from './utils/authSession';
import { openAuthenticatedWebSocket } from './utils/authenticatedWebSocket';
import { operationalFetch } from './utils/operationalRequest';
import { createVisibleRefresh } from './utils/visibleRefresh';
import { aplicarMascaraTelefoneInput } from './utils/phonePresentation';
import { identifyOperator, resetAnalytics } from './analytics';

// Route modules have stable identities and are downloaded only when selected.
// Authentication stays in App; shared data and draft owners remain mounted here.
const CardapioPage = React.lazy(() => import('./cardapio/CardapioPage'));
const LandingPage = React.lazy(() => import('./landing/LandingPage'));
const SuperAdminGate = React.lazy(() => import('./super-admin/SuperAdminGate').then(module => ({ default: module.SuperAdminGate })));
const CaixaAtivarPage = React.lazy(() => import('./components/CaixaAtivarPage').then(module => ({ default: module.CaixaAtivarPage })));
const ContractInviteAcceptPage = React.lazy(() => import('./legal/ContractInviteAcceptPage').then(module => ({ default: module.ContractInviteAcceptPage })));
const MotoboyPwaPage = React.lazy(() => import('./components/MotoboyPwaPage').then(module => ({ default: module.MotoboyPwaPage })));
const OrderTrackingPage = React.lazy(() => import('./cardapio/OrderTrackingPage').then(module => ({ default: module.OrderTrackingPage })));

const loadAttendantQuickOrderPanel = () =>
  import('./components/AttendantQuickOrderPanel').then(module => ({ default: module.AttendantQuickOrderPanel }));
const AttendantQuickOrderPanel = React.lazy(loadAttendantQuickOrderPanel);
const loadMemoizedCaixaPanel = () =>
  import('./components/CaixaPanel').then(module => ({
    default: module.MemoizedCaixaPanel
  }));
const MemoizedCaixaPanel = React.lazy(loadMemoizedCaixaPanel);
const loadKitchenPanel = () =>
  import('./components/KitchenPanel').then(module => ({ default: module.KitchenPanel }));
const KitchenPanel = React.lazy(loadKitchenPanel);
const loadMesasView = () =>
  import('./components/mesas/MesasView').then(module => ({ default: module.MesasView }));
const MesasView = React.lazy(loadMesasView);
const loadMesaDetailsModal = () =>
  import('./components/MesaDetailsModal').then(module => ({ default: module.MesaDetailsModal }));
const MesaDetailsModal = React.lazy(loadMesaDetailsModal);
const loadOperationalDrawer = () =>
  import('./components/app/OperationalDrawer').then(module => ({ default: module.OperationalDrawer as React.ComponentType<OperationalDrawerProps> }));
const OperationalDrawer = React.lazy(loadOperationalDrawer);
const loadWaiterHistoryHost = () =>
  import('./components/app/WaiterHistoryHost').then(module => ({ default: module.WaiterHistoryHost }));
const WaiterHistoryHost = React.lazy(loadWaiterHistoryHost);

const CashierLoading = () => (
  <div className="w-full h-full bg-koma-page text-koma-accent flex items-center justify-center font-mono text-[10px] uppercase tracking-[0.18em]">
    Preparando operação…
  </div>
);



const TAB_SETTINGS_KEY = 'koma_settings_vFinal_v3';
const TAB_RESTAURANT_NAME_KEY = 'koma_restaurant_name_v3';
const LOCAL_STORAGE_HIST_CLIENTS_KEY = 'koma_historic_clients_v3';

const SUPPORT_SESSION_STORAGE_KEY = 'koma_support_session';

function hasInternalSupportSessionContext(): boolean {
  try {
    return Boolean(window.sessionStorage.getItem(SUPPORT_SESSION_STORAGE_KEY));
  } catch {
    return false;
  }
}

const MANAGEMENT_ROLES = new Set<AppRole>(['admin', 'gerente', 'caixa']);
const isManagementRole = (role: AppRole) => MANAGEMENT_ROLES.has(role);


const readJwtSubject = (token: string): string => {
  try {
    const payloadPart = token.split('.')[1];
    if (!payloadPart) return '';
    const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const payload = JSON.parse(window.atob(padded));
    return String(payload?.sub || '').trim();
  } catch {
    return '';
  }
};

export default function App({ initialPortal }: { initialPortal?: OperationalPortal } = {}) {
  const hostConfig = useMemo(() => resolveKomaHost(), []);
  const invalidCentralSupportBridge =
    isCentralSupportOperationalBridge() && !hasInternalSupportSessionContext();

  if (hostConfig.surface === 'central' || invalidCentralSupportBridge) {
    return <AppRouteBoundary label="administração"><SuperAdminGate /></AppRouteBoundary>;
  }

  // Detect single-use contract acceptance page (?view=aceitar-contrato or /aceitar-contrato)
  if (hostConfig.surface === 'aceitar-contrato') {
    const tokenFromUrl = new URLSearchParams(window.location.search).get('token');
    return <AppRouteBoundary label="aceite contratual"><ContractInviteAcceptPage token={tokenFromUrl} /></AppRouteBoundary>;
  }

  // Detect activation page (?view=ativar or /ativar)
  if (hostConfig.surface === 'ativar') {
    const tokenFromUrl = new URLSearchParams(window.location.search).get('token');
    return <AppRouteBoundary label="ativação"><CaixaAtivarPage token={tokenFromUrl} /></AppRouteBoundary>;
  }

  // Detect motoboy PWA page (/entregador or ?view=entregador or subdomain -entregador/-motoboy)
  if (hostConfig.surface === 'entregador') {
    return <AppRouteBoundary label="entregador"><MotoboyPwaPage /></AppRouteBoundary>;
  }

  // Detect KÔMA Landing Page (/landing or ?view=landing or apex komafood.com.br)
  if (!initialPortal && hostConfig.surface === 'landing') {
    return <AppRouteBoundary label="apresentação"><LandingPage /></AppRouteBoundary>;
  }

  // Detect Order Tracking Page (/acompanhar or ?view=acompanhar)
  if (hostConfig.surface === 'acompanhar') {
    const tokenFromUrl = new URLSearchParams(window.location.search).get('token');
    return <AppRouteBoundary label="acompanhamento"><OrderTrackingPage token={tokenFromUrl} /></AppRouteBoundary>;
  }

  // Detect if access is client cardapio (online menu)
  if (hostConfig.surface === 'public') {
    return <AppRouteBoundary label="cardápio"><CardapioPage /></AppRouteBoundary>;
  }

  // 1. Roles & Active user state (Strictly 'garcom' or 'caixa')
  // 1. Detect portal from resolved host surface, URL query parameters or hashes
  const [portal, setPortal] = useState<'garcom' | 'caixa'>(() => {
    // A entrada unificada já resolveu o perfil autenticado. Receber essa
    // decisão como prop evita depender de um query param temporário enquanto
    // o chunk do App é carregado, o que fazia contas de Caixa voltarem ao login.
    if (initialPortal) {
      return initialPortal;
    }
    if (hostConfig.surface === 'caixa') {
      return 'caixa';
    }
    const searchParams = new URLSearchParams(window.location.search);
    const viewParam = searchParams.get('view');
    const hash = window.location.hash;

    if (viewParam === 'caixa' || viewParam === 'gerencia' || hash === '#caixa' || hash === '#gerencia') {
      return 'caixa';
    }
    return 'garcom';
  });

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    const key = portal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
    return !!sessionStorage.getItem(key);
  });
  const [activeWaiterId, setActiveWaiterId] = useState<string>(() => {
    const key = portal === 'caixa' ? "koma_caixa_id" : "koma_waiter_id";
    const storedId = sessionStorage.getItem(key);
    if (storedId || portal !== 'caixa') return storedId || "";
    return String(getOperatorSession()?.user?.id || "");
  });
  const [activeWaiterNome, setActiveWaiterNome] = useState<string>(() => {
    const key = portal === 'caixa' ? "koma_caixa_name" : "koma_waiter_name";
    const storedName = sessionStorage.getItem(key);
    if (storedName || portal !== 'caixa') return storedName || "";
    return String(getOperatorSession()?.user?.nome || "");
  });
  const activeWaiter = { id: activeWaiterId, nome: activeWaiterNome };
  const [activeRole, setActiveRole] = useState<AppRole>(() => {
    if (portal === 'caixa') {
      return (sessionStorage.getItem("koma_caixa_role") as AppRole)
        || (getOperatorSession()?.user?.role as AppRole)
        || 'caixa';
    }
    return 'garcom';
  });
  const sessionRestaurantId = Number(getOperatorSession(portal)?.user?.restaurante_id || 0);
  const activeRestaurantId = Number.isInteger(sessionRestaurantId) && sessionRestaurantId > 0
    ? sessionRestaurantId
    : 0;
  const operationalScopeKey = useMemo(
    () => isAuthenticated && activeWaiterId
      ? `${portal}:${activeRestaurantId || 'legacy'}:${activeRole}:${activeWaiterId}`
      : '',
    [activeRestaurantId, activeRole, activeWaiterId, isAuthenticated, portal],
  );
  const operationalScopeKeyRef = useRef(operationalScopeKey);
  operationalScopeKeyRef.current = operationalScopeKey;

  // Listen to URL changes to switch portal dynamically
  const [restauranteConfig, setRestauranteConfig] = useState<any>(null);
  const waiterPresencialEnabled = isPresencialEnabled(restauranteConfig?.tipos_pedido_ativos);
  const [isConfigLoaded, setIsConfigLoaded] = useState(false);
  const configRequestRef = useRef<AbortController | null>(null);
  const configDirtyRef = useRef(false);
  const [pagamentosPendentes, setPagamentosPendentes] = useState<any[]>([]);
  const [pendingPaymentsLoadedScopeKey, setPendingPaymentsLoadedScopeKey] = useState('');
  const pendingPaymentsControllerRef = useRef<AbortController | null>(null);
  const pendingPaymentsDirtyRef = useRef(false);
  const turnoResumoControllerRef = useRef<AbortController | null>(null);
  const turnoResumoDirtyRef = useRef(false);
  useEffect(() => {
    configRequestRef.current?.abort();
    configRequestRef.current = null;
    configDirtyRef.current = false;
    pendingPaymentsControllerRef.current?.abort();
    pendingPaymentsControllerRef.current = null;
    pendingPaymentsDirtyRef.current = false;
    turnoResumoControllerRef.current?.abort();
    turnoResumoControllerRef.current = null;
    turnoResumoDirtyRef.current = false;
    setRestauranteConfig(null);
    setIsConfigLoaded(false);
    return () => {
      configRequestRef.current?.abort();
      pendingPaymentsControllerRef.current?.abort();
      turnoResumoControllerRef.current?.abort();
    };
  }, [operationalScopeKey]);
  const [isWsConnected, setIsWsConnected] = useState<boolean>(false);
  const [waiterAvailable, setWaiterAvailable] = useState<boolean>(true);

  useEffect(() => {
    setPagamentosPendentes([]);
    setPendingPaymentsLoadedScopeKey('');
    if (isAuthenticated && activeWaiterId) {
      identifyOperator({
        id: activeWaiterId,
        role: activeRole,
        restaurante_id: activeRestaurantId || undefined,
      });
      if (activeRole === 'atendente') {
        void loadAttendantQuickOrderPanel().catch(() => null);
      } else if (activeRole === 'cozinha') {
        void loadKitchenPanel().catch(() => null);
      } else if (isManagementRole(activeRole)) {
        void loadMemoizedCaixaPanel().catch(() => null);
      } else {
        void loadMesasView().catch(() => null);
        void loadMesaDetailsModal().catch(() => null);
        void loadOperationalDrawer().catch(() => null);
        if (activeRole === 'garcom') {
          void loadWaiterHistoryHost().catch(() => null);
        }
      }
    } else {
      resetAnalytics();
    }
  }, [operationalScopeKey, isAuthenticated, activeWaiterId, activeRole, activeRestaurantId]);

  // Helper to get headers for API calls including JWT
  const getAuthHeaders = useCallback((contentType = "application/json") => {
    const headers: any = {};
    if (contentType) {
      headers["Content-Type"] = contentType;
    }
    const tokenKey = portal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
    const token = sessionStorage.getItem(tokenKey);
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  }, [portal]);

  // Mantém a identidade do objeto estável. Isso preserva a memoização do painel
  // e evita que efeitos de leitura sejam reexecutados por renders sem relação.
  const managementAuthHeaders = useMemo(
    () => getAuthHeaders(),
    [getAuthHeaders, isAuthenticated, activeWaiterId],
  );

  const pairingDialog = useActionDialog(operationalScopeKey);
  const pairingInProgress = useDesktopPrintPairing(isAuthenticated && portal === 'caixa', operationalScopeKey,
    activeRestaurantId, hasInternalSupportSessionContext, pairingDialog);

  const entryDeepLink = useRef(readRequestedDeepLink(window.location.search, window.location.pathname));

  const fetchPagamentosPendentes = async () => {
    const requestScopeKey = operationalScopeKey;
    if (!requestScopeKey) return;
    if (pendingPaymentsControllerRef.current) {
      pendingPaymentsDirtyRef.current = true;
      return;
    }
    const tokenKey = portal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
    const token = sessionStorage.getItem(tokenKey);
    if (!token) return;
    const controller = new AbortController();
    pendingPaymentsControllerRef.current = controller;
    const timeout = globalThis.setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${API_BASE_URL}/caixa/pagamentos/pendentes`, {
        headers: getAuthHeaders(),
        signal: controller.signal,
      });
      if (requestScopeKey !== operationalScopeKeyRef.current
        || token !== sessionStorage.getItem(tokenKey)) return;
      if (res.status === 401) {
        handleRejectedSession();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (requestScopeKey !== operationalScopeKeyRef.current
          || token !== sessionStorage.getItem(tokenKey)) return;
        setPagamentosPendentes(data);
        setPendingPaymentsLoadedScopeKey(requestScopeKey);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error("Error fetching pending payments:", err);
      }
    } finally {
      globalThis.clearTimeout(timeout);
      if (pendingPaymentsControllerRef.current === controller) {
        pendingPaymentsControllerRef.current = null;
        const dirty = pendingPaymentsDirtyRef.current;
        pendingPaymentsDirtyRef.current = false;
        if (dirty && requestScopeKey === operationalScopeKeyRef.current && sessionStorage.getItem(tokenKey) === token) {
          queueMicrotask(() => { void fetchPagamentosPendentes(); });
        }
      }
    }
  };

  const fetchConfig = async (force = false) => {
    const requestScopeKey = operationalScopeKey;
    if (!requestScopeKey) return false;
    if (configRequestRef.current) {
      configDirtyRef.current = true;
      return false;
    }
    const tokenKey = portal === 'caixa' ? 'koma_caixa_token' : 'koma_waiter_token';
    const token = sessionStorage.getItem(tokenKey);
    if (!token) return false;
    const controller = new AbortController();
    configRequestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const requestRestaurantId = activeRestaurantId;
      const res = await fetchCaixaConfiguracoes(API_BASE_URL, getAuthHeaders(), { force });
      if (controller.signal.aborted || requestScopeKey !== operationalScopeKeyRef.current || sessionStorage.getItem(tokenKey) !== token) return false;
      if (res.status === 401) { handleRejectedSession(); return false; }
      if (!res.ok || !res.data) throw new Error(`HTTP ${res.status}`);
      const data = res.data;
      const responseRestaurantId = Number(data?.restaurante_id || 0);
      if (controller.signal.aborted || requestScopeKey !== operationalScopeKeyRef.current || sessionStorage.getItem(tokenKey) !== token) return false;
      if (requestRestaurantId > 0 && responseRestaurantId > 0 && responseRestaurantId !== requestRestaurantId) {
        throw new Error('Restaurante divergente');
      }
      entryDeepLink.current = null;
      setRestauranteConfig(data);
      setIsConfigLoaded(true);
      setFetchError(current => current?.startsWith('Erro de configuração:') ? null : current);
      return true;
    } catch (err) {
      if (requestScopeKey === operationalScopeKeyRef.current && !controller.signal.aborted) {
        console.error('Error fetching configs in App:', err);
        setFetchError('Erro de configuração: não foi possível sincronizar as permissões.');
      }
      return false;
    } finally {
      clearTimeout(timeout);
      if (configRequestRef.current === controller) {
        configRequestRef.current = null;
        const dirty = configDirtyRef.current;
        configDirtyRef.current = false;
        if (dirty && requestScopeKey === operationalScopeKeyRef.current && sessionStorage.getItem(tokenKey) === token) {
          queueMicrotask(() => { void fetchConfig(true); });
        }
      }
    }
  };


  // A successful PUT is authoritative for these modalities only. Preserve the
  // rest of the tenant config and supersede any GET begun before the write.
  const refreshPresencialConfig = (authorization: string) => {
    if (!operationalScopeKey || operationalScopeKey !== operationalScopeKeyRef.current || getAuthHeaders().Authorization !== authorization) return Promise.resolve(false);
    configRequestRef.current?.abort();
    configRequestRef.current = null;
    configDirtyRef.current = false;
    invalidateCaixaConfiguracoesCache();
    return fetchConfig(true);
  };
  const confirmPresencialTypes = (types: string[] | null, authorization: string) => {
    if (!operationalScopeKey || operationalScopeKey !== operationalScopeKeyRef.current || getAuthHeaders().Authorization !== authorization) return false;
    configRequestRef.current?.abort();
    configRequestRef.current = null;
    configDirtyRef.current = false;
    invalidateCaixaConfiguracoesCache();
    setRestauranteConfig((current: any) => current && operationalScopeKey === operationalScopeKeyRef.current && getAuthHeaders().Authorization === authorization ? { ...current, tipos_pedido_ativos: types } : current);
    return true;
  };

  const [turnoResumo, setTurnoResumo] = useState<CaixaTurnoResumo | null>(null);
  const [isTurnoResumoLoading, setIsTurnoResumoLoading] = useState(false);
  const turnoResumoRequestRef = useRef(0);

  const fetchTurnoResumo = useCallback(async () => {
    const tokenKey = portal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
    const token = sessionStorage.getItem(tokenKey);
    if (!isAuthenticated || !token) {
      setTurnoResumo(null);
      setIsTurnoResumoLoading(false);
      return;
    }

    // O resumo financeiro pertence ao caixa. Evita 403 no portal do garçom
    // sem enfraquecer a autorização do backend.
    if (!isManagementRole(activeRole)) {
      setTurnoResumo(null);
      setIsTurnoResumoLoading(false);
      return;
    }

    if (turnoResumoControllerRef.current) {
      turnoResumoDirtyRef.current = true;
      return;
    }

    const requestId = ++turnoResumoRequestRef.current;
    const requestScopeKey = operationalScopeKeyRef.current;
    const controller = new AbortController();
    turnoResumoControllerRef.current = controller;
    const timeout = globalThis.setTimeout(() => controller.abort(), 10000);
    setIsTurnoResumoLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/caixa/turno-atual/resumo`, {
        headers: getAuthHeaders(),
        signal: controller.signal,
      }).catch(() => null);
      if (res && res.ok) {
        const data = await res.json().catch(() => null);
        if (data && requestId === turnoResumoRequestRef.current && requestScopeKey === operationalScopeKeyRef.current) {
          setTurnoResumo(data);
        }
      }
    } catch (e) {
      // Ignora silenciosamente erros 403 ou de permissão no modo garçom
    } finally {
      globalThis.clearTimeout(timeout);
      if (turnoResumoControllerRef.current === controller) {
        turnoResumoControllerRef.current = null;
        const dirty = turnoResumoDirtyRef.current;
        turnoResumoDirtyRef.current = false;
        if (dirty && requestScopeKey === operationalScopeKeyRef.current && sessionStorage.getItem(tokenKey) === token) {
          queueMicrotask(() => { void fetchTurnoResumo(); });
        }
      }
      if (requestId === turnoResumoRequestRef.current) {
        setIsTurnoResumoLoading(false);
      }
    }
  }, [activeRole, getAuthHeaders, isAuthenticated, portal]);

  useEffect(() => {
    if (!isAuthenticated) return;
    fetchConfig();
  }, [operationalScopeKey]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const refresh = createVisibleRefresh(
      () => Promise.allSettled([fetchConfig(true), fetchTurnoResumo()]),
      () => !document.hidden,
    );
    const interval = isWsConnected && isConfigLoaded ? undefined : setInterval(refresh.tick, 15000);
    window.addEventListener('focus', refresh.resume);
    document.addEventListener('visibilitychange', refresh.resume);
    return () => {
      refresh.stop();
      clearInterval(interval);
      window.removeEventListener('focus', refresh.resume);
      document.removeEventListener('visibilitychange', refresh.resume);
    };
  }, [isAuthenticated, isWsConnected, isConfigLoaded, operationalScopeKey, fetchTurnoResumo]);

  useEffect(() => {
    const handleUrlChange = () => {
      const searchParams = new URLSearchParams(window.location.search);
      const viewParam = searchParams.get('view');
      const hash = window.location.hash;
      const newPortal: OperationalPortal = initialPortal || ((viewParam === 'caixa' || viewParam === 'gerencia' || hash === '#caixa' || hash === '#gerencia') ? 'caixa' : 'garcom');

      setPortal(newPortal);

      const tokenKey = newPortal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
      const idKey = newPortal === 'caixa' ? "koma_caixa_id" : "koma_waiter_id";
      const nameKey = newPortal === 'caixa' ? "koma_caixa_name" : "koma_waiter_name";
      const roleKey = newPortal === 'caixa' ? "koma_caixa_role" : "koma_user_role";

      setIsAuthenticated(!!sessionStorage.getItem(tokenKey));
      const operatorSession = getOperatorSession(newPortal);
      setActiveWaiterId(
        sessionStorage.getItem(idKey)
        || String(operatorSession?.user?.id || "")
      );
      setActiveWaiterNome(
        sessionStorage.getItem(nameKey)
        || String(operatorSession?.user?.nome || "")
      );

      if (newPortal === 'caixa') {
        setActiveRole(
          (sessionStorage.getItem(roleKey) as AppRole)
          || (operatorSession?.user?.role as AppRole)
          || 'caixa'
        );
      } else {
        setActiveRole('garcom');
      }

      const tableKey = `koma_${newPortal}_selected_table_v3`;
      const savedTable = sessionStorage.getItem(tableKey);
      setSelectedTableId(savedTable ? parseInt(savedTable, 10) : null);
    };

    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);
    return () => {
      window.removeEventListener('popstate', handleUrlChange);
      window.removeEventListener('hashchange', handleUrlChange);
    };
  }, [portal, initialPortal]);

  // Toast notification system
  interface Toast { id: number; message: string; type: 'success' | 'error' | 'info'; group?: string; }
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const showToast = useCallback((message: string, type: Toast['type'] = 'success', duration = 3000, group?: string) => {
    const id = ++toastIdRef.current;
    setToasts(prev => [...(group ? prev.filter(toast => toast.group !== group) : prev), { id, message, type, group }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), duration);
  }, []);

  // Login Form States
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginRestaurantOptions, setLoginRestaurantOptions] = useState<Array<{ id: number; nome: string }>>([]);
  const [loginRestaurantId, setLoginRestaurantId] = useState("");

  // Logout handler
  const handleLogout = useCallback(() => {
    entryDeepLink.current = null;
    clearOperatorSession(portal);
    resetKomaThemeToNeutral();
    resetAnalytics();

    setIsAuthenticated(false);
    setActiveWaiterId("");
    setActiveWaiterNome("");
    setActiveRole(portal === 'caixa' ? "caixa" : "garcom");
    setIsSidebarOpen(false);
  }, [portal]);

  const handleRejectedSession = useCallback(() => {
    // Reapply the explicit destination only if the initial credential was rejected.
    const destination = portal === 'caixa' ? entryDeepLink.current : null;
    handleLogout();
    if (destination) {
      capturePendingDeepLink('?' + new URLSearchParams({ go: destination }));
    }
  }, [handleLogout, portal]);

  // Sidebar Open State
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);

  const [fontSize, setFontSize] = useState<KomaTextSize>(() => readKomaTextSize());

  const changeFontSize = (size: KomaTextSize) => {
    setFontSize(persistKomaTextSize(size));
  };

  const activeThemeScope = useMemo<KomaThemeScope | null>(() => {
    if (!isAuthenticated) return null;
    if (hasInternalSupportSessionContext() || String(activeWaiterId).startsWith('support:')) {
      return { app: 'super-admin' };
    }
    if (activeRestaurantId > 0) {
      return { app: portal, tenantId: activeRestaurantId };
    }
    return null;
  }, [activeRestaurantId, activeWaiterId, isAuthenticated, portal]);

  const activeThemeStorageKey = useMemo(
    () => resolveThemeStorageKey(activeThemeScope),
    [activeThemeScope],
  );

  const [theme, setTheme] = useState<KomaTheme>(() => readScopedKomaTheme(activeThemeScope));

  const toggleTheme = () => {
    setTheme(persistScopedKomaTheme(activeThemeScope, nextKomaTheme(theme)));
  };

  useEffect(() => {
    const scopedTheme = activeThemeScope
      ? readScopedKomaTheme(activeThemeScope)
      : DEFAULT_KOMA_THEME;
    applyKomaTheme(scopedTheme);
    setTheme(scopedTheme);
  }, [activeThemeScope, activeThemeStorageKey, operationalScopeKey]);

  useEffect(() => {
    const root = document.documentElement;
    const effectiveSize = fontSize;
    root.style.setProperty('--koma-text-scale', String(KOMA_TEXT_SCALES[effectiveSize]));
    root.setAttribute('data-koma-text-size', effectiveSize);
    root.setAttribute('data-koma-text-context', portal);

    const handleStorageChange = (event: StorageEvent) => {
      setFontSize(readKomaTextSize());
      if (isMatchingThemeStorageEvent(event, activeThemeStorageKey)) {
        const next = readScopedKomaTheme(activeThemeScope);
        applyKomaTheme(next);
        setTheme(next);
      }
    };
    const handleTextSizeChange = () => {
      setFontSize(readKomaTextSize());
    };
    const handleThemeChange = (event: Event) => {
      if (isMatchingThemeChangedEvent(event, activeThemeStorageKey)) {
        setTheme(readScopedKomaTheme(activeThemeScope));
      }
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener(KOMA_TEXT_SIZE_EVENT, handleTextSizeChange);
    window.addEventListener(KOMA_THEME_CHANGED_EVENT, handleThemeChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener(KOMA_TEXT_SIZE_EVENT, handleTextSizeChange);
      window.removeEventListener(KOMA_THEME_CHANGED_EVENT, handleThemeChange);
    };
  }, [activeThemeScope, activeThemeStorageKey, fontSize, portal]);

  // 1.5. Dynamic Salon Tables State and Fetcher
  const [fetchError, setFetchError] = useState<string | null>(null);
  const {
    salonTables,
    setSalonTables,
    fetchTables,
    handleCreateMesa,
    handleCreateMesas,
    handleUpdateMesa,
    handleDeleteMesa,
    isTablesLoaded,
  } = useOperationalTables({
    setFetchError,
    getAuthHeaders,
    handleLogout: handleRejectedSession,
    showToast,
    scopeKey: operationalScopeKey,
  });

  // Prevents duplicate API calls when clicking Pronto/Entregar rapidly
  const inflightItemIdsRef = useRef<Set<string>>(new Set());
  // Prevents duplicate API calls for critical table operations (close, transfer, merge)
  const inflightTableOpsRef = useRef<Set<string>>(new Set());

  // Create Mesa

  // Update Mesa

  // Delete Mesa

  // Editable Restaurant Name State
  const [restaurantName, setRestaurantName] = useState<string>(() => {
    return sessionStorage.getItem(TAB_RESTAURANT_NAME_KEY) || RESTAURANT_CONFIG.nomePadrao;
  });

  // Table filter state
  const [tableFilter, setTableFilter] = useState<'todos' | 'livres' | 'ocupadas' | 'prontas'>('todos');

  useEffect(() => {
    if (restauranteConfig?.perm_garcom_status === false && tableFilter === 'prontas') setTableFilter('todos');
  }, [restauranteConfig?.perm_garcom_status, tableFilter]);

  // Pre-loading states for smooth intro transition
  const {
    isProductsLoaded,
    liveProdutos,
    liveCategorias,
    cardapio_ativo_id,
    cardapios_ativos_ids,
    cardapio_ativo_nome,
    cardapios,
    fetchLiveCatalog,
  } = useOperationalCatalog({
    portal,
    handleLogout: handleRejectedSession,
    isAuthenticated,
    isWsConnected,
    deferInitialMs: portal === 'caixa' ? 400 : 0,
  });



  // 2. Live products loaded from backend (includes ativo field for availability blocking)

  // 2b. Orders loaded from API

  const {
    orders,
    setOrders,
    ordersRef,
    isOrdersLoaded,
    fetchOrdersFromAPI,
    fetchOrderByIdFromAPI,
    handleOptimisticUpdateItemStatus,
    rollbackOptimisticItemStatus,
    handleOptimisticAddOrder,
    handleTransferTableOptimistic,
  } = useOperationalOrders({
    liveProdutos,
    getAuthHeaders,
    handleLogout: handleRejectedSession,
    setFetchError,
    scopeKey: operationalScopeKey,
  });

  const digitalBootstrap = useCashierBootstrap(operationalScopeKey, portal === 'caixa' && isManagementRole(activeRole), getAuthHeaders);
  const isOperationalSnapshotReady = Boolean(operationalScopeKey) && digitalBootstrap.ready
    && isTablesLoaded
    && isOrdersLoaded
    && isConfigLoaded
    && (!isManagementRole(activeRole) || pendingPaymentsLoadedScopeKey === operationalScopeKey);

  // Load shift financial summary after the critical operational snapshot is ready so
  // it does not compete with tables/orders/config during multi-store open bursts.
  useEffect(() => {
    if (!isAuthenticated || !isOperationalSnapshotReady) return;
    void fetchTurnoResumo();
  }, [isAuthenticated, isOperationalSnapshotReady, operationalScopeKey, fetchTurnoResumo]);

   // Synchronous guard against double-click race condition

  // 3. App View Settings
  const [settings, setSettings] = useState<AppSettings>(() => {
    const saved = sessionStorage.getItem(TAB_SETTINGS_KEY);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        console.error('Error loading tab settings', e);
      }
    }
    const isCaixa = portal === 'caixa';
    return { exibirImagens: isCaixa, exibirDescricoes: isCaixa };
  });

  // 4. Modal focus state
  const [selectedTableId, setSelectedTableId] = useState<number | null>(() => {
    const saved = sessionStorage.getItem(`koma_${portal}_selected_table_v3`);
    return saved ? parseInt(saved, 10) : null;
  });

  const targetModalTabRef = useRef<'consumo' | 'lancamento' | undefined>(undefined);

  const handleTableClick = useCallback((tableId: number, targetTab?: 'consumo' | 'lancamento') => {
    if (!isOperationalSnapshotReady) return;
    if (activeRole === 'garcom' && !waiterPresencialEnabled) {
      if (targetTab === 'lancamento' || !ordersRef.current.some(order => order.mesaId === tableId || order.mesaOrigemId === tableId)) return;
      targetTab = 'consumo';
    }
    const targetMesaId = ordersRef.current.find(o => o.mesaOrigemId === tableId)?.mesaId;
    targetModalTabRef.current = targetTab;
    if (targetMesaId) {
      setSelectedTableId(targetMesaId);
    } else {
      setSelectedTableId(tableId);
    }
  }, [isOperationalSnapshotReady, activeRole, waiterPresencialEnabled]);

  const handleOpenOrderEntry = useCallback((tableId: number) => {
    handleTableClick(tableId, 'lancamento');
  }, [handleTableClick]);

  const handleOpenConsumption = useCallback((tableId: number) => {
    handleTableClick(tableId, 'consumo');
  }, [handleTableClick]);

  useEffect(() => {
    const key = `koma_${portal}_selected_table_v3`;
    if (selectedTableId !== null) {
      sessionStorage.setItem(key, selectedTableId.toString());
    } else {
      sessionStorage.removeItem(key);
    }
  }, [selectedTableId, portal]);

  // 5. Live clock tracker to update permanency timers automatically every 30 seconds (reduces re-renders)
  const { isSubmittingMesa, draftScopeKey, drafts, getDraftItems, handleAddToDraft, handleRemoveFromDraft, handleRestoreDraftItem, handleUpdateDraftItem, handleEditDraftItems, handleSubmitDraft } = useOperationalDrafts({ activeWaiterNome, orders, setOrders, activeWaiterId, setSelectedTableId, showToast, fetchOrdersFromAPI, getAuthHeaders });

  const [currentTime, setCurrentTime] = useState<number>(Date.now());

  useEffect(() => {
    // O caixa mantém o próprio relógio de SLA. Evita renderizar novamente todo
    // o painel administrativo apenas para atualizar o relógio do salão.
    if (isManagementRole(activeRole)) return;
    const interval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 30000);
    return () => clearInterval(interval);
  }, [activeRole]);

  // WebSocket Live Real-Time & Draft Sincronização
  interface ActiveDraftInfo {
    garcomNome: string;
    timestamp: number;
  }
  const [activeDrafts, setActiveDrafts] = useState<{ [mesaId: number]: { [garcomId: string]: ActiveDraftInfo } }>({});
  const wsRef = useRef<WebSocket | null>(null);
  const lastDraftStatusesRef = useRef<{ [mesaId: number]: boolean }>({});

  const notifyDraftStatus = (mesaId: number, hasDraft: boolean) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({
          action: "draft_status",
          mesa_id: mesaId,
          garcom_nome: activeWaiterNome,
          ativo: hasDraft
        }));
      } catch (err) {
        console.error("Error sending draft status via WebSocket:", err);
      }
    }
  };

  useEffect(() => {
    // Presence belongs to this authenticated socket, never to a previous tenant/session.
    setActiveDrafts({});
    setIsWsConnected(false);
    if (!isAuthenticated || !activeWaiterId) {
      if (wsRef.current) {
        wsRef.current.close();
      }
      return;
    }

    let activeSocket: WebSocket | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | undefined;
    let wsUpdateTimeout: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let currentDelay = 2000;
    let hasOpenedOnce = false;
    let resumeFallback: ReturnType<typeof setTimeout> | undefined;

    type RealtimeRefreshFlags = {
      orders?: boolean;
      tables?: boolean;
      catalog?: boolean;
      config?: boolean;
      summary?: boolean;
      payments?: boolean;
      salonOnly?: boolean;
      reconcileViews?: boolean;
    };

    let pendingRefresh: RealtimeRefreshFlags = {};

    // Vários endpoints publicam eventos próximos entre si. Consolida a rajada
    // e busca somente os recursos realmente afetados pela mudança.
    const scheduleRealtimeRefresh = (flags: RealtimeRefreshFlags, delayMs = 90) => {
      const salonOnly = (!pendingRefresh.orders && !pendingRefresh.tables || pendingRefresh.salonOnly === true) && flags.salonOnly === true;
      pendingRefresh = { ...pendingRefresh, ...flags, salonOnly };
      // Bound the wait from the first hint even under a continuous event stream.
      // Never hold an incoming order hint behind the recovery window.
      if (pendingRefresh.reconcileViews && (flags.orders || flags.tables)) delayMs = 0;
      if (wsUpdateTimeout && delayMs !== 0) return;
      if (wsUpdateTimeout) clearTimeout(wsUpdateTimeout);
      wsUpdateTimeout = setTimeout(() => {
        const refresh = pendingRefresh;
        pendingRefresh = {};
        wsUpdateTimeout = null;

        if (refresh.orders) fetchOrdersFromAPI();
        if (refresh.tables) fetchTables();
        if (refresh.catalog) fetchLiveCatalog();
        if (refresh.config) fetchConfig(true);
        if (refresh.summary) fetchTurnoResumo();
        if (refresh.payments && isManagementRole(activeRole)) {
          fetchPagamentosPendentes();
        }
        if (refresh.reconcileViews) {
          window.dispatchEvent(new Event('koma_catalog_updated'));
          window.dispatchEvent(new Event('koma_online_order_control_updated'));
          // Reconcilia visões gerenciais após quedas silenciosas de conexão.
          // Os listeners só consultam dados quando a respectiva tela está aberta.
          window.dispatchEvent(new Event('koma_team_updated'));
          window.dispatchEvent(new Event('koma_reports_updated'));
        }
        if (refresh.orders || refresh.tables) {
          window.dispatchEvent(new CustomEvent('koma_orders_updated', {
            detail: refresh.salonOnly ? { resources: ['salon'] } : undefined,
          }));
        }
      }, delayMs);
    };

    const connectWS = () => {
      if (stopped || document.hidden) return;

      const existing = wsRef.current;
      if (
        existing
        && (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN)
      ) {
        return;
      }

      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
        reconnectTimeout = undefined;
      }

      const wsBase = WS_BASE_URL.replace(/\/+$/, '');
      const tokenKey = portal === 'caixa' ? "koma_caixa_token" : "koma_waiter_token";
      const token = sessionStorage.getItem(tokenKey) || "";
      const wsIdentity = readJwtSubject(token) || activeWaiterId;
      if (!token || !wsIdentity) return;
      const wsUrl = `${wsBase}/ws/${encodeURIComponent(wsIdentity)}`;
      const socket = openAuthenticatedWebSocket(wsUrl, token);
      activeSocket = socket;
      wsRef.current = socket;

      socket.onopen = () => {
        if (stopped || wsRef.current !== socket) return;
        // Departures can be missed offline. Connected peers replay their live presence.
        setActiveDrafts({});
        console.log("WebSocket connection established");
        const isReconnect = hasOpenedOnce;
        hasOpenedOnce = true;
        setIsWsConnected(true);
        currentDelay = 2000;
        if (isReconnect) {
          clearTimeout(resumeFallback);
          resumeFallback = undefined;
          // Prioritize the live queues over secondary views on a weak link.
          window.dispatchEvent(new Event('koma_orders_updated'));
          const tablesRefresh = fetchTables();
          const ordersRefresh = fetchOrdersFromAPI();
          invalidateCardapioDigitalConfigCache();
          invalidateOnlineOrdersControlCache();
          scheduleRealtimeRefresh({
            catalog: true, config: true, summary: true, payments: true, reconcileViews: true,
          }, 3000);
          // Release the secondary requests as soon as the critical snapshots settle.
          void Promise.allSettled([tablesRefresh, ordersRefresh]).then(() => {
            if (!stopped && wsRef.current === socket && pendingRefresh.reconcileViews) {
              scheduleRealtimeRefresh({}, 0);
            }
          });
          window.dispatchEvent(new CustomEvent('koma:billing-updated', { detail: { source: 'ws_reconnect' } }));
        }
      };

      socket.onmessage = (event) => {
        if (stopped || wsRef.current !== socket) return;
        try {
          const data = JSON.parse(event.data);
          const eventName = data.event || data.type;

          if (eventName === 'payment_intent_updated' || eventName === 'payment_updated') {
            window.dispatchEvent(new Event('koma_smartpos_updated'));
          }
          if (eventName === 'billing_updated' || eventName === 'saas_billing_updated') {
            window.dispatchEvent(new CustomEvent('koma:billing-updated', { detail: data }));
          }

          if (
            eventName === "new_delivery_order"
            || eventName === "ORDER_UPDATED"
            || eventName === "NEW_ORDER"
            || eventName === "order_updated"
            || eventName === "order_status_updated"
          ) {
            scheduleRealtimeRefresh({ orders: true });
          }
          if (eventName === "print_monitor_updated") {
            // Atualização silenciosa: o painel refaz a consulta sem toast,
            // som ou interrupção do operador.
            window.dispatchEvent(
              new Event('koma_print_monitor_refresh')
            );
          }
          if (eventName === "customers_updated") {
            window.dispatchEvent(new Event('koma_customers_updated'));
          }
          if (eventName === "team_updated") {
            window.dispatchEvent(new Event('koma_team_updated'));
            window.dispatchEvent(new Event('koma_reports_updated'));
          }
          if (eventName === "catalog_updated") {
            scheduleRealtimeRefresh({ catalog: true });
            window.dispatchEvent(new Event('koma_catalog_updated'));
            window.dispatchEvent(new Event('koma_reports_updated'));
          }
          if (eventName === "config_updated" || eventName === "CONFIG_UPDATE") {
            scheduleRealtimeRefresh({ config: true });
            invalidateCardapioDigitalConfigCache();
            if (data.source === "online_order_control") {
              invalidateOnlineOrdersControlCache();
              window.dispatchEvent(new Event('koma_online_order_control_updated'));
            }
          }
          if (eventName === "cash_updated") {
            scheduleRealtimeRefresh({ summary: true });
            window.dispatchEvent(new Event('koma_cash_updated'));
            window.dispatchEvent(new Event('koma_reports_updated'));
          }
          if (eventName === "tables_updated" || eventName === "TABLE_UPDATED") {
            if (data.source === "online_order_control") {
              invalidateOnlineOrdersControlCache();
              window.dispatchEvent(new Event('koma_online_order_control_updated'));
            }
            const detailType = String(data.detail?.type || '');
            const isLayoutChange = detailType === 'layout_mesa_atualizado';
            const isComandaOpened = detailType === 'comanda_aberta';
            const isLaunchCreated = detailType === 'lancamento_criado';
            const isSalonLaunch = data.detail?.resource === 'salon';

            if (isLayoutChange || isComandaOpened) {
              // Abrir a comanda ocupa a mesa, mas ainda não existe pedido para o Kanban.
              // Atualizar orders aqui causava um estado intermediário vazio e alerta duplicado.
              scheduleRealtimeRefresh({ tables: true, salonOnly: true });
            } else if (isLaunchCreated) {
              // O evento já informa qual comanda mudou. Evita reconstruir todo o salão
              // no caminho crítico de um novo pedido.
              const comandaId = String(data.detail?.comanda_id || '').trim();
              if (comandaId) {
                void fetchOrderByIdFromAPI(comandaId);
                scheduleRealtimeRefresh({ tables: true, summary: true, salonOnly: isSalonLaunch }, 0);
              } else {
                // Compatibilidade defensiva com produtores antigos sem comanda_id.
                scheduleRealtimeRefresh({ orders: true, tables: true, summary: true, salonOnly: isSalonLaunch }, 0);
              }
            } else if (detailType === 'kds_items_ready' && isSalonLaunch) {
              // Confirmar preparo no salão muda o pedido, sem movimentar o Caixa,
              // ocupar a mesa ou alterar as filas digitais.
              if (!isLocalKdsReadyEvent(data.detail?.client_request_id)) {
                scheduleRealtimeRefresh({ orders: true, salonOnly: true });
              }
            } else if (detailType === 'item_cancelled' && data.detail?.comanda_id) {
              // The command owns its authoritative reconciliation, even when WS beats ACK.
              // Other operators and legacy events still refresh normally. Do not overwrite
              // an already pending orders flag from a concurrent external mutation.
              scheduleRealtimeRefresh({
                ...(!isLocalItemCancellationEvent(data.detail?.client_request_id) ? { orders: true } : {}),
                tables: true,
                summary: true,
                payments: true,
              });
            } else {
              // Compatibilidade com eventos legados e demais mutações de mesa.
              scheduleRealtimeRefresh({
                orders: true,
                tables: true,
                summary: true,
                payments: true
              });
            }
            if (data.detail && data.detail.type === "pagamento_registrado" && data.detail.status === "pendente") {
              showToast(`Confirmar recebimento em dinheiro: R$ ${data.detail.valor.toFixed(2)} - Garçom ${data.detail.garcom_nome}`, 'info', 5000);
            }
            if (data.detail?.type === "pagamento_registrado") {
              window.dispatchEvent(new Event('koma_reports_updated'));
            }
          } else if (eventName === "MESA_ATUALIZADA" || eventName === "MESA_UPDATED") {
            // Occupying a table precedes its launch; the launch hint owns order refresh.
            scheduleRealtimeRefresh({ tables: true, salonOnly: true });
            const mesaUpdate = data.data || data;
            const mesaId = Number(mesaUpdate.mesa_id);
            const status = String(mesaUpdate.status || '').toLowerCase();
            const comandaId = mesaUpdate.comanda_id ?? null;
            if (!Number.isFinite(mesaId) || mesaId <= 0) return;
            if (status === 'livre') {
              scheduleRealtimeRefresh({ orders: true, tables: true, salonOnly: true });
              setOrders(prevOrders => prevOrders.filter(o => o.mesaId !== mesaId));
            }
            setSalonTables(prevTables =>
              prevTables.map(t => t.id === mesaId ? { ...t, status, comanda_id: comandaId } : t)
            );
            if (status === 'livre' && portal === 'garcom' && navigator.vibrate) {
              navigator.vibrate(100);
            }
          } else if (eventName === "draft_status") {
            const { mesa_id, garcom_id, garcom_nome, ativo } = data;
            setActiveDrafts(prev => {
              const updated = { ...prev };
              if (!updated[mesa_id]) {
                updated[mesa_id] = {};
              } else {
                updated[mesa_id] = { ...updated[mesa_id] };
              }
              if (ativo) {
                updated[mesa_id][garcom_id] = {
                  garcomNome: garcom_nome,
                  timestamp: Date.now()
                };
              } else {
                delete updated[mesa_id][garcom_id];
                if (Object.keys(updated[mesa_id]).length === 0) {
                  delete updated[mesa_id];
                }
              }
              return updated;
            });
          } else if (eventName === "waiter_connected" || eventName === "waiter_disconnected") {
            const { garcom_id } = data;
            // Replay current presence to late arrivals without another HTTP request.
            if (eventName === "waiter_connected") {
              Object.entries(lastDraftStatusesRef.current).forEach(([mesaId, active]) => {
                if (active) notifyDraftStatus(Number(mesaId), true);
              });
              return;
            }
            setActiveDrafts(prev => {
              const updated = { ...prev };
              let changed = false;
              Object.keys(updated).forEach(mId => {
                const mesaId = Number(mId);
                if (updated[mesaId][garcom_id]) {
                  updated[mesaId] = { ...updated[mesaId] };
                  delete updated[mesaId][garcom_id];
                  changed = true;
                  if (Object.keys(updated[mesaId]).length === 0) {
                    delete updated[mesaId];
                  }
                }
              });
              return changed ? updated : prev;
            });
          }
        } catch (err) {
          console.error("Error handling WebSocket message:", err);
        }
      };

      socket.onclose = (event) => {
        if (stopped || wsRef.current !== socket) return;
        setIsWsConnected(false);
        wsRef.current = null;
        if (event.code === 1008) {
          return;
        }
        if (!document.hidden) {
          console.log(`WebSocket disconnected, reconnecting in ${currentDelay}ms`);
          if (reconnectTimeout) clearTimeout(reconnectTimeout);
          reconnectTimeout = setTimeout(connectWS, currentDelay);
          currentDelay = Math.min(currentDelay * 1.5, 30000);
        }
      };

      socket.onerror = () => {
        if (!stopped) {
          console.warn("WebSocket connection interrupted; scheduling reconnect.");
        }
      };
    };

    const handleVisibilityChange = () => {
      if (document.hidden || stopped) return;
      const socket = wsRef.current;
      if (socket?.readyState === WebSocket.OPEN) {
        // A backgrounded tab may miss messages despite a seemingly healthy socket.
        scheduleRealtimeRefresh({ catalog: true });
      } else if (!socket || socket.readyState === WebSocket.CLOSED) {
        // Reconnect performs the catalog reconciliation on the next onopen.
        currentDelay = 2000;
        connectWS();
      }
    };

    const handleOnline = () => {
      // A quick handshake already reconciles all resources. If it stalls,
      // refresh orders over HTTP once, then reconcile the gap on actual open.
      clearTimeout(resumeFallback);
      resumeFallback = undefined;
      const resumeHttp = () => {
        resumeFallback = undefined;
        if (stopped || !navigator.onLine) return;
        window.dispatchEvent(new Event('koma_orders_updated'));
        fetchLiveCatalog({ coalesce: true });
      };
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        resumeHttp();
        return;
      }
      resumeFallback = setTimeout(resumeHttp, 250);
      handleVisibilityChange();
    };
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    connectWS();

    return () => {
      stopped = true;
      clearTimeout(resumeFallback);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (wsUpdateTimeout) clearTimeout(wsUpdateTimeout);
      if (activeSocket) {
        activeSocket.onopen = null;
        activeSocket.onmessage = null;
        activeSocket.onclose = null;
        activeSocket.onerror = null;
        activeSocket.close();
      }
      if (wsRef.current === activeSocket) wsRef.current = null;
    };
  }, [isAuthenticated, activeWaiterId, activeRole, portal, operationalScopeKey, fetchLiveCatalog]);

  // Sync local draft changes to WebSocket
  useEffect(() => {
    if (!isAuthenticated || !activeWaiterId || !isWsConnected || activeRole !== 'garcom') return;

    const currentStatuses: { [mesaId: number]: boolean } = {};
    const mesaIds = new Set<number>([
      ...salonTables.map(table => table.id),
      ...Object.keys(drafts).map(Number),
      ...Object.keys(lastDraftStatusesRef.current).map(Number)
    ]);

    mesaIds.forEach((mId) => {
      if (!Number.isFinite(mId) || mId <= 0) return;
      const hasDraft = (drafts[mId] || []).length > 0;
      const isViewing = selectedTableId === mId;
      const isActive = hasDraft || isViewing;
      currentStatuses[mId] = isActive;

      const prev = lastDraftStatusesRef.current[mId] || false;
      if (isActive !== prev) {
        notifyDraftStatus(mId, isActive);
      }
    });
    lastDraftStatusesRef.current = currentStatuses;
  }, [drafts, selectedTableId, salonTables, isAuthenticated, activeWaiterId, isWsConnected, activeRole]);

  // Reset statuses ref on disconnect to trigger fresh sync upon reconnect
  useEffect(() => {
    if (!isWsConnected) {
      lastDraftStatusesRef.current = {};
    }
  }, [isWsConnected]);

  // 6. Persistence effects
  // Synchronized via polling instead of localStorage

  useEffect(() => {
    sessionStorage.setItem(TAB_SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    sessionStorage.setItem(TAB_RESTAURANT_NAME_KEY, restaurantName);
  }, [restaurantName]);

  // Lock body scroll when sidebar/drawer is open
  useEffect(() => {
    if (isSidebarOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isSidebarOpen]);

  // Physical back button / swipe back closes the active modal
  useEffect(() => {
    const handlePopState = () => {
      if (selectedTableId !== null) {
        setSelectedTableId(null);
      }
    };

    if (selectedTableId !== null) {
      window.history.pushState({ modalOpen: true }, "");
    }

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [selectedTableId]);

  // Waiter persistence managed by login state

  // Get draft items for a waiter at a specific table

  // 7. Core Order Actions

  // Bootstrap has one owner. WebSocket first-open does not duplicate it; polling is fallback only.
  useEffect(() => {
    if (!operationalScopeKey) return;
    fetchOrdersFromAPI();
    fetchTables();
    if (isManagementRole(activeRole)) {
      fetchPagamentosPendentes();
    }
  }, [operationalScopeKey]);

  useEffect(() => {
    if (!operationalScopeKey) return;

    const refreshOperationalSnapshot = () => {
      fetchOrdersFromAPI();
      fetchTables();
      if (isManagementRole(activeRole)) {
        fetchPagamentosPendentes();
      }
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) refreshOperationalSnapshot();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Once a valid snapshot exists, WebSocket invalidations own realtime refreshes.
    // Before that, keep a fallback retry even if the socket itself is connected.
    if (isWsConnected && isOperationalSnapshotReady) {
      return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
    }

    const interval = setInterval(() => {
      if (document.hidden) return;
      refreshOperationalSnapshot();
    }, 8000);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearInterval(interval);
    };
  }, [activeRole, isOperationalSnapshotReady, isWsConnected, operationalScopeKey]);

  // Login handler
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setIsLoggingIn(true);
    const usernameClean = loginUsername.trim().toLowerCase();
    const requestPayload: Record<string, unknown> = {
      username: usernameClean,
      password: loginPassword,
    };
    if (loginRestaurantId) requestPayload.restaurante_id = Number(loginRestaurantId);

    try {
      const response = await authFetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => null);
        const detail = err?.detail;
        const detailRecord = detail && typeof detail === 'object'
          ? detail as Record<string, any>
          : null;
        const restaurantOptions = response.status === 409
          && detailRecord?.code === 'restaurant_selection_required'
          && Array.isArray(detailRecord.restaurantes)
          ? detailRecord.restaurantes
              .map((item: any) => ({
                id: Number(item?.id),
                nome: String(item?.nome || `Restaurante ${item?.id || ''}`).trim(),
              }))
              .filter((item: { id: number; nome: string }) => Number.isInteger(item.id) && item.id > 0)
          : [];

        if (restaurantOptions.length > 0) {
          setLoginRestaurantOptions(restaurantOptions);
          setLoginRestaurantId("");
          setLoginError(
            typeof detailRecord?.message === 'string'
              ? detailRecord.message
              : 'Selecione o estabelecimento para continuar.',
          );
          return;
        }

        const detailMessage = typeof detail === 'string'
          ? detail
          : typeof detailRecord?.message === 'string'
            ? detailRecord.message
            : "Usuário ou senha incorretos.";
        setLoginError(detailMessage);
        return;
      }
      const data = await response.json();

      const role = String(data.usuario?.role || data.usuario?.cargo || '').trim().toLowerCase() as AppRole;
      if (!role) {
        setLoginError("A conta não possui um perfil de acesso válido. Procure o administrador do estabelecimento.");
        return;
      }
      if (portal === 'caixa' && !isManagementRole(role)) {
        setLoginError("Acesso negado. Use uma conta de caixa, gerente ou administrador.");
        return;
      }
      if (portal === 'garcom' && role !== 'garcom' && role !== 'admin') {
        setLoginError("Acesso negado. Apenas garçons.");
        return;
      }

      saveOperatorSession(data.access_token, { ...data.usuario, role }, portal);

      setActiveWaiterId(data.usuario.id);
      setActiveWaiterNome(data.usuario.nome);
      setActiveRole(role);
      setIsAuthenticated(true);
      setLoginUsername("");
      setLoginPassword("");
      setLoginRestaurantOptions([]);
      setLoginRestaurantId("");
    } catch (err) {
      console.error(err);
      setLoginError(authRequestErrorMessage(err, "Erro ao conectar ao servidor do backend."));
    } finally {
      setIsLoggingIn(false);
    }
  };

  // 8. Table Transfer (Transfers all active comandas of sourceTableId to targetTableId)
  const handleTransferTable = async (sourceTableId: number, targetTableId: number) => {
    const opKey = `transfer-${sourceTableId}`;
    if (inflightTableOpsRef.current.has(opKey)) return;
    const primaryComanda = orders.find(o => o.mesaId === sourceTableId && o.tipo === 'Consumo no Local');
    if (!primaryComanda) {
      showToast('Nenhum atendimento de mesa para transferir.', 'error');
      return;
    }
    const requestScopeKey = operationalScopeKey;
    inflightTableOpsRef.current.add(opKey);

    try {
      // O endpoint atual transfere toda a família da mesa. Uma única chamada
      // evita repetir a mesma mutação quando existem comandas irmãs.
      const res = await operationalFetch(`${API_BASE_URL}/comandas/${primaryComanda.id}/transferir/${targetTableId}`, {
        method: "POST",
        headers: getAuthHeaders()
      });
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        showToast(errData?.detail || 'Não foi possível transferir a mesa.', 'error');
        await fetchOrdersFromAPI();
        return;
      }

      handleTransferTableOptimistic(sourceTableId, targetTableId);
      setSelectedTableId(null);
      showToast(`Mesa ${sourceTableId} transferida para a Mesa ${targetTableId}.`, 'success');
      void fetchOrdersFromAPI();
    } catch (err) {
      console.error(err);
      showToast("Erro de conexão ao transferir mesas.", 'error');
      await fetchOrdersFromAPI();
    } finally {
      inflightTableOpsRef.current.delete(opKey);
    }
  };

  // 8.5. Unify/Split (Merge and Unmerge) Tables
  const handleMergeTables = async (sourceMesaId: number, targetMesaId: number) => {
    const opKey = `merge-${sourceMesaId}-${targetMesaId}`;
    if (inflightTableOpsRef.current.has(opKey)) return;
    inflightTableOpsRef.current.add(opKey);
    try {
      const res = await operationalFetch(`${API_BASE_URL}/comandas/mesclar?mesa_origem_id=${sourceMesaId}&mesa_destino_id=${targetMesaId}`, {
        method: "POST",
        headers: getAuthHeaders()
      });
      if (res.ok) {
        handleTransferTableOptimistic(sourceMesaId, targetMesaId);
        setSelectedTableId(null);
        showToast(`Mesa ${sourceMesaId} mesclada na Mesa ${targetMesaId} com sucesso!`);
        void fetchOrdersFromAPI();
      } else {
        const errData = await res.json().catch(() => null);
        showToast(`Erro ao mesclar mesas: ${errData?.detail || 'Operação não permitida.'}`, 'error');
        await fetchOrdersFromAPI();
      }
    } catch (err) {
      console.error(err);
      showToast("Erro de conexão ao mesclar mesas.", 'error');
      await fetchOrdersFromAPI();
    } finally {
      inflightTableOpsRef.current.delete(opKey);
    }
  };

  const handleUnmergeTable = async (comandaId: string) => {
    const opKey = `unmerge-${comandaId}`;
    if (inflightTableOpsRef.current.has(opKey)) return;
    inflightTableOpsRef.current.add(opKey);
    try {
      const res = await operationalFetch(`${API_BASE_URL}/comandas/desmesclar?comanda_id=${comandaId}`, {
        method: "POST",
        headers: getAuthHeaders()
      });
      if (res.ok) {
        showToast("Mesa desmembrada com sucesso!");
        setSelectedTableId(null);
        await fetchOrdersFromAPI();
      } else {
        const errData = await res.json().catch(() => null);
        showToast(`Erro ao desmembrar mesa: ${errData?.detail || 'Operação não permitida.'}`, 'error');
      }
    } catch (err) {
      console.error(err);
      showToast("Erro de conexão ao desmembrar mesa.", 'error');
    } finally {
      inflightTableOpsRef.current.delete(opKey);
    }
  };

  // 9. Close Table (Settle whole balance) - Management roles or Waiter with perm_garcom_fechar
  const handleCloseTable = async (mesaId: number) => {
    if (!isManagementRole(activeRole)) {
      if (!restauranteConfig?.perm_garcom_fechar) {
        showToast('Apenas operadores autorizados podem encerrar contas.', 'error');
        return;
      }
    }

    const opKey = `close-${mesaId}`;
    if (inflightTableOpsRef.current.has(opKey)) return;

    const tableComandas = orders.filter(o => o.mesaId === mesaId);
    if (tableComandas.length === 0) return;

    inflightTableOpsRef.current.add(opKey);
    try {
      const result = await closeOperationalComandas(
        tableComandas.map((comanda) => comanda.id),
        getAuthHeaders,
      );
      if (!result.ok) {
        showToast(`Erro ao fechar comanda: ${result.message}`, 'error');
        await fetchOrdersFromAPI();
        return;
      }

      await fetchOrdersFromAPI();
      setSelectedTableId(null);
      showToast(`Mesa ${mesaId} encerrada e liberada.`, 'success');
    } catch (err) {
      console.error(err);
      showToast("Erro de conexão ao encerrar mesa.", 'error');
      await fetchOrdersFromAPI();
    } finally {
      inflightTableOpsRef.current.delete(opKey);
    }
  };

  // 9.5. Clear Table Orders (Direct reset - Testing only)
  const handleClearTableOrders = async (mesaId: number) => {
    const tableComandas = orders.filter(o => o.mesaId === mesaId);
    try {
      for (const comanda of tableComandas) {
        await fetch(`${API_BASE_URL}/comandas/${comanda.id}/fechar`, {
          method: "PUT",
          headers: getAuthHeaders()
        });
      }
      setSelectedTableId(null);
      fetchOrdersFromAPI();
    } catch (err) {
      console.error(err);
    }
  };

  // 10. Settle single customer consumption (Partial payment) - Restricted to Cashier
  const handleSettleCustomer = async (mesaId: number, customerName: string) => {
    if (activeRole !== 'caixa') {
      showToast('Apenas o Caixa pode liquidar o consumo de um cliente específico.', 'error');
      return;
    }

    try {
      const response = await fetch(`${API_BASE_URL}/comandas/?mesa_id=${mesaId}&fechada=false`, {
        headers: getAuthHeaders()
      });
      if (!response.ok) return;
      const comandas = await response.json();

      const targetComanda = comandas.find((c: any) => {
        const normIdent = c.identificador || "Consumo Geral";
        return normIdent === customerName;
      });

      if (!targetComanda) {
        showToast("Comanda do cliente não encontrada para liquidar.", 'error');
        return;
      }

      const res = await fetch(`${API_BASE_URL}/comandas/${targetComanda.id}/fechar`, {
        method: "PUT",
        headers: getAuthHeaders()
      });
      if (!res.ok) {
        const errData = await res.json();
        showToast(`Erro ao liquidar comanda do cliente: ${errData.detail}`, 'error');
        return;
      }
      showToast(`Consumo de "${customerName}" liquidado com sucesso.`, 'success');
      fetchOrdersFromAPI();
    } catch (err) {
      console.error(err);
      showToast("Erro de conexão ao liquidar cliente.", 'error');
    }
  };

  // Optimistic Item Status Update (Instant 0ms UI response)

  // Optimistic Add Order (Instant 0ms UI response for PDV)

  // Optimistic Payment Removal (Instant 0ms UI response)
  const handleRemovePendingPaymentOptimistic = (pagamentoId: string) => {
    setPagamentosPendentes(prev => prev.filter(p => p.id !== pagamentoId));
  };

  // Optimistic Table Transfer (Instant 0ms UI response)

  // 11. Delivery (Waiter serves a ready dish)
  const handleDeliverItem = async (orderId: string, itemId: string) => {
    if (inflightItemIdsRef.current.has(itemId)) return false; // Ignore rapid duplicate clicks
    const requestScopeKey = operationalScopeKey;
    inflightItemIdsRef.current.add(itemId);
    handleOptimisticUpdateItemStatus(itemId, 'entregue');
    try {
      const res = await fetch(`${API_BASE_URL}/comandas/itens/${itemId}/status?status=entregue`, {
        method: "PUT",
        headers: getAuthHeaders()
      });
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      if (!res.ok) {
        rollbackOptimisticItemStatus(itemId);
        showToast("Não foi possível confirmar a entrega. Tente novamente.", 'error');
        fetchOrdersFromAPI();
      }
    } catch (err) {
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      console.error(err);
      rollbackOptimisticItemStatus(itemId);
      showToast("Erro de conexão ao marcar item como entregue.", 'error');
      fetchOrdersFromAPI();
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) inflightItemIdsRef.current.delete(itemId);
    }
  };

  const handleServeLaunch = async (launchId: string, checkId: string, tableId: number, itemIds: string[]) => {
    if (itemIds.some(id => inflightItemIdsRef.current.has(id))) return;
    const requestScopeKey = operationalScopeKey;
    itemIds.forEach(id => inflightItemIdsRef.current.add(id));
    try {
      const response = await operationalFetch(`${API_BASE_URL}/comandas/lancamentos/${encodeURIComponent(launchId)}/servir`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ comanda_id: checkId, mesa_id: tableId, item_ids: itemIds }),
      });
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        showToast(error?.detail || 'Não foi possível servir os itens. Confira o pedido.', 'error');
      } else {
        handleOptimisticUpdateItemStatus(itemIds, 'entregue');
      }
      void fetchOrdersFromAPI();
    } catch {
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      showToast('Falha de conexão ao servir os itens. Confira o pedido.', 'error');
      void fetchOrdersFromAPI();
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) {
        itemIds.forEach(id => inflightItemIdsRef.current.delete(id));
      }
    }
  };

  const handlePrintReceipt = async (mesaId: number, apenasValores: boolean = false) => {
    const url = `${API_BASE_URL}/mesas/${mesaId}/imprimir-recibo?apenas_valores=${apenasValores}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: getAuthHeaders()
    });
    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.detail || "Erro ao imprimir recibo");
    }
  };

  const orderReprintRequests = useRef<ReturnType<typeof createPrintActionRequests> | null>(null);
  orderReprintRequests.current ??= createPrintActionRequests();
  const handlePrintKitchenLaunch = async (lancamentoId: string) => {
    const response = await postOrderReprint(
      orderReprintRequests.current!,
      operationalScopeKey,
      `${API_BASE_URL}/comandas/lancamentos/${lancamentoId}/reimprimir`,
      getAuthHeaders(),
    );
    if (response && !response.ok) {
      const err = await response.json();
      throw new Error(err.detail || "Erro ao reimprimir lote");
    }
  };

  // 12. Kitchen: ACK is authoritative; the full order snapshot is background-only.
  const handleFinishPreparation = async (_orderId: string, itemId: string): Promise<boolean> => {
    if (inflightItemIdsRef.current.has(itemId)) return false;
    const requestScope = operationalScopeKey;
    inflightItemIdsRef.current.add(itemId);
    try {
      const res = await fetch(`${API_BASE_URL}/comandas/itens/${itemId}/status?status=pronto&avancar_pedido=true`, {
        method: 'PUT', headers: getAuthHeaders(),
      });
      if (!res.ok || requestScope !== operationalScopeKeyRef.current) {
        showToast('Não foi possível confirmar o item.', 'error');
        void fetchOrdersFromAPI();
        return false;
      }
      handleOptimisticUpdateItemStatus(itemId, 'pronto');
      void fetchOrdersFromAPI();
      return true;
    } catch (error) {
      console.error('Kitchen item confirmation failed', error);
      showToast('Sem conexão para confirmar o preparo.', 'error');
      void fetchOrdersFromAPI();
      return false;
    } finally {
      inflightItemIdsRef.current.delete(itemId);
    }
  };

  const handleFinishPreparationBatch = async (_orderId: string, itemIds: string[]): Promise<boolean> => {
    const requestScope = operationalScopeKey;
    if (itemIds.some(id => inflightItemIdsRef.current.has(id))) return false;
    itemIds.forEach(id => inflightItemIdsRef.current.add(id));
    try {
      const confirmed = await confirmKdsBatch({ apiBaseUrl: API_BASE_URL, authHeaders: getAuthHeaders(), itemIds });
      if (requestScope !== operationalScopeKeyRef.current) return false;
      handleOptimisticUpdateItemStatus(confirmed, 'pronto');
      void fetchOrdersFromAPI();
      return true;
    } catch (error) {
      console.error('Kitchen ticket confirmation failed', error);
      showToast('Pedido não confirmado. Atualize a cozinha.', 'error');
      void fetchOrdersFromAPI();
      return false;
    } finally {
      itemIds.forEach(id => inflightItemIdsRef.current.delete(id));
    }
  };

  // 13. Transfer single item to a different table
  const handleTransferItem = async (itemId: string, targetTableId: number): Promise<boolean> => {
    if (inflightItemIdsRef.current.has(itemId)) return false;
    const requestScopeKey = operationalScopeKey;
    inflightItemIdsRef.current.add(itemId);
    try {
      const result = await transferOperationalItems([itemId], targetTableId, getAuthHeaders);
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      if (!result.ok) {
        showToast(`Erro ao transferir item: ${result.message}`, 'error');
        await fetchOrdersFromAPI();
        return false;
      }
      showToast(`Item transferido para a Mesa ${targetTableId}.`, 'success');
      void fetchOrdersFromAPI();
      return true;
    } catch (err) {
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      console.error(err);
      showToast("Erro de conexão ao transferir item.", 'error');
      await fetchOrdersFromAPI();
      return false;
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) inflightItemIdsRef.current.delete(itemId);
    }
  };

  const handleTransferItems = async (itemIds: string[], targetTableId: number): Promise<boolean> => {
    const cleanIds = itemIds.filter(id => !inflightItemIdsRef.current.has(id));
    if (cleanIds.length === 0) return false;
    const requestScopeKey = operationalScopeKey;
    cleanIds.forEach(id => inflightItemIdsRef.current.add(id));
    try {
      const result = await transferOperationalItems(cleanIds, targetTableId, getAuthHeaders);
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      if (!result.ok) {
        showToast(`Erro ao transferir itens: ${result.message}`, 'error');
        await fetchOrdersFromAPI();
        return false;
      }
      showToast(`${cleanIds.length} ${cleanIds.length === 1 ? 'item transferido' : 'itens transferidos'} para a Mesa ${targetTableId}.`, 'success');
      await fetchOrdersFromAPI();
      return true;
    } catch (err) {
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      console.error(err);
      showToast("Erro de conexão ao transferir itens.", 'error');
      await fetchOrdersFromAPI();
      return false;
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) {
        cleanIds.forEach(id => inflightItemIdsRef.current.delete(id));
      }
    }
  };

  // 14. Cancel single item (confirmed by backend before mutating state or showing success)
  const handleCancelItem = async (itemId: string) => {
    if (inflightItemIdsRef.current.has(itemId)) return;
    const requestScopeKey = operationalScopeKey;
    inflightItemIdsRef.current.add(itemId);
    try {
      const result = await cancelOperationalItem(itemId, getAuthHeaders);
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      if (!result.ok) {
        showToast(`Erro ao cancelar item: ${result.message}`, 'error');
        await fetchOrdersFromAPI();
        return;
      }
      showToast('Item cancelado.', 'success');
      await fetchOrdersFromAPI();
    } catch (err) {
      if (requestScopeKey !== operationalScopeKeyRef.current) return;
      console.error(err);
      showToast("Erro de conexão ao cancelar item.", 'error');
      await fetchOrdersFromAPI();
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) inflightItemIdsRef.current.delete(itemId);
    }
  };

  const handleUpdateItemDetails = async (
    itemId: string,
    observacao: string,
    clienteNome: string,
    quantidadeAdicional?: number,
  ): Promise<boolean> => {
    if (inflightItemIdsRef.current.has(itemId)) return false;
    const requestScopeKey = operationalScopeKey;
    inflightItemIdsRef.current.add(itemId);
    const currentItem = ordersRef.current.flatMap(o => o.itens).find(it => it.id === itemId);
    const canSendObservacao = !currentItem || (currentItem.status === 'preparando' && !currentItem.pago);
    try {
      const result = await updateOperationalItemDetails(
        {
          itemId,
          observacao: canSendObservacao ? observacao : undefined,
          clienteNome,
          quantidadeAdicional,
        },
        getAuthHeaders,
      );
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      if (!result.ok) {
        showToast(`Erro ao editar item: ${result.message}`, 'error');
        await fetchOrdersFromAPI();
        return false;
      }
      await fetchOrdersFromAPI();
      showToast('Item atualizado.', 'success');
      return true;
    } catch (err) {
      if (requestScopeKey !== operationalScopeKeyRef.current) return false;
      console.error(err);
      showToast("Erro de conexão ao atualizar item.", 'error');
      await fetchOrdersFromAPI();
      return false;
    } finally {
      if (requestScopeKey === operationalScopeKeyRef.current) inflightItemIdsRef.current.delete(itemId);
    }
  };

  const waiterTableRows = useMemo(
    () => isOperationalSnapshotReady
      ? projectWaiterSalonTables(salonTables, orders, pagamentosPendentes, currentTime).filter(row => waiterPresencialEnabled || row.operationalState.occupancy !== "FREE" || row.operationalState.hasPendingConfirmation)
      : [],
    [isOperationalSnapshotReady, salonTables, orders, pagamentosPendentes, currentTime, waiterPresencialEnabled],
  );
  // Drawer keeps its historical exclusive counts; the salon filters may overlap.
  const tableCounts = React.useMemo(() => {
    const counts = countWaiterSalonTables(waiterTableRows);
    return { libre: counts.livres, ocupada: counts.ocupadas - counts.prontas, pronto: counts.prontas };
  }, [waiterTableRows]);

  const selectedTable = useMemo(
    () => isOperationalSnapshotReady ? salonTables.find(t => t.id === selectedTableId) : undefined,
    [isOperationalSnapshotReady, salonTables, selectedTableId],
  );
  const selectedTableOrders = useMemo(
    () => selectedTable ? orders.filter(o => o.mesaId === selectedTable.id) : [],
    [orders, selectedTable],
  );

  if (!isAuthenticated) {
    return (
      <OperationalLogin
        portal={portal}
        theme={theme}
        username={loginUsername}
        password={loginPassword}
        error={loginError}
        isLoggingIn={isLoggingIn}
        restaurantOptions={loginRestaurantOptions}
        restaurantId={loginRestaurantId}
        onRestaurantChange={setLoginRestaurantId}
        onToggleTheme={toggleTheme}
        onUsernameChange={(value) => {
          setLoginUsername(value);
          setLoginRestaurantOptions([]);
          setLoginRestaurantId("");
        }}
        onPasswordChange={(value) => {
          setLoginPassword(value);
          setLoginRestaurantOptions([]);
          setLoginRestaurantId("");
        }}
        onSubmit={handleLoginSubmit}
      />
    );
  }

  if (!isOperationalSnapshotReady) {
    return (
      <div className={`min-h-screen w-full bg-koma-page text-koma-foreground flex flex-col font-sans ${fontSize === 'grande' ? 'font-large' : fontSize === 'gigante' ? 'font-huge' : ''}`}>
        <SupportSessionBanner />
        {pairingDialog.dialog}
        <OperationalSnapshotLoading error={fetchError} />
      </div>
    );
  }

  if (activeRole === 'atendente') {
    return (
      <div className={`w-full min-h-dvh bg-koma-page text-koma-foreground flex flex-col font-sans ${fontSize === 'grande' ? 'font-large' : fontSize === 'gigante' ? 'font-huge' : ''}`}>
        <SupportSessionBanner />
        {pairingDialog.dialog}
        <React.Suspense fallback={<CashierLoading />}>
        <AttendantQuickOrderPanel
          apiBaseUrl={API_BASE_URL}
          authHeaders={managementAuthHeaders}
          activeWaiterNome={activeWaiterNome}
          liveProdutos={liveProdutos}
          liveCategorias={liveCategorias}
          cardapio_ativo_id={cardapio_ativo_id}
          cardapios_ativos_ids={cardapios_ativos_ids}
          catalogReady={isProductsLoaded}
          onRefreshOrders={fetchOrdersFromAPI}
          onOptimisticAddOrder={handleOptimisticAddOrder}
          onLogout={handleLogout}
        />
        </React.Suspense>
      </div>
    );
  }

  if (isManagementRole(activeRole)) {
    return (
      <div className={`management-shell w-full bg-koma-page text-koma-foreground flex flex-col font-sans ${fontSize === 'grande' ? 'font-large' : fontSize === 'gigante' ? 'font-huge' : ''}`}>
        <SupportSessionBanner />
        {pairingDialog.dialog}
        {pairingInProgress && (
          <p role="status" className="bg-koma-panel px-4 py-2 text-sm font-semibold">
            Computador pareado. Mantenha esta aba aberta enquanto o KÔMA verifica a impressora e o principal.
          </p>
        )}
        <React.Suspense fallback={<OperationalSnapshotLoading error={fetchError} />}>
          <MemoizedCaixaPanel
            catalogOperatorId={activeWaiterId}
            initialDigitalSnapshot={digitalBootstrap.data}
            onInitialDigitalSnapshotConsumed={digitalBootstrap.consume}
            orders={orders}
            onRefreshOrders={fetchOrdersFromAPI}
            onRefreshTables={fetchTables}
            apiBaseUrl={API_BASE_URL}
            authHeaders={managementAuthHeaders}
            activeWaiterNome={activeWaiterNome}
            salonTables={salonTables}
            onCreateMesa={handleCreateMesa}
            onCreateMesas={handleCreateMesas}
            onUpdateMesa={handleUpdateMesa}
            onDeleteMesa={handleDeleteMesa}
            pagamentosPendentes={pagamentosPendentes}
            onRefreshPagamentosPendentes={fetchPagamentosPendentes}
            isWsConnected={isWsConnected}
            turnoResumo={turnoResumo}
            isTurnoResumoLoading={isTurnoResumoLoading}
            onRefreshTurnoResumo={fetchTurnoResumo}
            liveProdutos={liveProdutos}
            liveCategorias={liveCategorias}
            cardapios_ativos_ids={cardapios_ativos_ids}
            cardapio_ativo_id={cardapio_ativo_id}
            cardapio_ativo_nome={cardapio_ativo_nome}
            cardapios={cardapios}
            catalogReady={isProductsLoaded}
            onRefreshCategorias={fetchLiveCatalog}
            restauranteConfig={restauranteConfig}
            onRefreshRestaurantConfig={refreshPresencialConfig}
            onConfirmPresencialTypes={confirmPresencialTypes}
            presencialScopeKey={operationalScopeKey}
            canManagePresencial={activeRole === 'admin' || activeRole === 'gerente'}
            fetchError={fetchError}
            onOptimisticUpdateItemStatus={handleOptimisticUpdateItemStatus}
            onOptimisticAddOrder={handleOptimisticAddOrder}
            onRemovePendingPaymentOptimistic={handleRemovePendingPaymentOptimistic}
          />
        </React.Suspense>
      </div>
    );
  }

  return (
    <div className={`waiter-shell min-h-screen bg-koma-page text-koma-foreground flex flex-col font-sans ${fontSize === 'grande' ? 'font-large' : fontSize === 'gigante' ? 'font-huge' : ''} ${activeRole === 'garcom' ? 'kw-salon-shell' : ''}`}>
      <SupportSessionBanner />
      {toasts.length > 0 && (
        <div
          role="region"
          aria-label="Notificações operacionais"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-[70] flex max-w-sm flex-col gap-2 pointer-events-none"
        >
          {toasts.map(toast => (
            <div
              key={toast.id}
              role={toast.type === 'error' ? 'alert' : 'status'}
              data-testid={`operational-toast-${toast.type}`}
              className={`pointer-events-auto rounded-xl border px-3.5 py-2.5 text-xs font-semibold shadow-xl backdrop-blur-md transition-all ${
                toast.type === 'error'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
                  : toast.type === 'info'
                    ? 'border-cyan-500/40 bg-cyan-950/90 text-cyan-200'
                    : 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
              }`}
            >
              {toast.message}
            </div>
          ))}
        </div>
      )}
      {/* GLOBAL TOP HEADER */}
      <header className="kw-header sticky top-0 z-30">
        {portal === 'garcom' && <WaiterServiceArtwork className="kw-header-art" />}
        <div className="max-w-[1680px] mx-auto px-3 sm:px-6 lg:px-10 py-2.5 sm:py-3 relative z-10">
          <div className="flex justify-between items-center">

            {/* Left: Settings Button + Logo + Title */}
            <div className="flex items-center gap-2.5 sm:gap-3.5">
              <button
                id="open-sidebar-btn"
                onClick={() => setIsSidebarOpen(true)}
                className="p-2 sm:p-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 rounded-xl cursor-pointer border border-emerald-500/30 flex items-center justify-center transition-all shadow-xs active:scale-95 shrink-0"
                aria-label={portal === 'garcom' ? 'Central do Garçom' : 'Operação do Caixa'}
                title={portal === 'garcom' ? 'Central do Garçom' : 'Operação & Configurações do Caixa'}
              >
                <SlidersHorizontal size={17} />
              </button>

              <div className="flex items-center gap-2.5">
                {portal === 'garcom' ? (
                  <KomaLogo withText variant="auto" size="md" className="h-7" />
                ) : (
                  <>
                    <KomaLogo size="lg" />
                    <div>
                      <h1 className="font-serif text-base sm:text-lg font-black tracking-[-0.03em] text-koma-foreground leading-tight">
                        {restaurantName}
                      </h1>
                    </div>
                  </>
                )}
              </div>
            </div>


          </div>
        </div>
      </header>

      {/* LATERAL DRAWER MENU */}
      {isSidebarOpen && (
        <FeatureErrorBoundary label="Menu operacional">
          <React.Suspense fallback={null}>
            <OperationalDrawer
              portal={portal}
              showOperationalStatus={restauranteConfig?.perm_garcom_status !== false}
              restaurantName={restaurantName}
              activeWaiterName={activeWaiter.nome}
              waiterAvailable={waiterAvailable}
              orders={orders}
              tableCounts={tableCounts}
              turnoResumo={turnoResumo}
              settings={settings}
              theme={theme}
              onWaiterAvailabilityChange={setWaiterAvailable}
              onSettingsChange={setSettings}
              onToggleTheme={toggleTheme}
              onClose={() => setIsSidebarOpen(false)}
              onLogout={handleLogout}
              onOpenHistory={openWaiterHistory}
              onOpenTable={handleTableClick}
              onSyncSalon={() => {
                fetchOrdersFromAPI();
                fetchTables();
              }}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {/* MAIN CONTAINER */}
      <main className="flex-1 max-w-[1680px] w-full mx-auto px-3 sm:px-6 lg:px-10 py-4 sm:py-7 space-y-4 sm:space-y-7">
        {activeRole === 'cozinha' ? (
          <FeatureErrorBoundary label="Cozinha">
            <React.Suspense fallback={<CashierLoading />}>
              <KitchenPanel
                orders={orders}
                onFinishPreparation={handleFinishPreparation}
                onFinishPreparationBatch={handleFinishPreparationBatch}
                onRefreshOrders={fetchOrdersFromAPI}
              />
            </React.Suspense>
          </FeatureErrorBoundary>
        ) : isManagementRole(activeRole) ? (
          <React.Suspense fallback={<CashierLoading />}>
            <MemoizedCaixaPanel
              catalogOperatorId={activeWaiterId}
              initialDigitalSnapshot={digitalBootstrap.data}
            onInitialDigitalSnapshotConsumed={digitalBootstrap.consume}
              orders={orders}
              onRefreshOrders={fetchOrdersFromAPI}
              onRefreshTables={fetchTables}
              apiBaseUrl={API_BASE_URL}
              authHeaders={managementAuthHeaders}
              activeWaiterNome={activeWaiterNome}
              salonTables={salonTables}
              onCreateMesa={handleCreateMesa}
              onCreateMesas={handleCreateMesas}
              onUpdateMesa={handleUpdateMesa}
              onDeleteMesa={handleDeleteMesa}
              pagamentosPendentes={pagamentosPendentes}
              onRefreshPagamentosPendentes={fetchPagamentosPendentes}
              isWsConnected={isWsConnected}
              turnoResumo={turnoResumo}
              isTurnoResumoLoading={isTurnoResumoLoading}
              onRefreshTurnoResumo={fetchTurnoResumo}
              liveProdutos={liveProdutos}
              liveCategorias={liveCategorias}
              cardapios_ativos_ids={cardapios_ativos_ids}
              cardapio_ativo_id={cardapio_ativo_id}
              cardapio_ativo_nome={cardapio_ativo_nome}
              cardapios={cardapios}
              catalogReady={isProductsLoaded}
              onRefreshCategorias={fetchLiveCatalog}
              restauranteConfig={restauranteConfig}
              onRefreshRestaurantConfig={refreshPresencialConfig}
              onConfirmPresencialTypes={confirmPresencialTypes}
              presencialScopeKey={operationalScopeKey}
              canManagePresencial={activeRole === 'admin' || activeRole === 'gerente'}
              fetchError={fetchError}
              onOptimisticUpdateItemStatus={handleOptimisticUpdateItemStatus}
              onOptimisticAddOrder={handleOptimisticAddOrder}
              onRemovePendingPaymentOptimistic={handleRemovePendingPaymentOptimistic}
            />
          </React.Suspense>
        ) : (
          /* VIEW 2: SALÃO (WAITERS OR CASHIER DASHBOARD) */
          <FeatureErrorBoundary label="Salão">
            <React.Suspense fallback={<CashierLoading />}>
              {!waiterPresencialEnabled && activeRole === 'garcom' && (
                <section className="rounded-lg border border-koma-border bg-koma-panel p-4" aria-label="Atendimento presencial desativado">
                  <h2 className="font-semibold">Atendimento presencial desativado</h2>
                  <p className="mt-1 text-sm text-koma-secondary">{waiterTableRows.length ? 'Conclua as comandas em aberto. Não é possível iniciar novos pedidos no salão.' : 'Nenhuma comanda de salão para concluir. O histórico continua disponível.'}</p>
                </section>
              )}
              {(waiterPresencialEnabled || activeRole !== 'garcom' || waiterTableRows.length > 0) && <MesasView
                rows={waiterTableRows}
                salonTables={salonTables}
                orders={orders}
                draftItemsMap={drafts}
                activeDrafts={activeDrafts}
                pagamentosPendentes={pagamentosPendentes}
                activeWaiterId={activeWaiterId}
                currentTime={currentTime}
                onTableClick={handleTableClick}
                onOpenOrderEntry={handleOpenOrderEntry}
                onOpenConsumption={handleOpenConsumption}
                tableFilter={tableFilter}
                onFilterChange={setTableFilter}
                showOperationalStatus={isConfigLoaded && restauranteConfig?.perm_garcom_status !== false}
                allowNewOrders={waiterPresencialEnabled || activeRole !== 'garcom'}
              />}
            </React.Suspense>
          </FeatureErrorBoundary>
        )}

      </main>

      {activeRole === 'garcom' && (
        <React.Suspense fallback={null}>
          <WaiterHistoryHost key={draftScopeKey} getAuthHeaders={getAuthHeaders} />
        </React.Suspense>
      )}
      {/* FOOTER */}
      <footer className={"kw-footer bg-koma-page text-koma-muted border-t border-white/[0.06] py-4 text-center text-xs shrink-0 font-sans"}>
        <div className={"max-w-[1680px] mx-auto px-4 flex items-center justify-center gap-2"}>
          {portal === 'garcom' ? <KomaLogo withText size="sm" variant="auto" className="kw-footer__logo" /> : <>
            <p className={"font-serif text-sm text-emerald-700 dark:text-emerald-400 font-medium"}>{restaurantName}</p>
            <span className="h-1 w-1 rounded-full bg-zinc-700" />
            <p className="text-[10px]">Operação do salão</p>
          </>}
        </div>
      </footer>

      {/* MODAL CONTROLLER */}
      {selectedTable && (activeRole !== 'garcom' || waiterPresencialEnabled || waiterTableRows.some(row=>row.table.id===selectedTable.id)) && (() => {
        const selectedTableActiveClients = Array.from(new Set(
          selectedTableOrders.flatMap(order => {
            const arr = Array.isArray(order?.itens) ? order.itens : Array.isArray(order?.items) ? order.items : [];
            return arr
              .map(item => (item?.clienteNome || item?.cliente_nome || '').trim())
              .filter(name => name !== '' && name !== 'Consumo Geral');
          })
        ));

        // Concurrency: Waiters other than active editing drafts on this table (synced via WebSockets)
        const otherWaitersServing = Object.keys(activeDrafts[selectedTable.id] || {})
          .filter(gId => gId !== activeWaiterId)
          .map(gId => activeDrafts[selectedTable.id][gId].garcomNome);

        return (
          <FeatureErrorBoundary label="Detalhes da mesa">
            <React.Suspense fallback={null}>
              <MesaDetailsModal
                key={`${selectedTable.id}-${targetModalTabRef.current || 'default'}`}
            initialTab={targetModalTabRef.current}
            initialReadyOnly={tableFilter === 'prontas' && restauranteConfig?.perm_garcom_status !== false}
            table={selectedTable}
            orders={selectedTableOrders}
            allOrders={orders}
            draftItems={getDraftItems(selectedTable.id)}
            isSubmitting={isSubmittingMesa(selectedTable.id)}
            otherWaitersServing={otherWaitersServing}
            salonTables={salonTables}
            settings={settings}
            activeRole={activeRole}
            activeWaiterId={activeWaiterId}
            activeWaiterNome={activeWaiter.nome}
            currentTime={currentTime}
            onClose={() => {
              targetModalTabRef.current = undefined;
              setSelectedTableId(null);
            }}
            onUpdateSettings={setSettings}
            onAddToDraft={(product, qty, obs, client) => handleAddToDraft(selectedTable.id, product, qty, obs, client)}
            draftScopeKey={draftScopeKey}
            onRestoreDraftItem={(item, index) => handleRestoreDraftItem(selectedTable.id, item, index)}
            onRemoveFromDraft={(draftItemId) => handleRemoveFromDraft(selectedTable.id, draftItemId)}
            onUpdateDraftItem={(draftItemId, fields) => handleUpdateDraftItem(selectedTable.id, draftItemId, fields)}
            onEditDraftItems={(draftItemIds, fields) => handleEditDraftItems(selectedTable.id, draftItemIds, fields)}
            onSubmitDraft={(orderType) => handleSubmitDraft(selectedTable.id, orderType)}
            onTransferTable={(targetTableId) => handleTransferTable(selectedTable.id, targetTableId)}
            onTransferItem={handleTransferItem}
            onTransferItems={handleTransferItems}
            onCancelItem={handleCancelItem}
            onCloseTable={() => handleCloseTable(selectedTable.id)}
            onSettleCustomer={(customerName) => handleSettleCustomer(selectedTable.id, customerName)}
            onDeliverItem={handleDeliverItem}
            onServeLaunch={handleServeLaunch}
            historicClients={selectedTableActiveClients}
            restaurantName={restaurantName}
            onClearTableOrders={() => handleClearTableOrders(selectedTable.id)}
            onPrintReceipt={(apenasValores) => handlePrintReceipt(selectedTable.id, apenasValores)}
            onPrintKitchenLaunch={handlePrintKitchenLaunch}
            liveProdutos={liveProdutos}
            liveCategorias={liveCategorias}
            cardapio_ativo_id={cardapio_ativo_id}
            cardapios_ativos_ids={cardapios_ativos_ids}
            catalogReady={isProductsLoaded}
            restauranteConfig={restauranteConfig}
            onUpdateItemDetails={handleUpdateItemDetails}
            onMergeTables={handleMergeTables}
            onUnmergeTable={handleUnmergeTable}
          />
            </React.Suspense>
          </FeatureErrorBoundary>
        );
      })()}

    </div>
  );
}
