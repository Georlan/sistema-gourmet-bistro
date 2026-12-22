import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestFromPosition } from '../src/integrations/postalCode/locationSuggestion';

const position = (age = 0, accuracy = 10) => ({
  coords: { latitude: -3.731915, longitude: -38.526745, accuracy },
  timestamp: Date.now() - age,
} as GeolocationPosition);
const signal = new AbortController().signal;

test('GPS antigo, impreciso ou cancelado não chama serviço externo', async () => {
  const fail = async () => { throw new Error('consulta indevida'); };
  assert.equal(await suggestFromPosition(position(31_000), signal, fail), null);
  assert.equal(await suggestFromPosition(position(0, 150), signal, fail), null);
  assert.equal(await suggestFromPosition(position(), AbortSignal.abort(), fail), null);
});

test('GPS pede sugestão com posição arredondada sem guardar número, CEP ou coordenadas', async () => {
  const area = await suggestFromPosition(position(), signal, async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get('latitude'), '-3.732');
    assert.equal(url.searchParams.get('longitude'), '-38.527');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.cache, 'no-store');
    return Response.json({ countryCode: 'BR', principalSubdivisionCode: 'BR-CE', city: 'Fortaleza', locality: 'Centro', number: 123 });
  });
  assert.deepEqual(area, { cidade: 'Fortaleza', uf: 'CE', bairro: 'Centro' });
});

test('rede indisponível, recusa HTTP ou resultado por IP não gera endereço', async () => {
  await assert.rejects(suggestFromPosition(position(), signal, async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await suggestFromPosition(position(), signal, async () => new Response(null, { status: 503 })), null);
  assert.equal(await suggestFromPosition(position(), signal, async () =>
    Response.json({ lookupSource: 'IP Geolocation', countryCode: 'BR', principalSubdivisionCode: 'BR-CE', city: 'Fortaleza' })), null);
});
