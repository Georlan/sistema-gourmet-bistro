import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test.beforeEach(async ({page}) => { page.on('dialog', dialog => dialog.dismiss()); });

const old = 'old-primary';
const target = 'canonical-new-pc';
const tenant = 99001;
const nonce = 'installation-fixture';

for (const scenario of ['replace', 'cancel', 'offline target', 'lost response', 'blocked route', 'old PC online', 'Linux', 'first install', 'other tenant', 'session changed'] as const) {
  test(`desktop installation: ${scenario}`, async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    const registrations: unknown[] = [], localIds: string[] = [], transfers: unknown[] = [], alerts: string[] = [];
    let monitorReads = 0, confirms = 0, transferred = false;
    await page.route('**/api/print-agents/register', async route => {
      registrations.push(route.request().postDataJSON());
      await route.fulfill({ json: { agent_id: target, agent_token: 'fixture-only', restaurante_id: tenant, is_primary: scenario === 'first install' } });
    });
    await page.route('http://127.0.0.1:17654/pair', async route => {
      localIds.push(route.request().postDataJSON().agent_id);
      await route.fulfill({ status: 204 });
    });
    await page.route('**/api/print-agents/monitor?limit=1', async route => {
      monitorReads++;
      const source = { agent_id: old, is_primary: true, online: false, has_multiple_print_queues: false, printer_diagnostics: { platform: 'windows' } };
      const newAgent = { agent_id: target, online: scenario !== 'old PC online', is_primary: transferred,
        printer_ready: true, diagnostics_fresh: true, printer_diagnostics: { platform: scenario === 'Linux' ? 'linux' : 'windows' } };
      if (scenario === 'offline target' && monitorReads === 1) newAgent.online = false;
      if (scenario === 'session changed' && monitorReads === 1) {
        await page.evaluate(() => sessionStorage.setItem('koma_caixa_token', 'another-fixture-session'));
      }
      if (scenario === 'old PC online') source.online = true;
      await route.fulfill({ json: { restaurante_id: scenario === 'other tenant' ? tenant + 1 : tenant,
        summary: { primary_agent_id: transferred ? target : old, pending: 3 },
        agents: [...(transferred ? [] : [source]), { ...newAgent, agent_id: 'unrelated-ready-pc', is_primary: false, online: true }, newAgent] } });
    });
    await page.route('**/api/print-agents/transfer-primary', async route => {
      transfers.push(route.request().postDataJSON());
      if (scenario === 'blocked route') return route.fulfill({ status: 409, json: { detail: 'Preserve as rotas antes da troca.' } });
      transferred = true;
      if (scenario === 'lost response') return route.abort('connectionreset');
      await route.fulfill({ json: { status: 'transferred', restaurante_id: tenant, primary_agent_id: target } });
    });
    await page.goto(`/?view=caixa&pair_print_agent=${nonce}&agent_port=17654`);
    const attempted = ['replace', 'lost response', 'offline target', 'blocked route'].includes(scenario);
    if (attempted || scenario === 'cancel') {
      const decision = page.getByRole('alertdialog', {name: 'Substituir computador principal?'});
      await expect(decision).toContainText(old);
      await expect(decision).toContainText(target);
      confirms++;
      await decision.getByRole('button', {name: scenario === 'cancel' ? 'Cancelar' : 'Substituir principal', exact: true}).click();
    }
    if (scenario === 'session changed') {
      await expect.poll(() => monitorReads).toBe(1);
      await expect(page.getByText(/Computador pareado. Mantenha esta aba/)).toHaveCount(0);
    } else {
      const notice = page.getByRole('alertdialog', {name: 'Aviso do KÔMA'});
      await expect(notice).toBeVisible({timeout:15000});
      alerts.push(await notice.innerText());
      await notice.getByRole('button', {name:'Entendi', exact:true}).click();
    }
    expect(registrations).toHaveLength(1);
    expect(localIds).toEqual([target]);

    expect(confirms).toBe(attempted || scenario === 'cancel' ? 1 : 0);
    expect(transfers).toEqual(attempted ? [{ previous_agent_id: old, agent_id: target,
      old_agent_stopped_and_queue_checked: true, no_other_print_routes_on_previous_agent: true }] : []);
    if (scenario === 'offline target') expect(monitorReads).toBeGreaterThanOrEqual(3);
    if (transferred) expect(alerts[0]).toContain('novo principal');
    if (scenario === 'first install') expect(monitorReads).toBe(0);
    if (scenario === 'blocked route') expect(alerts[0]).toContain('Preserve as rotas');
  });
}
