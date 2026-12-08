import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  projectApiComandaToDeliveryView,
  reconcileDeliveryOrderAfterStatus,
} from '../src/components/caixa/orders/deliveryOrderProjection';
import { getDigitalOrderSourceLabel } from '../src/components/caixa/orders/digitalOrderPresentation';
import { getDigitalOrderActionCapability } from '../src/domain/cashierOrderProjection';

describe('Projeção multicanal no Kanban PDV', () => {
  it('projeta source.channel, delivered_by e pagamento pré-pago para canal conhecido e futuro', () => {
    const pickupIfood = projectApiComandaToDeliveryView({
      id: 'c-if-1',
      tipo: 'Retirada',
      identificador: 'Ana',
      delivery_status: 'pendente',
      online_payment_status: 'approved',
      source: { channel: 'ifood' },
      delivered_by: 'pickup',
      itens: [{ id: 'i-1', produto: { nome: 'Burger' }, preco_unit: 35, status: 'preparando' }],
      lancamentos: [{ id: 'l-1', origem: 'cardapio', status: 'pendente', itens: [] }],
    });

    assert.equal(pickupIfood.partner, 'ifood');
    assert.equal(pickupIfood.sourceChannel, 'ifood');
    assert.equal(pickupIfood.deliveredBy, 'pickup');
    assert.equal(pickupIfood.pago, true);
    assert.equal(pickupIfood.amountDue, 0);
    assert.equal(getDigitalOrderSourceLabel(pickupIfood), 'iFood');

    const deliveryKomi = projectApiComandaToDeliveryView({
      id: 'c-km-1',
      tipo: 'Delivery',
      identificador: 'Bruno',
      delivery_status: 'pronto',
      online_payment_status: 'approved',
      delivery_taxa: 8,
      source: { channel: 'komi' },
      delivered_by: 'marketplace',
      itens: [{ id: 'i-2', produto: { nome: 'Burger' }, preco_unit: 34.9, status: 'pronto' }],
      lancamentos: [{ id: 'l-2', origem: 'cardapio', status: 'pronto', itens: [] }],
    });

    assert.equal(deliveryKomi.partner, undefined);
    assert.equal(deliveryKomi.sourceChannel, 'komi');
    assert.equal(deliveryKomi.deliveredBy, 'marketplace');
    assert.equal(deliveryKomi.pago, true);
    assert.equal(getDigitalOrderSourceLabel(deliveryKomi), 'Komi');
  });

  it('preserva partner, sourceChannel e deliveredBy ao reconciliar resposta compacta de status', () => {
    const previous = projectApiComandaToDeliveryView({
      id: 'c-if-2',
      tipo: 'Delivery',
      identificador: 'Carla',
      delivery_status: 'pendente',
      source: { channel: 'ifood' },
      delivered_by: 'marketplace',
      itens: [{ id: 'i-3', produto: { nome: 'Burger' }, preco_unit: 40, status: 'preparando' }],
      lancamentos: [{ id: 'l-3', origem: 'cardapio', status: 'pendente', itens: [] }],
    });

    const compactIncoming = projectApiComandaToDeliveryView({
      id: 'c-if-2',
      tipo: 'Delivery',
      delivery_status: 'aceito',
      itens: [],
      lancamentos: [],
    });

    const reconciled = reconcileDeliveryOrderAfterStatus(previous, compactIncoming);
    assert.equal(reconciled.status, 'aceito');
    assert.equal(reconciled.partner, 'ifood');
    assert.equal(reconciled.sourceChannel, 'ifood');
    assert.equal(reconciled.deliveredBy, 'marketplace');
    assert.equal(reconciled.quantidadeItens, 1);
  });

  it('mantém a pendência em payload compacto e limpa os avisos quando o servidor confirma', () => {
    const base = { id: 'c-sync', tipo: 'Retirada', delivery_status: 'aceito', source: { channel: 'ifood' } };
    const previous = projectApiComandaToDeliveryView({
      ...base, pending_external_confirm: true, has_sync_divergence: true, outbound_status: 'needs_reconciliation',
    });
    const compact = projectApiComandaToDeliveryView(base);
    assert.equal(reconcileDeliveryOrderAfterStatus(previous, compact).hasSyncDivergence, true);
    const resolved = projectApiComandaToDeliveryView({
      ...base, pending_external_confirm: false, has_sync_divergence: false, outbound_status: null,
    });
    const result = reconcileDeliveryOrderAfterStatus(previous, resolved);
    assert.equal(result.pendingExternalConfirm, false);
    assert.equal(result.hasSyncDivergence, false);
    assert.equal(result.outboundStatus, null);
  });

  it('dispensa entregador próprio quando entrega é operada pelo parceiro e exige na entrega própria', () => {
    const marketplaceCap = getDigitalOrderActionCapability(
      { id: '1', status: 'pronto', modalidade: 'delivery', deliveredBy: 'marketplace', pago: true },
      { selectedCourierId: '', couriersLoaded: true },
    );
    assert.equal(marketplaceCap.action, 'dispatch');
    assert.equal(marketplaceCap.targetStatus, 'transito');
    assert.equal(marketplaceCap.isAllowed, true);
    assert.equal(marketplaceCap.label, 'Entregar ao parceiro');

    const ownCap = getDigitalOrderActionCapability(
      { id: '2', status: 'pronto', modalidade: 'delivery', deliveredBy: 'merchant', pago: false },
      { selectedCourierId: '', couriersLoaded: true },
    );
    assert.equal(ownCap.action, 'dispatch');
    assert.equal(ownCap.isAllowed, false);
    assert.equal(ownCap.disabledReason, 'Selecione um entregador');
  });
});
