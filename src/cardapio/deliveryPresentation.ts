import { resolveDeliveryArea } from './deliveryAreas';
import type { DeliveryAddressDraft } from '../domain/deliveryAddress';
import type { BrandConfig } from './CardapioTypes';

export function getDeliveryMinimumRemaining(
  config: Pick<BrandConfig, 'pedidoMinimo' | 'pedidoMinimoRetirada'> | undefined,
  subtotal: number,
  fulfillment: 'delivery' | 'pickup' | 'dine_in',
): number {
  const isEnforced = fulfillment === 'delivery' || (fulfillment === 'pickup' && Boolean(config?.pedidoMinimoRetirada));
  if (!isEnforced) return 0;
  return Math.max(0, Number(config?.pedidoMinimo || 0) - subtotal);
}

type DeliveryConfig = Pick<
  BrandConfig,
  'freteGratisValor' | 'tipoTaxaEntrega' | 'tabelaTaxasBairros' | 'tabelaTaxasKm' | 'taxaEntregaPadrao'
>;

/** Regras de apresentação; o backend continua sendo a autoridade do valor final. */
export function getDeliveryQuote(config: DeliveryConfig | undefined, subtotal: number, bairro: string, address?: DeliveryAddressDraft) {
  const threshold = Number(config?.freteGratisValor || 0);
  const freeBySubtotal = threshold > 0 && subtotal >= threshold;
  const mode = config?.tipoTaxaEntrega
    || ((config?.tabelaTaxasBairros?.length || 0) > 0 ? 'bairro' : 'fixa');

  if (mode === 'distancia') {
    const distanceConfig = config?.tabelaTaxasKm?.[0];
    const minimumFee = Number(distanceConfig?.taxa_minima ?? config?.taxaEntregaPadrao ?? 0);
    return {
      fee: freeBySubtotal ? 0 : minimumFee,
      awaitingNeighborhood: false,
      awaitingLocation: false,
    };
  }

  if (mode === 'bairro') {
    const neighborhoods = config?.tabelaTaxasBairros ?? [];
    const { selected, needsConfirmation } = resolveDeliveryArea(neighborhoods, bairro, address);
    return {
      fee: freeBySubtotal ? 0 : selected?.taxa ?? config?.taxaEntregaPadrao ?? 0,
      awaitingNeighborhood: needsConfirmation,
    };
  }

  return {
    fee: freeBySubtotal ? 0 : config?.taxaEntregaPadrao ?? 0,
    awaitingNeighborhood: false,
  };
}
