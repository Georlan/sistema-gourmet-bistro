import { expect, test, type Locator } from '@playwright/test';

const merchant = '92857957-c215-4bc6-bd91-74174ff21fcc';
const transitions = [
  ['Registrar solicitação no portal', 'mark_requested', 'awaiting_store_approval'],
  ['Registrar aprovação', 'record_approval', 'verifying'],
  ['Verificar unidade', 'verify', 'verified_ready_for_test'],
] as const;

for (const theme of ['light', 'dark']) {
  test(`Operador iFood em tema ${theme} retoma a fila e confere a unidade sem ativar pedidos`, async ({ page }, info) => {
    test.setTimeout(60_000);
    const activate = async (control: Locator) => {
      await expect(control).toBeEnabled({ timeout: 20_000 });
      if (info.project.use.hasTouch) await control.tap();
      else await control.press('Enter');
    };
    let row = {
      id: 'qa-operador', status: 'received', source: 'new', merchant_id: merchant,
      restaurant_name: 'Pizzaria Jardim das Flores', cnpj: '11222333000181',
      contact_name: 'Ana QA', contact_email: 'qa@example.test',
      created_at: new Date().toISOString(),
    };
    const sent: { action: string; evidence: string; merchant_id: string }[] = [];
    let unavailable = true;
    let finishRefresh: (() => void) | undefined;
    let refresh: Promise<void> | undefined;
    await page.addInitScript(value => {
      localStorage.setItem('koma_superadmin_theme', value);
      sessionStorage.setItem('koma_super_admin_token', 'qa-operador');
    }, theme);
    await page.route('**/api/super-admin/**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/super-admin/ifood-onboarding') {
        if (unavailable) {
          return route.fulfill({ status: 503, json: { detail: 'Fila temporariamente indisponível' } });
        }
        if (refresh) await refresh;
        const filter = url.searchParams.get('status_filter');
        return route.fulfill({ json: { items: !filter || filter === row.status ? [row] : [] } });
      }
      if (url.pathname === `/api/super-admin/ifood-onboarding/${row.id}/transitions`) {
        expect(req.method()).toBe('POST');
        const payload = req.postDataJSON();
        const next = transitions[sent.length];
        expect(payload).toMatchObject({ action: next[1], evidence: 'Conferência QA', merchant_id: merchant });
        if (next[1] === 'verify') expect(payload.modules).toMatchObject({ events: true, order: true });
        sent.push(payload);
        row = { ...row, status: next[2] };
        return route.fulfill({ json: row });
      }
      return route.fulfill({ json: [] });
    });
    await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));
    await page.goto('/super-admin');
    if (page.viewportSize()!.width < 768) {
      await activate(page.getByRole('button', { name: 'Abrir menu lateral' }));
    }
    await activate(page.getByRole('button', { name: 'Onboarding iFood' }));
    const queue = page.getByRole('region', { name: 'Onboarding iFood' });
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await expect(queue.getByRole('alert')).toContainText(/indisponível/i);
    await expect(queue.getByRole('button', { name: transitions[0][0] })).toHaveCount(0);
    unavailable = false;
    await activate(queue.getByRole('button', { name: 'Atualizar fila' }));
    await expect(queue.getByText(row.restaurant_name, { exact: true })).toBeVisible();
    // Em rede lenta, preservar a leitura sem confirmar uma solicitação desatualizada.
    const firstAction = queue.getByRole('button', { name: transitions[0][0] });
    refresh = new Promise<void>(resolve => { finishRefresh = resolve; });
    await activate(queue.getByRole('button', { name: 'Atualizar fila' }));
    await expect(firstAction).toBeVisible();
    await expect(firstAction).toBeDisabled();
    finishRefresh!();
    await expect(firstAction).toBeEnabled();
    for (const [label, action] of transitions) {
      await activate(queue.getByRole('button', { name: label, exact: true }));
      const submit = queue.getByRole('button', { name: `Confirmar: ${label}`, exact: true });
      await expect(submit).toBeDisabled();
      const identifier = queue.getByLabel(/ID da unidade/);
      await expect(identifier).toBeFocused();
      await expect(identifier).toHaveValue('');
      await identifier.fill('abcde123-3456-4123-8245-123456789abc');
      await expect(queue.getByRole('alert')).toContainText('O ID não confere');
      await expect(submit).toBeDisabled();
      await identifier.fill(merchant);
      await queue.getByLabel(/Evidência \(obrigatória\)/).fill('Conferência QA');
      if (action === 'verify') {
        await expect(submit).toBeDisabled();
        const consent = queue.getByRole('checkbox', { name: /Confirmei Events e Order/ });
        if (info.project.use.hasTouch) await consent.tap();
        else await consent.press('Space');
        await expect(consent).toBeChecked();
      }
      await activate(submit);
      await expect(submit).toHaveCount(0);
      await expect(queue.getByRole('button', { name: /liberar|ativar pedidos/i })).toHaveCount(0);
    }
    expect(sent.map(payload => payload.action)).toEqual(transitions.map(step => step[1]));
    await expect(queue.getByText('Vínculo verificado e inativo', { exact: true })).toBeVisible();
    await queue.getByLabel('Filtrar por status').selectOption('received');
    await expect(queue.getByText('Nenhuma solicitação neste filtro.')).toBeVisible();
    await queue.getByLabel('Filtrar por status').selectOption('verified_ready_for_test');
    await expect(queue.getByText(row.restaurant_name, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
}
