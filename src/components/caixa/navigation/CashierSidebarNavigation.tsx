import clsx from 'clsx';
import { Lock } from 'lucide-react';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '../../ui/sidebar';
import type { CashierSidebarProps } from './cashierNavigationContracts';
import type { CashierNavigationGroup } from './cashierNavigation';
import { CashierNavigationGlyph } from './CashierNavigationGlyph';
import { isFeaturePending } from '../../../config/panelFeatureStatus';

type Props = Pick<
  CashierSidebarProps,
  'hasOnlineMenu' | 'newSalesBlocked' | 'isSidebarTabActive' | 'sidebarOrderCount' | 'handleSidebarNavigation'
> & {
  groups: readonly CashierNavigationGroup[];
  closeMobile?: boolean;
  expandActiveChildren?: boolean;
};

/** Shared renderer; responsive shells still consume the same Navigation Tree v2 catalog. */
export function CashierSidebarNavigation({
  groups,
  hasOnlineMenu,
  newSalesBlocked = false,
  isSidebarTabActive,
  sidebarOrderCount,
  handleSidebarNavigation,
  closeMobile = false,
  expandActiveChildren = true,
}: Props) {
  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.category}>
          <SidebarGroupLabel className="cashier-nav-group-label">{group.category}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isLocked = item.capability === 'online-menu' && !hasOnlineMenu;
                const isPending = Boolean(item.pendingFeatureId && isFeaturePending(item.pendingFeatureId));
                const paymentLocked = newSalesBlocked && item.id === 'vendas_novo_pedido';
                const isActive = isSidebarTabActive(item.id);
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      disabled={paymentLocked}
                      isActive={isActive}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => handleSidebarNavigation(item.id, closeMobile)}
                      className="cashier-nav-item"
                      title={paymentLocked ? 'Bloqueado por falta de pagamento' : item.label}
                    >
                      <span className="cashier-nav-icon">{paymentLocked ? <Lock aria-hidden="true" size={15} /> : <CashierNavigationGlyph kind={item.id} fallback={Icon} />}</span>
                      <span className="cashier-nav-label">{item.label}</span>
                      {item.id === 'operacao' && sidebarOrderCount > 0 && (
                        <SidebarMenuBadge>{sidebarOrderCount}</SidebarMenuBadge>
                      )}
                      {isLocked && (
                        <span className="cashier-nav-plan"><Lock size={9} /><span>Plano</span></span>
                      )}
                      {!isLocked && isPending && (
                        <span className="ml-auto rounded-full border border-koma-border bg-koma-raised px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted group-data-[collapsible=icon]:hidden">
                          Pendente
                        </span>
                      )}
                    </SidebarMenuButton>

                    {item.children?.length && isActive && expandActiveChildren ? (
                      <div
                        className="cashier-nav-children ml-6 mt-1 space-y-0.5 border-l border-koma-border pl-2 group-data-[collapsible=icon]:hidden"
                        aria-label={`Atalhos de ${item.label}`}
                      >
                        {item.children.filter((child) => !child.navigationHidden && !child.sidebarHidden).map((child) => {
                          const childLocked = newSalesBlocked && child.id === 'vendas_novo_pedido';
                          const childPending = Boolean(child.pendingFeatureId && isFeaturePending(child.pendingFeatureId));
                          const childActive = isSidebarTabActive(child.id);
                          const childCount = child.badge === 'orders' ? sidebarOrderCount : 0;
                          return (
                            <button
                              key={child.id}
                              type="button"
                              disabled={childLocked}
                              title={childLocked ? 'Bloqueado por falta de pagamento' : undefined}
                              onClick={() => handleSidebarNavigation(child.id, closeMobile)}
                              className={clsx(
                                'cashier-nav-child flex min-h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                                childActive
                                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'text-koma-subtle hover:bg-koma-raised hover:text-koma-foreground',
                              )}
                              data-active={childActive}
                            >
                              {childLocked ? <Lock aria-hidden="true" size={12} className="shrink-0" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />}
                              <span className="min-w-0 flex-1 truncate">{child.label}</span>
                              {childCount > 0 && (
                                <span className="rounded-full bg-koma-raised px-1.5 py-0.5 font-mono text-[8px] text-koma-muted">
                                  {childCount}
                                </span>
                              )}
                              {childPending && (
                                <span className="shrink-0 whitespace-nowrap rounded border border-koma-border bg-koma-raised px-1 py-0.5 text-[9px] font-medium text-koma-muted">
                                  Pendente
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  );
}
