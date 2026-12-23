import { readCheckLaunchIdentities } from '../../../domain/orderIdentity';
import type { Order, OrderItemModifier, Product } from '../../../types';
import { parseBackendTimestamp } from '../../../utils/dateTime';

const parseBackendDateTime = (dateStr: any): number =>
  parseBackendTimestamp(dateStr)?.getTime() ?? Date.now();

const normalizeOriginToken = (raw: unknown): NonNullable<Order['origemOperacional']> | null => {
  const token = String(raw || '').trim().toLowerCase();
  if (token === 'smartpos' || token === 'cardapio' || token === 'caixa' || token === 'garcom') {
    return token;
  }
  return null;
};

const readOperationalOrigin = (comanda: any): NonNullable<Order['origemOperacional']> => {
  const launchOrigins = (Array.isArray(comanda?.lancamentos) ? comanda.lancamentos : [])
    .map((launch: any) => normalizeOriginToken(launch?.origem))
    .filter((origin): origin is NonNullable<Order['origemOperacional']> => origin !== null);
  const itemOrigins = (Array.isArray(comanda?.itens) ? comanda.itens : [])
    .map((item: any) => normalizeOriginToken(item?.lancamento_origem ?? item?.origemOperacional))
    .filter((origin): origin is NonNullable<Order['origemOperacional']> => origin !== null);
  const origins = [...launchOrigins, ...itemOrigins];
  if (origins.includes('smartpos')) return 'smartpos';
  if (origins.includes('cardapio')) return 'cardapio';
  if (origins.includes('caixa')) return 'caixa';
  if (origins.includes('garcom')) return 'garcom';
  return 'desconhecida';
};

const isPlaceholderOrderIdentifier = (value: unknown) => {
  const normalized = String(value || '').trim().toLocaleLowerCase('pt-BR');
  return !normalized || normalized === 'cliente sem nome';
};

export function mergeOperationalSnapshotPreservingOptimisticOrders(
  authoritative: readonly Order[],
  current: readonly Order[],
): Order[] {
  const pending = current.filter((order) => String(order.id || '').startsWith('temp-'));
  if (pending.length === 0) return [...authoritative];

  const authoritativeIds = new Set(authoritative.map((order) => String(order.id)));
  return [
    ...authoritative,
    ...pending.filter((order) => !authoritativeIds.has(String(order.id))),
  ];
}

export function preserveOptimisticOrderIdentity(
  optimistic: Order | undefined,
  mapped: Order,
): Order {
  if (!optimistic) return mapped;
  if (
    isPlaceholderOrderIdentifier(mapped.identificador)
    && !isPlaceholderOrderIdentifier(optimistic.identificador)
  ) {
    return { ...mapped, identificador: optimistic.identificador };
  }
  return mapped;
}

const readPersistedModifiers = (item: any): OrderItemModifier[] =>
  (Array.isArray(item?.modificadores) ? item.modificadores : []).flatMap((modifier: any) => {
    const id = String(modifier?.id || '').trim();
    const nome = String(modifier?.nome || '').trim();
    if (!id || !nome) return [];
    return [{
      id,
      nome,
      preco: Number(modifier?.preco) || 0,
      ...(modifier.grupo_id !== undefined ? { grupo_id: modifier.grupo_id } : {}),
      ...(modifier.grupo_nome !== undefined ? { grupo_nome: modifier.grupo_nome } : {}),
    }];
  });

/**
 * Normaliza a comanda compartilhada preservando, também nos itens, o contexto
 * operacional que Caixa e KDS precisam reconhecer da mesma forma.
 * O overlay otimista continua pertencendo ao hook operacional, que é o dono do cache.
 */
export function mapBackendComandaToOperationalOrder({
  comanda,
  liveProdutos,
}: {
  comanda: any;
  liveProdutos: readonly Product[];
}): Order {
  const launchIdentities = readCheckLaunchIdentities(comanda);
  const numeroPedido = Number.isFinite(Number(comanda.numero_pedido))
    ? Number(comanda.numero_pedido)
    : undefined;
  const origemOperacional = readOperationalOrigin(comanda);
  const tipo = comanda.tipo as Order['tipo'];
  const identificador = comanda.identificador || undefined;

  return {
    launchIdentities,
    id: comanda.id,
    numeroPedido,
    origemOperacional,
    clienteId: comanda.cliente_id || comanda.cliente?.id || null,
    clientePhone: comanda.cliente?.telefone || comanda.delivery_telefone || comanda.telefone || null,
    mesaId: comanda.mesa_id || 0,
    garcomId: comanda.garcom_id,
    garcomNome: comanda.criada_por?.nome || comanda.garcom?.nome || 'Garçom',
    timestamp: parseBackendDateTime(comanda.criado_em),
    created_at: comanda.criado_em,
    tipo,
    valorPago: comanda.valor_pago || 0,
    identificador,
    statusComanda: comanda.status_comanda || null,
    deliveryStatus: comanda.delivery_status || null,
    ifoodPreparationStartsAt: comanda.ifood_preparation_starts_at ?? null,
    deliveryTax: Number(comanda.delivery_taxa) || 0,
    discountTotal:
      (Number(comanda.valor_desconto_cupom) || 0) +
      (Number(comanda.valor_desconto_cashback) || 0),
    payableTotal: Math.max(
      0,
      (comanda.itens || [])
        .filter((item: any) => item.status !== 'cancelado')
        .reduce((sum: number, item: any) => sum + (Number(item.preco_unit) || 0), 0)
        + (Number(comanda.delivery_taxa) || 0)
        - (Number(comanda.valor_desconto_cupom) || 0)
        - (Number(comanda.valor_desconto_cashback) || 0),
    ),
    deliveryAddress: comanda.delivery_endereco || null,
    deliveryNeighborhood: comanda.delivery_bairro ?? undefined,
    paymentMethod: comanda.delivery_forma_pagamento || null,
    confirmedPaymentMethod: comanda.confirmed_payment_method || null,
    onlinePaymentStatus: comanda.online_payment_status || null,
    changeFor: comanda.delivery_troco_para == null ? null : Number(comanda.delivery_troco_para),
    motoboyId: comanda.motoboy_id ?? null,
    mesaOrigemId: comanda.mesa_origem_id || null,
    mesaTransferidaDe: comanda.mesa_transferida_de || null,
    itens: (comanda.itens || [])
      .filter((item: any) => item.status !== 'cancelado')
      .map((item: any) => {
        const launchId = item.lancamento_id ? String(item.lancamento_id) : undefined;
        return {
          id: item.id,
          produtoId: item.produto_id,
          nome:
            item.produto?.nome ||
            liveProdutos.find((p) => p.id === item.produto_id)?.nome ||
            `Item #${item.produto_id}`,
          preco: item.preco_unit,
          observacao: item.observacao || '',
          clienteNome: item.cliente_nome || 'Consumo Geral',
          modificadores: readPersistedModifiers(item),
          composicao_agrupada: Boolean(item.composicao_agrupada),
          status: item.status,
          pago: Boolean(item.pago),
          lancamentoId: launchId,
          comandaId: comanda.id,
          displayNumber: launchId ? launchIdentities[launchId]?.displayNumber : undefined,
          numeroPedido,
          tipo,
          timestamp: item.lancamento_timestamp
            ? parseBackendDateTime(item.lancamento_timestamp)
            : undefined,
          responsavelNome: item.lancamento_responsavel_nome || undefined,
          origemOperacional: normalizeOriginToken(item.lancamento_origem) || origemOperacional,
          identificador,
        };
      }),
  };
}
