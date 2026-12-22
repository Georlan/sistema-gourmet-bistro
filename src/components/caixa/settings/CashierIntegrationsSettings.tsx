import { handleTabNavigation } from '../../shared/handleTabNavigation';
import { useMemo, useState } from 'react';
import { KomaPaymentsSettings } from './KomaPaymentsSettings';
import { CashierFiscalSettings } from './CashierFiscalSettings';
import { RestaurantWhatsAppSettings } from './RestaurantWhatsAppSettings';
import { CashierCustomerWhatsAppSettings } from './CashierCustomerWhatsAppSettings';
import { CashierIfoodChannelSettings } from './CashierIfoodChannelSettings';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  section?: 'integrations' | 'fiscal';
}

/** Technical integrations owner. Channel screens only consume integration status/capabilities. */
export function CashierIntegrationsSettings({ apiBaseUrl, authHeaders, section = 'integrations' }: Props) {
  // Fiscal drafts and credentials belong to one authenticated API scope. A new
  // scope must get a fresh subtree; equivalent header objects preserve drafts.
  // The identity stays in memory only and is never rendered, logged or stored.
  const [activeIntegration, setActiveIntegration] = useState<'payments' | 'channels' | 'whatsapp'>('payments');
  const fiscalScopeKey = JSON.stringify([
    apiBaseUrl,
    [...new Headers(authHeaders).entries()].sort(([a], [b]) => a.localeCompare(b)),
  ]);
  const fiscalAuthHeaders = useMemo(
    () => ({ ...authHeaders }),
    [fiscalScopeKey],
  );

  return (
    <div className="space-y-4">
      {section === 'fiscal' ? (
        <CashierFiscalSettings key={fiscalScopeKey} apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
      ) : (
        <div className="max-w-6xl space-y-3 [overflow-wrap:anywhere] [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--koma-focus-ring)] [&_button]:min-h-[44px]">
          <div className="flex gap-1.5 sm:gap-2" role="tablist" aria-label="Tipos de integração" onKeyDown={handleTabNavigation}>
            {([['payments', 'Pagamentos'], ['channels', 'Canais iFood'], ['whatsapp', 'WhatsApp']] as const).map(([id, name]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeIntegration === id}
                aria-controls="integration-panel"
                tabIndex={activeIntegration === id ? 0 : -1}
                onClick={() => setActiveIntegration(id)}
                className="min-w-0 flex-1 rounded-xl border border-koma-border bg-koma-panel px-1 py-2 text-xs font-bold text-koma-secondary hover:bg-koma-raised aria-selected:border-transparent aria-selected:bg-[var(--koma-action-bg)] aria-selected:text-[var(--koma-action-text)] sm:flex-none sm:px-4 sm:text-sm"
              >
                {name}
              </button>
            ))}
          </div>

          {activeIntegration === 'payments' ? (
            <div id="integration-panel" role="tabpanel" aria-label="Integrações de pagamento">
              <KomaPaymentsSettings key={fiscalScopeKey} apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
            </div>
          ) : activeIntegration === 'channels' ? (
            <div id="integration-panel" role="tabpanel" aria-label="Marketplaces e canais externos" className="space-y-4">
              <CashierIfoodChannelSettings key={fiscalScopeKey} apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
            </div>
          ) : (
            <div id="integration-panel" role="tabpanel" aria-label="Integrações de WhatsApp" key={fiscalScopeKey} className="grid items-start gap-4 xl:grid-cols-2">
              <RestaurantWhatsAppSettings apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
              <CashierCustomerWhatsAppSettings apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
