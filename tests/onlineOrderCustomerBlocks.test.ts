import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Relacionamento expõe gestão e histórico de clientes bloqueados fora de Horários e pedidos', () => {
  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.doesNotMatch(onlineMenu, /OnlineOrderCustomerBlocks/);
  assert.doesNotMatch(onlineMenu, /Bloqueios de clientes/);
  assert.match(onlineMenu, /activeSubTab !== 'cardapio_bloqueios'/);

  const customers = source('../src/components/caixa/customers/CashierCustomers.tsx');
  assert.match(customers, /OnlineOrderCustomerBlocks/);
  assert.match(customers, /activeTab === 'clientes' && crmTab === 'bloqueios'/);
  assert.doesNotMatch(customers, /visitedBlocks/);
  assert.match(customers, /<OnlineOrderCustomerBlocks apiBaseUrl=\{apiBaseUrl\} authHeaders=\{authHeaders\} \/>/);
});

test('gestão de bloqueios usa apenas as rotas autenticadas canônicas', () => {
  const blocks = source('../src/components/caixa/online-menu/OnlineOrderCustomerBlocks.tsx');
  assert.match(blocks, /\/api\/online-orders\/blocks/);
  assert.match(blocks, /\/release/);
  assert.match(blocks, /method: 'POST'/);
  assert.match(blocks, /authHeaders/);
  assert.doesNotMatch(blocks, /localStorage|sessionStorage|phone_hash/i);
});

test('liberação exige confirmação e mantém mensagem pública de bloqueio fora do painel', () => {
  const blocks = source('../src/components/caixa/online-menu/OnlineOrderCustomerBlocks.tsx');
  assert.doesNotMatch(blocks, /window\.confirm/);
  assert.match(blocks, /await actionDialog\.ask/);
  assert.match(blocks, /Desbloquear/);
  assert.match(blocks, /Bloqueio removido pela operação no painel KÔMA/);
  assert.match(blocks, /Histórico de bloqueios/);
  assert.match(blocks, /statusLabel/);
  assert.doesNotMatch(blocks, /Não foi possível receber um novo pedido com estes dados neste momento/);
});
