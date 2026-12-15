import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buildMenuShareMessage } from '../src/components/caixa/online-menu/OnlineMenuQrLinks';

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

test('FirstAccessOnboarding provides inline first-item quick publish and immediate link copy after catalog', () => {
  const onboarding = source('src/components/onboarding/FirstAccessOnboarding.tsx');
  assert.match(onboarding, /Publicar 1º item agora/);
  assert.match(onboarding, /Publicar 1º item/);
  assert.match(onboarding, /\/produtos\/importar/);
  assert.match(onboarding, /mode: 'merge'/);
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
