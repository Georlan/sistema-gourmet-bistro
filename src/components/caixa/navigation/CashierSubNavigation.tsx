import { useActiveMarker } from './useCashierMotion';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SubscriptionEntitlements, SubscriptionPlanId } from '../../../config/subscriptionPlans';
import { getCashierHorizontalItems, isCashierNavigationActive } from './cashierNavigation';
import { isFeaturePending } from '../../../config/panelFeatureStatus';

const catalogShortLabels: Record<string, string> = {
  cardapio_promocoes: 'Promoções',
  cardapio_preparo: 'Preparo',
};

interface Props {
  activeTab: string;
  activeSubTab: string;
  planId: SubscriptionPlanId;
  entitlements?: SubscriptionEntitlements;
  showSalon?: boolean;
  showPhysicalConfig?: boolean;
  setupMode: boolean;
  onNavigate: (id: string) => void;
  counts?: Record<string, number>;
  newSalesBlocked?: boolean;
}

export function CashierSubNavigation({ activeTab, activeSubTab, planId, entitlements, showSalon = true, showPhysicalConfig = showSalon, setupMode, onNavigate, counts = {}, newSalesBlocked = false }: Props) {
  const items = getCashierHorizontalItems(activeTab, planId, entitlements, setupMode, showSalon, showPhysicalConfig);
  const scrollRef = useActiveMarker('[aria-current="page"]', true);
  const position = useRef({ userPositioned: false, revealed: 0 });
  useEffect(() => { position.current = { userPositioned: false, revealed: 0 }; }, [activeTab, activeSubTab]);
  const [edges, setEdges] = useState({ left: false, right: false });
  const itemKey = items.map(item => item.id).join('|');
  const isCatalog = activeTab === 'cardapio';
  const isOnlineMenu = activeTab === 'cardapio_digital';
  const isPdvContext = activeTab === 'operacao' && activeSubTab === 'balcao';

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const preserveUserPosition = () => { position.current.userPositioned = true; };
    let frame = 0;
    const update = () => {
      const left = scroller.scrollLeft > 2;
      const right = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2;
      // The old handler created a fresh object (and React render) for every
      // scroll event even when neither arrow's state had changed.
      setEdges(previous => previous.left === left && previous.right === right
        ? previous : { left, right });
    };
    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const revealButton = (button: HTMLElement) => {
      // The positioned scroller is the button offset parent. Use local
      // coordinates so reserved arrow gutters do not cut the focused label.
      const track = scroller.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      if (target.left < track.left + 1) scroller.scrollLeft -= Math.ceil(track.left + 1 - target.left);
      else if (target.right > track.right - 1) {
        scroller.scrollLeft += Math.ceil(target.right - track.right + 1);
      }
    };
    const revealFocusedTab = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches('button[data-navigation-id]')) return;
      revealButton(event.target);
      position.current.userPositioned = true;
      scheduleUpdate();
    };
    const revealSelected = () => {
      // Start the PDV strip at Pedidos, then reveal Novo pedido only if the
      // current viewport or text size would clip the active destination.
      if (isPdvContext && window.matchMedia('(max-width: 767px)').matches) {
        scroller.scrollLeft = 0;
        const selected = scroller.querySelector<HTMLElement>('[aria-current="page"]');
        if (selected) revealButton(selected);
        position.current.revealed = scroller.scrollLeft;
        update();
        return;
      }
      const selected = scroller.querySelector<HTMLElement>('[aria-current="page"]');
      if (selected) revealButton(selected);
      position.current.revealed = scroller.scrollLeft;
      update();
    };
    const onScroll = () => {
      if (Math.abs(scroller.scrollLeft - position.current.revealed) > 1) preserveUserPosition();
      scheduleUpdate();
    };
    if (position.current.userPositioned) update();
    else revealSelected();
    const observer = new ResizeObserver(() => {
      // ResizeObserver must not synchronously measure and re-render during
      // a fast swipe or a font/layout update.
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (position.current.userPositioned) update();
        else revealSelected();
      });
    });
    observer.observe(scroller);
    // Text scaling changes child widths even when the viewport is unchanged.
    for (const child of scroller.children) observer.observe(child);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('focusin', revealFocusedTab);
    scroller.addEventListener('pointerdown', preserveUserPosition, { passive: true });
    scroller.addEventListener('wheel', preserveUserPosition, { passive: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('focusin', revealFocusedTab);
      scroller.removeEventListener('pointerdown', preserveUserPosition);
      scroller.removeEventListener('wheel', preserveUserPosition);
    };
  }, [activeTab, activeSubTab, itemKey, isOnlineMenu, isPdvContext]);

  if (!items.length) return null;
  return (
    <nav id="cashier-sales-subnav" className={`cashier-subnav cashier-subnav--shared flex shrink-0 border-b border-koma-border${isCatalog ? " koma-menu-navigation" : ""}${activeTab === "operacao" ? " cashier-subnav--sales" : ""}${isPdvContext ? " cashier-subnav--pdv-context" : ""}`} aria-label="Telas desta área" data-overflow-left={edges.left} data-overflow-right={edges.right}>
      <button type="button" className={`cashier-subnav__arrow${!edges.left && !edges.right ? ' is-unneeded' : ''}`} aria-label="Ver abas anteriores" disabled={!edges.left} onClick={() => scrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}><ChevronLeft size={16} /></button>
      <div ref={scrollRef} className="cashier-subnav__scroll">
        {items.map(item => {
          const selected = isCashierNavigationActive(item.id, activeTab, activeSubTab);
          const locked = newSalesBlocked && item.id === 'vendas_novo_pedido';
          const pending = Boolean(item.pendingFeatureId && isFeaturePending(item.pendingFeatureId));
          const count = counts[item.id];
          const countTitle = isCatalog && count !== undefined
            ? item.id === 'cardapio_produtos'
              ? `${count} ${count === 1 ? 'produto cadastrado' : 'produtos cadastrados'} na loja`
              : item.id === 'cardapio_preparo'
                ? `${count} ${count === 1 ? 'categoria cadastrada' : 'categorias cadastradas'} na loja`
                : undefined
            : undefined;
          const buttonAriaLabel = countTitle ? `${item.label}, ${countTitle}` : item.label;
          return <button disabled={locked} title={locked ? 'Bloqueado por falta de pagamento' : countTitle} key={item.id} type="button" id={`${item.target.tab}-subtab-${item.target.subTab}`} data-navigation-id={item.id} data-locked={locked ? 'true' : undefined} className={`cashier-subnav__button${selected ? ' is-active' : ''}${locked ? ' is-locked' : ''}`} aria-current={selected ? 'page' : undefined} aria-label={buttonAriaLabel} onClick={() => onNavigate(item.id)}>
            {selected && <span className="cashier-marker" aria-hidden="true"/>}
            {isCatalog && catalogShortLabels[item.id] ? (
              <>
                <span className="koma-menu-tab-short">{catalogShortLabels[item.id]}</span>
                <span className="koma-menu-tab-full">{item.label}</span>
              </>
            ) : <span className="cashier-subnav__label">{item.label}</span>}
            {count !== undefined && <span className={isCatalog ? 'koma-menu-tab-count ml-2 font-semibold tabular-nums' : 'ml-2 font-semibold tabular-nums'} title={countTitle}>{count}</span>}
            {pending && <span className="ml-1.5 shrink-0 whitespace-nowrap rounded border border-koma-border bg-koma-raised px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted">Pendente</span>}
          </button>;
        })}
      </div>
      <button type="button" className={`cashier-subnav__arrow${!edges.left && !edges.right ? ' is-unneeded' : ''}`} aria-label="Ver próximas abas" disabled={!edges.right} onClick={() => scrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}><ChevronRight size={16} /></button>
    </nav>
  );
}
