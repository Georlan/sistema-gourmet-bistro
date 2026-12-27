import { useEffect, useState } from 'react';
import { fetchReceipts, providers, receiptStatus } from '../payments/pixReceiptsClient';
import { openPixReceipts } from '../payments/pixNavigation';

export function OrderPixLink({ apiBaseUrl, authorization, comandaId, close }: {
  apiBaseUrl: string; authorization: string; comandaId: string; close: () => void;
}) {
  const [label, setLabel] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLabel('');
    queueMicrotask(async () => {
      if (signal.aborted || !authorization) return;
      try {
        const result = await fetchReceipts(apiBaseUrl, { Authorization: authorization },
          { period: 'today', page: 1, comanda_id: comandaId }, signal);
        const item = result.items.find(row => row.comanda_id === comandaId);
        if (!item || signal.aborted) return;
        const format = new Intl.DateTimeFormat('pt-BR', {
          timeZone: result.timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
        });
        const at = (value: string) => format.format(new Date(value));
        setLabel([providers[item.provider], receiptStatus(item), 'Criação em ' + at(item.created_at),
          item.confirmed_at && 'Confirmação em ' + at(item.confirmed_at)].filter(Boolean).join(' · '));
      } catch {
        // The normal payment status in the order remains authoritative.
      }
    });
    return () => controller.abort();
  }, [apiBaseUrl, authorization, comandaId]);
  if (!label) return null;
  return <div className="flex flex-wrap items-center justify-between gap-x-3 border-t border-koma-border text-sm text-koma-secondary">
    <span>{label}</span>
    <button type="button" className="min-h-11 font-bold text-koma-foreground underline underline-offset-4"
      onClick={() => { close(); openPixReceipts({ comanda_id: comandaId }); }}>Ver recebimento Pix</button>
  </div>;
}
