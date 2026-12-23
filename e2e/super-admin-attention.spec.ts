import { expect, test } from '@playwright/test';
test('restaurantes prioriza atenção real e distingue diagnóstico indisponível', async ({ page }) => {
  let failed = false;
  let reads = 0;
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'e2e-token'));
  await page.route('**/api/super-admin/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/restaurantes')) return route.fulfill({ json: [
      { id: '1', name: 'Alfa', status: 'ACTIVE', plan: 'pro' }, { id: '2', name: 'Zulu crítico', status: 'ACTIVE', plan: 'pro' },
    ] });
    if (path.endsWith('/contracts')) return route.fulfill({ json: { items: [], pendingCount: 0 } });
    if (path.endsWith('/incidents/attention')) {
      reads++;
      if (failed) return route.fulfill({ status: 503, json: { detail: 'Indisponível' } });
      return route.fulfill({ json: { checked_at: '2026-10-03T12:00:00Z', items: [
        { tenant_id: '1', priority: 'no_attention', blockers: [], release_state: 'released', incident_count: 0, incident_sources: [], primary_incident: null, unavailable_sources: [] },
        { tenant_id: '2', priority: 'critical', blockers: [], release_state: null, incident_count: 1, incident_sources: ['outbox'], primary_incident: { id: 'event-42', source: 'outbox', severity: 'critical', title: 'Mensageria falhou', detected_at: '2026-10-03T10:00:00Z', recommended_action: 'Abrir incidente' }, unavailable_sources: ['onboarding'] },
      ] } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));
  await page.goto('/super-admin');
  if (page.viewportSize()!.width < 768) await page.getByRole('button', { name: 'Abrir menu lateral' }).click();
  await page.getByRole('button', { name: 'Restaurantes', exact: true }).click();
  const isDesktop = (page.viewportSize()?.width ?? 1366) >= 768;
  if (isDesktop) {
    const table = page.getByRole('table').first();
    await expect(table.getByRole('row').nth(1)).toContainText('Zulu crítico');
    await expect(table.getByRole('row').nth(1)).toContainText('Mensageria falhou');
    await page.getByLabel('Filtrar atenção').selectOption('unverified');
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('row').nth(1)).toContainText('Zulu crítico');
    expect(reads).toBe(1);
    await page.getByLabel('Filtrar atenção').selectOption('outbox');
    await expect(table.getByRole('row')).toHaveCount(2);
    await page.getByLabel('Filtrar atenção').selectOption('ALL');
    failed = true;
    await page.getByRole('button', { name: 'Atualizar prioridades' }).click();
    await expect(page.getByText('Diagnóstico de prioridades indisponível.')).toBeVisible();
    await expect(table.getByText('Sem atenção detectada')).toHaveCount(0);
  } else {
    const mobileList = page.getByLabel('Lista de restaurantes mobile');
    await expect(mobileList.locator('article').first()).toContainText('Zulu crítico');
    await expect(mobileList.locator('article').first()).toContainText('Crítico');
    expect(reads).toBe(1);
    await page.getByLabel('Filtrar atenção').selectOption('outbox');
    await expect(mobileList.locator('article')).toHaveCount(1);
    await page.getByLabel('Filtrar atenção').selectOption('ALL');
    failed = true;
    await page.getByRole('button', { name: 'Atualizar prioridades' }).click();
    await expect(page.getByText('Diagnóstico de prioridades indisponível.')).toBeVisible();
  }
});
