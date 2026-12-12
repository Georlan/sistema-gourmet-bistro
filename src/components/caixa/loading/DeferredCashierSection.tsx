import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';

interface Props<P extends object> {
  active: boolean;
  label: string;
  fallback?: React.ReactNode;
  load: () => Promise<{ default: React.ComponentType<P> }>;
  sectionProps: P;
  /** Pure mount-read sections retain their selected editable subtree while hidden. */
  retainInactiveProps?: boolean;
}

/** Downloads on first use, retains drafts on navigation, isolates loading/errors
 * from the operational shell. Inactive owners must pause their own subscriptions.
 * Tenant/session changes are handled by the authenticated parent lifecycle.
 */
export function DeferredCashierSection<P extends object>({ active, label, load, fallback, sectionProps, retainInactiveProps = false }: Props<P>) {
  const [visited, setVisited] = useState(active);
  const lastActiveProps = useRef(sectionProps);
  if (active) lastActiveProps.current = sectionProps;
  const effectiveProps = !active && retainInactiveProps ? lastActiveProps.current : sectionProps;
  const Section = useMemo(() => lazy(load), [load]);

  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  useEffect(() => {
    if (visited) return;
    let prefetched = false;
    const warmLoad = () => {
      if (prefetched) return;
      prefetched = true;
      void load().catch(() => { prefetched = false; });
    };
    const onIntent = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest('button') : null;
      if (!target || prefetched) return;
      const text = target.textContent?.trim().replace(/\s+\d+$/, '');
      const aliases: Record<string, string[]> = { Estoque: ['Estoque & compras'], 'Novo pedido': ['Novo pedido'] };
      if (text !== label && !aliases[label]?.includes(text || '')) return;
      warmLoad();
    };
    document.addEventListener('pointerdown', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    // Warm the lazy module chunk shortly after the cashier shell settles so a
    // mid-operation deploy cannot orphan an unvisited tab's hashed chunk.
    const warmDelayMs = label === 'Novo pedido' ? 120 : 900;
    const warmTimer = window.setTimeout(warmLoad, warmDelayMs);
    return () => {
      window.clearTimeout(warmTimer);
      document.removeEventListener('pointerdown', onIntent);
      document.removeEventListener('focusin', onIntent);
    };
  }, [visited, label, load]);
  if (!active && !visited) return null;

  return (
    <div hidden={!active} className={active ? 'contents' : undefined} data-cashier-section={label}>
      <FeatureErrorBoundary label={label}>
        <Suspense
          fallback={fallback ??
            <div role="status" className="p-5 text-koma-muted">
              Carregando {label}…
            </div>
          }
        >
          <Section {...effectiveProps} {...(!active && !retainInactiveProps && 'activeSubTab' in sectionProps ? { activeSubTab: '' } : {})} />
        </Suspense>
      </FeatureErrorBoundary>
    </div>
  );
}
