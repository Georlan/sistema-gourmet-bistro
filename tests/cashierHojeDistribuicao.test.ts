import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierHojeDistribuicao, type ReceiptDistribution } from '../src/components/caixa/hoje/CashierHojeDistribuicao';

const render = (payments: ReceiptDistribution[]) => renderToStaticMarkup(React.createElement(
  CashierHojeDistribuicao, { payments, origins: [], onOpen: () => {} },
));

test('pagamentos em ordem líquida, sem mutar o snapshot nem atribuir cor de sucesso', () => {
  const rows = [{ id: 'pix', valor: 30, percentual: 30 }, { id: 'dinheiro', valor: 70, percentual: 70 }];
  const html = render(rows);
  assert.ok(html.indexOf('Dinheiro') < html.indexOf('Pix'));
  assert.equal(rows[0].id, 'pix');
  assert.match(html, /width:70%/);
  assert.doesNotMatch(html, /emerald|success/);
});

test('não mostra participação parcial ou inválida mesmo em snapshot legado', () => {
  for (const rows of [
    [{ id: 'pix', valor: -5, percentual: -5 }, { id: 'dinheiro', valor: 105, percentual: 105 }],
    [{ id: 'pix', valor: 0, percentual: 0 }],
    [{ id: 'pix', valor: 4, percentual: null }, { id: 'dinheiro', valor: 3, percentual: 43 }],
  ]) {
    const html = render(rows);
    assert.doesNotMatch(html, /%/);
    assert.match(html, /Participação indisponível/);
    assert.match(html, /Ver recebimentos do mês: Pix/);
  }
});
