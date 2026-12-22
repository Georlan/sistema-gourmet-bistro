import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('criação ignora envio repetido no mesmo gesto e permite grupo parecido confirmado', async ({ page }) => {
  await page.context().route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'generic' } }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });

  const groups: Array<Record<string, unknown>> = [];
  let requests = 0;
  let releaseFirst = () => {};
  const canComplete = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: groups });
    const requestNumber = ++requests;
    const body = route.request().postDataJSON();
    await canComplete;
    const group = { ...body, id: `test-group-${requestNumber}`,
      opcoes: body.opcoes.map((option: object, index: number) => ({ ...option, id: `opt-${requestNumber}-${index}` })) };
    groups.push(group);
    return route.fulfill({ status: 201, json: group });
  });

  await page.goto('/?view=caixa');
  const section = page.getByRole('region', { name: 'Grupos de complementos' });
  const dialog = page.getByRole('dialog', { name: 'Novo Grupo de Complementos' });
  const openAndFill = async () => {
    await section.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
    await dialog.getByLabel('Nome do Grupo').fill('Molhos da casa');
    await dialog.getByLabel('Nome da opção 1').fill('Molho de ervas');
  };
  await openAndFill();
  const observedPosts: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/cardapio/modificadores/grupos/criacao-confirmada')) {
      observedPosts.push(request.url());
    }
  });
  // Two native submissions before React can paint the disabled submit control.
  await dialog.locator('form').evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  try {
    await expect.poll(() => requests).toBeGreaterThan(0);
    await expect(dialog.getByRole('button', { name: /Salvando/ })).toBeDisabled();
    expect(observedPosts).toHaveLength(1);
  } finally {
    releaseFirst();
  }
  await expect(dialog).toHaveCount(0);
  await expect(section.getByRole('heading', { name: 'Molhos da casa', exact: true })).toHaveCount(1);
  expect(requests).toBe(1);

  await openAndFill();
  await dialog.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Revisar grupos' });
  await expect(review.getByText(/Já existe um grupo parecido/)).toBeVisible();
  expect(requests).toBe(1);
  await review.getByRole('button', { name: 'Criar mesmo assim' }).click();
  await expect(section.getByRole('heading', { name: 'Molhos da casa', exact: true })).toHaveCount(2);
  expect(requests).toBe(2);
});
