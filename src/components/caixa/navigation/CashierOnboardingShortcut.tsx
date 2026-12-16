import { Sparkles } from 'lucide-react';
import React from 'react';
import { ONBOARDING_SETUP_MODE_KEY } from '../../onboarding/FirstAccessOnboarding';

export function CashierOnboardingShortcut({ mobile = false }: { mobile?: boolean }) {
  const openOnboarding = () => {
    try {
      sessionStorage.removeItem(ONBOARDING_SETUP_MODE_KEY);
    } catch {
      // Navigation remains available even in restricted browser contexts.
    }
    window.location.href = '/ativar?resume=1';
  };

  const labelClass = mobile ? '' : 'group-data-[collapsible=icon]:hidden';

  return (
    <div>
      <button
        type="button"
        onClick={openOnboarding}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.08] px-3 py-2.5 text-left text-xs font-bold text-emerald-800 transition hover:border-emerald-500/45 hover:bg-emerald-500/15 dark:text-emerald-300"
        aria-label="Voltar para a implantação inicial"
        title="Voltar para a implantação inicial"
      >
        <Sparkles size={15} className="shrink-0" aria-hidden="true" />
        <span className={labelClass}>Implantação inicial</span>
      </button>
    </div>
  );
}
