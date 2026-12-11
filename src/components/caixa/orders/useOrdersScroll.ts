import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Keep only offsets, within the mounted cashier. Mobile has one scroller,
 * desktop has an independent scroller per visible lane. */
export function useOrdersScroll(
  root: RefObject<HTMLElement | null>, visible: boolean, scope: string, stage: string,
) {
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => { positions.current.clear(); }, [scope]);
  useLayoutEffect(() => {
    if (!visible || !root.current) return;
    const saved = positions.current;
    const targets = new Map<string, HTMLElement>();
    const region = root.current.querySelector<HTMLElement>('.orders-workspace__scroll-region');
    if (region) targets.set('mobile-' + stage, region);
    for (const lane of ['salon', 'digital', 'delivery']) {
      const body = root.current.querySelector<HTMLElement>('.orders-column--' + lane + ' .orders-column__body');
      if (body) targets.set(lane, body);
    }
    // React can remove the subtree before the parent's layout cleanup.
    // Record on scroll while nodes still have geometry, without re-rendering.
    const listeners: Array<() => void> = [];
    targets.forEach((el, key) => {
      el.scrollTop = saved.get(key) ?? 0;
      const remember = () => { if (el.clientHeight) saved.set(key, el.scrollTop); };
      el.addEventListener('scroll', remember, { passive: true });
      listeners.push(() => el.removeEventListener('scroll', remember));
    });
    return () => listeners.forEach(remove => remove());
  }, [root, visible, scope, stage]);
}
