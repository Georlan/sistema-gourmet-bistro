import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrandConfig } from '../src/cardapio/CardapioTypes';
import {
  getFulfillmentAvailability,
  isPrePersistenceOrderConflict,
  isPublicFulfillmentAvailable,
  isPublicModeDisabledConflict,
  isPublicStoreAcceptingImmediateOrders,
  resolveActiveCheckoutFulfillment,
  resolveFulfillmentSelection,
} from '../src/cardapio/fulfillment';

const brand = (patch: Partial<BrandConfig> = {}) => ({
  id: '2', activeOrderTypes: ['delivery', 'retirada', 'consumo_local'], deliveryEnabled: true, ...patch,
} as BrandConfig);

test('new order prefers enabled delivery over pickup', () => {
  assert.equal(resolveFulfillmentSelection(brand()), 'delivery');
});
test('delivery disabled by either public setting falls back to pickup', () => {
  assert.equal(resolveFulfillmentSelection(brand({ deliveryEnabled: false })), 'pickup');
  assert.equal(resolveFulfillmentSelection(brand({ activeOrderTypes: ['retirada'] })), 'pickup');
});
test('preserves valid persisted pickup and delivery choices', () => {
  assert.equal(resolveFulfillmentSelection(brand(), 'pickup'), 'pickup');
  assert.equal(resolveFulfillmentSelection(brand(), 'delivery'), 'delivery');
});
test('invalid persisted choice uses delivery, pickup, then existing dine-in fallback', () => {
  assert.equal(resolveFulfillmentSelection(brand({ activeOrderTypes: ['delivery'] }), 'pickup'), 'delivery');
  assert.equal(resolveFulfillmentSelection(brand({ deliveryEnabled: false }), 'delivery'), 'pickup');
  assert.equal(resolveFulfillmentSelection(brand({ activeOrderTypes: ['consumo_local'] }), 'delivery'), 'dine_in');
  assert.equal(resolveFulfillmentSelection(brand({ activeOrderTypes: [] }), 'pickup'), null);
});
test('async configuration selects nothing prematurely and preserves a choice after loading', () => {
  assert.equal(resolveFulfillmentSelection(undefined), null);
  assert.equal(resolveFulfillmentSelection(undefined, 'pickup'), null);
  assert.deepEqual(getFulfillmentAvailability(undefined), { delivery: false, pickup: false, dine_in: false });
  assert.equal(resolveFulfillmentSelection(brand()), 'delivery');
  assert.equal(resolveFulfillmentSelection(brand(), 'pickup'), 'pickup');
});
test('legacy loaded configuration keeps its existing enabled modalities', () => {
  assert.equal(resolveFulfillmentSelection(brand({ activeOrderTypes: undefined, deliveryEnabled: undefined })), 'delivery');
});

test('fresh public snapshot blocks only revoked online modalities', () => {
  assert.equal(isPublicFulfillmentAvailable({ tipos_pedido_ativos: ['delivery', 'retirada'] }, 'dine_in'), false);
  assert.equal(isPublicFulfillmentAvailable({ tipos_pedido_ativos: ['delivery', 'retirada'] }, 'pickup'), true);
  assert.equal(isPublicFulfillmentAvailable({ tipos_pedido_ativos: [], delivery_ativo: true }, 'delivery'), false);
  assert.equal(isPublicFulfillmentAvailable({ delivery_ativo: false }, 'delivery'), false);
  assert.equal(isPublicFulfillmentAvailable({ delivery_ativo: false }, 'dine_in'), true);
});

test('checkout aberto não troca modalidade silenciosamente quando Entrega é desligada após escolha inicial', () => {
  const initialBrand = brand({ activeOrderTypes: ['delivery', 'retirada'], deliveryEnabled: true });
  const initialState = resolveActiveCheckoutFulfillment(initialBrand, null);
  assert.equal(initialState.method, 'delivery');
  assert.equal(initialState.latchedSelection, 'delivery');
  assert.equal(initialState.unavailableSelection, false);

  // Loja desliga Entrega enquanto o cliente está com o checkout aberto.
  const updatedBrand = brand({ activeOrderTypes: ['retirada'], deliveryEnabled: false });
  const afterToggle = resolveActiveCheckoutFulfillment(updatedBrand, initialState.latchedSelection);
  assert.equal(afterToggle.method, null);
  assert.equal(afterToggle.unavailableSelection, true);
  assert.equal(afterToggle.latchedSelection, 'delivery');
});

test('preflight e conflito 409 detectam loja pausada e delivery desativado sem falso positivo', () => {
  assert.equal(isPublicStoreAcceptingImmediateOrders({ aceitando_pedidos: false }), false);
  assert.equal(isPublicStoreAcceptingImmediateOrders({ aceitando_pedidos: true }), true);
  assert.equal(isPublicStoreAcceptingImmediateOrders(undefined), true);

  assert.equal(isPublicModeDisabledConflict(409, 'Esta modalidade de pedido está desativada para o restaurante.'), true);
  assert.equal(isPublicModeDisabledConflict(409, 'O delivery está desativado para este restaurante.'), true);
  assert.equal(isPublicModeDisabledConflict(409, 'Pedidos temporariamente pausados.'), false);
  assert.equal(isPublicModeDisabledConflict(400, 'O delivery está desativado para este restaurante.'), false);
});

test('409 limpa chave pendente apenas em conflitos pré-persistência e preserva em conflitos de pagamento pós-commit', () => {
  // Pré-persistência: loja pausada, modalidade/delivery/retirada desativados, horário fechado
  assert.equal(
    isPrePersistenceOrderConflict(409, 'Pedidos temporariamente pausados. Tente novamente em alguns minutos.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'O delivery está desativado para este restaurante.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'Esta modalidade de pedido está desativada para o restaurante.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'A retirada está desativada para este restaurante.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'O restaurante está fechado para novos pedidos online no momento.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'O estabelecimento está fechado até a abertura do caixa.'),
    true,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'Escolha um horário dentro do funcionamento do restaurante para agendar.'),
    true,
  );

  // Pós-commit: conflitos de configuração de pagamento online / Mercado Pago / OAuth preservam a chave para recovery idempotente
  assert.equal(
    isPrePersistenceOrderConflict(409, 'A autorização do Mercado Pago expirou. Reconecte a conta para gerar Pix.'),
    false,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'Falha na configuração de pagamento online (OAuth).'),
    false,
  );
  assert.equal(
    isPrePersistenceOrderConflict(409, 'O pedido entrou em conflito com outra operação. Tente novamente.'),
    false,
  );
  assert.equal(
    isPrePersistenceOrderConflict(500, 'Pedidos temporariamente pausados. Tente novamente em alguns minutos.'),
    false,
  );
});
