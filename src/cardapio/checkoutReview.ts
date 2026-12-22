import type { CardapioOrderItemPayload } from './orderItems';

export interface CheckoutFormPreferences {
  scheduleMode: 'now' | 'scheduled';
  scheduledFor: string;
  whatsappStatusOptIn: boolean;
}

export interface CheckoutBenefitReview {
  target?: 'cart-items' | 'cart-identification' | 'cart-receive-methods' | 'cart-payment-methods' | 'cart-discounts';
  items?: boolean;
  delivery?: boolean;
  coupon?: boolean;
  cashback?: boolean;
}

export interface CheckoutReview {
  versao: 1;
  restaurante_id: number;
  modalidade: 'delivery' | 'retirada' | 'consumo_local';
  promocao_indices?: number[];
  cupom_codigo?: string;
  usar_cashback: boolean;
  linhas: Array<{
    produto_id: string;
    quantidade: number;
    catalogo: string;
    opcoes: Array<{ grupo_id: string; opcao_id: string; preco_centavos: number }>;
  }>;
  promocao?: string;
  frete_centavos: number;
  cupom_centavos: number;
  cashback_centavos: number;
  total_centavos: number;
}

export const cents = (value: number) => Math.round(value * 100);

type ReviewProduct = {
  id: string;
  revisao_checkout: string;
  grupos_modificadores?: Array<{
    id: string;
    opcoes: Array<{ id: string; preco_adicional: number }>;
  }>;
};

type ReviewCatalog = {
  revisao_checkout_versao?: number;
  produtos: ReviewProduct[];
  produtos_promocionais?: ReviewProduct[];
  promocoes?: Array<{ id: string; revisao_checkout?: string }>;
};

/** Only called after the fresh catalogue has been checked against the cart. */
export function buildCheckoutReview(
  snapshot: ReviewCatalog,
  items: readonly CardapioOrderItemPayload[],
  promotionId: string | undefined,
  accepted: Omit<CheckoutReview, 'versao' | 'linhas' | 'promocao'>,
): CheckoutReview | null {
  if (snapshot.revisao_checkout_versao !== 1) return null;
  const catalog = new Map([...snapshot.produtos, ...(snapshot.produtos_promocionais ?? [])]
    .map(product => [String(product.id), product]));
  const lines = items.map(item => {
    const product = catalog.get(String(item.produto_id));
    if (!product?.revisao_checkout) throw new Error('Não foi possível revisar este item. Volte à sacola e confira os itens.');
    const chosenOptions = item.modificador_ids.map(id => {
      for (const group of product.grupos_modificadores ?? []) {
        const option = group.opcoes.find(entry => String(entry.id) === id);
        if (option) {
          return { grupo_id: String(group.id), opcao_id: id, preco_centavos: cents(option.preco_adicional) };
        }
      }
      throw new Error('Uma opção mudou no cardápio. Volte à sacola e revise a montagem.');
    });
    return {
      produto_id: item.produto_id,
      quantidade: item.quantidade,
      catalogo: product.revisao_checkout,
      opcoes: chosenOptions,
    };
  });
  const promotion = snapshot.promocoes?.find(offer => String(offer.id) === promotionId)?.revisao_checkout;
  if (promotionId && !promotion) throw new Error('A promoção mudou. Volte à sacola e revise a montagem.');
  return { versao: 1, linhas: lines, promocao: promotion, ...accepted };
}

/** Same reviewed cents for cash change, the review screen and the submitted expected total. */
export function checkoutTotal(items: number, freight: number, coupon: number, cashback: number) {
  return Math.max(0, cents(items) + cents(freight) - cents(coupon) - cents(cashback)) / 100;
}
