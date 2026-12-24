import { ChevronRight, Palette, CircleHelp } from 'lucide-react';
import { CashierNavigationGlyph } from './CashierNavigationGlyph';
import { openCustomerSupport } from '../../app/customerSupportEvents';
import type { CashierSidebarProps } from './cashierNavigationContracts';
import './cashierLowHeight.css';
import './cashierSidebarFooter.css';
import './cashierCompactLayout.css';

type Props = Pick<CashierSidebarProps, 'restaurantName' | 'restaurantLogo'> & { onRestaurantClick: () => void };

/**
 * Rodapé operacional da navegação.
 *
 * Tema e tamanho de texto ficam no cabeçalho; repetir esses
 * controles aqui consome a área mais valiosa do Caixa em monitores baixos.
 */
export function CashierSidebarFooter({ restaurantName, onRestaurantClick }: Props) {
  return (
    <>
      <button
        type="button"
        onClick={openCustomerSupport}
        className="cashier-footer-help"
        title="Ajuda e feedback"
        data-cashier-tip="Ajuda" aria-label="Abrir ajuda e feedback"
      >
        <span className="cashier-nav-icon"><CashierNavigationGlyph kind="ajuda" fallback={CircleHelp}/></span>
        <span className="cashier-footer-help__label">Ajuda e feedback</span>
        <ChevronRight className="cashier-footer-help__arrow" size={16} aria-hidden="true" />
      </button>

      <button type="button" className="cashier-operator" onClick={onRestaurantClick}
        data-cashier-tip="Aparência" title={`${restaurantName || 'Restaurante'} · Aparência`} aria-label={`Aparência de ${restaurantName || 'Restaurante'}`}>
        <span className="cashier-nav-icon"><CashierNavigationGlyph kind="aparencia" fallback={Palette}/></span>
        <span className="cashier-operator__copy"><strong>Aparência</strong></span>
        <ChevronRight className="cashier-operator__arrow" size={16} aria-hidden="true" />
      </button>
    </>
  );
}
