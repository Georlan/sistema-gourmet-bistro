import { useCallback, useState } from 'react';

type SalesRestriction = { canManageBilling: boolean };

/** Keep the last confirmed restriction for this session, never another tenant's. */
export function useCashierSalesRestriction(identity: string) {
  const [startBillingSlot, setStartBillingSlot] = useState<HTMLDivElement | null>(null);
  const [confirmed, setConfirmed] = useState<{ identity: string; restriction: SalesRestriction } | null>(null);
  const onSalesRestriction = useCallback((restriction: SalesRestriction | null) => {
    setConfirmed(previous => {
      if (!restriction) return null;
      if (previous?.identity === identity && previous.restriction.canManageBilling === restriction.canManageBilling) {
        return previous;
      }
      return { identity, restriction };
    });
  }, [identity]);

  return { paymentBlock: confirmed?.identity === identity ? confirmed.restriction : null, onSalesRestriction, startBillingSlot, setStartBillingSlot };
}
