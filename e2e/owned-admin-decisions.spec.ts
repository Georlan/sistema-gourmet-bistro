import { test, expect } from '@playwright/test';
test('administração contextual: desistir não escreve; falha preserva motivo; confirmar uma vez', async ({ page }) => {
  let patches = 0, releases = 0, allowed = false, released = false;
  const native: string[] = [];
  page.on('dialog', async d => { native.push(d.type()); await d.dismiss(); });
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'fixture'));
  await page.route('http://127.0.0.1:8000/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/permissions')) {
      patches++;
      allowed = true;
      return route.fulfill({ json: {} });
    }
    if (pathname.endsWith('/release')) {
      releases++;
      if (releases === 1) return route.fulfill({ status: 422, json: { detail: [{ msg: 'erro estruturado' }] } });
      released = true;
      return route.fulfill({ json: {} });
    }
    if (pathname.endsWith('/blocks')) return route.fulfill({ json: [{ id: 'qa-block', active: !released, status: released ? 'released' : 'active', reason: 'Motivo sintético QA' }] });
    return route.fulfill({ json: { sender: { state: 'disabled', connection: 'not_verified' }, page_totals: {}, tenants: [{ restaurant_id: 99001, restaurant_name: 'Restaurante QA', permissions: { operator_allowed: allowed, customer_allowed: false }, usage: {}, queue: {} }], total_restaurants: 1 } });
  });
  await page.goto('/e2e/fixtures/admin-decisions.html');
  await page.getByPlaceholder('Ex.: homologação autorizada pelo responsável').fill('Motivo QA preservado');
  const authorize = page.getByRole('button', { name: 'Autorizar comandas', exact: true });
  const release = page.getByRole('button', { name: 'Desbloquear', exact: true });
  for (const button of [authorize, release]) {
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  }
  await authorize.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(patches).toBe(0);
  await expect(authorize).toBeFocused();
  await authorize.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).evaluate((e: HTMLButtonElement) => { e.click(); e.click(); });
  await expect(page.getByRole('button', { name: 'Suspender comandas', exact: true })).toBeVisible();
  expect(patches).toBe(1);
  await release.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(releases).toBe(0);
  await release.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Não foi possível liberar o cliente.', { exact: true })).toBeVisible();
  await expect(release).toBeVisible();
  await expect(page.getByPlaceholder('Ex.: homologação autorizada pelo responsável')).toHaveValue('Motivo QA preservado');
  await release.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Cliente desbloqueado para novos pedidos online.')).toBeVisible();
  await expect(page.getByText('Desbloqueado', { exact: true })).toBeVisible();
  expect(releases).toBe(2);
  expect(native).toEqual([]);
});
