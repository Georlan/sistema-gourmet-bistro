(function () {
  var pathname = window.location.pathname;
  var hostname = window.location.hostname.toLowerCase();
  var isOperationalAppHost = hostname === 'app.komafood.com.br';

  // Corrige atalhos PWA antigos, instalados com start_url=/cardapio.
  // Redireciona somente a entrada sem identificador; links reais de cardápio
  // com restaurante_id, slug ou hash continuam intactos.
  if (
    isOperationalAppHost
    && (pathname === '/cardapio' || pathname === '/cardapio/')
    && !window.location.search
    && !window.location.hash
  ) {
    window.history.replaceState(window.history.state, '', '/');
    pathname = '/';
  }

  var params = new URLSearchParams(window.location.search);
  var parts = hostname.split('.');
  var ignoredSubdomains = ['www', 'localhost', 'sistema-gourmet-bistro', 'komafood'];
  var isIpAddress = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.indexOf(':') !== -1;
  var isPlatformHost = hostname.endsWith('.pages.dev')
    || hostname === 'komafood.com.br'
    || hostname === 'www.komafood.com.br'
    || hostname.endsWith('.railway.app')
    || hostname.endsWith('.up.railway.app')
    || hostname.endsWith('.vercel.app')
    || hostname.endsWith('.netlify.app')
    || hostname.endsWith('.github.io');
  var isPublicMenuRoute = pathname.indexOf('/cardapio') === 0
    || pathname.indexOf('/c/') === 0
    || params.get('view') === 'cardapio'
    || (
      parts.length > 2
      && ignoredSubdomains.indexOf(parts[0]) === -1
      && parts[0].indexOf('ais-dev') !== 0
      && parts[0].indexOf('ais-pre') !== 0
      && !isIpAddress
      && !isPlatformHost
      && !isOperationalAppHost
    );

  // Avoid a render-blocking third-party stylesheet on slow menu connections.
  var fonts = document.getElementById('koma-fonts');
  if (fonts) {
    if (isPublicMenuRoute && !fonts.sheet) {
      fonts.addEventListener('load', function () { fonts.media = 'all'; }, { once: true });
    } else {
      fonts.media = 'all';
    }
  }

  // O mesmo origin atende duas superfícies instaláveis diferentes. O manifesto
  // operacional sempre inicia na raiz; o cardápio público preserva o manifesto
  // de pedidos para não transformar um atalho da equipe em /cardapio.
  var manifestLink = document.getElementById('koma-manifest');
  if (manifestLink) {
    manifestLink.href = isPublicMenuRoute
      ? '/manifest.webmanifest'
      : '/manifest-operational.webmanifest';
  }

  var isPublicCommercialOrNeutralRoute = hostname === 'komafood.com.br'
    || hostname === 'www.komafood.com.br'
    || pathname === '/planos'
    || pathname === '/planos/'
    || pathname.indexOf('/landing') === 0
    || pathname.indexOf('/legal') === 0
    || pathname.indexOf('/comecar') === 0
    || pathname.indexOf('/contratar') === 0
    || pathname.indexOf('/aceitar-contrato') === 0
    || pathname.indexOf('/recuperar-senha') === 0
    || pathname.indexOf('/confirmar-cadastro') === 0
    || pathname.indexOf('/siaratech') === 0
    || pathname.indexOf('/cearatech') === 0;

  // Cardápio público e superfícies comerciais/neutras iniciam sempre em dark.
  if (isPublicMenuRoute || isPublicCommercialOrNeutralRoute) {
    document.documentElement.setAttribute('data-koma-theme', 'dark');
    return;
  }

  function safeSessionGet(key) {
    try {
      return window.sessionStorage ? window.sessionStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }

  function parsePositiveInt(value) {
    return typeof value === 'number' && isFinite(value) && value > 0 && Math.floor(value) === value
      ? value
      : null;
  }

  function decodeJwtPayload(token) {
    if (typeof token !== 'string') return null;
    try {
      var segments = token.split('.');
      if (segments.length < 2 || !segments[1]) return null;
      var normalized = segments[1].replace(/-/g, '+').replace(/_/g, '/');
      while (normalized.length % 4 !== 0) normalized += '=';
      var decoded = window.atob ? window.atob(normalized) : (typeof atob === 'function' ? atob(normalized) : null);
      if (!decoded) return null;
      var payload = JSON.parse(decoded);
      if (!payload || typeof payload !== 'object') return null;
      return payload;
    } catch (_) {
      return null;
    }
  }

  function isJwtExpired(payload) {
    return Boolean(
      payload
      && typeof payload.exp === 'number'
      && isFinite(payload.exp)
      && payload.exp > 0
      && Date.now() >= payload.exp * 1000
    );
  }

  function resolveScopedStorageKey() {
    if (pathname.indexOf('/super-admin') === 0 || Boolean(safeSessionGet('koma_support_session'))) {
      return '@koma:theme:v2:super-admin';
    }

    if (pathname.indexOf('/entregador') === 0) {
      var courierToken = safeSessionGet('koma_entregador_session_token');
      if (!courierToken) return null;
      var courierPayload = decodeJwtPayload(courierToken);
      if (!courierPayload || isJwtExpired(courierPayload)) return null;
      var courierTenantId = parsePositiveInt(courierPayload.restaurante_id);
      return courierTenantId ? '@koma:theme:v2:entregador:' + courierTenantId : null;
    }

    if (pathname.indexOf('/smartpos') === 0) {
      var rawSmartPos = safeSessionGet('koma_smartpos_session');
      if (!rawSmartPos) return null;
      try {
        var smartPosSession = JSON.parse(rawSmartPos);
        if (!smartPosSession || typeof smartPosSession.token !== 'string' || !smartPosSession.token) return null;
        if (typeof smartPosSession.expiresAt === 'number' && isFinite(smartPosSession.expiresAt) && Date.now() >= smartPosSession.expiresAt) {
          return null;
        }
        var smartPosJwt = decodeJwtPayload(smartPosSession.token);
        if (isJwtExpired(smartPosJwt)) return null;
        var smartPosTenantId = parsePositiveInt(smartPosSession.user && smartPosSession.user.restaurante_id);
        return smartPosTenantId ? '@koma:theme:v2:smartpos:' + smartPosTenantId : null;
      } catch (_) {
        return null;
      }
    }

    if (safeSessionGet('koma_operational_logged_out')) {
      return null;
    }

    var portal = safeSessionGet('koma_active_operational_portal');
    if (portal !== 'caixa' && portal !== 'garcom') {
      return null;
    }

    var rawOperator = safeSessionGet('koma_operator_session_' + portal);
    if (!rawOperator) return null;
    try {
      var operatorSession = JSON.parse(rawOperator);
      if (!operatorSession || typeof operatorSession.token !== 'string' || !operatorSession.token) return null;
      var aliasKey = portal === 'garcom' ? 'koma_waiter_token' : 'koma_caixa_token';
      var aliasToken = safeSessionGet(aliasKey);
      if (aliasToken !== null && aliasToken !== operatorSession.token) return null;
      if (typeof operatorSession.expiresAt === 'number' && isFinite(operatorSession.expiresAt) && Date.now() >= operatorSession.expiresAt) {
        return null;
      }
      var operatorJwt = decodeJwtPayload(operatorSession.token);
      if (isJwtExpired(operatorJwt)) return null;
      if (String((operatorSession.user && operatorSession.user.id) || '').indexOf('support:') === 0) {
        return '@koma:theme:v2:super-admin';
      }
      var tenantId = parsePositiveInt(operatorSession.user && operatorSession.user.restaurante_id);
      return tenantId ? '@koma:theme:v2:' + portal + ':' + tenantId : null;
    } catch (_) {
      return null;
    }
  }

  var theme = 'dark';
  var storageKey = resolveScopedStorageKey();
  if (storageKey) {
    try {
      var storedTheme = window.localStorage ? window.localStorage.getItem(storageKey) : null;
      if (storedTheme === 'light' || storedTheme === 'dark') {
        theme = storedTheme;
      }
    } catch (_) {
      // localStorage pode estar indisponível por política do navegador.
    }
  }

  document.documentElement.setAttribute('data-koma-theme', theme);
})();
