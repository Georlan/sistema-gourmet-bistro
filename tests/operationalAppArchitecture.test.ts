import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const read = (path: string) => ts.createSourceFile(path, readFileSync(new URL('../' + path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const app = read('src/App.tsx');
const owners = ['data/useOperationalCatalog', 'data/useOperationalOrders', 'data/useOperationalTables', 'drafts/useOperationalDrafts'];
function descendants(node: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  function visit(n: ts.Node) { nodes.push(n); ts.forEachChild(n, visit); }
  visit(node); return nodes;
}
const calls = (node: ts.Node) => descendants(node).filter(ts.isCallExpression);

test('App wires persistent operational owners without reacquiring their action bodies', () => {
  const names = calls(app).map(call => call.expression.getText());
  for (const owner of owners) assert.ok(names.includes(owner.split('/').at(-1)!));
  const moved = new Set(['fetchTables', 'fetchLiveCatalog', 'fetchOrdersFromAPI', 'fetchOrderByIdFromAPI', 'handleSubmitDraft', 'handleEditDraftItems', 'mapBackendComandaToOrder']);
  for (const declaration of descendants(app).filter(ts.isVariableDeclaration)) {
    if (ts.isIdentifier(declaration.name)) assert.ok(!moved.has(declaration.name.text), declaration.name.text);
  }
  // UNKNOWN e EMPTY são estados distintos no snapshot financeiro. O único
  // acréscimo permitido no root é o scope de readiness dos pagamentos pendentes;
  // qualquer novo estado além dele volta a quebrar este budget.
  assert.match(app.text, /const \[pendingPaymentsLoadedScopeKey, setPendingPaymentsLoadedScopeKey\] = useState\(''\);/);
  assert.ok(names.filter(name => name === 'useState').length <= 30);
  // O lifecycle foi separado de propósito: invalidação de escopo, bootstrap e
  // fallback de polling não podem voltar a ser um único efeito que reacquire dados
  // quando o WebSocket muda. Os testes abaixo validam essas fronteiras nominalmente.
  assert.ok(names.filter(name => name === 'useEffect').length <= 19);
  assert.ok(names.filter(name => name === 'fetch').length <= 15);
  assert.ok(names.filter(name => name === 'operationalFetch').length <= 5);
});

test('shared owners have concrete dependencies and private request/submission guards', () => {
  for (const owner of owners) {
    const file = read('src/components/app/' + owner + '.ts');
    for (const statement of file.statements.filter(ts.isImportDeclaration)) {
      assert.doesNotMatch((statement.moduleSpecifier as ts.StringLiteral).text, /(?:^|\/)(?:App|CaixaPanel|domain)$/);
    }
    const hook = file.statements.find(ts.isFunctionDeclaration)!;
    const exportedState = hook.body!.statements.filter(ts.isReturnStatement).at(-1)!.getText();
    assert.doesNotMatch(exportedState, /isSubmittingRef|AbortControllerRef|catalogRequestRef|targetedOrderRequestRef|optimisticItemStatusRef/);
  }
  const drafts = read('src/components/app/drafts/useOperationalDrafts.ts').text;
  assert.match(drafts, /ReturnType<typeof useOperationalOrders>/);
  assert.ok(drafts.indexOf('if (submittingMesaIdsRef.current.has(mesaId)) return') < drafts.indexOf('await operationalFetch'));
  assert.match(drafts, /finally\s*\{\s*setMesaSubmitting\(mesaId, false\);/);
  assert.match(drafts, /const isSubmittingMesa = \(mesaId: number\) => submittingMesaIds\.has\(mesaId\)/);
  assert.doesNotMatch(drafts, /const \[isSubmitting, setIsSubmitting\]/);
  assert.ok(drafts.indexOf('if (!launchRes.ok)') < drafts.indexOf('clearPersistedOperationKey(launchStorageKey, launchIdempotencyKey)'));
});

test('catalog listeners and polling keep their cleanup next to their owner', () => {
  const catalog = read('src/components/app/data/useOperationalCatalog.ts');
  const effects = calls(catalog).filter(call => call.expression.getText() === 'useEffect');
  assert.equal(effects.length, 3);
  const initialLoad = effects.find(effect => {
    const source = effect.getText();
    return source.includes('fetchLiveCatalog()') && source.includes('catalogAbortRef.current?.abort()');
  })!.getText();
  assert.doesNotMatch(initialLoad, /isWsConnected/);
  const polling = effects.find(effect => effect.getText().includes('setInterval'))!.getText();
  assert.match(polling, /if \(!isAuthenticated \|\| \(isWsConnected && isProductsLoaded\)\) return/);
  assert.match(polling, /if \(document\.hidden \|\| !navigator\.onLine\) return/);
  assert.match(polling, /isProductsLoaded \? DISCONNECTED_CATALOG_REFRESH_MS : INITIAL_CATALOG_RETRY_MS/);
  assert.match(polling, /addEventListener\('visibilitychange', handleVisibilityChange\)/);
  assert.match(polling, /removeEventListener\('visibilitychange', handleVisibilityChange\)/);
  assert.match(polling, /clearInterval\(interval\)/);
  const connectivity = effects.find(effect => effect.getText().includes('handleOnline'))!.getText();
  for (const [event, callback] of [['online', 'handleOnline'], ['offline', 'handleOffline']]) {
    assert.ok(connectivity.includes(`addEventListener('${event}', ${callback})`));
    assert.ok(connectivity.includes(`removeEventListener('${event}', ${callback})`));
  }
});

test('operational bootstrap treats partial resources as unknown and first websocket open does not reacquire them', () => {
  const source = app.text;
  assert.match(source, /const operationalScopeKey = useMemo/);
  assert.match(source, /isTablesLoaded/);
  assert.match(source, /isOrdersLoaded/);
  assert.match(source, /const isOperationalSnapshotReady = Boolean\(operationalScopeKey\)/);
  assert.match(source, /if \(!isOperationalSnapshotReady\)[\s\S]*<OperationalSnapshotLoading/);

  const effects = calls(app).filter(call => call.expression.getText() === 'useEffect').map(call => call.getText());
  const bootstrap = effects.find(effect =>
    effect.includes('if (!operationalScopeKey) return;')
    && effect.includes('fetchOrdersFromAPI();')
    && effect.includes('fetchTables();')
    && !effect.includes('setInterval'),
  );
  assert.ok(bootstrap, 'bootstrap effect must own the first operational snapshot');
  assert.doesNotMatch(bootstrap!, /isWsConnected/);

  const websocket = effects.find(effect => effect.includes('WebSocket connection established'))!;
  assert.match(websocket, /const isReconnect = hasOpenedOnce;/);
  assert.match(websocket, /if \(isReconnect\)\s*\{[\s\S]*fetchTables\(\);[\s\S]*fetchOrdersFromAPI\(\);/);

  const fallback = effects.find(effect =>
    effect.includes('refreshOperationalSnapshot') && effect.includes('setInterval'),
  )!;
  assert.match(fallback, /isWsConnected && isOperationalSnapshotReady/);
  assert.match(fallback, /clearInterval\(interval\)/);
});

test('only a full scoped order snapshot can establish order readiness', () => {
  const orders = read('src/components/app/data/useOperationalOrders.ts').text;
  assert.match(orders, /const isOrdersLoaded = Boolean\(scopeKey\) && loadedScopeKey === scopeKey/);

  const fullStart = orders.indexOf('const fetchOrdersFromAPI');
  const targetedStart = orders.indexOf('const fetchOrderByIdFromAPI');
  const optimisticStart = orders.indexOf('const handleOptimisticUpdateItemStatus');
  assert.ok(fullStart >= 0 && targetedStart > fullStart && optimisticStart > targetedStart);
  assert.match(orders.slice(fullStart, targetedStart), /setLoadedScopeKey\(requestScopeKey\)/);
  assert.doesNotMatch(orders.slice(targetedStart, optimisticStart), /setLoadedScopeKey/);

  const tables = read('src/components/app/data/useOperationalTables.ts').text;
  assert.match(tables, /const isTablesLoaded = Boolean\(scopeKey\) && loadedScopeKey === scopeKey/);
  assert.match(tables, /requestScopeKey !== scopeKeyRef\.current/);
});

test('full order snapshots coalesce realtime bursts instead of aborting in-flight reads', () => {
  const orders = read('src/components/app/data/useOperationalOrders.ts').text;
  const fullStart = orders.indexOf('const fetchOrdersFromAPI');
  const targetedStart = orders.indexOf('const fetchOrderByIdFromAPI');
  const fullFetch = orders.slice(fullStart, targetedStart);
  assert.match(orders, /const fetchOrdersDirtyRef = useRef\(false\)/);
  assert.match(fullFetch, /fetchOrdersDirtyRef\.current = true;\s*return;/);
  assert.match(fullFetch, /queueMicrotask\(\(\) => \{ void fetchOrdersFromAPI\(\); \}\)/);
  assert.doesNotMatch(fullFetch, /fetchOrdersAbortControllerRef\.current\.abort\(\)/);
});


test('table snapshots coalesce realtime bursts without aborting useful reads', () => {
  const tables = read('src/components/app/data/useOperationalTables.ts').text;
  const fullStart = tables.indexOf('const fetchTables = async');
  const mutationStart = tables.indexOf('const handleCreateMesa');
  const fullFetch = tables.slice(fullStart, mutationStart);
  assert.match(tables, /const fetchTablesDirtyRef = useRef\(false\)/);
  assert.match(fullFetch, /fetchTablesDirtyRef\.current = true;\s*return;/);
  assert.match(fullFetch, /queueMicrotask\(\(\) => \{ void fetchTables\(\); \}\)/);
  assert.doesNotMatch(fullFetch, /fetchTablesAbortControllerRef\.current\.abort\(\)/);
});


test('remote order and item IDs stay in private Map caches, never object properties', () => {
  const orders = read('src/components/app/data/useOperationalOrders.ts');
  for (const name of ['targetedOrderRequestRef', 'optimisticItemStatusRef']) {
    const declaration = descendants(orders).filter(ts.isVariableDeclaration).find(node => node.name.getText() === name)!;
    assert.match(declaration.initializer!.getText(), /new Map/);
    for (const access of descendants(orders).filter(ts.isElementAccessExpression)) {
      assert.notEqual(access.expression.getText(), name + '.current');
    }
    assert.ok(calls(orders).some(call => call.expression.getText() === name + '.current.get'));
    assert.ok(calls(orders).some(call => call.expression.getText() === name + '.current.set'));
  }
});
