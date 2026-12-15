import React, { useEffect, useState } from 'react';
import { KOMA_OPEN_WAITER_HISTORY_EVENT } from './waiterHistoryEvents';
import { FeatureErrorBoundary } from '../shared/FeatureErrorBoundary';

const loadWaiterHistoryPanel = () => import('./WaiterHistoryPanel');
const WaiterHistoryPanel = React.lazy(loadWaiterHistoryPanel);

export function WaiterHistoryHost({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(KOMA_OPEN_WAITER_HISTORY_EVENT, show);
    const warmTimer = window.setTimeout(() => {
      void loadWaiterHistoryPanel().catch(() => null);
    }, 600);
    return () => {
      window.clearTimeout(warmTimer);
      window.removeEventListener(KOMA_OPEN_WAITER_HISTORY_EVENT, show);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  if (!open) return null;
  return (
    <FeatureErrorBoundary label="Histórico de lançamentos">
      <React.Suspense
        fallback={(
          <div role="dialog" aria-modal="true" aria-label="Abrindo histórico" className="fixed inset-0 z-50 flex flex-col items-start justify-between bg-koma-page p-6 text-koma-foreground">
            <p role="status">Abrindo histórico…</p>
            <button type="button" onClick={() => setOpen(false)} className="min-h-11 rounded-xl border border-koma-border bg-koma-raised px-4 text-xs font-semibold">
              Voltar ao salão
            </button>
          </div>
        )}
      >
        <WaiterHistoryPanel getAuthHeaders={getAuthHeaders} onClose={() => setOpen(false)} />
      </React.Suspense>
    </FeatureErrorBoundary>
  );
}
