import { useEffect, useId, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Tip = {text: string; x: number; y: number; visible: boolean};

/** A single persistent tooltip moves between controls; no per-icon portals. */
export function RailTooltip({ rail, collapsed }: {rail: RefObject<HTMLDivElement | null>; collapsed: boolean}) {
  const [tip, setTip] = useState<Tip | null>(null);
  const id = useId();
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
        setTip({text,x:root.getBoundingClientRect().right+6,y:Math.max(70,Math.min(innerHeight-24,r.top+r.height/2)),visible:true});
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
      setTip(prev => prev?.visible ? {...prev, x:root.getBoundingClientRect().right+6, y:Math.max(70,Math.min(innerHeight-24,r.top+r.height/2))} : prev);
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
    className="cashier-rail-tooltip pointer-events-none fixed z-[100] max-w-64 rounded-md border border-koma-border bg-koma-panel px-3 py-2 text-xs text-koma-foreground"
    style={{transform:`translate3d(${tip.x}px,${tip.y}px,0) translateY(-50%)`,opacity:tip.visible?1:0}}>{tip.text}</span>,document.body);
}
