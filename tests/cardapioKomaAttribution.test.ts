import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buildKomaAttributionUrl, buildKomaWhatsAppLeadUrl } from '../src/cardapio/komaAttribution';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('attribution links point to the public KÔMA landing page with referral UTM data', () => {
  const footer = new URL(buildKomaAttributionUrl('menu_footer', 42));
  assert.equal(footer.origin, 'https://komafood.com.br');
  assert.equal(footer.pathname, '/');
  assert.equal(footer.searchParams.get('utm_source'), 'cardapio_digital');
  assert.equal(footer.searchParams.get('utm_medium'), 'powered_by');
  assert.equal(footer.searchParams.get('utm_campaign'), 'restaurant_referral');
  assert.equal(footer.searchParams.get('utm_content'), 'menu_footer');
  assert.equal(footer.searchParams.get('utm_term'), 'restaurant_42');

  const storeInfo = new URL(buildKomaAttributionUrl('store_info', 'quentinha-caseira'));
  assert.equal(storeInfo.searchParams.get('utm_content'), 'store_info');
  assert.equal(storeInfo.searchParams.get('utm_term'), 'restaurant_quentinha-caseira');
});

test('WhatsApp lead link opens prefilled message referencing the restaurant', () => {
  const wa = new URL(buildKomaWhatsAppLeadUrl('D8 Burger', 'd8-burger'));
  assert.equal(wa.origin, 'https://wa.me');
  assert.match(wa.searchParams.get('text') || '', /D8 Burger \(d8-burger\)/);
});

test('public menu footer exposes a direct WhatsApp KÔMA lead card without modal interruption', () => {
  const v2 = source('../src/cardapio/v2/MenuV2Experience.tsx');
  assert.match(v2, /id="koma-powered-by-footer"/);
  assert.match(v2, /buildKomaAttributionUrl\("menu_footer", activeBrand\.id\)/);
  assert.match(v2, /buildKomaWhatsAppLeadUrl\(activeBrand\.name, activeBrand\.slug\)/);
  assert.match(v2, /Preços e disponibilidade atualizados pelo restaurante\./);
  assert.match(v2, /href=\{komaWhatsappLeadUrl\}/);
  assert.match(v2, /target="_blank"/);
  assert.match(v2, /rel="noopener noreferrer"/);
  assert.match(v2, /km-koma-cta-card/);
  assert.doesNotMatch(v2, /<MenuKomaPlatformModal/);
});

test('store information drawer reuses the same KÔMA attribution funnel', () => {
  const drawer = source('../src/cardapio/components/CardapioStoreInfoDrawer.tsx');
  assert.match(drawer, /id="store-info-koma-attribution"/);
  assert.match(drawer, /buildKomaAttributionUrl\("store_info", brand\.id\)/);
  assert.match(drawer, /Cardápio digital por <strong[^>]*>KÔMA<\/strong>/);
  assert.match(drawer, /rel="noopener noreferrer"/);
});
