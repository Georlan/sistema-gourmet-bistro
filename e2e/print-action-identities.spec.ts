import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({page}) => { page.on('dialog', dialog => dialog.dismiss()); });

function makeJob(id: string, label: string, status = 'printed') {
  return {
    id, reference: label, document_type: 'producao', destination: 'COZINHA',
    source_type: 'pedido', source_id: id, status,
    display_status: status === 'printed' ? 'spooler_accepted' : status,
    created_at: new Date().toISOString(), printed_at: null, can_reprint: status === 'printed',
    can_retry: status === 'failed', last_error: status === 'failed' ? 'sem papel' : null,
  };
}

async function openMonitor(page: Page, options: { failed?: number } = {}) {
  const history = [makeJob('41', 'Pedido #41'), makeJob('42', 'Pedido #42')];
  const failed = Array.from({length: options.failed || 0}, (_, index) => (
    makeJob(String(43 + index), `Pedido #${43 + index}`, 'failed')
  ));
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json: {
      agents: [], summary: { pending: 0, claimed: 0, printing: 0, delayed: 0, failed: failed.length },
      queue_jobs: failed, history_jobs: [...failed, ...history], jobs: [...failed, ...history],
    },
  }));
  await page.goto('/e2e/fixtures/print-monitor-scope.html');
  await expect(page.getByText('Pedido #41', { exact: true })).toBeVisible();
}

async function decide(page: Page, accept = true) {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  await dialog.getByRole('button', {name: accept ? 'Confirmar' : 'Cancelar', exact: true}).click();
  return text;
}

function reprintButton(page: Page, number: string) {
  return page.getByRole('listitem').filter({hasText: `Pedido #${number}`})
    .getByRole('button', {name: 'Reimprimir'});
}

test('two different documents and successive same-document actions are not dropped', async ({page}) => {
  await openMonitor(page);

  const requests: {id: string, key: string}[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route('**/api/print-agents/jobs/*/reprint', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    const key = route.request().headers()['idempotency-key'];
    requests.push({id, key});
    if (requests.length === 1) await firstGate;
    await route.fulfill({json: {status: 'created'}});
  });

  try {
    await reprintButton(page, '41').click();
  await decide(page);
    await expect.poll(() => requests.map(r => r.id)).toEqual(['41']);
    await expect(reprintButton(page, '41')).toBeDisabled();
    await expect(reprintButton(page, '42')).toBeEnabled();
    await reprintButton(page, '42').click();
  await decide(page);
    await expect.poll(() => requests.map(r => r.id)).toEqual(['41', '42']);
    expect(requests[0].key).toMatch(/^print-/);
    expect(requests[1].key).not.toEqual(requests[0].key);
  } finally {
    releaseFirst();
  }
  await expect(reprintButton(page, '41')).toBeEnabled();
  await reprintButton(page, '41').click();
  await decide(page);
  await expect.poll(() => requests.map(r => r.id)).toEqual(['41', '42', '41']);
  expect(requests[2].key).not.toEqual(requests[0].key);
});

test('retrying an unconfirmed print resends the identical action, not a new copy', async ({page}) => {
  await openMonitor(page);
  const keys: string[] = [];
  const confirmations: string[] = [];

  await page.route('**/api/print-agents/jobs/41/reprint', async route => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) return route.abort('failed');
    return route.fulfill({json: {status: 'already_requested'}});
  });
  await reprintButton(page, '41').click();
  confirmations.push(await decide(page));
  await expect(page.getByText(/A resposta do servidor de impressão não chegou/)).toBeVisible();
  await reprintButton(page, '41').click();
  confirmations.push(await decide(page));
  await expect(page.getByText(/Nenhuma cópia extra foi enviada/)).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^print-/);
  expect(keys[1]).toEqual(keys[0]);
  expect(confirmations[1]).toMatch(/mesma solicitação sem gerar uma nova via/);
});

test('an individual failed job offers a reason and requires paper confirmation before retry', async ({page}) => {
  await openMonitor(page, {failed: 1});
  const retry = page.getByRole('button', {name: 'Tentar novamente: Pedido #43'}).first();
  await expect(page.getByText('Confira o papel e a tampa da impressora.')).toBeVisible();
  const confirmations: string[] = [];
  const requests: unknown[] = [];
  await page.route('**/api/print-agents/jobs/retry-batch', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({json: {retried_job_ids: ['43'], ignored_job_ids: []}});
  });
  await retry.click();
  confirmations.push(await decide(page, false));
  expect(requests).toHaveLength(0);
  await retry.click();
  confirmations.push(await decide(page));
  await expect(page.getByText('1 impressão voltou para a fila.')).toBeVisible();
  expect(requests).toEqual([{job_ids: ['43']}]);
  expect(confirmations[1]).toMatch(/Confira primeiro se a via saiu no papel/);
});

test('two failed jobs can be recovered independently while first request is slow', async ({page}) => {
  await openMonitor(page, {failed: 2});

  const retried: string[][] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route('**/api/print-agents/jobs/retry-batch', async route => {
    const {job_ids} = route.request().postDataJSON();
    retried.push(job_ids);
    if (retried.length === 1) await firstGate;
    await route.fulfill({json: {retried_job_ids: job_ids, ignored_job_ids: []}});
  });
  const first = page.getByRole('button', {name: 'Tentar novamente: Pedido #43'}).first();
  const second = page.getByRole('button', {name: 'Tentar novamente: Pedido #44'}).first();
  try {
    await first.click();
    await decide(page);
    await expect.poll(() => retried).toEqual([['43']]);
    await expect(first).toBeDisabled();
    await expect(second).toBeEnabled();
    await second.click();
    await decide(page);
    await expect.poll(() => retried).toEqual([['43'], ['44']]);
  } finally {
    releaseFirst();
  }
  await expect(first).toBeEnabled();
});
