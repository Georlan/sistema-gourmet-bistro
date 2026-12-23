import { resolveKomaHost } from '../domain/komaHost';
import { captureQaTokenFromUrl, getQaToken } from './qaSession';

export interface PublicMenuPayload {
  restaurante: Record<string, any>;
  categorias: Array<Record<string, any>>;
  produtos: Array<Record<string, any>>;
  produtos_promocionais?: Array<Record<string, any>>;
  promocoes?: Array<Record<string, any>>;
  promocao_composicao_explicita?: boolean;
  modo_homologacao_qa?: boolean;
}

type CacheEntry = {
  expiresAt: number;
  payload: PublicMenuPayload;
};

const PUBLIC_MENU_TTL_MS = 10_000;
const inFlightRequests = new Map<string, { promise: Promise<PublicMenuPayload>; controller: AbortController }>();
const recentResults = new Map<string, CacheEntry>();
const lastLoadDurationMs = new Map<string, number>();

function buildKey(apiBaseUrl: string, identifier: string): string {
  return `${apiBaseUrl}\u0000${identifier.trim().toLowerCase()}`;
}

export function getPublicMenuLoadDurationMs(apiBaseUrl: string, identifier: string): number | null {
  const cleanIdentifier = String(identifier || '').trim();
  if (!cleanIdentifier) return null;
  return lastLoadDurationMs.get(buildKey(apiBaseUrl, cleanIdentifier)) ?? null;
}

export function getPublicMenuIdentifier(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const restaurantId = params.get('restaurant_id') || params.get('restaurante_id');
  if (restaurantId) return restaurantId;

  const resolved = resolveKomaHost();
  if (resolved.tenantSlug) return resolved.tenantSlug;

  const slug = params.get('slug');
  if (slug) return slug;

  return null;
}

export function clearPublicMenuCache(): void {
  for (const { controller } of inFlightRequests.values()) controller.abort();
  inFlightRequests.clear();
  recentResults.clear();
  lastLoadDurationMs.clear();
}

export function fetchPublicMenu({
  apiBaseUrl,
  identifier,
  force = false,
}: {
  apiBaseUrl: string;
  identifier: string;
  force?: boolean;
}): Promise<PublicMenuPayload> {
  const cleanIdentifier = String(identifier || '').trim();
  if (!cleanIdentifier) {
    return Promise.reject(new Error('CARDAPIO_NOT_FOUND'));
  }

  const qaToken = captureQaTokenFromUrl() || getQaToken();
  const key = buildKey(apiBaseUrl, `${cleanIdentifier}${qaToken ? ':qa' : ''}`);
  const now = Date.now();

  if (force || qaToken) {
    recentResults.delete(key);
  } else {
    const cached = recentResults.get(key);
    if (cached && cached.expiresAt > now) {
      return Promise.resolve(cached.payload);
    }
  }

  let flight = inFlightRequests.get(key)?.promise;
  if (!flight) {
    const isNumericIdentifier = /^\d+$/.test(cleanIdentifier);
    const query = new URLSearchParams(
      isNumericIdentifier ? { restaurante_id: cleanIdentifier } : { slug: cleanIdentifier },
    );
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    flight = (async () => {
      const response = await fetch(
        `${apiBaseUrl}/api/cardapio-digital/public?${query.toString()}`,
        {
          cache: 'no-store',
          signal: controller.signal,
          ...(qaToken ? { headers: { 'X-Koma-QA-Token': qaToken } } : {}),
        },
      );
      if (response.status === 404) throw new Error('CARDAPIO_NOT_FOUND');
      if (!response.ok) throw new Error(`CARDAPIO_HTTP_${response.status}`);

      const payload = (await response.json()) as PublicMenuPayload;
      if (
        !payload?.restaurante
        || !Array.isArray(payload.categorias)
        || !Array.isArray(payload.produtos)
      ) {
        throw new Error('CARDAPIO_INVALID_RESPONSE');
      }

      // An invalidated response may finish parsing after a QA session closes.
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const elapsed = Math.max(
        0,
        Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
      );
      lastLoadDurationMs.set(key, elapsed);
      recentResults.set(key, {
        expiresAt: Date.now() + PUBLIC_MENU_TTL_MS,
        payload,
      });
      return payload;
    })().finally(() => {
      clearTimeout(timer);
      if (inFlightRequests.get(key)?.promise === flight) {
        inFlightRequests.delete(key);
      }
    });
    inFlightRequests.set(key, { promise: flight, controller });
  }

  return flight;
}
