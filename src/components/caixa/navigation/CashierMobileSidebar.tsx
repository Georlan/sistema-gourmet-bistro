import { CashierShiftStatus } from './CashierShiftStatus';
import { trapOverlayTab } from '../../shared/trapOverlayTab';
import { useSidebarSwipe } from './useSidebarSwipe';
import { SlidersHorizontal, X } from 'lucide-react';
import React from 'react';
import { KomaLogo } from '../../KomaLogo';
import { StoreSwitchButton } from '../../auth/StoreSwitchButton';
import { ONBOARDING_SETUP_MODE_KEY } from '../../onboarding/setupNavigation';
import { SidebarContent, SidebarFooter, SidebarHeader } from '../../ui/sidebar';
import { OnlineOrderEmergencyControl } from '../online-menu/OnlineOrderEmergencyControl';
import type { CashierSidebarProps } from './cashierNavigationContracts';
import { getCashierSetupSidebarGroupsForPlan, getCashierSidebarGroupsForPlan } from './cashierNavigation';
import { CashierOnboardingShortcut } from './CashierOnboardingShortcut';
import { CashierSidebarFooter } from './CashierSidebarFooter';
import { CashierSidebarNavigation } from './CashierSidebarNavigation';
import { CashierSidebarSearch } from './CashierSearchTrigger';
import type { useCashierNavigation } from './useCashierNavigation';

type BoundaryProps = CashierSidebarProps &
  Pick<ReturnType<typeof useCashierNavigation>, 'isMobileSidebarOpen' | 'setIsMobileSidebarOpen'> & {unread: number; openChat: () => void};

function readSetupMode(): boolean {
  try {
    return sessionStorage.getItem(ONBOARDING_SETUP_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Mobile shell; Navigation Tree v2 owns the actual information architecture. */
export function CashierMobileSidebar({
  isMobileSidebarOpen,
  setIsMobileSidebarOpen,
  setIsOperatorDrawerOpen, unread, openChat,
  turno,
  turnoLoadState,
  setShowAbrirModal,
  planId,
  entitlements,
  showSalon = true,
  hasOnlineMenu,
  newSalesBlocked,
  isWsConnected,
  isSidebarTabActive,
  sidebarOrderCount, counts,
  handleSidebarNavigation,
  restaurantName,
  restaurantLogo,
}: BoundaryProps) {
  const swipe = useSidebarSwipe(setIsMobileSidebarOpen);
  const setupMode = readSetupMode();
  const groups = setupMode ? getCashierSetupSidebarGroupsForPlan(planId, entitlements) : getCashierSidebarGroupsForPlan(planId, entitlements, showSalon);
  const mainGroups = groups.filter(group => group.category !== 'Sistema');
  const footerGroups = groups.filter(group => group.category === 'Sistema');
  const shiftKnown = turnoLoadState === 'loaded';
  const shiftOpen = shiftKnown && turno?.status === 'aberto';
  const shiftClosed = shiftKnown && !turno;
  const shiftLabel = shiftOpen
    ? 'Caixa Aberto'
    : shiftClosed
      ? 'Caixa Fechado'
      : turnoLoadState === 'error'
        ? 'Estado indisponível'
        : 'Sincronizando caixa';

  React.useEffect(() => {
    if (!isMobileSidebarOpen) return;
    const trigger = document.getElementById('btn-mobile-caixa-sidebar-open');
    document.querySelector<HTMLButtonElement>('#mobile-caixa-sidebar [aria-label="Fechar menu"]')?.focus();
    return () => { if (!document.querySelector('dialog[open]')) trigger?.focus(); };
  }, [isMobileSidebarOpen]);
  return (
    <>
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-[90] flex lg:hidden animate-fade-in">
          <div
            onClick={() => setIsMobileSidebarOpen(false)}
            className="fixed inset-0 bg-koma-overlay"
          />
          <aside
            {...swipe}
            id="mobile-caixa-sidebar"
            onKeyDown={event => {
              if (event.currentTarget.contains(event.target as Node)) trapOverlayTab(event);
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Menu principal"
            className="cashier-sidebar cashier-sidebar--mobile relative w-[17rem] max-w-[88vw] flex flex-col justify-between shrink-0 h-full z-10 border-r border-koma-border overflow-y-auto"
          >
            <SidebarHeader data-koma-theme="dark" data-shift-state={!setupMode && shiftClosed ? 'closed' : !setupMode && shiftOpen ? 'open' : 'neutral'} className="cashier-sidebar__header p-3">
              <div className="cashier-sidebar__brand-row">
                <div className="cashier-sidebar__brand">
                  <span className="cashier-sidebar__logo-wrap"><KomaLogo size="md" withText variant="dark" /></span>
                  {setupMode && <span className="cashier-sidebar__brand-copy"><small>Configuração inicial</small></span>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsMobileSidebarOpen(false)}
                    className="cashier-sidebar__utility-button"
                    aria-label="Fechar menu"
                  >
                    <X size={20} aria-hidden="true"/>
                  </button>
                </div>
              </div>

              {setupMode ? <CashierOnboardingShortcut mobile /> : <>
                <CashierSidebarSearch groups={groups} entitlements={entitlements} hasOnlineMenu={hasOnlineMenu}
                  newSalesBlocked={newSalesBlocked} handleSidebarNavigation={handleSidebarNavigation} closeMobile/>
                <div className="cashier-sidebar__status-block" aria-label="Estado da loja e do caixa">
                  <StoreSwitchButton name={restaurantName === 'KÔMA' ? undefined : restaurantName}/>
                  {hasOnlineMenu && <OnlineOrderEmergencyControl header mobile isWsConnected={isWsConnected}
                    subscriptionBlocked={Boolean(newSalesBlocked)} onNavigateToSettings={() => handleSidebarNavigation('online_pedidos', true)}/>}
                  <CashierShiftStatus state={shiftOpen ? 'open' : shiftClosed ? 'closed' : 'loading'} label={shiftLabel}
                    onNavigate={() => handleSidebarNavigation('financeiro', true)}
                    onOpenShift={shiftClosed ? () => { setShowAbrirModal(true); setIsMobileSidebarOpen(false); } : undefined} />
                </div>
              </>}
            </SidebarHeader>

            <SidebarContent className="cashier-sidebar__content p-2">
              {setupMode && (
                <div className="mb-2 rounded-xl border border-koma-border bg-koma-raised/40 p-3 text-xs leading-relaxed text-koma-muted">
                  Configure o essencial para o primeiro turno. Vendas e caixa ficam bloqueados até a liberação.
                </div>
              )}
              <CashierSidebarNavigation
                groups={mainGroups} openChat={setupMode ? undefined : () => { setIsMobileSidebarOpen(false); openChat(); }} unread={unread}
                closeMobile
                counts={counts} expandActiveChildren
                hasOnlineMenu={hasOnlineMenu}
                newSalesBlocked={newSalesBlocked}
                isSidebarTabActive={isSidebarTabActive}
                sidebarOrderCount={sidebarOrderCount}
                handleSidebarNavigation={handleSidebarNavigation}
              />
            </SidebarContent>

            <SidebarFooter className="cashier-sidebar__footer cashier-sidebar__footer--mobile p-3 flex flex-col gap-2">
              <CashierSidebarNavigation groups={footerGroups} footer closeMobile hasOnlineMenu={hasOnlineMenu}
                newSalesBlocked={newSalesBlocked} isSidebarTabActive={isSidebarTabActive} counts={counts} sidebarOrderCount={sidebarOrderCount}
                handleSidebarNavigation={handleSidebarNavigation}/>
              {setupMode && <button type="button" className="cashier-sidebar__utility-button" title="Conta e preferências" aria-label="Abrir conta e preferências" onClick={() => {setIsOperatorDrawerOpen(true);setIsMobileSidebarOpen(false);}}><SlidersHorizontal size={20}/></button>}
              <CashierSidebarFooter
                restaurantName={restaurantName}
                restaurantLogo={restaurantLogo}
                onRestaurantClick={() => handleSidebarNavigation('config_aparencia')}
              />
            </SidebarFooter>
          </aside>
        </div>
      )}
    </>
  );
}
