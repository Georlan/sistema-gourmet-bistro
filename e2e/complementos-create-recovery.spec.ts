import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('confere o cadastro com a mesma intenção após a resposta cair, sem recadastrar', async ({ page }, info) => {
  await page.context().route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' } }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });

  const groups: Array<Record<string, unknown>> = [];
  const receipts = new Map<string, Record<string, unknown>>();
  const submissions: Array<{ key?: string; body: string | null }> = [];
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: groups });
    expect(route.request().url()).toContain('/grupos/criacao-confirmada');
    const key = route.request().headers()['x-idempotency-key'];
    submissions.push({ key, body: route.request().postData() });
    const existing = key ? receipts.get(key) : null;
    const body = route.request().postDataJSON();
    const group = existing ?? { ...body, id: `test-group-${groups.length + 1}`,
      opcoes: body.opcoes.map((option: object, index: number) => ({ ...option, id: `opt-${groups.length + 1}-${index}` })) };
    if (!existing) {
      groups.push(group);
      if (key) receipts.set(key, group);
    }
    // Commit in the fake backend, then genuinely abort the transport to Chromium.
    if (submissions.length === 1) return route.abort('connectionreset');
    if (submissions.length === 2) return route.fulfill({ status: 405, json: { detail: 'Method Not Allowed' } });
    return route.fulfill({ status: 201, json: group });
  });

  await page.goto('/?view=caixa');
  const section = page.getByRole('region', { name: 'Grupos de complementos' });
  const dialog = page.getByRole('dialog', { name: 'Novo Grupo de Complementos' });
  const openAndFill = async () => {
    await section.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
    await dialog.getByLabel('Nome do Grupo').fill('Molhos QA');
    await dialog.getByLabel('Nome da opção 1').fill('Molho de ervas');
  };
  await openAndFill();
  await dialog.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  const confirm = section.getByRole('button', { name: 'Conferir cadastro' });
  await expect(confirm).toBeFocused();
  const newGroup = section.getByRole('button', { name: 'Novo Grupo', exact: true });
  await expect(newGroup).toBeDisabled();
  expect(submissions).toHaveLength(1);
  if (process.env.KOMA_DAILY_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.KOMA_DAILY_SCREENSHOTS}/criacao-pendente-${info.project.name}.png` });
  }
  await page.reload();
  await expect(confirm).toBeVisible();
  expect(submissions).toHaveLength(1);
  await confirm.click();
  await expect(page.getByText(/Cadastro ainda indisponível nesta versão/)).toBeVisible();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(section.getByRole('heading', { name: 'Molhos QA', exact: true })).toHaveCount(1);
  await expect(confirm).toHaveCount(0);
  await expect(newGroup).toBeEnabled();
  expect(submissions).toHaveLength(3);
  expect(submissions[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(submissions[1]).toEqual(submissions[0]);
  expect(submissions[2]).toEqual(submissions[0]);

  await openAndFill();
  await dialog.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  await page.getByRole('button', { name: 'Criar mesmo assim' }).click();
  await expect(section.getByRole('heading', { name: 'Molhos QA', exact: true })).toHaveCount(2);
  expect(submissions).toHaveLength(4);
  expect(submissions[3].key).not.toBe(submissions[0].key);
});
