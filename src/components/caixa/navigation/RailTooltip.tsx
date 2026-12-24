import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Tip = {text: string; x: number; y: number; visible: boolean; active: boolean; header: boolean; icon: SVGElement | null};

/** A single persistent tooltip moves between controls; no per-icon portals. */
export function RailTooltip({ rail, collapsed }: {rail: RefObject<HTMLDivElement | null>; collapsed: boolean}) {
  const [tip, setTip] = useState<Tip | null>(null);
  const id = useId();
  const iconRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    iconRef.current?.replaceChildren(...(tip?.icon ? [tip.icon.cloneNode(true)] : []));
  }, [tip?.icon]);
  useEffect(() => {
    const root = rail.current;
    if (!root) return;
    let timer = 0, hideTimer = 0, warmUntil = 0;
    let current: HTMLElement | null = null;
    let title = '', previousDescription: string | null = null;
    const eligible = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      const button = target.closest<HTMLElement>('button,[role="separator"]');
      return button && root.contains(button) && (collapsed || button.hasAttribute('data-cashier-tooltip')) ? button : null;
    };
    const restore = () => {
      if (!current) return;
      if (title && !current.hasAttribute('title')) current.title = title;
      if (previousDescription) current.setAttribute('aria-describedby', previousDescription);
      else current.removeAttribute('aria-describedby');
      current = null;
    };
    const hide = () => {
      window.clearTimeout(timer); window.clearTimeout(hideTimer);
      restore(); setTip(prev => prev ? {...prev, visible:false} : null);
      warmUntil = performance.now()+300;
    };
    const enter = (event: Event) => {
      const button = eligible(event.target);
      if (!button || button === current) return;
      if (event.type === 'focusin' && !button.matches(':focus-visible')) return;
      window.clearTimeout(timer); window.clearTimeout(hideTimer);
      const warm = Boolean(current) || performance.now() < warmUntil;
      restore(); current = button;
      title = button.title;
      previousDescription = button.getAttribute('aria-describedby');
      const text = button.dataset.cashierTip || button.getAttribute('aria-label') || title || button.innerText;
      if (title) button.removeAttribute('title');
      const show = () => {
        if (current !== button) return;
        const r = button.getBoundingClientRect();
        button.setAttribute('aria-describedby', previousDescription ? `${previousDescription} ${id}` : id);
        setTip({text,x:collapsed ? r.left : root.getBoundingClientRect().right+6,y:Math.max(22,Math.min(innerHeight-22,r.top+r.height/2)),visible:true,active:button.getAttribute('data-active')==='true',header:Boolean(button.closest('.cashier-sidebar__header[data-shift-state="closed"]')),icon:collapsed ? button.querySelector('svg') : null});
      };
      if (warm || event.type === 'focusin') show(); else timer = window.setTimeout(show,300);
    };
    const leave = (event: Event) => {
      const next = (event as MouseEvent).relatedTarget;
      if (next instanceof Node && current?.contains(next)) return;
      if (eligible(next)) { window.clearTimeout(timer); return; }
      window.clearTimeout(timer);
      hideTimer = window.setTimeout(hide,70);
    };
    const onScroll = () => {
      if (!current) return;
      const r = current.getBoundingClientRect();
      if (!(current.matches(':hover') || current.matches(':focus-visible')) || r.bottom < 0 || r.top > innerHeight) { hide(); return; }
      setTip(prev => prev?.visible ? {...prev, x:collapsed ? r.left : root.getBoundingClientRect().right+6, y:Math.max(22,Math.min(innerHeight-22,r.top+r.height/2))} : prev);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    root.addEventListener('pointerdown',hide);
    root.addEventListener('pointerover',enter);
    root.addEventListener('focusin',enter);
    root.addEventListener('pointerout',leave);
    root.addEventListener('focusout',leave);
    root.addEventListener('scroll',onScroll,true);
    root.addEventListener('keydown',escape);
    return () => {
      hide();
      root.removeEventListener('pointerdown',hide);
      root.removeEventListener('pointerover',enter);
      root.removeEventListener('focusin',enter);
      root.removeEventListener('pointerout',leave);
      root.removeEventListener('focusout',leave);
      root.removeEventListener('scroll',onScroll,true);
      root.removeEventListener('keydown',escape);
    };
  },[rail,collapsed,id]);
  return tip && createPortal(<span id={id} role={tip.visible ? 'tooltip' : undefined} aria-hidden={!tip.visible}
    className="cashier-rail-tooltip pointer-events-none fixed z-[100]" data-pill={collapsed} data-active={tip.active} data-header={tip.header}
    style={{transform:`translate3d(${tip.x}px,${tip.y}px,0) translateY(-50%)`,opacity:tip.visible?1:0}}>{collapsed && <span ref={iconRef} className="cashier-rail-tooltip__icon" aria-hidden="true"/>}<span className="cashier-rail-tooltip__label">{tip.text.split(" · ")[0]}</span>{tip.text.includes(" · ") && <small>{tip.text.split(" · ").slice(1).join(" · ")}</small>}</span>,document.body);
}
