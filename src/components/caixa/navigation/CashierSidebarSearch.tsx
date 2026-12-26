import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Lock, Search } from 'lucide-react';
import React, { useEffect, useId, useMemo, useState } from 'react';
import type { SubscriptionEntitlements } from '../../../config/subscriptionPlans';
import type { CashierSidebarProps } from './cashierNavigationContracts';
import type { CashierNavigationGroup } from './cashierNavigation';
import {
  buildCashierFunctionSearchEntries,
  searchCashierFunctions,
  type CashierFunctionSearchEntry,
} from './cashierFunctionSearch';
import { buildTenantScopedStorageKey } from '../../../utils/tenantStorageScope';

const RECENT_FUNCTIONS_STORAGE_KEY = 'koma:recent-functions';

export function recentFunctionsStorageKey(tenantId?: number | null): string | null {
  return buildTenantScopedStorageKey(RECENT_FUNCTIONS_STORAGE_KEY, tenantId);
}

export function loadRecentFunctions(tenantId?: number | null): string[] {
  const scopedKey = recentFunctionsStorageKey(tenantId);
  if (!scopedKey || typeof sessionStorage === 'undefined') return [];
  try {
    const ids = JSON.parse(sessionStorage.getItem(scopedKey) || '[]');
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === 'string').slice(0, 4)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentFunction(
  entryId: string,
  current: readonly string[],
  tenantId?: number | null,
): string[] {
  const next = [entryId, ...current.filter((id) => id !== entryId)].slice(0, 4);
  const scopedKey = recentFunctionsStorageKey(tenantId);
  if (!scopedKey || typeof sessionStorage === 'undefined') return next;
  try {
    sessionStorage.setItem(scopedKey, JSON.stringify(next));
  } catch {
    /* A busca permanece disponível sem armazenamento. */
  }
  return next;
}

export type Props = Pick<CashierSidebarProps, 'hasOnlineMenu' | 'newSalesBlocked' | 'handleSidebarNavigation'> & {
  groups: readonly CashierNavigationGroup[];
  entitlements?: SubscriptionEntitlements;
  closeMobile?: boolean;
};

export default function CashierSidebarSearch({
  onDismiss,
  groups,
  entitlements,
  hasOnlineMenu,
  newSalesBlocked = false,
  handleSidebarNavigation,
  closeMobile = false,
}: Props & {onDismiss: () => void}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const resultsId = useId();

  const entries = useMemo(
    () => buildCashierFunctionSearchEntries(groups, hasOnlineMenu, { includeUpgradeEntries: true, entitlements }),
    [groups, hasOnlineMenu, entitlements],
  );
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [visible, setVisible] = useState(false);
  React.useLayoutEffect(() => {
    setRecent(loadRecentFunctions());
    setVisible(true);
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.focus();
  }, []);
  const groupsByType = useMemo(() => {
    if (!visible) return [];
    if (query.trim()) return [{ label: 'Resultados', items: searchCashierFunctions(entries, query) }];
    const available = entries.filter(entry => !entry.upgradePlanLabel);
    const latest = recent.flatMap(id => available.filter(entry => entry.id === id));
    const remaining = available.filter(entry => !recent.includes(entry.id));
    const isAction = (entry: CashierFunctionSearchEntry) =>
      ['vendas_novo_pedido', 'caixa_turno_atual', 'online_pedidos', 'caixa_fechamento'].includes(entry.navigationId);
    return [
      { label: 'Recentes', items: latest },
      { label: 'Ações', items: remaining.filter(isAction) },
      { label: 'Navegação', items: remaining.filter(entry => !isAction(entry)) },
    ];
  }, [visible, entries, query, recent]);
  const results = groupsByType.flatMap(group => group.items);
  const active = results[activeIndex]?.id;
  useEffect(() => { setActiveIndex(0); }, [query, results.length]);
  useEffect(() => {
    if (active) document.getElementById(resultsId + '-' + active)?.scrollIntoView({block:'nearest'});
  }, [active, resultsId]);

  const openResult = (entry: CashierFunctionSearchEntry) => {
    if (newSalesBlocked && entry.navigationId === 'vendas_novo_pedido') return;
    setRecent(saveRecentFunction(entry.id, recent));
    dialog.current?.close();
    handleSidebarNavigation(entry.navigationId, closeMobile);
    setQuery('');
  };

  return (
    <>
      {createPortal(<dialog ref={dialog} className="cashier-command fixed mx-auto mt-[10dvh] w-[min(34rem,94vw)] rounded-lg border border-koma-border bg-koma-panel p-2 text-koma-foreground backdrop:bg-koma-overlay"
        aria-label="Buscar no Kôma" onClose={onDismiss} onKeyDown={event => {
          if (event.key === 'Escape') event.stopPropagation();
        }}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="relative">
        <Search
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted"
          aria-hidden="true"
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && results.length > 0) {
              event.preventDefault();
              setActiveIndex((current) => (current + 1) % results.length);
              return;
            }
            if (event.key === 'ArrowUp' && results.length > 0) {
              event.preventDefault();
              setActiveIndex((current) => (current - 1 + results.length) % results.length);
              return;
            }
            if (event.key === 'Enter' && results[activeIndex]) {
              event.preventDefault();
              openResult(results[activeIndex]);
              return;
            }
            if (event.key === 'Escape') { event.preventDefault(); dialog.current?.close(); }
          }}
          placeholder="Buscar tela ou função..."
          aria-label="Pesquisar funções do KÔMA"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={visible}
          aria-controls={visible ? resultsId : undefined}
          aria-activedescendant={visible && results[activeIndex] ? `${resultsId}-${results[activeIndex].id}` : undefined}
          className="h-11 w-full rounded-lg border border-koma-border bg-koma-raised/40 pl-9 pr-12 text-sm font-semibold text-koma-foreground outline-none transition placeholder:text-koma-muted focus:border-emerald-500/50 focus:bg-koma-raised focus:ring-2 focus:ring-emerald-500/10"
        />
        <button type="button" className="absolute right-0 top-0 size-11 text-xl" aria-label="Fechar busca" onClick={() => dialog.current?.close()}>×</button>
      </div>

      {visible && (
        <div
          id={resultsId}
          role="listbox"
          aria-label="Resultados da pesquisa de funções"
          className="mt-1.5 max-h-[65dvh] overflow-y-auto overscroll-contain"
        >
          {results.length > 0 ? (
            results.map((entry, index) => {
              const active = index === activeIndex;
              const locked = newSalesBlocked && entry.navigationId === 'vendas_novo_pedido';
              return (
                <React.Fragment key={entry.id}>
                {groupsByType.map(group => group.items[0] === entry && <p key={group.label} role="presentation" className="px-3 pt-3 pb-1 text-xs text-koma-secondary">{group.label}</p>)}
                <button tabIndex={-1}
                  id={`${resultsId}-${entry.id}`}
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={locked}
                  title={locked ? 'Bloqueado por falta de pagamento' : undefined}
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={() => openResult(entry)}
                  className={clsx(
                    'flex w-full items-center justify-between gap-2 min-h-11 px-3 py-2 text-left transition-colors',
                    active ? 'bg-koma-raised' : 'hover:bg-koma-raised',
                    index > 0 && 'border-t border-koma-border/70',
                  )}
                >
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="whitespace-normal text-xs font-bold leading-snug text-koma-foreground">{entry.label}</span>
                      {entry.upgradePlanLabel && (
                        <span className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                          {entry.upgradePlanLabel}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] font-medium text-koma-muted">{entry.context}</span>
                    {entry.description && <span className="mt-0.5 block truncate text-[10px] text-koma-muted">{entry.description}</span>}
                  </span>
                  {locked && <Lock aria-hidden="true" size={14} className="shrink-0 text-koma-muted" />}
                  {active && !locked && (
                    <span className="hidden sm:inline shrink-0 rounded-md border border-koma-border bg-koma-panel px-1.5 py-0.5 text-[8px] font-bold text-koma-muted">
                      Enter
                    </span>
                  )}
                </button></React.Fragment>
              );
            })
          ) : (
            <p className="px-3 py-2.5 text-[10px] font-medium text-koma-muted">Nenhuma função encontrada. Tente um assunto como CMV, pontos ou taxa de entrega.</p>
          )}
        </div>
      )}
      </dialog>, document.body)}
    </>
  );
}
