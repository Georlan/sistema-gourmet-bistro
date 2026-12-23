import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyChangedFiles, selectBackendTests, selectE2eSpecs } from '../scripts/focus-check.mjs';

const alwaysExists = () => true;

test('classifyChangedFiles skips backend on frontend-only changes and vice versa', () => {
  const fe = classifyChangedFiles(['src/cardapio/CardapioPage.tsx'], alwaysExists);
  assert.equal(fe.frontend, true);
  assert.equal(fe.backend, false);
  assert.equal(fe.alembic, false);
  assert.deepEqual(fe.backendTests, []);
  assert.deepEqual(fe.e2eSpecs, ['e2e/public-menu-order.spec.ts', 'e2e/cardapio-promotions.spec.ts']);

  const be = classifyChangedFiles(['backend/app/routes/orders.py'], alwaysExists);
  assert.equal(be.frontend, false);
  assert.equal(be.backend, true);
  assert.deepEqual(be.backendTests, [
    'backend/tests/test_atendimento_identity.py',
    'backend/tests/test_order_lifecycle_authority.py',
  ]);
  assert.deepEqual(be.e2eSpecs, []);
});

test('selectBackendTests includes directly changed SQLite tests while skipping postgres-only suites', () => {
  const tests = selectBackendTests([
    'backend/tests/test_custom_fix.py',
    'backend/tests/test_crm_migration_postgres.py',
  ], alwaysExists);
  assert.deepEqual(tests, ['backend/tests/test_custom_fix.py']);
});

test('selectE2eSpecs caps multi-domain specs at 4 while preserving directly modified specs', () => {
  const specs = selectE2eSpecs([
    'e2e/custom-regression.spec.ts',
    'src/cardapio/CardapioPage.tsx',
    'src/components/caixa/pdv/CashierPdvView.tsx',
    'src/components/auth/Login.tsx',
  ], alwaysExists);
  assert.equal(specs[0], 'e2e/custom-regression.spec.ts');
  assert.equal(specs.length, 4);
});

test('catalog changes select the existing menu and checkout checks even without a changed spec', () => {
  const selected = classifyChangedFiles(['backend/app/routes/products.py'], alwaysExists);
  assert.ok(selected.backendTests.includes('backend/tests/test_multi_menu.py'));
  assert.ok(selected.backendTests.includes('backend/tests/test_catalog_display_order.py'));
  assert.deepEqual(selected.e2eSpecs, [
    'e2e/catalog-menu-publication.spec.ts',
    'e2e/catalog-share-product.spec.ts',
    'e2e/catalog-direct-promo-removal.spec.ts',
  ]);
});

test('cashier catalog uses the same browser checks without requiring specs that have not landed', () => {
  const selected = classifyChangedFiles(
    ['src/components/caixa/catalog/CashierCatalog.tsx', 'src/catalog/catalog.ts'],
    (name: string) => name !== 'e2e/catalog-share-product.spec.ts',
  );
  assert.deepEqual(selected.e2eSpecs, [
    'e2e/catalog-menu-publication.spec.ts',
    'e2e/catalog-direct-promo-removal.spec.ts',
  ]);
  assert.deepEqual(selected.backendTests, []);
});

test('menu membership helper changes exercise public menu and checkout regressions', () => {
  const selected = classifyChangedFiles(['backend/app/catalog_menu_membership.py'], alwaysExists);
  assert.ok(selected.backendTests.includes('backend/tests/test_multi_menu.py'));
  assert.ok(selected.e2eSpecs.includes('e2e/catalog-menu-publication.spec.ts'));
});

test('explicit checkout validation files run the shared-menu backend test without expanding browser coverage', () => {
  for (const file of ['backend/app/application/orders/validation_loader.py', 'backend/app/domain/orders/validation.py']) {
    const selected = classifyChangedFiles([file], alwaysExists);
    assert.ok(selected.backendTests.includes('backend/tests/test_multi_menu.py'));
    assert.deepEqual(selected.e2eSpecs, []);
  }
});
