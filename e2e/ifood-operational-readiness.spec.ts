import { test, expect } from '@playwright/test';

const path = '**/api/integracoes/canais/ifood/operacao';
const baseline = {
  authorization_state: 'authorized', binding_environment: 'test', worker_status: 'not_proven', evidence_environment: 'unverified',
  checked_at: '2027-01-01T20:00:00+00:00', last_received_at: '2027-01-01T19:00:00+00:00',
  last_acknowledged_at: '2027-01-01T19:00:03+00:00', last_reference_at: '2027-01-01T19:00:04+00:00', last_linked_order_at: '2027-01-01T19:00:04+00:00',
  queue: { pending_count: 3, retry_pending_count: 1, processing_count: 1, needs_review_count: 2, dead_letter_count: 0, oldest_pending_age_seconds: 90000 },
  window_metrics: {sampled_count: 500, sample_limit:500, window_hours:24, sample_truncated:true},
};
const inactive = {
  ...baseline, authorization_state:'authorized_inactive', binding_environment:'production',
  queue:null, window_metrics:null, last_received_at:null,last_acknowledged_at:null,last_reference_at:null,last_linked_order_at:null,
};

test('read-only component shows exact evidence, handles refresh and hides old tenant immediately', async ({ page }, testInfo) => {
  let calls = 0;
  let holdB: () => void = () => {};
  const pendingB = new Promise<void>(resolve => holdB = resolve);
  await page.route(path, async route => {
    expect(route.request().method()).toBe('GET');
    calls++;
    const tenant = route.request().headers()['authorization'];
    if (tenant === 'Bearer fixture-B') {
      await pendingB;
      await route.fulfill({ json: inactive });
    } else if (calls === 2) {
      await route.fulfill({ status:503, json:{detail:'sensitive raw message'} });
    } else {
      await route.fulfill({ json:baseline });
    }
  });
  await page.goto('/e2e/fixtures/ifood-operational-readiness.html?theme=dark');
  await expect(page.getByText('Motor não comprovado')).toBeVisible();
  await expect(page.getByText('Fila local de eventos', {exact:true})).toBeVisible();
  await expect(page.getByText('1 d 1 h')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({path:testInfo.outputPath('operacao-dark.png'),fullPage:true});
  await page.getByRole('button',{name:'Atualizar situação dos pedidos'}).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível consultar');
  await expect(page.getByText('sensitive raw message')).toHaveCount(0);
  await page.getByRole('button',{name:'Atualizar situação dos pedidos'}).click();
  await expect(page.getByText('Fila local de eventos', {exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Trocar loja de teste'}).click();
  await expect(page.getByText('Consultando registros locais…')).toBeVisible();
  await expect(page.getByText('Fila local de eventos', {exact:true})).toHaveCount(0);
  holdB();
  await expect(page.getByText('Autorizado, vínculo inativo')).toBeVisible();
  await expect(page.getByText('Comercial',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Conferir prévia de preparação'})).toBeVisible();
  await page.getByRole('button',{name:'Conferir prévia de preparação'}).click();
  await expect(page.getByText('Prévia selecionada')).toBeVisible();
  expect(calls).toBe(4);
});

test('light theme honors compact mobile and explicit history limitation', async ({page}, testInfo) => {
  await page.route(path, route => route.fulfill({json:baseline}));
  await page.goto('/e2e/fixtures/ifood-operational-readiness.html?theme=light');
  await expect(page.getByText('Motor não comprovado')).toBeVisible();
  await expect(page.getByText('Comanda vinculada no banco não confirma exibição no Kanban.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.screenshot({path:testInfo.outputPath('operacao-light.png'),fullPage:true});
});
