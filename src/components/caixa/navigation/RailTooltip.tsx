import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export function RailTooltip({ rail, collapsed }: {rail: RefObject<HTMLDivElement | null>; collapsed: boolean}) {
  const [tip, setTip] = useState<{text:string; x:number; y:number} | null>(null);
  useEffect(() => {
    const root = rail.current;
    if (!root) return;
    let timer: number;
    let warmUntil = 0;
    let current: HTMLElement | null = null;
    let title = '';
    const hide = () => {
      clearTimeout(timer);
      if (title && current && !current.hasAttribute('title')) current.title = title;
      current = null;
      setTip(null);
    };
    const enter = (event: Event) => {
      const button = (event.target as Element).closest<HTMLElement>('button,[role="separator"]');
      if (!button || button === current || (!collapsed && !button.hasAttribute('data-cashier-tooltip'))) return;
      if (event.type === 'focusin' && !button.matches(':focus-visible')) return;
      hide();
      current = button;
      title = button.title;
      const text = button.getAttribute('aria-label') || title || button.innerText;
      if (title) button.removeAttribute('title');
      timer = window.setTimeout(() => {
        const r = button.getBoundingClientRect();
        warmUntil = Infinity;
        setTip({text,x:root.getBoundingClientRect().right+6,y:Math.max(70,Math.min(innerHeight-24,r.top+r.height/2))});
      }, performance.now() < warmUntil || event.type === 'focusin' ? 0 : 300);
    };
    const leave = (event: Event) => {
      const next = (event as MouseEvent).relatedTarget;
      if (next instanceof Node && current?.contains(next)) return;
      if (warmUntil === Infinity) warmUntil = performance.now()+300;
      hide();
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    root.addEventListener('pointerdown',hide);
    root.addEventListener('pointerover',enter);
    root.addEventListener('focusin',enter);
    root.addEventListener('pointerout',leave);
    root.addEventListener('focusout',leave);
    root.addEventListener('scroll',hide,true);
    root.addEventListener('keydown',escape);
    return () => {
      hide();
      root.removeEventListener('pointerdown',hide);
      root.removeEventListener('pointerover',enter);
      root.removeEventListener('focusin',enter);
      root.removeEventListener('pointerout',leave);
      root.removeEventListener('focusout',leave);
      root.removeEventListener('scroll',hide,true);
      root.removeEventListener('keydown',escape);
    };
  },[rail,collapsed]);
  return tip && createPortal(<span role="tooltip" className="pointer-events-none fixed z-[100] max-w-64 -translate-y-1/2 rounded-md border border-koma-border bg-koma-panel px-3 py-2 text-xs text-koma-foreground" style={{left:tip.x, top:tip.y}}>{tip.text}</span>,document.body);
}
