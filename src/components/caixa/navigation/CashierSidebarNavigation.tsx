import { useActiveMarker } from './useCashierMotion';
import clsx from 'clsx';
import { Lock, MessageSquare } from 'lucide-react';
import { Fragment } from 'react';
import { useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import {
  SidebarGroup,
  SidebarGroupContent,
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
  sidebarOrderCount,
  handleSidebarNavigation,
  closeMobile = false,
  openChat, unread = 0, footer = false,
}: Props) {
  const online = useOnlineStatus();
  const root = useActiveMarker('.cashier-nav-item[data-active="true"]');
  return (
    <div ref={root} className={clsx("shrink-0 cashier-nav-simple", footer && "cashier-nav-system")}>
      {groups.map((group) => (
        <SidebarGroup key={group.category}>

          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isLocked = item.capability === 'online-menu' && !hasOnlineMenu;
                const isPending = Boolean(item.pendingFeatureId && isFeaturePending(item.pendingFeatureId));
                const paymentLocked = newSalesBlocked && item.id === 'vendas_novo_pedido';
                const isActive = isSidebarTabActive(item.id) || Boolean(item.sections?.some(section => isSidebarTabActive(section.id)));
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

                  </SidebarMenuItem>
                  {item.id === 'inicio' && openChat && <SidebarMenuItem>
                    <SidebarMenuButton className="cashier-nav-item cashier-nav-chat" data-navigation-id="conversas" data-cashier-chat-entry
                      aria-label={`Conversas · ${unread} mensagens não lidas`} data-cashier-tip={`Conversas${unread > 0 ? ` · ${unread} não lidas` : ''}`} onClick={openChat}>
                      <span className="cashier-nav-icon"><CashierNavigationGlyph kind="conversas" fallback={MessageSquare}/></span>
                      <span className="cashier-nav-label">Conversas</span>
                      {unread > 0 && <SidebarMenuBadge className="cashier-chat-badge" role="status" aria-live="off">{unread > 99 ? '99+' : unread}</SidebarMenuBadge>}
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
