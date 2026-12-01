/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type KomaSurface =
  | 'landing'
  | 'central'
  | 'public'
  | 'caixa'
  | 'garcom'
  | 'entregador'
  | 'acompanhar'
  | 'ativar'
  | 'aceitar-contrato';

export interface ResolvedKomaHost {
  kind: 'landing' | 'central' | 'tenant' | 'generic';
  surface: KomaSurface;
  tenantSlug: string | null;
  rawHostname: string;
}

export const KOMA_OPERATIONAL_APP_HOST = 'app.komafood.com.br';
export const KOMA_OPERATIONAL_APP_URL = `https://${KOMA_OPERATIONAL_APP_HOST}/`;
const previewHost = String(import.meta.env?.VITE_KOMA_BROWSER_SESSION_QA_HOST || '').toLowerCase();
const previewApi = String(import.meta.env?.VITE_API_URL || '');
export const KOMA_OPERATOR_QA_HOST = import.meta.env?.VITE_KOMA_BROWSER_SESSION_PILOT === '1'
  && /^[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev$/.test(previewHost)
  && /^https:\/\/[a-z0-9.-]+\/?$/i.test(previewApi)
  && !/sistema-gourmet-bistro-production\.up\.railway\.app/i.test(previewApi) ? previewHost : '';


export const RESERVED_SUBDOMAINS = new Set([
  'www',
  'central',
  'admin',
  'superadmin',
  'super-admin',
  'api',
  'app',
  'static',
  'assets',
  'mail',
  'smtp',
  'cardapio',
  'sistema-gourmet-bistro',
]);

const KNOWN_PLATFORM_ROOTS = [
  'komafood.com.br',
  'pages.dev',
  'railway.app',
  'up.railway.app',
  'vercel.app',
  'netlify.app',
  'github.io',
];

export function isOperationalAppHost(
  hostname: string = typeof window !== 'undefined' ? window.location.hostname : '',
): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === KOMA_OPERATIONAL_APP_HOST || Boolean(KOMA_OPERATOR_QA_HOST && normalized === KOMA_OPERATOR_QA_HOST);
}


export function isCentralSupportOperationalBridge(
  hostname: string = typeof window !== 'undefined' ? window.location.hostname : '',
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '',
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): boolean {
  const cleanHost = hostname.trim().toLowerCase();
  const params = new URLSearchParams(search);
  const viewParam = params.get('view')?.toLowerCase() || '';
  const isCentralHost = cleanHost === 'central.komafood.com.br' || cleanHost.startsWith('central.');

  return isCentralHost
    && pathname === '/'
    && params.get('support') === '1'
    && (viewParam === 'caixa' || viewParam === 'gerencia');
}

/**
 * Decompõe um subdomínio de primeiro nível nos componentes tenantSlug e superfície operacional.
 * Faz matching right-to-left para suportar slugs compostos com hífen (ex: "bar-do-sol-caixa").
 * Os sufixos operacionais continuam aceitos como compatibilidade de links antigos,
 * mas novos links de equipe são sempre gerados para app.komafood.com.br.
 */
export function parseTenantSubdomain(subdomain: string): { slug: string; surface: KomaSurface } | null {
  const clean = subdomain.trim().toLowerCase();
  if (!clean || RESERVED_SUBDOMAINS.has(clean)) {
    return null;
  }

  const suffixes: Array<{ suffix: string; surface: KomaSurface }> = [
    { suffix: '-caixa', surface: 'caixa' },
    { suffix: '-gerencia', surface: 'caixa' },
    { suffix: '-garcom', surface: 'garcom' },
    { suffix: '-salao', surface: 'garcom' },
    { suffix: '-entregador', surface: 'entregador' },
    { suffix: '-motoboy', surface: 'entregador' },
  ];

  for (const { suffix, surface } of suffixes) {
    if (clean.endsWith(suffix)) {
      const slug = clean.slice(0, -suffix.length);
      if (slug.length >= 2) {
        return { slug, surface };
      }
    }
  }

  // Sem sufixo operacional: é o cardápio público do restaurante.
  return { slug: clean, surface: 'public' };
}

/**
 * Resolve o papel da aplicação baseado no hostname, pathname e parâmetros da URL.
 * Invariantes principais:
 * - komafood.com.br puro é a Landing Page;
 * - central.komafood.com.br é o Super Admin;
 * - app.komafood.com.br é a entrada operacional sem tenant na URL;
 * - subdomínios de tenant sem sufixo continuam sendo o cardápio público.
 */
export function resolveKomaHost(
  hostname: string = typeof window !== 'undefined' ? window.location.hostname : '',
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '',
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): ResolvedKomaHost {
  const cleanHost = hostname.trim().toLowerCase();
  const params = new URLSearchParams(search);
  const viewParam = params.get('view')?.toLowerCase() || '';
  const isExplicitPublicRoute = pathname.startsWith('/cardapio')
    || pathname.startsWith('/c/')
    || viewParam === 'cardapio';
  const isSupportOperationalBridge = isCentralSupportOperationalBridge(
    cleanHost,
    pathname,
    search,
  );

  // 1. Central / SuperAdmin exclusivo, salvo pela ponte efêmera de suporte
  // criada pelo próprio Super Admin na mesma origem.
  if (
    (
      cleanHost === 'central.komafood.com.br'
      || cleanHost.startsWith('central.')
    )
    && !isSupportOperationalBridge
    || pathname.startsWith('/super-admin')
  ) {
    return {
      kind: 'central',
      surface: 'central',
      tenantSlug: null,
      rawHostname: cleanHost,
    };
  }

  if (pathname.startsWith('/aceitar-contrato') || viewParam === 'aceitar-contrato') {
    return {
      kind: 'generic',
      surface: 'aceitar-contrato',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  // 2. Rotas explícitas de utilitários operacionais.
  if (pathname.startsWith('/ativar') || viewParam === 'ativar') {
    return {
      kind: 'generic',
      surface: 'ativar',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  if (pathname.startsWith('/acompanhar') || viewParam === 'acompanhar') {
    return {
      kind: 'generic',
      surface: 'acompanhar',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  if (pathname.startsWith('/entregador') || viewParam === 'entregador') {
    return {
      kind: 'generic',
      surface: 'entregador',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  // 3. Pontes operacionais explícitas. Devem vencer o fallback da landing em
  // localhost/preview para manter os links legados de equipe utilizáveis.
  if (viewParam === 'caixa' || viewParam === 'gerencia') {
    return {
      kind: 'generic',
      surface: 'caixa',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  if (viewParam === 'garcom' || viewParam === 'salao') {
    return {
      kind: 'generic',
      surface: 'garcom',
      tenantSlug: params.get('slug') || null,
      rawHostname: cleanHost,
    };
  }

  // 4. Landing page oficial.
  const isApexLandingDomain = cleanHost === 'komafood.com.br'
    || cleanHost === 'www.komafood.com.br'
    || cleanHost.endsWith('.pages.dev')
    || cleanHost === 'localhost'
    || cleanHost === '127.0.0.1';
  const isExplicitLandingRoute = pathname.startsWith('/landing') || viewParam === 'landing';
  const isLandingHomeOrPlans = pathname === '/' || pathname === '/planos' || pathname === '/planos/';

  if (isExplicitLandingRoute || (isApexLandingDomain && isLandingHomeOrPlans && !isExplicitPublicRoute)) {
    return {
      kind: 'landing',
      surface: 'landing',
      tenantSlug: null,
      rawHostname: cleanHost,
    };
  }

  // 5. Entrada operacional única. Rotas públicas explícitas continuam soberanas.
  if (isOperationalAppHost(cleanHost) && !isExplicitPublicRoute) {
    return {
      kind: 'generic',
      surface: viewParam === 'caixa' || viewParam === 'gerencia' ? 'caixa' : 'garcom',
      tenantSlug: null,
      rawHostname: cleanHost,
    };
  }

  // 6. Subdomínios do komafood.com.br. Sufixos operacionais são compatibilidade legada.
  if (cleanHost.endsWith('.komafood.com.br')) {
    const sub = cleanHost.replace(/\.komafood\.com\.br$/, '');
    const parsed = parseTenantSubdomain(sub);
    if (parsed) {
      return {
        kind: 'tenant',
        surface: parsed.surface,
        tenantSlug: parsed.slug,
        rawHostname: cleanHost,
      };
    }
  }

  // 7. Suporte a subdomínios locais para testes.
  if (cleanHost.endsWith('.localhost')) {
    const sub = cleanHost.replace(/\.localhost$/, '');
    const parsed = parseTenantSubdomain(sub);
    if (parsed) {
      return {
        kind: 'tenant',
        surface: parsed.surface,
        tenantSlug: parsed.slug,
        rawHostname: cleanHost,
      };
    }
  }

  // 8. Ambientes de hospedagem compartilhada.
  const isPlatformHost = KNOWN_PLATFORM_ROOTS.some((root) => cleanHost.endsWith(root));
  const parts = cleanHost.split('.');

  if (
    parts.length > 2 &&
    !isPlatformHost &&
    !cleanHost.includes('localhost') &&
    !cleanHost.includes('127.0.0.1')
  ) {
    const parsed = parseTenantSubdomain(parts[0]);
    if (parsed) {
      return {
        kind: 'tenant',
        surface: parsed.surface,
        tenantSlug: parsed.slug,
        rawHostname: cleanHost,
      };
    }
  }

  // 9. Fallback por path/search (ex: /cardapio, /c/:slug, ?slug=...).
  const pathParts = pathname.split('/').filter(Boolean);
  let resolvedSlugFromPath: string | null = null;
  if (pathParts[0] === 'c' && pathParts[1]) {
    resolvedSlugFromPath = pathParts[1];
  } else if (params.get('slug')) {
    resolvedSlugFromPath = params.get('slug');
  }

  if (isExplicitPublicRoute) {
    return {
      kind: resolvedSlugFromPath ? 'tenant' : 'generic',
      surface: 'public',
      tenantSlug: resolvedSlugFromPath,
      rawHostname: cleanHost,
    };
  }

  if (viewParam === 'caixa' || viewParam === 'gerencia') {
    return {
      kind: resolvedSlugFromPath ? 'tenant' : 'generic',
      surface: 'caixa',
      tenantSlug: resolvedSlugFromPath,
      rawHostname: cleanHost,
    };
  }

  // Fallback padrão: ambiente operacional garçom.
  return {
    kind: resolvedSlugFromPath ? 'tenant' : 'generic',
    surface: 'garcom',
    tenantSlug: resolvedSlugFromPath,
    rawHostname: cleanHost,
  };
}

/** Helpers canônicos de construção de URLs. */
export function getTenantPublicMenuUrl(slug: string): string {
  const clean = slug.trim().toLowerCase();
  return `https://${clean}.komafood.com.br/`;
}

export function getOperationalAppUrl(): string {
  return KOMA_OPERATIONAL_APP_URL;
}

/** @deprecated Use getOperationalAppUrl. Mantido para consumidores antigos. */
export function getTenantCaixaUrl(_slug: string): string {
  return getOperationalAppUrl();
}

/** @deprecated Use getOperationalAppUrl. Mantido para consumidores antigos. */
export function getTenantGarcomUrl(_slug: string): string {
  return getOperationalAppUrl();
}

export function getTenantEntregadorUrl(slug: string): string {
  const clean = slug.trim().toLowerCase();
  return `https://${clean}-entregador.komafood.com.br/`;
}
