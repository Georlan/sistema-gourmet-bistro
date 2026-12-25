import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierHojeChannels } from '../src/components/caixa/hoje/CashierHojeChannels';
import type { StoreInfo } from '../src/components/caixa/hoje/CashierHojeAgora';

const store: NonNullable<StoreInfo> = {
  status: 'pausada', label: 'Pausada', detail: '', tone: 'warning',
  tokens: { background: '', border: '', text: '', dot: '' },
  acceptingOrders: false, pauseReason: 'Teste QA', pauseUntil: null, opening: null,
};
const common = {
  onlineMenu: true, apiBaseUrl: '', authorization: '', canToggleStore: true,
  storeBusy: false, onToggleStore: () => {}, onNavigate: () => {}, canNavigate: () => true,
};

test('Canais online esperam estado confirmado, não reusam modalidades globais', () => {
  const html = renderToStaticMarkup(React.createElement(CashierHojeChannels, {...common, store, activeOrderTypes: ['delivery']}));
  assert.equal((html.match(/A confirmar/g) ?? []).length, 3);
  assert.doesNotMatch(html, /aria-pressed/);
});

test('Pausa do cardápio aplica-se às três modalidades web e não sugere consumo ativo', () => {
  const status = {configured: true, effective: 'paused_with_store' as const, available_for_configuration: true};
  const html = renderToStaticMarkup(React.createElement(CashierHojeChannels, {...common, store: {...store,
    effectiveChannels: {delivery: status, retirada: status, consumo_local: status},
    onlineOrderTypes: ['delivery', 'retirada', 'consumo_local'],
  }}));
  assert.equal((html.match(/Pausado com a loja/g) ?? []).length, 3);
  assert.doesNotMatch(html, />Ativo</);
});
