import { useEffect, useRef, useState } from 'react';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smooth, interruptible count-up (ease-out cubic) respecting prefers-reduced-motion. */
export function useAnimatedNumber(target: number, durationMs = 240): number {
  const [display, setDisplay] = useState<number>(() => (prefersReducedMotion() ? target : 0));
  const previousRef = useRef<number>(prefersReducedMotion() ? target : 0);

  useEffect(() => {
    if (!Number.isFinite(target)) return;
    if (prefersReducedMotion()) {
      previousRef.current = target;
      setDisplay(target);
      return;
    }

    const from = previousRef.current;
    if (from === target) {
      setDisplay(target);
      return;
    }

    let frameId = 0;
    const start = performance.now();

    const step = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = from + (target - from) * eased;
      setDisplay(next);

      if (progress < 1) {
        frameId = window.requestAnimationFrame(step);
      } else {
        previousRef.current = target;
      }
    };

    frameId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(frameId);
      previousRef.current = target;
    };
  }, [target, durationMs]);

  return display;
}
