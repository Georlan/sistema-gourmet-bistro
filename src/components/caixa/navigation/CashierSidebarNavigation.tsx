import { useActiveMarker } from './useCashierMotion';
import clsx from 'clsx';
import { ChevronDown, Lock } from 'lucide-react';
import { Fragment, useState, useId } from 'react';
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
  expandSidebar?: () => void;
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
  expandSidebar, footer = false,
}: Props) {
  const online = useOnlineStatus();
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const settingsId = useId();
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
                const isSettings = item.id === 'impressao_salao';
                const settingsChildren = isSettings && !closeMobile ? item.children?.filter(child => !child.navigationHidden) ?? [] : [];
                const onlineState = item.id === 'cardapio_digital' && !isLocked ? online : null;
                const onlineDescriptionId = onlineState ? `${settingsId}-online-status` : undefined;
                return (
                  <Fragment key={item.id}><SidebarMenuItem>
                    <div className={isSettings ? 'cashier-settings-nav-row' : undefined} data-expanded={isSettings && settingsExpanded ? 'true' : undefined}>
                    <SidebarMenuButton
                      disabled={paymentLocked}
                      isActive={isActive}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => handleSidebarNavigation(item.id, closeMobile)}
                      className="cashier-nav-item" data-navigation-id={item.id} aria-label={item.label}
                      aria-describedby={onlineDescriptionId}
                      title={paymentLocked ? 'Bloqueado por falta de pagamento' : item.label}
                      data-cashier-tip={item.id === 'operacao' && sidebarOrderCount > 0 ? `${item.label} · ${sidebarOrderCount} pedidos` : (item.id === 'cardapio_digital' || item.sections?.some(section => section.id === 'cardapio_digital')) && online ? `${item.label} · ${online.label}` : item.label}
                    >
                      {isActive && <span className="cashier-marker" aria-hidden="true"/>}<span className="cashier-nav-icon">{paymentLocked ? <Lock aria-hidden="true" size={15} /> : <CashierNavigationGlyph kind={item.id} fallback={Icon} />}</span>
                      <span className="cashier-nav-label">{item.label}</span>
                      {item.id === 'operacao' && sidebarOrderCount > 0 && (
                        <SidebarMenuBadge>{sidebarOrderCount}</SidebarMenuBadge>
                      )}
                      {onlineState && <><span className="cashier-nav-status-dot" data-availability-status={onlineState.status} style={{backgroundColor:onlineState.tokens.dot}} aria-hidden="true"/><span id={onlineDescriptionId} className="sr-only">{onlineState.label}</span></>}
                      {isLocked && (
                        <span className="cashier-nav-plan"><Lock size={9} /><span>Plano</span></span>
                      )}
                      {!isLocked && isPending && (
                        <span className="ml-auto rounded-full border border-koma-border bg-koma-raised px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted group-data-[collapsible=icon]:hidden">
                          Pendente
                        </span>
                      )}
                    </SidebarMenuButton>

                    {settingsChildren.length > 0 && <button type="button" className="cashier-settings-expand"
                      aria-label={settingsExpanded ? 'Fechar subabas de Configurações' : 'Abrir subabas de Configurações'}
                      aria-expanded={settingsExpanded} aria-controls={settingsId}
                      onClick={() => { if (!settingsExpanded) expandSidebar?.(); setSettingsExpanded(value => !value); }}>
                      <ChevronDown size={18} aria-hidden="true" className={settingsExpanded ? 'is-expanded' : ''}/>
                    </button>}
                    </div>
                    {settingsExpanded && settingsChildren.length > 0 && <div id={settingsId} role="group" className="cashier-nav-children cashier-settings-children" aria-label="Subabas de Configurações">
                      {settingsChildren.map(child => <button key={child.id} type="button" className="cashier-nav-child"
                        aria-label={child.label} aria-current={isSidebarTabActive(child.id) ? 'page' : undefined} onClick={() => handleSidebarNavigation(child.id, closeMobile)}>
                        <span>{child.label}</span>{child.pendingFeatureId && isFeaturePending(child.pendingFeatureId) && <small>Pendente</small>}
                      </button>)}
                    </div>}
                  </SidebarMenuItem>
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
