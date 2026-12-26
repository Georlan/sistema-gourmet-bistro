import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

// Vite's real production graph: include shared chunks, never just the entry size.
const manifest = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'));
const entries = Object.keys(manifest).filter(key => manifest[key].isDynamicEntry
  && (manifest[key].src === 'src/components/CaixaPanel.tsx' || manifest[key].name === 'CaixaPanel'));
assert.equal(entries.length, 1, 'Expected one Caixa dynamic entry');
const [entry] = entries;
const visited = new Set();
function visit(key) {
  if (visited.has(key)) return;
  assert.ok(manifest[key], 'Missing build entry: ' + key);
  visited.add(key);
  for (const dependency of manifest[key].imports || []) visit(dependency);
}
visit(entry);
const overviewEntries = Object.keys(manifest).filter(key => manifest[key].isDynamicEntry
  && (manifest[key].src === 'src/components/caixa/hoje/CashierHojeWorkspace.tsx' || manifest[key].name === 'CashierHojeWorkspace'));
assert.equal(overviewEntries.length, 1, 'Expected one Início dynamic entry');
const deferred = [
  'inventory/CashierInventory', 'catalog/CashierCatalog', 'customers/CashierCustomers',
  'settings/CashierSettings', 'online-menu/CashierOnlineMenu', 'team/CashierTeam',
  'reports/CashierReports', 'pdv/CashierPdvView',
  'hoje/CashierInicioInsights', 'hoje/CashierHojeAnalytics', 'orders/CashierShiftOrderHistory',
  'online-menu/CashierQaMenuActions', 'navigation/PanelPendingRoadmapView',
].map(file => 'src/components/caixa/' + file + '.tsx').concat(overviewEntries);
// With deferred overlays, shared exports can make Rollup use a generated
// _CardapioPage-<hash>.js key. Verify the actual entry, including the
// no-eager-import invariant below, exactly as in audit-cardapio-loading.
const menuEntries = Object.keys(manifest).filter(key => manifest[key].isDynamicEntry
  && (manifest[key].src === 'src/cardapio/CardapioPage.tsx' || manifest[key].name === 'CardapioPage'));
assert.equal(menuEntries.length, 1, 'Expected one CardapioPage dynamic entry');
const independentRoutes = [
  menuEntries[0], 'src/landing/LandingPage.tsx',
  'src/super-admin/SuperAdminGate.tsx', 'src/components/CaixaAtivarPage.tsx',
  'src/components/MotoboyPwaPage.tsx',
];
for (const file of [...deferred, ...independentRoutes]) {
  assert.ok(manifest[file]?.isDynamicEntry, 'Must remain a lazy production entry: ' + file);
  assert.ok(!visited.has(file), 'Administrative view returned to startup: ' + file);
}
const measure = key => {
  const file = manifest[key].file;
  const bytes = readFileSync('dist/' + file);
  return { file, bytes: bytes.length, gzipBytes: gzipSync(bytes).length };
};
const initial = [...visited].map(measure);
const initialBytes = initial.reduce((total, file) => total + file.bytes, 0);
const initialGzipBytes = initial.reduce((total, file) => total + file.gzipBytes, 0);
// Explicit headroom over the measured extraction, not a target to fill.
assert.ok(measure(entry).bytes <= 400_000, 'Caixa entry exceeded its 400 kB budget');
assert.ok(initialBytes <= 950_000, 'Caixa eager JS graph exceeded its 950 kB budget');
const appEntry = Object.keys(manifest).find(key => manifest[key].src === 'src/App.tsx' || manifest[key].name === 'App');
assert.ok(appEntry, 'Missing App entry');
assert.ok(measure(appEntry).bytes <= 250_000, 'App entry exceeded its 250 kB budget');
console.log(JSON.stringify({
  method: 'Production JS eager dependency closure; gzip per file. Excludes CSS, images, API and browser timing.',
  initialBytes, initialGzipBytes, initial, deferred: deferred.map(measure), independentRoutes: independentRoutes.map(measure),
}, null, 2));
