import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createAsyncRequestGuard, isAbortError } from '../src/utils/asyncRequestGuard';

test('createAsyncRequestGuard aborta requisição anterior e ignora resposta lenta fora de ordem', async () => {
  const guard = createAsyncRequestGuard();
  const state: string[] = [];

  const first = guard.next();
  assert.equal(first.signal.aborted, false);
  assert.equal(guard.isCurrent(first), true);

  const slowTenantA = new Promise<void>((resolve) => {
    setTimeout(() => {
      if (guard.isCurrent(first)) {
        state.push('tenant-a-stale');
      }
      resolve();
    }, 25);
  });

  const second = guard.next();
  assert.equal(first.signal.aborted, true);
  assert.equal(guard.isCurrent(first), false);
  assert.equal(second.signal.aborted, false);
  assert.equal(guard.isCurrent(second), true);

  const fastTenantB = new Promise<void>((resolve) => {
    setTimeout(() => {
      if (guard.isCurrent(second)) {
        state.push('tenant-b-fresh');
      }
      resolve();
    }, 5);
  });

  await Promise.all([slowTenantA, fastTenantB]);
  assert.deepEqual(state, ['tenant-b-fresh']);
});

test('abort() invalida a requisição em voo no unmount/troca de tenant', () => {
  const guard = createAsyncRequestGuard();
  const token = guard.next();
  assert.equal(guard.isCurrent(token), true);

  guard.abort();
  assert.equal(token.signal.aborted, true);
  assert.equal(guard.isCurrent(token), false);
});

test('isAbortError reconhece DOMException e Error com name AbortError', () => {
  const domAbort = new DOMException('Aborted', 'AbortError');
  const errAbort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const networkErr = new Error('Network failure');

  assert.equal(isAbortError(domAbort), true);
  assert.equal(isAbortError(errAbort), true);
  assert.equal(isAbortError(networkErr), false);
  assert.equal(isAbortError(null), false);
});

test('relatórios financeiros, CashierReports e useTodaySummary usam cancelamento/guard assíncrono', () => {
  const guardedFiles = [
    'src/components/relatorios/RelatorioDreTab.tsx',
    'src/components/relatorios/RelatorioFluxoCaixaTab.tsx',
    'src/components/relatorios/FinanceiroGestaoTab.tsx',
    'src/components/caixa/hoje/useTodaySummary.ts',
  ];

  for (const rel of guardedFiles) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.match(src, /createAsyncRequestGuard/, `${rel} deve usar createAsyncRequestGuard`);
    assert.match(src, /signal:\s*token\.signal/, `${rel} deve passar token.signal ao fetch`);
    assert.match(src, /guard\.abort\(\)/, `${rel} deve abortar requisições pendentes no cleanup`);
  }

  const cashierReports = fs.readFileSync(path.resolve('src/components/caixa/reports/CashierReports.tsx'), 'utf8');
  assert.match(cashierReports, /new AbortController\(\)/);
  assert.match(cashierReports, /controller\.abort\(\)/);
  assert.match(cashierReports, /!signal\.aborted/);
});
