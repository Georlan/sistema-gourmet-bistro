import type { Filters } from './pixReceiptsClient';

export const PIX_NAVIGATION = 'koma:open-pix-receipts';

// The mounted Caixa owns navigation. Never persist an order id across sessions.
export function openPixReceipts(filters?: Partial<Filters>) {
  window.dispatchEvent(new CustomEvent(PIX_NAVIGATION, {
    detail: filters?.start && filters.end ? { ...filters, period: 'custom' } : filters,
  }));
}
