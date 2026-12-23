import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestFromPosition } from '../src/integrations/postalCode/locationSuggestion';

const position = (age = 0, accuracy = 10) => ({
  coords: { latitude: -3.731915, longitude: -38.526745, accuracy },
  timestamp: Date.now() - age,
} as GeolocationPosition);
const signal = new AbortController().signal;

test('GPS antigo, muito impreciso ou cancelado não chama serviço externo', async () => {
  const fail = async () => { throw new Error('consulta indevida'); };
  assert.equal(await suggestFromPosition(position(61_000), signal, fail), null);
  assert.equal(await suggestFromPosition(position(0, 600), signal, fail), null);
  assert.equal(await suggestFromPosition(position(), AbortSignal.abort(), fail), null);
});

test('GPS prioriza backend KÔMA com posição arredondada e faz fallback sem guardar coordenadas', async () => {
  // 1) Backend KÔMA retorna logradouro + bairro + cidade + uf
  const fromBackend = await suggestFromPosition(position(5_000, 180), signal, async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/api/cardapio-digital/localizacao')) {
      assert.equal(url.searchParams.get('lat'), '-3.732');
      assert.equal(url.searchParams.get('lon'), '-38.527');
      assert.equal(options?.credentials, 'omit');
      return Response.json({ logradouro: 'Rua das Flores', bairro: 'Centro', cidade: 'Fortaleza', uf: 'CE' });
    }
    throw new Error('não deveria chamar fallback quando backend responde');
  });
  assert.deepEqual(fromBackend, { logradouro: 'Rua das Flores', cidade: 'Fortaleza', uf: 'CE', bairro: 'Centro' });

  // 2) Fallback quando backend retorna 404
  const fromFallback = await suggestFromPosition(position(), signal, async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/api/cardapio-digital/localizacao')) {
      return new Response(null, { status: 404 });
    }
    assert.equal(url.searchParams.get('latitude'), '-3.732');
    assert.equal(url.searchParams.get('longitude'), '-38.527');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.cache, 'no-store');
    return Response.json({ countryCode: 'BR', principalSubdivisionCode: 'BR-CE', city: 'Fortaleza', locality: 'Centro', number: 123 });
  });
  assert.deepEqual(fromFallback, { cidade: 'Fortaleza', uf: 'CE', bairro: 'Centro' });
});

test('rede indisponível, recusa HTTP ou resultado por IP não gera endereço', async () => {
  await assert.rejects(suggestFromPosition(position(), signal, async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await suggestFromPosition(position(), signal, async () => new Response(null, { status: 503 })), null);
  assert.equal(await suggestFromPosition(position(), signal, async (input) => {
    if (String(input).includes('/api/cardapio-digital/localizacao')) return new Response(null, { status: 404 });
    return Response.json({ lookupSource: 'IP Geolocation', countryCode: 'BR', principalSubdivisionCode: 'BR-CE', city: 'Fortaleza' });
  }), null);
});
