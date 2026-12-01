import React, { useEffect, useRef } from 'react';
import { clearOperatorSession, getOperatorSession, type OperationalPortal } from '../../utils/authSession';
import { FirstAccessOnboarding, ONBOARDING_SETUP_MODE_KEY } from './FirstAccessOnboarding';
import { useOnboardingAccessGate } from './useOnboardingAccessGate';
import { SUPPORT_SESSION_STORAGE_KEY } from '../../super-admin/SuperAdminSupportModal';
import {
  consumePendingDeepLink,
  resolveDeepLinkTarget,
  stripGoParamFromUrl,
} from '../caixa/navigation/cashierDeepLink';
import { hasRequestedDeepLink, operationalReauthenticationPath, readRequestedDeepLink } from '../../utils/deepLinkStorage';

function readSetupMode(): boolean {
  try {
    return sessionStorage.getItem(ONBOARDING_SETUP_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function readInternalSupportMode(): boolean {
  try {
    return Boolean(sessionStorage.getItem(SUPPORT_SESSION_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function OnboardingOperationalBoundary({
  portal,
  children,
}: {
  portal: OperationalPortal;
  children: React.ReactNode;
}) {
  const session = getOperatorSession(portal);
  const role = String(session?.user?.role || session?.user?.cargo || '').trim().toLowerCase();
  const isManagementSetupOwner = portal === 'caixa' && (role === 'admin' || role === 'gerente');
  const setupMode = readSetupMode();
  const internalSupportMode = readInternalSupportMode();
  if (internalSupportMode && setupMode) {
    try {
      sessionStorage.removeItem(ONBOARDING_SETUP_MODE_KEY);
    } catch {
      // Support mode must not stay trapped in customer onboarding UI.
    }
  }
  const deniedLinkNotice = useRef<string | null>(null);
  const gate = useOnboardingAccessGate({
    enabled: isManagementSetupOwner && !internalSupportMode,
    accessToken: session?.token || '',
  });

  const returnToLogin = () => {
    const loginPath = operationalReauthenticationPath(window.location.search, window.location.pathname);
    clearOperatorSession(portal);
    window.location.replace(loginPath);
  };

  useEffect(() => {
    if (gate.state !== 'unauthenticated') return;
    const current = getOperatorSession(portal);
    if (current && current.token !== session?.token) return;
    const loginPath = operationalReauthenticationPath(window.location.search, window.location.pathname);
    clearOperatorSession(portal);
    window.location.replace(loginPath);
  }, [gate.state, portal, session?.token]);

  if (!isManagementSetupOwner || !session?.token) return <>{children}</>;
  if (internalSupportMode) return <>{children}</>;

  if (gate.isChecking || gate.state === 'idle' || gate.state === 'unauthenticated') {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-koma-page px-6 text-koma-foreground">
        <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-koma-accent">
          Verificando implantação…
        </p>
      </main>
    );
  }

  if (gate.state === 'error') {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-koma-page px-6 text-koma-foreground">
        <section className="text-center">
          <p>Não foi possível validar a implantação inicial.</p>
          <button type="button" onClick={gate.retry} className="mt-4 rounded-xl border border-koma-border px-4 py-3">Tentar novamente</button>
          <button type="button" onClick={returnToLogin} className="ml-3 rounded-xl border border-koma-border px-4 py-3">Ir para o login</button>
        </section>
      </main>
    );
  }

  if (setupMode) return <>{children}</>;

  if (!gate.requiredComplete) {
    const requestedGo = readRequestedDeepLink(window.location.search, window.location.pathname);
    if (requestedGo) {
      const resolution = resolveDeepLinkTarget(requestedGo, { role, isOnboardingPending: true });
      if ((resolution.allowed && resolution.requiresSetupMode) || resolution.reason === 'entitlement') {
        try {
          sessionStorage.setItem(ONBOARDING_SETUP_MODE_KEY, '1');
        } catch {
          // Storage can be blocked in restricted browser contexts.
        }
        if (readSetupMode()) {
          return <>{children}</>;
        }
      } else {
        deniedLinkNotice.current = resolution.reason === 'onboarding_blocked'
          ? 'Esta área será liberada após concluir a implantação inicial.'
          : 'Link de destino inválido ou indisponível.';
        consumePendingDeepLink();
        stripGoParamFromUrl();
      }
    } else if (hasRequestedDeepLink(window.location.search, window.location.pathname)) {
      deniedLinkNotice.current = 'Link de destino inválido ou indisponível.';
      consumePendingDeepLink();
      stripGoParamFromUrl();
    }

    return (
      <>
        {deniedLinkNotice.current && (
          <p role="status" className="bg-koma-panel px-4 py-2 text-sm text-koma-foreground">
            {deniedLinkNotice.current}
          </p>
        )}
        <FirstAccessOnboarding
          accessToken={session.token}
          user={session.user as Record<string, unknown>}
        />
      </>
    );
  }

  return <>{children}</>;
}
