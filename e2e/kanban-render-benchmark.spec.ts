import { expect, test } from '@playwright/test';
test('measure synthetic Kanban mount and one arriving order', async ({ page }) => {
  await page.goto('/e2e/fixtures/kanban-render-benchmark.html');
  await page.waitForFunction(() => typeof (window as any).runKanbanBenchmark === 'function');
  const all = [];
  for (const size of [50, 200]) {
    const samples = await page.evaluate(n => (window as any).runKanbanBenchmark(n), size);
    for (const sample of samples) {
      expect(sample.mount.count).toBe(size);
      expect(sample.arrival.count).toBe(size + 1);
    }
    all.push({ size, samples });
  }
  await test.info().attach('kanban-render-benchmark.json', { body: JSON.stringify(all, null, 2), contentType: 'application/json' });
  console.log('KANBAN_BENCHMARK', JSON.stringify(all));
});
