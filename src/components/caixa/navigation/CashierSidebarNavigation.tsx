import { useActiveMarker } from './useCashierMotion';
import clsx from 'clsx';
import { Lock, MessageSquare } from 'lucide-react';
import { Fragment } from 'react';
import { useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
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
  'hasOnlineMenu' | 'newSalesBlocked' | 'isSidebarTabActive' | 'sidebarOrderCount' | 'counts' | 'handleSidebarNavigation'
> & {
  groups: readonly CashierNavigationGroup[];
  closeMobile?: boolean;
  expandActiveChildren?: boolean;
  openChat?: () => void;
  unread?: number;
  footer?: boolean;
};

/** Shared renderer; responsive shells still consume the same Navigation Tree v2 catalog. */
export function CashierSidebarNavigation({
  groups,
  hasOnlineMenu,
  newSalesBlocked = false,
  isSidebarTabActive,
  sidebarOrderCount, counts = {},
  handleSidebarNavigation,
  closeMobile = false,
  expandActiveChildren = true,
  openChat, unread = 0, footer = false,
}: Props) {
  const online = useOnlineStatus();
  const root = useActiveMarker('.cashier-nav-item[data-active="true"]');
  return (
    <div ref={root} className={clsx("shrink-0", footer && "cashier-nav-system")}>
      {groups.map((group) => (
        <SidebarGroup key={group.category}>
          {!footer && <SidebarGroupLabel className="cashier-nav-group-label">{group.category}</SidebarGroupLabel>}
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isLocked = item.capability === 'online-menu' && !hasOnlineMenu;
                const isPending = Boolean(item.pendingFeatureId && isFeaturePending(item.pendingFeatureId));
                const paymentLocked = newSalesBlocked && item.id === 'vendas_novo_pedido';
                const isActive = isSidebarTabActive(item.id) || Boolean(item.sections?.some(section => isSidebarTabActive(section.id)));
                const selectedSection = item.sections?.find(section => isSidebarTabActive(section.id));
                const children = selectedSection?.children ?? item.children;
                return (
                  <Fragment key={item.id}><SidebarMenuItem>
                    <SidebarMenuButton
                      disabled={paymentLocked}
                      isActive={isActive}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => handleSidebarNavigation(item.id, closeMobile)}
                      className="cashier-nav-item" data-navigation-id={item.id} aria-label={item.label}
                      title={paymentLocked ? 'Bloqueado por falta de pagamento' : item.label}
                      data-cashier-tip={item.id === 'operacao' && sidebarOrderCount > 0 ? `${item.label} · ${sidebarOrderCount} pedidos` : (item.id === 'cardapio_digital' || item.sections?.some(section => section.id === 'cardapio_digital')) && online ? `${item.label} · ${online.label}` : item.label}
                    >
                      {isActive && <span className="cashier-marker" aria-hidden="true"/>}<span className="cashier-nav-icon">{paymentLocked ? <Lock aria-hidden="true" size={15} /> : <CashierNavigationGlyph kind={item.id} fallback={Icon} />}</span>
                      <span className="cashier-nav-label">{item.label}</span>
                      {item.id === 'operacao' && sidebarOrderCount > 0 && (
                        <SidebarMenuBadge>{sidebarOrderCount}</SidebarMenuBadge>
                      )}
                      {(item.id === 'cardapio_digital' || item.sections?.some(section => section.id === 'cardapio_digital')) && !isLocked && online && <span className="cashier-nav-status-dot" data-availability-status={online.status} style={{backgroundColor:online.tokens.dot}} aria-hidden="true"/>}
                      {isLocked && (
                        <span className="cashier-nav-plan"><Lock size={9} /><span>Plano</span></span>
                      )}
                      {!isLocked && isPending && (
                        <span className="ml-auto rounded-full border border-koma-border bg-koma-raised px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted group-data-[collapsible=icon]:hidden">
                          Pendente
                        </span>
                      )}
                    </SidebarMenuButton>

                    {children?.length && isActive && expandActiveChildren ? (
                      <div
                        className="cashier-nav-children ml-6 mt-1 space-y-0.5 border-l border-koma-border pl-2 group-data-[collapsible=icon]:hidden"
                        aria-label={`Atalhos de ${selectedSection?.label ?? item.label}`}
                      >
                        {item.sections && <div className="cashier-nav-section-switch">
                          {item.sections.map(section => <button type="button" key={section.id}
                            aria-pressed={selectedSection?.id === section.id} onClick={() => handleSidebarNavigation(section.id, closeMobile)}>{section.label}</button>)}
                        </div>}
                        {children.filter((child) => !child.navigationHidden).map((child) => {
                          const childLocked = newSalesBlocked && child.id === 'vendas_novo_pedido';
                          const childPending = Boolean(child.pendingFeatureId && isFeaturePending(child.pendingFeatureId));
                          const childActive = isSidebarTabActive(child.id);
                          const childCount = counts[child.id];
                          return (
                            <button
                              key={child.id} aria-label={child.label}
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
                              {childCount !== undefined && (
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
                  {item.id === 'inicio' && openChat && <SidebarMenuItem>
                    <SidebarMenuButton className="cashier-nav-item cashier-nav-chat" data-navigation-id="conversas" data-cashier-chat-entry
                      aria-label={`Conversas · ${unread} não lidas`} data-cashier-tip={`Conversas${unread > 0 ? ` · ${unread} não lidas` : ''}`} onClick={openChat}>
                      <span className="cashier-nav-icon"><CashierNavigationGlyph kind="conversas" fallback={MessageSquare}/></span>
                      <span className="cashier-nav-label">Conversas</span>
                      {unread > 0 && <SidebarMenuBadge className="cashier-chat-badge">{unread > 99 ? '99+' : unread}</SidebarMenuBadge>}
                    </SidebarMenuButton>
                  </SidebarMenuItem>}
                  </Fragment>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </div>
  );
}
