import { useEffect, useRef } from 'react';

type Props = {
  readonly count: number;
  readonly open: boolean;
  readonly onOpen: () => void;
};

export function CashierNewOrdersButton({ count, open, onOpen }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && (!document.activeElement || document.activeElement === document.body)) {
      trigger.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <button
      ref={trigger}
      type="button"
      onClick={onOpen}
      className="orders-new-orders cashier-topbar__incoming-orders"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? 'cashier-new-orders-drawer' : undefined}
      title="Novos pedidos"
      data-has-orders={count > 0}
    >
      <img src="/brand/cashier/inbox-orders-v1.svg" alt="" aria-hidden="true" width="28" height="28" />
      <span className="cashier-topbar__incoming-label">Novos pedidos</span>
      {count > 0 && <span className="orders-new-orders__count">{count}</span>}
    </button>
  );
}
