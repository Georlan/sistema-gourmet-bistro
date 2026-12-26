import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { clearOperatorSession, saveOperatorSession } from '../src/utils/authSession';
import { commitStoreSwitch, type StoreSwitchSession } from '../src/utils/storeSwitch';
import {
  clearReceiptFocus,
  persistReceiptFocus,
  persistSharedReportPeriod,
  readReceiptFocus,
  readSharedReportPeriod,
} from '../src/components/relatorios/useSharedReportPeriod';
import {
  loadReadProductUpdates,
  productUpdatesReadStorageKey,
  saveReadProductUpdates,
} from '../src/components/caixa/hoje/CashierHojeGrowth';
import {
  advisorySnoozeStorageKey,
  isAdvisorySnoozed,
  snoozeAdvisory,
} from '../src/components/caixa/hoje/hojeStorage';
import {
  loadRecentFunctions,
  recentFunctionsStorageKey,
  saveRecentFunction,
} from '../src/components/caixa/navigation/CashierSidebarSearch';
import {
  fetchOnlineOrdersControl,
} from '../src/components/caixa/online-menu/onlineOrdersControlClient';
import {
  fetchCardapioDigitalConfig,
  getCardapioDigitalConfigCacheStats,
  resetCardapioDigitalConfigCacheStats,
} from '../src/components/caixa/online-menu/cardapioDigitalConfigClient';

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(values.keys())[index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, String(value));
    },
  };
}

const tenantB: StoreSwitchSession = {
  token: 'unit-b-token',
  user: { id: 'admin-b', nome: 'Admin B', role: 'admin', restaurante_id: 2 },
};

beforeEach(() => {
  const session = createMemoryStorage();
  const local = createMemoryStorage();
  (globalThis as any).sessionStorage = session;
  (globalThis as any).localStorage = local;
  (globalThis as any).window = {
    sessionStorage: session,
    localStorage: local,
    dispatchEvent: () => true,
  };
  resetCardapioDigitalConfigCacheStats();
  saveOperatorSession('unit-a-token', {
    id: 'admin-a',
    nome: 'Admin A',
    role: 'admin',
    restaurante_id: 1,
  });
});

test('clearOperatorSession limpa navegação, pesquisas recentes, período de relatório e avisos da aba', () => {
  const staleKeys = [
    'koma_active_tab',
    'koma_active_subtab',
    'koma_relationship_last_subtab',
    'koma_relationship_last_benefit',
    'koma_onboarding_test_order',
    'koma_open_contract_offer',
    'koma:recent-functions',
    'koma_reports_period',
    'koma_receipt_focus',
  ];
  for (const key of staleKeys) sessionStorage.setItem(key, 'tenant-a-value');
  saveRecentFunction('relatorios_visao_geral', [], 1);
  persistSharedReportPeriod('2026-01-01', '2026-01-15', 1);
  persistReceiptFocus({ kind: 'origem', id: 'delivery' }, 1);

  clearOperatorSession();

  for (const key of staleKeys) {
    assert.equal(sessionStorage.getItem(key), null, `esperava ${key} limpo após clearOperatorSession`);
  }
  assert.deepEqual(loadRecentFunctions(1), []);
  assert.equal(readReceiptFocus(1), null);
});

test('commitStoreSwitch limpa pesquisas recentes, período de relatórios, foco de recebimento e oferta de contrato', () => {
  sessionStorage.setItem('koma:recent-functions', JSON.stringify(['relatorios_visao_geral']));
  sessionStorage.setItem('koma_open_contract_offer', '1');
  saveRecentFunction('relatorios_visao_geral', [], 1);
  persistSharedReportPeriod('2026-02-01', '2026-02-10', 1);
  persistReceiptFocus({ kind: 'pagamento', id: 'pix' }, 1);

  commitStoreSwitch(tenantB, 'unit-a-token');

  assert.equal(sessionStorage.getItem('koma:recent-functions'), null);
  assert.equal(sessionStorage.getItem('koma_open_contract_offer'), null);
  assert.equal(sessionStorage.getItem('koma_reports_period'), null);
  assert.equal(sessionStorage.getItem('koma_receipt_focus'), null);
  assert.deepEqual(loadRecentFunctions(1), []);
  assert.deepEqual(loadRecentFunctions(2), []);
  assert.equal(readReceiptFocus(1), null);
  assert.equal(readReceiptFocus(2), null);
});

test('saveOperatorSession ao trocar tenant limpa navegação e contexto do tenant anterior', () => {
  sessionStorage.setItem('koma_active_tab', 'relatorios');
  sessionStorage.setItem('koma_active_subtab', 'financeiro');
  sessionStorage.setItem('koma:recent-functions', JSON.stringify(['financeiro_dre']));
  saveRecentFunction('financeiro_dre', [], 1);
  persistSharedReportPeriod('2026-03-01', '2026-03-20', 1);
  persistReceiptFocus({ kind: 'origem', id: 'balcao' }, 1);

  saveOperatorSession('unit-b-token', {
    id: 'admin-b',
    nome: 'Admin B',
    role: 'admin',
    restaurante_id: 2,
  });

  assert.equal(sessionStorage.getItem('koma_active_tab'), null);
  assert.equal(sessionStorage.getItem('koma_active_subtab'), null);
  assert.equal(sessionStorage.getItem('koma:recent-functions'), null);
  assert.deepEqual(loadRecentFunctions(1), []);
  assert.equal(readReceiptFocus(1), null);
});

test('período de relatórios e foco de recebimento são isolados por restaurante_id', () => {
  persistSharedReportPeriod('2026-04-01', '2026-04-15', 1);
  persistSharedReportPeriod('2026-05-01', '2026-05-10', 2);
  assert.deepEqual(readSharedReportPeriod(1), { inicio: '2026-04-01', fim: '2026-04-15' });
  assert.deepEqual(readSharedReportPeriod(2), { inicio: '2026-05-01', fim: '2026-05-10' });

  persistReceiptFocus({ kind: 'origem', id: 'ifood' }, 1);
  assert.deepEqual(readReceiptFocus(1), { kind: 'origem', id: 'ifood' });
  assert.equal(readReceiptFocus(2), null);

  clearReceiptFocus(1);
  assert.equal(readReceiptFocus(1), null);
});

test('CashierHojeGrowth isola novidades lidas por restaurante_id sem usar chave global', () => {
  assert.equal(productUpdatesReadStorageKey(1), 'koma_product_updates_read_v1:tenant:1');
  assert.equal(productUpdatesReadStorageKey(2), 'koma_product_updates_read_v1:tenant:2');

  saveReadProductUpdates(new Set([15, 16]), 1);
  assert.deepEqual([...loadReadProductUpdates(1)], [15, 16]);
  assert.deepEqual([...loadReadProductUpdates(2)], []);
  assert.equal(localStorage.getItem('koma_product_updates_read_v1'), null);

  clearOperatorSession();
  assert.equal(productUpdatesReadStorageKey(), null);
  saveReadProductUpdates(new Set([16]));
  assert.equal(localStorage.getItem('koma_product_updates_read_v1'), null);
});

test('CashierHojeWorkspace isola snooze de avisos operacionais por restaurante_id', () => {
  const now = 1_750_000_000_000;
  assert.equal(advisorySnoozeStorageKey('estoque_minimo', 1), 'koma_hoje_advisory_snooze_until_estoque_minimo:tenant:1');

  snoozeAdvisory('estoque_minimo', 1, now);
  assert.equal(isAdvisorySnoozed('estoque_minimo', 1, now + 1000), true);
  assert.equal(isAdvisorySnoozed('estoque_minimo', 2, now + 1000), false);
  assert.equal(localStorage.getItem('koma_hoje_advisory_snooze_until_estoque_minimo'), null);
});

test('CashierSidebarSearch isola pesquisas recentes por restaurante_id', () => {
  assert.equal(recentFunctionsStorageKey(1), 'koma:recent-functions:tenant:1');
  saveRecentFunction('vendas_pedidos', [], 1);
  saveRecentFunction('caixa_turno_atual', ['vendas_pedidos'], 1);

  assert.deepEqual(loadRecentFunctions(1), ['caixa_turno_atual', 'vendas_pedidos']);
  assert.deepEqual(loadRecentFunctions(2), []);
  assert.equal(sessionStorage.getItem('koma:recent-functions'), null);
});

test('commitStoreSwitch e clearOperatorSession invalidam caches em memória de disponibilidade e cardápio', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ paused: false, counts: { active: 0 }, slug: `loja-${calls}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await fetchOnlineOrdersControl('https://api.test', 'Bearer unit-a-token');
    await fetchCardapioDigitalConfig('https://api.test', 'Bearer unit-a-token');
    assert.equal(calls, 2);

    // Cache hit before switch
    await fetchOnlineOrdersControl('https://api.test', 'Bearer unit-a-token');
    await fetchCardapioDigitalConfig('https://api.test', 'Bearer unit-a-token');
    assert.equal(calls, 2);

    commitStoreSwitch(tenantB, 'unit-a-token');
    assert.ok(getCardapioDigitalConfigCacheStats().invalidations >= 1);

    // Even if called with the old key after switch, memory cache was cleared
    await fetchOnlineOrdersControl('https://api.test', 'Bearer unit-a-token');
    await fetchCardapioDigitalConfig('https://api.test', 'Bearer unit-a-token');
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
