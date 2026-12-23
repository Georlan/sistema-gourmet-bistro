import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { paymentStatusLabel } from '../src/super-admin/paymentStatusLabel.ts';

test('paymentStatusLabel exibe o provedor real ao invés de assumir Mercado Pago', () => {
  assert.equal(paymentStatusLabel('connected', 'pagbank'), 'PagBank conectado');
  assert.equal(paymentStatusLabel('connected', 'mercado_pago'), 'Mercado Pago conectado');
  assert.equal(paymentStatusLabel('connected', 'direct_pix'), 'Pix direto conectado');
  assert.equal(paymentStatusLabel('connected', null), 'Pagamento online conectado');
  assert.equal(paymentStatusLabel('disconnected', null), 'Desconectado');
});

test('Restaurante 360 não exibe falsa ausência nem aprovação antes da resposta da API', () => {
  const src = readFileSync(
    new URL('../src/super-admin/SuperAdminRestaurant360.tsx', import.meta.url),
    'utf8',
  );
  assert.match(src, /Consultando agente…/);
  assert.match(src, /Consultando catálogo…/);
  assert.match(src, /Consultando readiness…/);
});
