/// <reference types="vite/client" />
import "./cardapio/whatsappOptOutToken";
import "./components/auth/passwordRecoveryToken";
import "./components/auth/customerRegistrationToken";
import React from "react";
import { initializeTabSessionOwnership } from "./utils/tabSessionOwnership";
import { isEnrolledOperatorBrowser } from "./utils/operatorBrowserPilotEnrollment";
import { getPersistedOperationalPortal, saveOperatorSession } from "./utils/authSession";
import { forgetInstalledOperatorSession, loadInstalledOperatorSession } from "./utils/installedOperatorSession";
import ReactDOM from "react-dom/client";
import "./index.css";
import "./components/cardapio/catalogProductCards.css";
import { KomaLoading } from "./components/app/KomaLoading";
import { initializeKomaTheme } from "./config/theme";
import { AppRecoveryBoundary } from "./components/auth/AppRecoveryBoundary";
import { installChunkRecovery, tryAutoRecoverChunkSkew } from "./utils/chunkRecovery";

const CustomerSupportWidget = React.lazy(() =>
  import("./components/app/CustomerSupportWidget").then((module) => ({
    default: module.CustomerSupportWidget,
  })),
);
const TenantSuspensionBoundary = React.lazy(
  () => import("./components/auth/TenantSuspensionBoundary"),
);
import { SupportCodeNotice } from "./components/app/SupportCodeNotice";
import { installSupportCodeObserver } from "./utils/supportCode";
import { AnalyticsProvider, initAnalytics } from "./analytics";
import { ANDROID_PRINT_HANDOFF_PATH } from "./components/printing/androidPrintLinks";
import { canonicalOperationalQuery } from "./utils/operationalCallbackParams";
import { capturePendingDeepLink, isContextualSupportPath, parseDeepLinkGoSyntax, parseSupportPath } from "./utils/deepLinkStorage";

import {
  KOMA_OPERATIONAL_APP_URL,
  isCentralSupportOperationalBridge,
  isOperationalAppHost,
  parseTenantSubdomain,
  resolveKomaHost,
} from "./domain/komaHost";

function isPublicMenuRoute(): boolean {
  const pathname = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  if (
    pathname.startsWith("/cardapio")
    || pathname.startsWith("/c/")
    || params.get("view") === "cardapio"
  ) {
    return true;
  }
  const resolved = resolveKomaHost();
  return resolved.surface === "public";
}

function isPublicCommercialRoute(): boolean {
  const pathname = window.location.pathname;
  const resolved = resolveKomaHost();
  return resolved.surface === "landing"
    || pathname === "/planos"
    || pathname === "/planos/"
    || pathname.startsWith("/landing")
    || pathname.startsWith("/legal")
    || pathname.startsWith("/comecar")
    || pathname.startsWith("/contratar")
    || (pathname.startsWith("/siaratech") || pathname.startsWith("/cearatech"));
}

function isOperationalUtilityRoute(): boolean {
  const pathname = window.location.pathname;
  return pathname === ANDROID_PRINT_HANDOFF_PATH || (pathname === "/whatsapp/avisos" || pathname === "/w/a" || pathname === "/w/c")
    || pathname === "/recuperar-senha"
    || pathname === "/confirmar-cadastro"
    || pathname.startsWith("/ferramentas/simulador-impressao")
    || pathname.startsWith("/smartpos")
    || pathname.startsWith("/ativar")
    || pathname.startsWith("/acompanhar")
    || pathname.startsWith("/entregador");
}

function hasInternalSupportSessionContext(): boolean {
  try {
    return Boolean(window.sessionStorage.getItem("koma_support_session"));
  } catch {
    return false;
  }
}

function isLocalOperationalTestRoute(): boolean {
  const hostname = window.location.hostname.trim().toLowerCase();
  if (hostname !== "127.0.0.1" && hostname !== "localhost") return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("view")?.toLowerCase() === "operacional";
}

function isCanonicalOperationalEntryRoute(): boolean {
  if (window.location.pathname.startsWith("/super-admin")) return false;
  const localOperationalTestRoute = isLocalOperationalTestRoute();
  if (!isOperationalAppHost() && !localOperationalTestRoute) return false;

  const params = new URLSearchParams(window.location.search);
  const viewParam = params.get("view")?.toLowerCase() || "";

  // app.komafood.com.br é autoridade canônica da equipe. Links operacionais
  // antigos (/garcom, /caixa, ?view=garcom, ?view=caixa etc.) também entram
  // pelo login unificado; somente superfícies públicas/utilitárias escapam.
  // O view=operacional em loopback existe exclusivamente para exercitar este
  // mesmo shell canônico no Playwright, sem alterar o roteamento público.
  if (isPublicMenuRoute() || (!localOperationalTestRoute && isPublicCommercialRoute()) || isOperationalUtilityRoute()) return false;

  return viewParam !== "cardapio"
    && viewParam !== "landing"
    && viewParam !== "ativar"
    && viewParam !== "acompanhar"
    && viewParam !== "entregador";
}

function isHostedManagementEntryRoute(): boolean {
  if (isOperationalAppHost() || isLocalOperationalTestRoute()) return false;
  if (isPublicMenuRoute() || isPublicCommercialRoute() || isOperationalUtilityRoute()) return false;
  if (isCentralSupportOperationalBridge()) return hasInternalSupportSessionContext();
  return resolveKomaHost().surface === "caixa";
}

function redirectLegacyOperationalStaffHost(): boolean {
  const hostname = window.location.hostname.trim().toLowerCase();
  if (!hostname.endsWith(".komafood.com.br") || isOperationalAppHost(hostname)) return false;

  const subdomain = hostname.replace(/\.komafood\.com\.br$/, "");
  const parsed = parseTenantSubdomain(subdomain);
  const isLegacyStaffSurface = parsed?.surface === "caixa" || parsed?.surface === "garcom";
  if (!isLegacyStaffSurface) return false;

  // Links antigos como restaurante-caixa/restaurante-garcom não são mais uma
  // segunda autenticação. Em produção eles convergem para o único acesso da equipe.
  if (isPublicMenuRoute() || isPublicCommercialRoute() || isOperationalUtilityRoute()) return false;
  const goId = parseDeepLinkGoSyntax(window.location.search);
  const supportId = parseSupportPath(window.location.pathname);
  if (supportId) {
    window.location.replace(`${KOMA_OPERATIONAL_APP_URL}ir/${supportId}`);
    return true;
  }
  if (goId) {
    window.location.replace(`${KOMA_OPERATIONAL_APP_URL}?go=${encodeURIComponent(goId)}`);
    return true;
  }
  window.location.replace(KOMA_OPERATIONAL_APP_URL);
  return true;
}

function bypassTenantSuspensionBoundary(): boolean {
  const pathname = window.location.pathname;
  const resolved = resolveKomaHost();

  return pathname === ANDROID_PRINT_HANDOFF_PATH
    || pathname === "/w/a"
    || pathname === "/w/c"
    || pathname === "/whatsapp/avisos"
    || pathname === "/recuperar-senha"
    || pathname === "/confirmar-cadastro"
    || pathname.startsWith("/super-admin")
    || (isCentralSupportOperationalBridge() && hasInternalSupportSessionContext())
    || pathname.startsWith("/ferramentas/simulador-impressao")
    || pathname.startsWith("/c/")
    || pathname.startsWith("/cardapio")
    || pathname.startsWith("/ativar")
    || pathname.startsWith("/acompanhar")
    || pathname.startsWith("/entregador")
    || (pathname.startsWith("/siaratech") || pathname.startsWith("/cearatech"))
    || resolved.surface === "public"
    || resolved.surface === "landing"
    || resolved.surface === "central"
    || resolved.surface === "ativar"
    || resolved.surface === "acompanhar"
    || resolved.surface === "entregador"
    || isPublicCommercialRoute();
}

const isLegacyOperationalRedirect = redirectLegacyOperationalStaffHost();
installSupportCodeObserver();

// O cardápio público preserva seu contrato explícito de isolamento do tema
// operacional. Apenas o cadastro acompanha a preferência do dono da loja.
// O tema precisa estar na raiz para que as cores semânticas sejam herdadas.
if (isPublicMenuRoute()) {
  document.documentElement.setAttribute("data-koma-theme", "dark");
} else if (window.location.pathname.startsWith("/comecar")) {
  try {
    initializeKomaTheme();
  } catch {
    document.documentElement.setAttribute("data-koma-theme", "dark");
  }
} else if (isPublicCommercialRoute()) {
  document.documentElement.setAttribute("data-koma-theme", "dark");
} else {
  initializeKomaTheme();
}

if (typeof window !== "undefined") {
  installChunkRecovery();
  (window as unknown as { __KOMA_BUILD__?: unknown }).__KOMA_BUILD__ = {
    sha: import.meta.env.VITE_BUILD_SHA,
    builtAt: import.meta.env.VITE_BUILD_TIME,
  };

  // Do not preventDefault: React.lazy must still reject if a refresh is unsafe,
  // so a mounted operator sees the error boundary instead of losing drafts.
  window.addEventListener("vite:preloadError", (event) => {
    tryAutoRecoverChunkSkew((event as Event & { payload?: unknown }).payload);
  });
}

// O service worker não possui fetch/cache handler: registrá-lo globalmente é
// seguro para o Vite e não solicita permissão. A permissão de notificação só é
// pedida depois de gesto explícito do cliente no acompanhamento do pedido.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/koma-sw.js", { scope: "/", updateViaCache: "none" }).catch((error: unknown) => {
      console.warn("[push] Service Worker indisponível.", error);
    });
  }, { once: true });
}

const isPrivateUtilityRoute = ["/whatsapp/avisos", "/w/a", "/w/c", ANDROID_PRINT_HANDOFF_PATH].includes(window.location.pathname);
if (!isPrivateUtilityRoute) {
  initAnalytics();
}

const pathname = window.location.pathname;
if ((pathname === "/planos" || pathname === "/planos/") && resolveKomaHost().surface === "landing" && !window.location.hash) {
  window.history.replaceState(window.history.state, "", "/#planos");
}
const isSmartPosRoute = pathname.startsWith("/smartpos");
const isPrintSimulatorRoute = pathname.startsWith("/ferramentas/simulador-impressao");
const isLegalRoute = pathname.startsWith("/legal");
const isAutonomousStartRoute = pathname.startsWith("/comecar");
const isPlanContractRoute = pathname.startsWith("/contratar");
const isCearaTechQrRoute = ["/siaratech/qr", "/cearatech/qr"].includes(pathname.replace(/\/+$/, ""));
const isCearaTechRoute = (pathname.startsWith("/siaratech") || pathname.startsWith("/cearatech"));
const isUnifiedOperationalRoute = isCanonicalOperationalEntryRoute() || isLegacyOperationalRedirect;
const isHostedManagementRoute = isHostedManagementEntryRoute();
const isInternalSupportOperationalRoute =
  isCentralSupportOperationalBridge() && hasInternalSupportSessionContext();
const isEmbeddedOperationalPreview = pathname === '/' && ['garcom', 'caixa'].includes(new URLSearchParams(window.location.search).get('view') || '');
const hasCustomerSupportSurface =
  !pathname.startsWith("/super-admin")
  && !isInternalSupportOperationalRoute
  && (isUnifiedOperationalRoute || isHostedManagementRoute || isSmartPosRoute || isEmbeddedOperationalPreview);

if (
  (isUnifiedOperationalRoute || isHostedManagementRoute || isEmbeddedOperationalPreview)
  && !isInternalSupportOperationalRoute
) {
  capturePendingDeepLink(window.location.search, window.location.pathname);
}

// Capture only the pilot UI hint before canonical URL cleanup. This
// neither authenticates a user nor changes the link destination.
if (import.meta.env.VITE_KOMA_BROWSER_SESSION_PILOT === '1'
    && isUnifiedOperationalRoute && !isInternalSupportOperationalRoute && isOperationalAppHost()
    && pathname === '/ir/online_pagamentos') {
  try { isEnrolledOperatorBrowser(window.location.search, window.localStorage); }
  catch { /* An unavailable storage keeps the normal login. */ }
}

// O Chrome mobile pode esconder path/query na barra e fazer links legados
// parecerem o domínio puro. Em produção, antes de montar o shell, removemos
// rota/query legadas. Preservamos somente os parâmetros efêmeros do pareamento
// de impressão e do retorno OAuth PagBank até que seus handlers validem e
// consumam o estado; remover code/state aqui impediria /pagbank/complete.
if (
  isUnifiedOperationalRoute
  && isOperationalAppHost()
  && !pathname.startsWith("/super-admin")
  && (window.location.pathname !== "/" || window.location.search || window.location.hash)
) {
  if (isContextualSupportPath(pathname)) {
    // Drop unrelated query parameters but keep the explicit destination through
    // reload, login and onboarding. The Cashier clears it after deciding access.
    window.history.replaceState(window.history.state, "", pathname);
  } else {
    const canonicalSearch = canonicalOperationalQuery(window.location.search);
    window.history.replaceState(
      window.history.state,
      "",
      canonicalSearch ? `/?${canonicalSearch}` : "/",
    );
  }
}

const isPublicMenuEntry = isPublicMenuRoute() && !isOperationalUtilityRoute() && !pathname.startsWith("/super-admin");
if (isPublicMenuEntry) {
  void Promise.all([
    import("./config/api"),
    import("./cardapio/publicMenuClient"),
    import("./cardapio/popularProductsClient"),
  ]).then(([{ API_BASE_URL: apiBaseUrl }, { fetchPublicMenu, getPublicMenuIdentifier }, { fetchPopularProducts }]) => {
    const identifier = getPublicMenuIdentifier();
    if (!identifier) return;
    const isNumericIdentifier = /^\d+$/.test(identifier);
    void fetchPublicMenu({ apiBaseUrl, identifier }).catch(() => null);
    void fetchPopularProducts({
      apiBaseUrl,
      slug: isNumericIdentifier ? null : identifier,
      restaurantId: isNumericIdentifier ? identifier : null,
    }).catch(() => []);
  }).catch(() => null);
}

const RootApp = React.lazy(
  pathname === ANDROID_PRINT_HANDOFF_PATH
    ? () => import("./components/printing/AndroidPrintHandoffPage")
    : pathname === "/w/c"
    ? () => import("./cardapio/WhatsAppConsentPage")
    : (pathname === "/whatsapp/avisos" || pathname === "/w/a" || pathname === "/w/c")
    ? () => import("./cardapio/WhatsAppOptOutPage")
    : pathname === "/recuperar-senha"
    ? () => import("./components/auth/PasswordResetPage")
    : pathname === "/confirmar-cadastro"
      ? () => import("./components/auth/CustomerRegistrationConfirmPage")
    : isPrintSimulatorRoute
    ? () => import("./printing-simulator/PrintingSimulatorPage")
    : isSmartPosRoute
      ? () => import("./smartpos/SmartPosPage")
      : isLegalRoute
      ? () => import("./legal/LegalPage")
      : isAutonomousStartRoute
        ? () => import("./legal/AutonomousStartPage")
        : isPlanContractRoute
          ? () => import("./legal/PlanContractPageV2")
        : isCearaTechQrRoute
          ? () => Promise.all([import("./landing/siara-event.css"), import("./landing/CearaTechQrPage")]).then(([, mod]) => mod)
          : isCearaTechRoute
            ? () => Promise.all([import("./landing/siara-event.css"), import("./landing/CearaTechLeadPage")]).then(([, mod]) => mod)
            : isUnifiedOperationalRoute
            ? () => import("./components/auth/UnifiedOperationalEntry")
            : isHostedManagementRoute
              ? () => import("./App").then(({ default: App }) => ({ default: () => <App initialPortal="caixa" /> }))
              : isPublicMenuEntry
                ? () => import("./cardapio/CardapioPage")
                : () => import("./App"),
);

const RouteLoading = () => (pathname === "/recuperar-senha" || pathname === "/confirmar-cadastro")
  ? (
    <main className="flex min-h-dvh items-center justify-center bg-koma-page px-6 text-koma-foreground">
      <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-koma-accent">Preparando recuperação…</p>
    </main>
  )
  : <KomaLoading label="Preparando Kôma…" />;

async function mountApplication() {
  if (isUnifiedOperationalRoute || isHostedManagementRoute || isEmbeddedOperationalPreview || pathname.startsWith("/entregador")) {
    await initializeTabSessionOwnership();
  }

  // O PWA fechado perde seu sessionStorage. A retomada cifrada só é considerada
  // para a entrada operacional e antes do React montar login ou dados do tenant.
  if (isUnifiedOperationalRoute && !getPersistedOperationalPortal()) {
    const restored = await loadInstalledOperatorSession();
    if (restored) {
      try {
        saveOperatorSession(restored.token, restored.user);
        if (!getPersistedOperationalPortal()) await forgetInstalledOperatorSession();
      } catch {
        await forgetInstalledOperatorSession();
      }
    }
  }

  const appTree = (
    <>
      <React.Suspense fallback={<RouteLoading />}>
        <RootApp />
      </React.Suspense>
      {hasCustomerSupportSurface ? (
        <React.Suspense fallback={null}>
          <CustomerSupportWidget />
        </React.Suspense>
      ) : null}
      <SupportCodeNotice />
    </>
  );
  ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AnalyticsProvider disabled={isPrivateUtilityRoute}>
      <AppRecoveryBoundary>
        {bypassTenantSuspensionBoundary() ? (
          appTree
        ) : (
          <React.Suspense fallback={<RouteLoading />}>
            <TenantSuspensionBoundary>{appTree}</TenantSuspensionBoundary>
          </React.Suspense>
        )}
      </AppRecoveryBoundary>
    </AnalyticsProvider>
  </React.StrictMode>,
);

}
void mountApplication();
