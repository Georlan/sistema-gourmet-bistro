import { ChevronRight, Wallet } from 'lucide-react';

export function CashierShiftStatus({ state, label, onNavigate, onOpenShift, collapsed = false }: {
  state: 'open' | 'closed' | 'loading';
  label: string;
  onNavigate: () => void;
  onOpenShift?: () => void;
  collapsed?: boolean;
}) {
  const description = `Turno atual: ${label}. Ir para Caixa`;
  return <div className={`cashier-shift-card is-${state}`}>
    <button type="button" onClick={onNavigate} className="cashier-shift-card__status"
      title={description} aria-label={description} data-cashier-tooltip>
      {collapsed && <Wallet size={20} strokeWidth={1.8} aria-hidden="true"/>}
      <span className="cashier-shift-card__dot" aria-hidden="true"/>
      <span className="cashier-shift-card__copy"><small>Turno atual</small><strong>{label}</strong></span>
      {!collapsed && <ChevronRight size={16} className="cashier-shift-card__chevron" aria-hidden="true"/>}
    </button>
    {onOpenShift && <button type="button" onClick={onOpenShift} className="cashier-shift-card__action is-open">Abrir caixa</button>}
  </div>;
}
