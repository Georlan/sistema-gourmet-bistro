import { buildOrderIntentFingerprint } from '../src/cardapio/orderSubmission';
import assert from 'node:assert/strict';
import test from 'node:test';
import { areaLabel, resolveDeliveryArea, searchKey, withDeliveryArea } from '../src/cardapio/deliveryAreas';
import { getDeliveryQuote } from '../src/cardapio/deliveryPresentation';
import { EMPTY_DELIVERY_ADDRESS, updateDeliveryAddressGeographicField } from '../src/domain/deliveryAddress';

const table = [
  { bairro: 'São José', taxa: 7.45, areaId: 'a', cidade: 'Fortaleza', uf: 'CE' },
  { bairro: 'São José', taxa: 0, areaId: 'b', cidade: 'Natal', uf: 'RN' },
];
const address = { ...EMPTY_DELIVERY_ADDRESS, logradouro: 'Rua A', numero: '10', bairro: 'sao jose', cidade: 'Fortaleza', uf: 'ce' };
const config = { taxaEntregaPadrao: 9, tabelaTaxasBairros: table };

test('busca normalizada e bairro homônimo exigem confirmação da cidade antes da cotação', () => {
  assert.equal(searchKey(' SÃO   José '), 'sao jose');
  assert.match(areaLabel(table[0]), /Fortaleza/);
  assert.equal(getDeliveryQuote(config, 20, address.bairro).awaitingNeighborhood, true);
  assert.equal(getDeliveryQuote(config, 20, address.bairro, address).fee * 100, 745);
  assert.equal(getDeliveryQuote(config, 20, address.bairro, { ...address, cidade: 'Natal', uf: 'RN' }).fee, 0);
  assert.equal(resolveDeliveryArea(table, address.bairro, { ...address, area_id: 'b' }).needsConfirmation, true);
  assert.equal(resolveDeliveryArea(table, 'Outro').needsConfirmation, true);
  assert.equal(resolveDeliveryArea(table, 'Outro', address).needsConfirmation, false);
});

test('envio usa bairro canônico e ID do servidor, inválidos após trocar cidade ou bairro', () => {
  const area = resolveDeliveryArea(table, address.bairro, address).selected;
  const snapshot = withDeliveryArea(address, area);
  assert.equal(snapshot.area_id, 'a');
  assert.equal(snapshot.bairro, 'São José');
  const legacySnapshot = withDeliveryArea(address, { bairro: 'São José', taxa: 7.45 });
  assert.equal(legacySnapshot.bairro, 'São José');
  assert.equal(legacySnapshot.area_id, undefined);
  for (const field of ['bairro', 'cidade', 'uf', 'cep'] as const) {
    assert.equal(updateDeliveryAddressGeographicField({ ...address, area_id: 'a' }, field, '').area_id, undefined);
  }
});

test('a inclusão do ID derivado não invalida a recuperação da mesma tentativa anterior', () => {
  const intent = (snapshot: object) => buildOrderIntentFingerprint({ address_snapshot: snapshot });
  assert.equal(intent(address), intent({ ...address, area_id: 'a' }));
  assert.notEqual(intent(address), intent({ ...address, cidade: 'Natal', area_id: 'b' }));
});

test('exceção em outra cidade coberta não substitui a taxa padrão', () => {
  const rows = [table[0], { ...table[1], bairro: 'Centro' }];
  const local = { ...address, cidade: 'Natal', uf: 'RN' };
  const quote = getDeliveryQuote({ ...config, tabelaTaxasBairros: rows }, 20, 'São José', local);
  assert.equal(quote.fee, 9);
  assert.equal(quote.awaitingNeighborhood, false);
  assert.equal(resolveDeliveryArea(rows, 'São José', { ...local, area_id: 'a' }).needsConfirmation, true);
});

test('tabela antiga com grafias distintas respeita a seleção explícita e exige confirmação na dúvida', () => {
  const rows = [{ bairro: 'São José', taxa: 7.45, areaId: 'a' }, { bairro: 'Sao Jose', taxa: 5, areaId: 'b' }];
  assert.equal(resolveDeliveryArea(rows, ' SÃO José ').selected?.taxa, 7.45);
  assert.equal(resolveDeliveryArea(rows, 'sao jose').selected?.taxa, 5);
  assert.equal(resolveDeliveryArea(rows, 'São Jose').needsConfirmation, true);
  assert.equal(resolveDeliveryArea(rows, 'sao jose', { area_id: 'a' }).selected?.taxa, 7.45);
});
