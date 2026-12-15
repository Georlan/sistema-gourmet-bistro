import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buildMenuShareMessage } from '../src/components/caixa/online-menu/OnlineMenuQrLinks';
import { parsePositiveBrlPrice } from '../src/domain/menuImportParser';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('buildMenuShareMessage formats customer-friendly invite with canonical URL', () => {
  assert.equal(
    buildMenuShareMessage('https://komafood.com.br/c/bistro-teste', 'Bistro Teste'),
    'Confira o cardápio digital de Bistro Teste e faça seu pedido sem fila: https://komafood.com.br/c/bistro-teste',
  );
  assert.equal(
    buildMenuShareMessage('https://komafood.com.br/c/bistro-teste'),
    'Confira nosso cardápio digital e faça seu pedido sem fila: https://komafood.com.br/c/bistro-teste',
  );
});

test('OnlineMenuQrLinks exposes mobile-visible guidance, PNG/SVG QR export, and WhatsApp share', () => {
  const qr = source('src/components/caixa/online-menu/OnlineMenuQrLinks.tsx');
  assert.match(qr, /Baixar QR em PNG/);
  assert.match(qr, /Baixar QR em SVG/);
  assert.match(qr, /download = 'koma-cardapio-qr\.png'/);
  assert.match(qr, /download = 'koma-cardapio-qr\.svg'/);
  assert.match(qr, /Enviar no WhatsApp/);
  assert.match(qr, /Copiar convite/);
  assert.match(qr, /Antes de divulgar/);
  assert.doesNotMatch(qr, /hidden[^\n]*Onde usar/);
  assert.doesNotMatch(qr, /backdrop-blur/);
});

test('parsePositiveBrlPrice supports Brazilian thousand/decimal formatting and rejects negatives or malformed strings', () => {
  assert.equal(parsePositiveBrlPrice('24,90'), 24.9);
  assert.equal(parsePositiveBrlPrice('1.299,90'), 1299.9);
  assert.equal(parsePositiveBrlPrice('R$ 1.050,50'), 1050.5);
  assert.equal(parsePositiveBrlPrice('24.90'), 24.9);
  assert.equal(parsePositiveBrlPrice('25'), 25);
  assert.equal(parsePositiveBrlPrice('-10'), null);
  assert.equal(parsePositiveBrlPrice('-24,90'), null);
  assert.equal(parsePositiveBrlPrice('0'), null);
  assert.equal(parsePositiveBrlPrice('0,00'), null);
  assert.equal(parsePositiveBrlPrice('1.299'), null);
  assert.equal(parsePositiveBrlPrice('12,34,56'), null);
  assert.equal(parsePositiveBrlPrice('24,90abc'), null);
  assert.equal(parsePositiveBrlPrice('abc'), null);
});

test('FirstAccessOnboarding provides inline first-item quick publish, preserves existing categories, and uses semantic tokens', () => {
  const onboarding = source('src/components/onboarding/FirstAccessOnboarding.tsx');
  assert.match(onboarding, /Publicar 1º item agora/);
  assert.match(onboarding, /Publicar 1º item/);
  assert.match(onboarding, /\/produtos\/importar/);
  assert.match(onboarding, /mode: 'merge'/);
  assert.match(onboarding, /loadExistingCategories\(\)/);
  assert.match(onboarding, /Não foi possível confirmar as categorias existentes antes de publicar/);
  assert.match(onboarding, /matchedCategory \? \{\} : \{ categories:/);
  assert.match(onboarding, /--koma-success-text/);
  assert.match(onboarding, /--koma-danger-text/);
  assert.match(onboarding, /Copiar link do cardápio/);
  assert.match(onboarding, /QR Code e divulgação/);
  assert.doesNotMatch(onboarding, /backdrop-blur/);
});

test('Landing sections explain phone preparation before 7-day trial without leaking internal jargon', () => {
  const hero = source('src/landing/sections/Hero.tsx');
  const how = source('src/landing/sections/HowItWorks.tsx');
  const impl = source('src/landing/sections/Implementation.tsx');
  const faq = source('src/landing/sections/FAQ.tsx');

  assert.match(hero, /PREPARE NO CELULAR ANTES DOS 7 DIAS/);
  assert.match(hero, /7 dias grátis começam somente após a configuração inicial pelo celular/);
  assert.match(how, /link ou QR Code gerado no painel/);
  assert.match(impl, /sem gastar dias do teste/);
  assert.doesNotMatch(faq, /SuperAdmin/);
  assert.doesNotMatch(faq, /componente fixo/);
});
