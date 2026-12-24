import { useShellMotion } from './useCashierMotion';
import { RailTooltip } from './RailTooltip';
import { MessageSquare, PanelLeftClose, PanelLeftOpen, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { useSidebarSwipe } from './useSidebarSwipe';
import { SlidersHorizontal } from 'lucide-react';
import React from 'react';
import { KomaLogo } from '../../KomaLogo';
import { ONBOARDING_SETUP_MODE_KEY } from '../../onboarding/setupNavigation';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  useSidebar,
} from '../../ui/sidebar';
import { OnlineOrderEmergencyControl } from '../online-menu/OnlineOrderEmergencyControl';
import type { CashierSidebarProps } from './cashierNavigationContracts';
import { getCashierSetupSidebarGroupsForPlan, getCashierSidebarGroupsForPlan } from './cashierNavigation';
import { CashierOnboardingShortcut } from './CashierOnboardingShortcut';
import { CashierSidebarFooter } from './CashierSidebarFooter';
import { CashierSidebarNavigation } from './CashierSidebarNavigation';
import { CashierSidebarSearch } from './CashierSearchTrigger';

type BoundaryProps = CashierSidebarProps & {onToday: boolean; unread: number; openChat: () => void};

function readSetupMode(): boolean {
  try {
    return sessionStorage.getItem(ONBOARDING_SETUP_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Desktop shell; Navigation Tree v2 owns the actual information architecture. */
export function CashierDesktopSidebar({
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
  sidebarOrderCount, counts, onToday, unread, openChat,
  handleSidebarNavigation,
  restaurantName,
  restaurantLogo,
}: BoundaryProps) {
  const { open, setOpen, isMobile } = useSidebar();
  const rail = useShellMotion(open);
  const swipe = useSidebarSwipe(setOpen);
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

  if (isMobile) return setupMode ? null : <CashierSidebarSearch shortcutOnly
    groups={getCashierSidebarGroupsForPlan(planId, entitlements, showSalon)}
    entitlements={entitlements} hasOnlineMenu={hasOnlineMenu} newSalesBlocked={newSalesBlocked}
    handleSidebarNavigation={handleSidebarNavigation}/>;

  return (
    <Sidebar
      ref={rail} collapsible="icon"
      className="cashier-sidebar hidden lg:flex flex-col justify-between shrink-0"
    >
      <RailTooltip rail={rail} collapsed={!open}/>
      <SidebarHeader {...swipe} className="cashier-sidebar__header cashier-sidebar__drag-surface p-3.5">
        <div className="cashier-sidebar__brand-row">
          <button type="button" aria-expanded={open} aria-label={open ? 'Recolher menu' : 'Expandir menu'} onClick={() => setOpen(!open)} className="cashier-sidebar__brand group/brand">
            <span className="cashier-sidebar__logo-wrap cashier-sidebar__logo-wrap--expanded">
              <KomaLogo size="md" withText variant="dark" />
            </span>
            <span
              className="cashier-sidebar__logo-wrap cashier-sidebar__logo-wrap--compact"
              aria-hidden="true"
            >
              <KomaLogo size="md" variant="dark" contextualWordmark={false} alt="" />
            </span>
            {setupMode && <span className="cashier-sidebar__brand-copy"><small>Configuração inicial</small></span>}
            {open ? <PanelLeftClose size={15} className="ml-1"/> : <PanelLeftOpen size={14} className="sr-only"/>}
          </button>
          <button
            type="button"
            onClick={() => setIsOperatorDrawerOpen(true)}
            className="cashier-sidebar__utility-button"
            title="Conta e preferências"
            aria-label="Abrir conta e preferências"
          >
            <SlidersHorizontal size={20} aria-hidden="true" />
          </button>
        </div>

        {!setupMode && (
          <div className={clsx('cashier-shift-card', shiftOpen ? 'is-open' : shiftClosed ? 'is-closed' : 'is-loading')}>
            <button
              type="button"
              onClick={() => handleSidebarNavigation('financeiro')}
              className="cashier-shift-card__status flex-1 bg-transparent border-0 p-0 text-left cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              aria-label={`Turno atual: ${shiftLabel}. Ir para Caixa`}
            >
              {!open && <Wallet size={21} aria-hidden="true" />}
              <span className="cashier-shift-card__dot" aria-hidden="true" />
              <span className="cashier-shift-card__copy">
                <small>Turno atual</small>
                <strong>{shiftLabel}</strong>
              </span>
            </button>
            {shiftClosed && !onToday && (
              <button type="button" onClick={() => setShowAbrirModal(true)} className="cashier-shift-card__action is-open">
                Abrir caixa
              </button>
            )}
          </div>
        )}
        {!open && !setupMode && <button className="cashier-rail-chat relative grid size-10 place-items-center" type="button" aria-label={'Conversas · ' + unread + ' não lidas'} onClick={openChat}>
          <MessageSquare size={20} aria-hidden="true"/>{unread > 0 && <span className="absolute right-0 top-0 rounded-full bg-koma-foreground px-1 text-[10px] text-koma-panel">{unread}</span>}
        </button>}
      </SidebarHeader>

      <SidebarContent className="cashier-sidebar__content p-2">
        <div className="mb-2">
          {setupMode ? (
            <CashierOnboardingShortcut />
          ) : (
            <CashierSidebarSearch
              groups={getCashierSidebarGroupsForPlan(planId, entitlements, showSalon)}
              entitlements={entitlements}
              hasOnlineMenu={hasOnlineMenu}
              newSalesBlocked={newSalesBlocked}
              handleSidebarNavigation={handleSidebarNavigation}
            />
          )}
        </div>
        {setupMode && (
          <div className="mb-2 rounded-xl border border-koma-border bg-koma-raised/40 p-3 text-[10px] leading-relaxed text-koma-muted group-data-[collapsible=icon]:hidden">
            Configure o que o restaurante precisa para o primeiro turno. Vendas e caixa continuam bloqueados até a liberação.
          </div>
        )}
        <CashierSidebarNavigation
          groups={setupMode
            ? getCashierSetupSidebarGroupsForPlan(planId, entitlements)
            : getCashierSidebarGroupsForPlan(planId, entitlements, showSalon)}
          hasOnlineMenu={hasOnlineMenu}
          newSalesBlocked={newSalesBlocked}
          isSidebarTabActive={isSidebarTabActive}
          counts={counts} sidebarOrderCount={sidebarOrderCount}
          handleSidebarNavigation={handleSidebarNavigation}
        />
      </SidebarContent>

      <SidebarFooter className="cashier-sidebar__footer p-3 flex flex-col gap-2">
        {!setupMode && hasOnlineMenu && (
          <OnlineOrderEmergencyControl
            isWsConnected={isWsConnected}
            subscriptionBlocked={Boolean(newSalesBlocked)}
            onNavigateToSettings={() => handleSidebarNavigation('online_pedidos')}
          />
        )}
        <CashierSidebarFooter
          restaurantName={restaurantName}
          restaurantLogo={restaurantLogo}
          onRestaurantClick={() => handleSidebarNavigation('config_aparencia')}
        />
      </SidebarFooter>
      <div {...swipe} className="cashier-sidebar__rail" role="separator" tabIndex={0}
        aria-label="Largura do menu: arraste para recolher ou expandir"
        aria-orientation="vertical" aria-valuemin={0} aria-valuemax={1} aria-valuenow={open ? 1 : 0}
        aria-valuetext={open ? 'Expandido' : 'Recolhido'}
        title="Arraste para recolher ou expandir · ← →"
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault(); setOpen(event.key === 'ArrowRight');
          }
        }}><span aria-hidden="true" /></div>
    </Sidebar>
  );
}
