import { LogOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CatalogCategory } from '../catalog/catalog';
import type { Product } from '../types';
import './shared/operationalWorkspace.css';
import './caixa/pdv/cashierPdvVisual.css';
import './caixa/pdv/cashierPdvCart.css';
import './caixa/pdv/cashierPdvConfig.css';
import './caixa/pdv/cashierPdvTone.css';
import './caixa/pdv/cashierPdvMobileWorkspace.css';
import './caixa/pdv/cashierPdvTablePicker.css';
import CashierPdvView from './caixa/pdv/CashierPdvView';
import { useCashierPdv } from './caixa/pdv/useCashierPdv';
import type { CaixaPanelProps } from './caixa/cashierContracts';
import { KomaLogo } from './KomaLogo';

const ATTENDANT_ORDER_TYPES = ['pickup', 'delivery'] as const;

interface AttendantQuickOrderPanelProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  activeWaiterNome: string;
  liveProdutos: Product[];
  liveCategorias: CatalogCategory[];
  cardapio_ativo_id?: string | null;
  cardapios_ativos_ids?: string[];
  catalogReady: boolean;
  onRefreshOrders: CaixaPanelProps['onRefreshOrders'];
  onOptimisticAddOrder?: (newOrder: any) => void;
  onLogout: () => void;
}

export function AttendantQuickOrderPanel({
  apiBaseUrl,
  authHeaders,
  activeWaiterNome,
  liveProdutos,
  liveCategorias,
  cardapio_ativo_id,
  cardapios_ativos_ids,
  catalogReady,
  onRefreshOrders,
  onOptimisticAddOrder,
  onLogout,
}: AttendantQuickOrderPanelProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [toastData, setToastData] = useState<{
    msg: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  const showToast = (msg: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastData({ msg, type });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastData(null), 3500);
  };

  const pdv = useCashierPdv({
    apiBaseUrl,
    authHeaders,
    activeTab: 'operacao',
    activeSubTab: 'balcao',
    setActiveTab: () => {},
    setActiveSubTab: () => {},
    showToast,
    setIsLoading,
    onRefreshOrders,
    onOptimisticAddOrder,
    activeWaiterNome,
    apiCategorias: liveCategorias,
    dynamicMenu: liveProdutos,
    pdvTableOptions: [],
    allowedOrderTypes: ATTENDANT_ORDER_TYPES,
    cardapioAtivoId: cardapio_ativo_id,
    cardapiosAtivosIds: cardapios_ativos_ids,
  });

  return (
    <div className="cashier-shell cashier-shell--mobile-pdv attendant-shell min-h-dvh w-full bg-koma-page text-koma-foreground flex flex-col font-sans">
      {toastData && (
        <div
          role={toastData.type === 'error' ? 'alert' : 'status'}
          className={
            `fixed bottom-6 right-6 z-[9999] max-w-sm rounded-2xl border px-4 py-3 text-sm font-semibold shadow-2xl ${
              toastData.type === 'error'
                ? 'border-koma-danger-border bg-koma-danger-bg text-koma-danger-text'
                : toastData.type === 'info'
                  ? 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'
                  : 'border-koma-accent-border bg-koma-panel text-koma-foreground'
            }`
          }
        >
          {toastData.msg}
        </div>
      )}

      <header className="h-14 shrink-0 border-b border-koma-border bg-koma-panel px-4 sm:px-6 flex items-center justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <KomaLogo size="md" />
          <div className="min-w-0">
            <strong className="block truncate font-display text-sm font-bold text-koma-foreground">Atendimento rápido</strong>
            <span className="block truncate text-xs text-koma-muted">{activeWaiterNome}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3 py-2 text-xs font-bold text-koma-secondary hover:bg-koma-card hover:text-koma-foreground cursor-pointer"
        >
          <LogOut size={14} aria-hidden="true" />
          Sair
        </button>
      </header>

      <main className="min-h-0 flex-1 bg-koma-canvas p-3 sm:p-5 lg:p-6">
        <CashierPdvView
          activeSubTab="balcao"
          catalogReady={catalogReady}
          isLoading={isLoading}
          pdvTableOptions={[]}
          pdv={pdv}
        />
      </main>
    </div>
  );
}
