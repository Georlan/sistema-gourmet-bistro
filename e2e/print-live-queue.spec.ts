import { expect, test, type WebSocketRoute } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('Caixa reuses its live queue reader: 75ms WS coalescing, no overlap or clearing the last queue', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws\//, ws => { socket = ws; ws.onMessage(() => {}); });
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'impressao_salao');
    sessionStorage.setItem('koma_active_subtab', 'impressao');
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
      query: async () => Object.assign(new EventTarget(), { state: 'denied' }),
    } });
  });

  const now = new Date().toISOString();
  const original = {
    id: 'live-test-print', source_type: 'order', document_type: 'producao',
    status: 'printed', display_status: 'spooler_accepted', created_at: now,
    printed_at: now, reference: 'Pedido QA #42', order_number: '42',
    can_reprint: true, accepted_by_spooler: true, destination: 'COZINHA',
  };
  let snapshot = 1, reads = 0, active = 0, peak = 0, hold = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/print-agents/monitor?*', async route => {
    reads++;
    peak = Math.max(peak, ++active);
    try {
      const current = snapshot;
      if (hold) { hold = false; await held; }
      await route.fulfill({ json: {
        generated_at: new Date().toISOString(), online_threshold_seconds: 90,
        agents: [], summary: { pending: current, claimed: 0, printing: 0, failed: 0, delayed: 0 },
        jobs: [], history_jobs: [original], queue_jobs: [],
      } });
    } finally { active--; }
  });
  await page.goto('/?view=caixa');
  await expect.poll(() => Boolean(socket)).toBe(true);
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  await expect(queue).toContainText('1 em aberto');
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2_000));
  await expect.poll(() => active).toBe(0);
  // Exclude initial React/WS mount; assert overlap for the stable live reader.
  peak = 0;
  const start = reads;
  await page.evaluate(() => {
    const results = window as Window & { printHints?: number };
    results.printHints = 0;
    window.addEventListener('koma_print_monitor_refresh', () => { results.printHints! += 1; });
  });
  const received = () => page.evaluate(() => (window as Window & { printHints?: number }).printHints);
  const hint = () => socket!.send(JSON.stringify({ event: 'print_monitor_updated' }));

  snapshot = 2;
  hold = true;
  try {
    for (let i = 0; i < 8; i++) hint();
    await expect.poll(received).toBe(8);
    await page.clock.runFor(74);
    expect(reads).toBe(start);
    await page.clock.runFor(1);
    await expect.poll(() => reads).toBe(start + 1);
    await expect(queue).toContainText('1 em aberto');
    snapshot = 3;
    hint();
    await expect.poll(received).toBe(9);
    await page.clock.runFor(200);
    expect(reads).toBe(start + 1);
    await expect(queue).toContainText('1 em aberto');
  } finally { release(); }
  await expect(queue).toContainText('2 em aberto');
  await expect.poll(() => active).toBe(0);
  await page.clock.runFor(75);
  await expect(queue).toContainText('3 em aberto');
  expect(reads).toBe(start + 2);
  expect(peak).toBe(1);

  // An accepted local POST must not wait for the websocket or any timer.
  await expect.poll(() => active).toBe(0);
  let posts = 0;
  await page.route('**/api/print-agents/jobs/live-test-print/reprint', async route => {
    posts += 1;
    snapshot = 4;
    await route.fulfill({json: {
      status: 'created', new_job_id: 'live-test-copy', idempotency_key: 'print-live-copy',
    }});
  });
  await page.getByRole('button', { name: 'Reimprimir', exact: true }).click();
  expect(posts).toBe(0);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(queue).toContainText('4 em aberto');
  expect(posts).toBe(1);
  expect(reads).toBe(start + 3);
  expect(peak).toBe(1);
});
