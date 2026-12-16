import { useCallback, useEffect, useRef, useState } from 'react';
import type { CashierNotice } from '../cashierContracts';

/** Owns the lifetime of the current transient notice. */
export function useCashierNotice() {
  const [toastData, setToastData] = useState<{ msg: string; type: 'success' | 'error' | 'info'; placement?: 'operation' } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const showToast: CashierNotice = useCallback((msg, type = 'success', placement) => {
    if (timer.current) clearTimeout(timer.current);
    setToastData({ msg, type, placement });
    timer.current = setTimeout(() => { setToastData(null); timer.current = null; }, placement === 'operation' ? 5500 : 3000);
  }, []);
  return { toastData, showToast };
}
