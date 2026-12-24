import React, { useEffect } from 'react';
import { Search } from 'lucide-react';
import type { Props } from './CashierSidebarSearch';

const Palette = React.lazy(() => import('./CashierSidebarSearch'));

export function CashierSidebarSearch({shortcutOnly, ...props}: Props & {shortcutOnly?: boolean}) {
  const [visible, setVisible] = React.useState(false);
  const closeMobile = Boolean(props.closeMobile);
  const show = React.useCallback(() => {
    if (!document.querySelector('dialog[open], [aria-modal="true"]:not(#mobile-caixa-sidebar)')) setVisible(true);
  }, []);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      if (Boolean(document.getElementById('mobile-caixa-sidebar')) !== closeMobile) return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [show, closeMobile]);

  return <>
    {!shortcutOnly && (<button type="button" onClick={show} className="cashier-search-trigger flex w-full min-h-11 items-center gap-2 rounded-lg border border-koma-border px-3 text-xs"
        data-cashier-tip="Buscar · Ctrl K" aria-label="Buscar tela ou função" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k">
        <Search size={20} strokeWidth={1.8} className="shrink-0"/><span className="group-data-[collapsible=icon]:hidden">Buscar</span>
        <kbd className="ml-auto hidden lg:block group-data-[collapsible=icon]:hidden">Ctrl K</kbd>
      </button>)}
    {visible && <React.Suspense fallback={<span role="status">Buscando…</span>}>
      <Palette {...props} onDismiss={() => setVisible(false)}/>
    </React.Suspense>}
  </>;
}
