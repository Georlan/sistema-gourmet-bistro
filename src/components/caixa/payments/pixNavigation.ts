import { useCallback, useEffect, useRef, useState } from 'react';
import type { Filters } from './pixReceiptsClient';

export const PIX_NAVIGATION = 'koma:open-pix-receipts';

// The mounted Caixa owns navigation. Never persist an order id across sessions.
export function openPixReceipts(filters?: Partial<Filters>) {
  window.dispatchEvent(new CustomEvent(PIX_NAVIGATION, {
    detail: filters?.start && filters.end ? { ...filters, period: 'custom' } : filters,
  }));
}

export function usePixNavigation(
  billingIdentity: string, activeTab: string, activeSubTab: string,
  allowed: boolean, handleSidebarNavigation: (id: string, closeMobile?: boolean) => void,
) {
  const [pixSelection, setPixSelection] = useState<{ scope: string; filters?: Partial<Filters>; revision: number }>();
  const lastPixFilters = useRef<{ scope: string; filters: Filters } | null>(null);
  const rememberPixFilters = useCallback((filters: Filters) => {
    lastPixFilters.current = { scope: billingIdentity, filters };
  }, [billingIdentity]);
  useEffect(() => {
    const navigate = (event: Event) => {
      if (!allowed) return;
      const requested = (event as CustomEvent<Partial<Filters>>).detail;
      const returning = activeTab === 'impressao_salao' && activeSubTab === 'integracoes';
      const previous = lastPixFilters.current;
      const filters = requested ?? (returning && previous?.scope === billingIdentity ? previous.filters : undefined);
      setPixSelection(old => ({ scope: billingIdentity, filters, revision: (old?.revision ?? 0) + 1 }));
      handleSidebarNavigation('caixa_pix_online', true);
    };
    window.addEventListener(PIX_NAVIGATION, navigate);
    return () => window.removeEventListener(PIX_NAVIGATION, navigate);
  });
  useEffect(() => {
    if (activeTab !== 'financeiro' || activeSubTab !== 'pix_online') setPixSelection(undefined);
    if (activeTab !== 'financeiro' && activeTab !== 'impressao_salao') lastPixFilters.current = null;
  }, [activeTab, activeSubTab]);
  return { pixSelection, rememberPixFilters };
}
