import { useLayoutEffect, useState } from 'react';

export function useStoreAppearanceHeader() {
  const [storeAppearanceHeader, setStoreAppearanceHeader] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const tabs = storeAppearanceHeader?.previousElementSibling;
    if (!storeAppearanceHeader || !(tabs instanceof HTMLElement)) return;
    const update = () => {
      const offset = Number.parseFloat(getComputedStyle(tabs).top) || 0;
      storeAppearanceHeader.style.top = `${offset + tabs.getBoundingClientRect().height}px`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(tabs);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [storeAppearanceHeader]);

  return [storeAppearanceHeader, setStoreAppearanceHeader] as const;
}
