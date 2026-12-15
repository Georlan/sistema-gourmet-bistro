/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PostHog } from 'posthog-js';
import { resolveKomaHost } from '../domain/komaHost';
import { API_BASE_URL } from '../config/api';
import { enrichOperationalSignal, isKnownExternalWebViewNoise, observeOperationalFetch } from './operational';
import { initWebVitals } from './webVitals';
import type {
  AnalyticsEventMap,
  AnalyticsEventName,
  OperatorIdentityTraits,
  RestaurantGroupProperties,
} from './types';

const BANNED_PII_KEYS = new Set([
  'name',
  'nome',
  'cliente_nome',
  'customer_name',
  'nome_cliente',
  'phone',
  'telefone',
  'celular',
  'whatsapp',
  'cliente_telefone',
  'customer_phone',
  'telefone_cliente',
  'email',
  'cliente_email',
  'customer_email',
  'address',
  'endereco',
  'endereco_entrega',
  'cep',
  'bairro',
  'complemento',
  'rua',
  'cpf',
  'cpf_cliente',
  'cnpj',
  'documento',
  'document',
  'document_number',
  'cliente_id',
  'customer_id',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'recovery_token',
  'invite_token',
  'signup_token',
  'delivery_token',
  'customer_token',
  'agent_token',
  'password',
  'senha',
  'secret',
  'secret_key',
  'api_key',
  'apikey',
  'bearer',
  'authorization',
  'cookie',
  'chave_pix',
  'pix_key',
  'link_publico',
]);

const INLINE_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const INLINE_BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{12,}/gi;
const INLINE_CPF_RE = /\b\d{3}\.?\d{3}\.?\d{3}[-\s]?\d{2}\b/g;
const INLINE_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const INLINE_PHONE_RE = /(?:\+?55\s*)?(?:\(?\d{2}\)?[\s.-]?)?9?\d{4}[-\s]\d{4}\b|\b(?:\+?55)?\d{2}9\d{8}\b/g;
const INLINE_SENSITIVE_QUERY_RE = /([?&])(token|access_token|refresh_token|telefone|phone|email|cpf|cnpj|key|secret|password|senha)=([^&\s"']+)/gi;

function sanitizeStringValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (/^https?:\/\//i.test(value)) {
    return cleanUrl(value);
  }
  let sanitized = value;
  if (sanitized.startsWith('/')) {
    sanitized = cleanCapabilityPath(sanitized);
  }
  sanitized = sanitized
    .replace(INLINE_JWT_RE, '[TOKEN_REDACTED]')
    .replace(INLINE_BEARER_RE, 'Bearer [TOKEN_REDACTED]')
    .replace(INLINE_SENSITIVE_QUERY_RE, '$1$2=[REDACTED]')
    .replace(INLINE_CPF_RE, '[CPF_REDACTED]')
    .replace(INLINE_EMAIL_RE, '[EMAIL_REDACTED]')
    .replace(INLINE_PHONE_RE, '[TELEFONE_REDACTED]');
  return sanitized;
}

function sanitizeProperties<T extends Record<string, any>>(props?: T, depth = 0): Record<string, any> {
  if (!props || typeof props !== 'object') return {};
  if (depth > 8) return {};
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(props)) {
    const lowerKey = key.toLowerCase();
    if (BANNED_PII_KEYS.has(lowerKey)) {
      continue;
    }
    if (val !== undefined && typeof val !== 'function') {
      if (Array.isArray(val)) {
        clean[key] = val.map(item => item && typeof item === 'object'
          ? sanitizeProperties(item, depth + 1) : sanitizeStringValue(item));
      } else if (val && typeof val === 'object') {
        clean[key] = sanitizeProperties(val, depth + 1);
      } else {
        clean[key] = lowerKey === '$pathname' && typeof val === 'string'
          ? cleanCapabilityPath(val)
          : sanitizeStringValue(val);
      }
    }
  }
  return clean;
}

/** SDK transport needs its configured public project key; business/tenant tokens stay stripped. */
export function sanitizePostHogProperties(properties: Record<string, any> | undefined, projectToken: string): Record<string, any> {
  return { ...sanitizeProperties(properties), token: projectToken };
}

function cleanCapabilityPath(path: string): string {
  return path
    .split(/[?#]/, 1)[0]
    .replace(
      /\/(acompanhar|ativar|recuperar-senha|confirmar-cadastro|aceitar-contrato|entregador|motoboy)(?:\/[^/]+)+/g,
      '/$1/:id',
    );
}

function cleanUrl(value: unknown): unknown {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    url.username = '';
    url.password = '';
    url.pathname = cleanCapabilityPath(url.pathname);
    return url.toString();
  } catch {
    return '[invalid URL]';
  }
}

export type AnalyticsHealthStatus = 'uninitialized' | 'disabled_unconfigured' | 'active' | 'unavailable';

export interface AnalyticsHealthSnapshot {
  status: AnalyticsHealthStatus;
  active: boolean;
  reason: string | null;
  last_error_at: number | null;
  capture_failures: number;
  dropped_events: number;
  queued_events: number;
}

const MAX_PENDING_EVENTS_QUEUE = 100;

let posthogInstance: any = null;
let initialized = false;
let analyticsActive = false;
let initPromise: Promise<boolean> | null = null;
let analyticsStatus: AnalyticsHealthStatus = 'uninitialized';
let analyticsFailureReason: string | null = null;
let analyticsLastErrorAt: number | null = null;
let captureFailures = 0;
let droppedEvents = 0;

const pendingEventsQueue: Array<{
  type: 'capture' | 'identify' | 'group' | 'reset';
  event?: string;
  properties?: Record<string, any>;
  distinctId?: string;
  groupType?: string;
  groupKey?: string;
}> = [];

function enqueuePendingEvent(item: (typeof pendingEventsQueue)[number]) {
  if (pendingEventsQueue.length >= MAX_PENDING_EVENTS_QUEUE) {
    pendingEventsQueue.shift();
    droppedEvents += 1;
  }
  pendingEventsQueue.push(item);
}

function recordAnalyticsFailure(reason: string, statusOverride?: AnalyticsHealthStatus) {
  if (statusOverride) {
    analyticsStatus = statusOverride;
  }
  analyticsFailureReason = reason;
  analyticsLastErrorAt = Date.now();
  captureFailures += 1;
}

export function getAnalyticsHealth(): AnalyticsHealthSnapshot {
  return {
    status: analyticsStatus,
    active: analyticsActive,
    reason: analyticsFailureReason,
    last_error_at: analyticsLastErrorAt,
    capture_failures: captureFailures,
    dropped_events: droppedEvents,
    queued_events: pendingEventsQueue.length,
  };
}

export function resetAnalyticsRuntimeForTests(): void {
  posthogInstance = null;
  initialized = false;
  analyticsActive = false;
  initPromise = null;
  analyticsStatus = 'uninitialized';
  analyticsFailureReason = null;
  analyticsLastErrorAt = null;
  captureFailures = 0;
  droppedEvents = 0;
  pendingEventsQueue.length = 0;
  lastOperationalScreen = '';
}

declare global {
  interface Window {
    __KOMA_ANALYTICS_EVENTS__?: Array<{ event: string; properties: Record<string, any>; timestamp: number }>;
  }
}

function recordDebugEvent(event: string, properties: Record<string, any>) {
  const target: any = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  if (target) {
    if (!target.__KOMA_ANALYTICS_EVENTS__) {
      target.__KOMA_ANALYTICS_EVENTS__ = [];
    }
    target.__KOMA_ANALYTICS_EVENTS__.push({
      event,
      properties,
      timestamp: Date.now(),
    });
    if (target.__KOMA_ANALYTICS_EVENTS__.length > 100) target.__KOMA_ANALYTICS_EVENTS__.splice(0, target.__KOMA_ANALYTICS_EVENTS__.length - 100);
  }
}

function flushPendingQueue() {
  if (!posthogInstance || !analyticsActive) return;
  while (pendingEventsQueue.length > 0) {
    const item = pendingEventsQueue.shift()!;
    try {
      if (item.type === 'capture' && item.event) {
        posthogInstance.capture(item.event, item.properties);
      } else if (item.type === 'identify' && item.distinctId) {
        posthogInstance.identify(item.distinctId, item.properties);
      } else if (item.type === 'group' && item.groupType && item.groupKey) {
        posthogInstance.group(item.groupType, item.groupKey, item.properties);
      } else if (item.type === 'reset') {
        posthogInstance.reset();
      }
    } catch (err) {
      captureFailures += 1;
      analyticsFailureReason = 'pending_flush_failed';
      analyticsLastErrorAt = Date.now();
      console.warn('[analytics] Falha ao processar evento pendente:', err);
    }
  }
}

function getOrCreateTabDistinctId(): string {
  const storageKey = 'koma_analytics_tab_id';
  try {
    const existing = window.sessionStorage.getItem(storageKey)?.trim();
    if (existing) return existing;
    const generated = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `koma-tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(storageKey, generated);
    return generated;
  } catch {
    return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `koma-tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function initAnalytics(): Promise<boolean> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (initialized) return analyticsActive;
    initialized = true;

    if (typeof window === 'undefined') {
      analyticsActive = false;
      analyticsStatus = 'disabled_unconfigured';
      analyticsFailureReason = 'non_browser_environment';
      pendingEventsQueue.length = 0;
      return false;
    }

    const projectToken = (import.meta.env?.VITE_POSTHOG_PROJECT_TOKEN || '').trim();
    // Temporary compatibility with the misspelled Cloudflare Pages env var.
    const host = (import.meta.env?.VITE_POSTHOG_HOST || import.meta.env?.VITE_POSTHOG_HOS || 'https://us.i.posthog.com').trim();

    if (!projectToken) {
      analyticsActive = false;
      analyticsStatus = 'disabled_unconfigured';
      analyticsFailureReason = 'missing_project_token';
      pendingEventsQueue.length = 0;
      return false;
    }

    try {
      // Bundle the error observer locally; never inject remote scripts under script-src 'self'.
      const [mod] = await Promise.all([
        import('posthog-js/no-external'),
        import('posthog-js/dist/exception-autocapture'),
      ]);
      const posthog = (mod.default ?? mod) as PostHog;
      const isOperationalSurface = ['caixa', 'garcom', 'entregador'].includes(resolveKomaHost().surface);
      posthog.init(projectToken, {
        api_host: host,
        // Desabilita Session Replay por padrão
        disable_session_recording: true,
        enable_recording_console_log: false,
        // Desabilita autocapture indiscriminado de cliques/DOM; usamos analytics de produto explícito
        autocapture: false,
        // Não cria visualizações de página sintéticas em rotas SPA internas
        capture_pageview: false,
        capture_exceptions: {
          capture_unhandled_errors: true,
          capture_unhandled_rejections: true,
          capture_console_errors: false,
        },
        before_send: event => {
          if (isKnownExternalWebViewNoise(event)) return null;
          if (event?.properties) event.properties = sanitizePostHogProperties(event.properties, projectToken);
          return event;
        },
        // Desabilita endpoint /decide e injeção remota de scripts (toolbar/surveys/flags) em conformidade com CSP
        advanced_disable_decide: true,
        // Permite ingestão de sessões automatizadas e testes de navegador (Headless/WebDriver)
        opt_out_useragent_filter: true,
        persistence: 'localStorage+cookie',
        // Operator accounts coexist in tabs; never restore or reset a shared identity.
        disable_persistence: ['caixa', 'garcom', 'entregador'].includes(resolveKomaHost().surface),
        ...(isOperationalSurface ? { bootstrap: { distinctID: getOrCreateTabDistinctId() } } : {}),
      });
      posthog.register({
        frontend_build_sha: import.meta.env.VITE_BUILD_SHA || 'unknown',
        frontend_build_time: import.meta.env.VITE_BUILD_TIME || 'unknown',
      });

      posthogInstance = posthog;
      analyticsActive = true;
      analyticsStatus = 'active';
      analyticsFailureReason = null;
      window.fetch = observeOperationalFetch(window.fetch.bind(window), new URL(API_BASE_URL, window.location.href).origin,
        window.location.href, signal => trackAnalyticsEvent('operational_api_signal', enrichOperationalSignal(signal, resolveKomaHost().surface)));
      flushPendingQueue();
      initWebVitals(metric => trackAnalyticsEvent('web_vitals_metric', {
        metric_name: metric.name,
        value: metric.value,
        rating: metric.rating,
        surface: resolveKomaHost().surface,
      }));
      return true;
    } catch (error) {
      console.warn('[analytics] Falha ao inicializar PostHog:', error);
      analyticsActive = false;
      analyticsStatus = 'unavailable';
      analyticsFailureReason = 'sdk_init_failed';
      analyticsLastErrorAt = Date.now();
      pendingEventsQueue.length = 0;
      return false;
    }
  })();

  return initPromise;
}

export function isAnalyticsActive(): boolean {
  return analyticsActive;
}

export function getPostHogInstance() {
  return posthogInstance;
}

let lastOperationalScreen = '';
export function trackOperationalAction(action: 'cashier_navigation' | 'signup_checkout', target: string, outcome: 'requested' | 'succeeded' | 'failed' | 'blocked' = 'requested'): void {
  if (!/^[a-z_]{1,48}$/.test(target)) return;
  trackAnalyticsEvent('operational_action', { action, target, outcome });
}

export function trackOperationalScreen(screen: string, subScreen: string): void {
  // Navigation identifiers are code-owned enum values, never labels or customer input.
  if (![screen, subScreen].every(value => /^[a-z_]{0,48}$/.test(value))) return;
  const key = `${screen}:${subScreen}`;
  if (key === lastOperationalScreen) return;
  lastOperationalScreen = key;
  try { posthogInstance?.register({ operational_screen: screen, operational_sub_screen: subScreen }); } catch { /* optional */ }
  trackAnalyticsEvent('operational_screen_viewed', { screen, sub_screen: subScreen, surface: 'cashier' });
}

export function trackAnalyticsEvent<E extends AnalyticsEventName>(
  event: E,
  properties: AnalyticsEventMap[E],
): void {
  const sanitized = sanitizeProperties(properties);
  recordDebugEvent(event, sanitized);

  if (posthogInstance && analyticsActive) {
    try {
      posthogInstance.capture(event, sanitized);
    } catch (error) {
      recordAnalyticsFailure('capture_failed');
      console.warn(`[analytics] Falha ao enviar evento ${event}:`, error);
    }
  } else if (!initialized) {
    enqueuePendingEvent({
      type: 'capture',
      event,
      properties: sanitized,
    });
  }
}

/**
 * Identifica o operador autenticado e associa ao grupo do restaurante/tenant.
 * Não envia PII (como e-mail, senha ou CPF); envia apenas papel operacional e tenant.
 */
export function identifyOperator(
  user: OperatorIdentityTraits,
  options?: { restaurantName?: string },
): void {
  if (!user || user.id == null) return;

  const distinctId = `operator_${user.id}`;
  const traits = sanitizeProperties({
    role: user.role || user.cargo || 'operador',
    cargo: user.cargo || undefined,
    restaurante_id: user.restaurante_id,
  });

  recordDebugEvent('$identify', { distinctId, ...traits });

  if (posthogInstance && analyticsActive) {
    try {
      posthogInstance.identify(distinctId, traits);
    } catch (error) {
      recordAnalyticsFailure('identify_failed');
      console.warn('[analytics] Falha ao identificar operador:', error);
    }
  } else if (!initialized) {
    enqueuePendingEvent({
      type: 'identify',
      distinctId,
      properties: traits,
    });
  }

  if (user.restaurante_id && Number.isInteger(Number(user.restaurante_id))) {
    setRestaurantGroup(user.restaurante_id, {
      restaurant_id: user.restaurante_id,
      restaurant_name: options?.restaurantName,
    });
  }
}

/**
 * Associa o contexto atual de analytics ao grupo de restaurante (multi-tenant isolation).
 */
export function setRestaurantGroup(
  restaurantId: number | string,
  properties?: RestaurantGroupProperties,
): void {
  const groupKey = String(restaurantId);
  const restaurantName = properties?.restaurant_name || properties?.name;
  const groupProps = sanitizeProperties({
    restaurant_id: Number(restaurantId) || restaurantId,
    ...(restaurantName ? { restaurant_name: restaurantName } : {}),
  });

  recordDebugEvent('$group', { group_type: 'restaurant', group_key: groupKey, ...groupProps });

  if (posthogInstance && analyticsActive) {
    try {
      posthogInstance.group('restaurant', groupKey, groupProps);
    } catch (error) {
      recordAnalyticsFailure('group_failed');
      console.warn('[analytics] Falha ao definir grupo de restaurante:', error);
    }
  } else if (!initialized) {
    enqueuePendingEvent({
      type: 'group',
      groupType: 'restaurant',
      groupKey,
      properties: groupProps,
    });
  }
}

/**
 * Limpa a identidade do usuário e a associação ao tenant ao deslogar ou trocar de sessão.
 */
export function resetAnalytics(): void {
  lastOperationalScreen = '';
  try {
    posthogInstance?.unregister('operational_screen');
    posthogInstance?.unregister('operational_sub_screen');
  } catch { /* optional */ }
  recordDebugEvent('$reset', {});

  if (posthogInstance && analyticsActive) {
    try {
      posthogInstance.reset();
    } catch (error) {
      recordAnalyticsFailure('reset_failed');
      console.warn('[analytics] Falha ao reiniciar contexto de analytics:', error);
    }
  } else if (!initialized) {
    enqueuePendingEvent({
      type: 'reset',
    });
  }
}

/**
 * Captura exceções não tratadas de forma segura.
 */
export function captureAnalyticsException(
  error: unknown,
  context?: Record<string, unknown>,
): void {
  if (!analyticsActive || !posthogInstance) return;

  try {
    const cleanContext = sanitizeProperties(context);
    posthogInstance.captureException(error, cleanContext);
  } catch (captureError) {
    console.warn('[analytics] Falha ao registrar exceção:', captureError);
  }
}
