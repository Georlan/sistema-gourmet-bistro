import { trapOverlayTab } from '../../shared/trapOverlayTab';
import clsx from 'clsx';
import { useSidebarSwipe } from './useSidebarSwipe';
import { SlidersHorizontal, X } from 'lucide-react';
import React from 'react';
import { KomaLogo } from '../../KomaLogo';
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
  Pick<ReturnType<typeof useCashierNavigation>, 'isMobileSidebarOpen' | 'setIsMobileSidebarOpen'>;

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
  setIsOperatorDrawerOpen,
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
            <SidebarHeader className="cashier-sidebar__header p-3">
              <div className="cashier-sidebar__brand-row">
                <div className="cashier-sidebar__brand">
                  <span className="cashier-sidebar__logo-wrap"><KomaLogo size="md" withText variant="dark" /></span>
                  {setupMode && <span className="cashier-sidebar__brand-copy"><small>Configuração inicial</small></span>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsOperatorDrawerOpen(true);
                      setIsMobileSidebarOpen(false);
                    }}
                    className="cashier-sidebar__utility-button"
                    title="Conta e preferências"
                    aria-label="Abrir conta e preferências"
                  >
                    <SlidersHorizontal size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsMobileSidebarOpen(false)}
                    className="cashier-sidebar__utility-button"
                    aria-label="Fechar menu"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {!setupMode && (
                <div className={clsx('cashier-shift-card', shiftOpen ? 'is-open' : shiftClosed ? 'is-closed' : 'is-loading')}>
                  <button
                    type="button"
                    onClick={() => handleSidebarNavigation('financeiro', true)}
                    className="cashier-shift-card__status flex-1 bg-transparent border-0 p-0 text-left cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    aria-label={`Turno atual: ${shiftLabel}. Ir para Caixa`}
                  >
                    <span className="cashier-shift-card__dot" aria-hidden="true" />
                    <span className="cashier-shift-card__copy">
                      <small>Turno atual</small>
                      <strong>{shiftLabel}</strong>
                    </span>
                  </button>
                  {shiftClosed && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowAbrirModal(true);
                        setIsMobileSidebarOpen(false);
                      }}
                      className="cashier-shift-card__action is-open"
                    >
                      Abrir caixa
                    </button>
                  )}
                </div>
              )}
            </SidebarHeader>

            <SidebarContent className="cashier-sidebar__content p-2">
              <div className="mb-2">
                {setupMode ? (
                  <CashierOnboardingShortcut mobile />
                ) : (
                  <CashierSidebarSearch
                    groups={getCashierSidebarGroupsForPlan(planId, entitlements, showSalon)}
                    entitlements={entitlements}
                    hasOnlineMenu={hasOnlineMenu}
                    newSalesBlocked={newSalesBlocked}
                    handleSidebarNavigation={handleSidebarNavigation}
                    closeMobile
                  />
                )}
              </div>
              {setupMode && (
                <div className="mb-2 rounded-xl border border-koma-border bg-koma-raised/40 p-3 text-xs leading-relaxed text-koma-muted">
                  Configure o essencial para o primeiro turno. Vendas e caixa ficam bloqueados até a liberação.
                </div>
              )}
              <CashierSidebarNavigation
                groups={setupMode
                  ? getCashierSetupSidebarGroupsForPlan(planId, entitlements)
                  : getCashierSidebarGroupsForPlan(planId, entitlements, showSalon)}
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
              {!setupMode && hasOnlineMenu && (
                <OnlineOrderEmergencyControl
                  mobile
                  isWsConnected={isWsConnected}
                  subscriptionBlocked={Boolean(newSalesBlocked)}
                  onNavigateToSettings={() => handleSidebarNavigation('online_pedidos', true)}
                />
              )}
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
