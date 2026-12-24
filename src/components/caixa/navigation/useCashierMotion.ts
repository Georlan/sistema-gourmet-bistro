import { useLayoutEffect, useRef } from 'react';

const motionAllowed = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Measure the selected item in the scroller's coordinates, independent of scroll.
export function useActiveMarker(selector: string, horizontal = false) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<{id: string; position: number} | null>(null);
  useLayoutEffect(() => {
    const box = root.current;
    const item = box?.querySelector<HTMLElement>(selector);
    const marker = item?.querySelector<HTMLElement>('.cashier-marker');
    if (!box || !item || !marker) { last.current = null; return; }
    const position = horizontal ? item.offsetLeft : item.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const id = item.dataset.navigationId ?? '';
    const from = last.current;
    last.current = {id, position};
    if (!from || from.id === id || !motionAllowed()) return;
    const axis = horizontal ? 'X' : 'Y';
    marker.animate([{ transform: 'translate' + axis + '(' + (from.position - position) + 'px)' },
      { transform: 'none' }], {duration: 220, easing: 'ease-out'});
  });
  return root;
}

export function useShellMotion(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(open);
  const animations = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const sidebar = ref.current?.querySelector<HTMLElement>('.cashier-sidebar');
    if (previous.current === open || !sidebar) return;
    previous.current = open;
    if (!motionAllowed()) { animations.current.forEach(animation => animation.cancel()); return; }
    const transform = animations.current.some(animation => animation.playState === 'running') ? getComputedStyle(sidebar).transform : 'none';
    const continuation = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41;
    animations.current.forEach(animation => animation.cancel());
    animations.current = [];
    const main = sidebar.closest('.cashier-shell')?.querySelector<HTMLElement>('.cashier-main');
    const style = getComputedStyle(sidebar);
    const delta = (parseFloat(style.getPropertyValue('--sidebar-width')) -
      parseFloat(style.getPropertyValue('--sidebar-width-icon'))) * parseFloat(getComputedStyle(document.documentElement).fontSize);
    const timing = {duration:200, easing:'ease-out'};
    const drag = Number.parseFloat(sidebar.parentElement?.style.getPropertyValue('--kc-drag-x') || '0');
    const distance = (open ? -delta : delta) + drag + continuation;
    const frames = [{transform:'translateX(' + distance + 'px)'},{transform:'none'}];
    if (main) animations.current.push(main.animate(frames, timing));
    // Keep icons anchored while the leading edge follows the content.
    animations.current.push(sidebar.animate(frames, timing));
    if (sidebar.firstElementChild) animations.current.push(sidebar.firstElementChild.animate([{transform:'translateX(' + -distance + 'px)'},{transform:'none'}], timing));
    sidebar.querySelectorAll('.cashier-nav-label,.cashier-sidebar__logo-wrap,.cashier-shift-card__copy').forEach(label =>
      animations.current.push(label.animate([{opacity:0, transform:'translateX(-6px)'},{opacity:1,transform:'none'}], timing)));
    const indicator = sidebar.querySelector('.cashier-sidebar__toggle svg');
    if (indicator) animations.current.push(indicator.animate([{opacity:.5},{opacity:1}],timing));
  }, [open]);
  return ref;
}
