import React, { useMemo, useState } from 'react';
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
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Tipos de integração">
            <button
              type="button"
              role="tab"
              aria-selected={activeIntegration === 'payments'}
              onClick={() => setActiveIntegration('payments')}
              className="min-h-11 rounded-xl border px-5 py-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              style={
                activeIntegration === 'payments'
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-text-primary)',
                    }
                  : {
                      background: 'var(--koma-surface-panel)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-muted)',
                    }
              }
            >
              Pagamentos
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeIntegration === 'channels'}
              onClick={() => setActiveIntegration('channels')}
              className="min-h-11 rounded-xl border px-5 py-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              style={
                activeIntegration === 'channels'
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-text-primary)',
                    }
                  : {
                      background: 'var(--koma-surface-panel)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-muted)',
                    }
              }
            >
              Canais
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeIntegration === 'whatsapp'}
              onClick={() => setActiveIntegration('whatsapp')}
              className="min-h-11 rounded-xl border px-5 py-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              style={
                activeIntegration === 'whatsapp'
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-text-primary)',
                    }
                  : {
                      background: 'var(--koma-surface-panel)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-muted)',
                    }
              }
            >
              WhatsApp
            </button>
          </div>

          {activeIntegration === 'payments' ? (
            <div role="tabpanel" aria-label="Integrações de pagamento">
              <KomaPaymentsSettings key={fiscalScopeKey} apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
            </div>
          ) : activeIntegration === 'channels' ? (
            <div role="tabpanel" aria-label="Canais externos" className="space-y-4">
              <header className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2
                      className="text-base font-bold text-koma-foreground"
                      style={{ fontFamily: 'var(--koma-font-display)' }}
                    >
                      Marketplaces e canais externos
                    </h2>
                    <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                      Conecte a loja, mantenha o de-para de produtos e recebimentos e acompanhe a sincronização. Hoje apenas o conector oficial do iFood possui integração técnica nesta tela.
                    </p>
                  </div>
                  <span className="inline-flex min-h-8 shrink-0 items-center self-start rounded-full border border-koma-border bg-koma-card px-3 py-1 text-xs font-semibold text-koma-secondary">
                    Conector ativo: iFood
                  </span>
                </div>
              </header>

              <CashierIfoodChannelSettings key={fiscalScopeKey} apiBaseUrl={apiBaseUrl} authHeaders={fiscalAuthHeaders} />
            </div>
          ) : (
            <div role="tabpanel" aria-label="Integrações de WhatsApp" className="space-y-4">
              <RestaurantWhatsAppSettings apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
              <CashierCustomerWhatsAppSettings apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
