import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

async function capture(page: Page, name: string, fullPage = true) {
  const directory = process.env.KOMA_PRINT_CAPTURE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${test.info().project.name}-${name}.png`), fullPage });
}

const localId = 'local-print-fixture';
const printer = { name: 'KA7 local', connection: 'bluetooth', configured: true, paired: true, spp: true,
  dispatchable: true, available: false, present: false };
const agent = (id: string) => ({ agent_id: id, online: true, diagnostics_fresh: true, printer_dispatchable: true,
  printer_diagnostics: { printers: [{ ...printer, name: id === localId ? printer.name : 'Remote POS80' }] } });
const monitor = { generated_at: new Date().toISOString(), online_threshold_seconds: 90,
  agents: [agent('remote-fixture'), agent(localId)], physical_completion_tracking: false,
  summary: { online_agents: 2, active_agents: 2, pending: 0, claimed: 0, printing: 0, failed: 0, delayed: 0 },
  jobs: [], history_jobs: [], queue_jobs: [], latest_spooler_success: null };

async function setup(page: Page, permission: 'prompt' | 'denied' | 'granted' | 'unsupported') {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(state => {
    sessionStorage.setItem('koma_active_tab', 'impressao_salao');
    sessionStorage.setItem('koma_active_subtab', 'impressao');
    const status = Object.assign(new EventTarget(), { state });
    (window as any).setPrintPermission = (next: string) => { status.state = next as any; status.dispatchEvent(new Event('change')); };
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
      query: async () => { if (status.state === 'unsupported') throw new TypeError('unsupported'); return status; },
    } });
  }, permission);
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: monitor }));
  const reads: string[] = [], writes: string[] = [];
  page.on('request', request => { if (!['GET', 'OPTIONS'].includes(request.method())) writes.push(request.url()); });
  await page.route(/http:\/\/127\.0\.0\.1:176\d{2}\/agent\/identity/, async route => {
    reads.push(route.request().url());
    if (!route.request().url().includes(':17654/')) return route.abort('connectionrefused');
    await route.fulfill({ json: { service: 'koma-print-agent', status: 'ready', agent_id: localId } });
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('#printing-status-heading')).toBeVisible({ timeout: 15_000 });
  return { reads, writes };
}

test('permission denied is explicit and never adopts an online remote agent', async ({ page }) => {
  const { reads, writes } = await setup(page, 'denied');
  await expect(page.getByText('Sem acesso à impressora neste aparelho', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Imprimir teste', exact: true })).toBeHidden();
  await expect(page.getByText('Remote POS80')).toHaveCount(0);
  await devicesDisclosure(page).click();
  await expect(page.getByText('Impressoras não verificadas', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhuma impressora encontrada neste computador.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Como permitir acesso', exact: true }).click();
  expect(reads).toHaveLength(0); expect(writes).toHaveLength(0);
  await capture(page, 'permission-denied');
});

test('prompt does not scan automatically; user click connects without pairing or printing', async ({ page }) => {
  const { reads, writes } = await setup(page, 'prompt');
  await expect(page.getByText('Permita o acesso à impressora', { exact: true })).toBeVisible();
  expect(reads).toHaveLength(0);
  await capture(page, 'permission-request');
  // Browser fixture grants as the user's explicit request reaches the bridge.
  await page.route('http://127.0.0.1:17654/agent/identity', async route => {
    reads.push(route.request().url());
    await page.evaluate(() => (window as any).setPrintPermission('granted'));
    await route.fulfill({ json: { service: 'koma-print-agent', status: 'ready', agent_id: localId } });
  });
  await page.getByRole('button', { name: 'Conectar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Imprimir teste', exact: true })).toBeEnabled();
  await devicesDisclosure(page).click();
  await expect(page.getByText('KA7 local', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Remote POS80')).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

for (const permission of ['granted', 'unsupported'] as const) {
  test(`${permission} does not scan an administrator's computer until explicit connection`, async ({ page }) => {
    const { reads, writes } = await setup(page, permission);
    // Simulate time passing: opening another tenant's settings must never
    // start the former 11-port scan every five seconds.
    await page.clock.install();
    await page.clock.fastForward(20_000);
    expect(reads).toHaveLength(0);
    await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Imprimir teste', exact: true })).toBeEnabled();
    await expect(page.getByText('Remote POS80')).toHaveCount(0);
    expect(reads.length).toBeGreaterThan(0);
    expect(writes).toHaveLength(0);
  });
}

test('permission revocation clears local identity and regrant reconciles after explicit pairing', async ({ page }) => {
  const { writes } = await setup(page, 'granted');
  const testPrint = page.getByRole('button', { name: 'Imprimir teste', exact: true });
  await expect(testPrint).toBeHidden();
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  await expect(testPrint).toBeEnabled();
  await page.evaluate(() => (window as any).setPrintPermission('denied'));
  await expect(testPrint).toBeHidden();
  await expect(page.getByText('Sem acesso à impressora neste aparelho', { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).setPrintPermission('granted'));
  await expect(testPrint).toBeEnabled();
  expect(writes).toHaveLength(0);
});

test('duplicate clicks coalesce; permission revoked during discovery rejects a late response', async ({ page }) => {
  const { reads, writes } = await setup(page, 'prompt');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('http://127.0.0.1:17654/agent/identity', async route => {
    reads.push(route.request().url()); await gate;
    await route.fulfill({ json: { service: 'koma-print-agent', status: 'ready', agent_id: localId } }).catch(() => {});
  });
  await page.getByRole('button', { name: 'Conectar', exact: true }).evaluate(button => {
    (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();
  });
  await expect.poll(() => reads.filter(url => url.includes(':17654/')).length).toBe(1);
  await page.evaluate(() => (window as any).setPrintPermission('denied'));
  release();
  await expect(page.getByText('Sem acesso à impressora neste aparelho', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Imprimir teste', exact: true })).toBeHidden();
  expect(writes).toHaveLength(0);
});

test('changing session while permission lookup is pending never adopts the previous session', async ({ page }) => {
  // Test-only owner; this HTML is not an entry in the production build.
  await page.goto('/e2e/fixtures/print-scope.html');
  await expect(page.locator('output')).toHaveText('checking');
  await page.getByRole('button', { name: 'Switch session' }).click();
  await expect(page.locator('output')).toHaveText('permission_denied');
  await page.evaluate(() => (window as any).releaseOld());
  await expect(page.locator('output')).toHaveText('permission_denied');
  expect(await page.evaluate(() => (window as any).reads)).toBe(0);
});

test('reset to Ask during a read immediately invalidates identity and rejects the late response', async ({ page }) => {
  await page.goto('/e2e/fixtures/print-scope.html?mode=reset');
  await expect(page.locator('output')).toHaveText('ready');
  await page.clock.install();
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 100);
  await page.getByRole('button', { name: 'Refresh identity' }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseRead)).toBe('function');
  await page.evaluate(() => (window as any).resetPermission());
  try { await expect(page.locator('output')).toHaveText('permission_prompt'); }
  finally { await page.evaluate(() => (window as any).releaseRead()); }
  await expect(page.locator('output')).toHaveText('permission_prompt');
});


function devicesDisclosure(page: Page) {
  return page.locator('summary').filter({ hasText: /^Impressoras$/ });
}

const mobilePrinterSetup = 'Configuração de impressão no celular';

async function emulatePrintDevice(page: Page, userAgent: string, maxTouchPoints = 0) {
  await page.addInitScript(({ userAgent, maxTouchPoints }) => {
    Object.defineProperties(navigator, {
      userAgent: { configurable: true, value: userAgent },
      maxTouchPoints: { configurable: true, value: maxTouchPoints },
    });
  }, { userAgent, maxTouchPoints });
}

test('desktop hides mobile printer setup even at phone width', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0');
  const { writes } = await setup(page, 'denied');
  await expect(page.getByRole('region', { name: 'Monitor de impressão' })).toBeVisible();
  await expect(page.getByRole('region', { name: mobilePrinterSetup })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Conectar Celular', exact: true })).toHaveCount(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
  await capture(page, 'desktop-without-android');
});

test('Android guides installation at the top without probing a desktop bridge', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/145.0 Mobile', 5);
  const { reads, writes } = await setup(page, 'prompt');
  const mobileSetup = page.getByRole('region', { name: mobilePrinterSetup });
  await expect(mobileSetup).toBeVisible();
  await expect(mobileSetup.getByRole('button', { name: 'Já instalei · Conectar', exact: true })).toBeVisible();
  const download = mobileSetup.getByRole('link', { name: 'Baixar KÔMA Print', exact: true });
  await expect(download).toBeVisible();
  await expect(mobileSetup.getByText(/Não desinstale nem volte para uma versão mais antiga/)).toBeVisible();
  await expect(page.getByText('Permita o acesso à impressora', { exact: true })).toHaveCount(0);
  await mobileSetup.getByText('Instalação e ajuda', { exact: true }).click();
  await expect(download).toBeVisible();
  await expect(download).toHaveAttribute('href', /^https:\/\/github\.com\/Georlan\/koma-print-distribution\/releases\/download\/print-android-[0-9]+-[0-9a-f]{12}\/KOMA-Print-Android\.apk$/);
  expect(reads).toHaveLength(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
  await mobileSetup.getByText('Instalação e ajuda', { exact: true }).click();
  await capture(page, 'android-compact', false);
  await page.route('https://github.com/Georlan/koma-print-distribution/releases/download/**', route => route.fulfill({
    status: 200,
    headers: { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename=KOMA-Print-Android.apk' },
    body: 'fixture, não é APK executável',
  }));
  const requested = page.waitForEvent('download');
  await download.click();
  expect((await requested).suggestedFilename()).toBe('KOMA-Print-Android.apk');
  await expect(mobileSetup.getByText('Baixar o arquivo não instala o app.', { exact: true })).toBeVisible();
  await expect(mobileSetup.getByText('Downloads do Chrome', { exact: true })).toBeVisible();
  await expect(mobileSetup.getByText('Instalador do pacote', { exact: true })).toBeVisible();
  await expect(mobileSetup.getByText('Meus Arquivos → Downloads', { exact: true })).toBeHidden();
  await mobileSetup.getByText('O Chrome não abriu o instalador?', { exact: true }).click();
  await expect(mobileSetup.getByText(/feche e reabra o Chrome/)).toBeVisible();
  await expect(mobileSetup.getByText('Meus Arquivos → Downloads', { exact: true })).toBeVisible();
  await expect(mobileSetup.getByRole('button', { name: 'Já instalei · Conectar', exact: true })).toBeVisible();
  await expect(mobileSetup.getByRole('link', { name: 'Abrir KÔMA Print' })).toHaveCount(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
  await capture(page, 'android-arquivo-baixado', false);
});

test('an offline remembered Android offers reinstall without mistaking old data for an installed app', async ({ page }) => {
  const oldId = 'android-bt-' + 'b'.repeat(32);
  const newId = 'android-bt-' + 'c'.repeat(32);
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Galaxy) Chrome/145.0 Mobile', 5);
  const { writes } = await setup(page, 'denied');
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
    ...monitor, restaurante_id: 42, agents: [
      { ...agent('another-computer'), online: true, is_primary: true },
      { ...agent(oldId), online: false, last_seen_at: '2026-01-01T00:00:00Z',
        printer_diagnostics: { ...agent(oldId).printer_diagnostics, agent_version: '9.1.0' } },
    ],
  } }));
  let attempts = 0;
  await page.route('**/api/print-agents/android-pairing', route => {
    attempts++;
    expect(route.request().postData()).toBeNull();
    return route.fulfill({ json: { restaurante_id: 42, restaurant_name: 'Loja de teste', code: 'synthetic_code_'.repeat(7), expires_in: 300, agent_id: newId } });
  });
  await page.evaluate(id => localStorage.setItem('koma_print_mobile_agent_id:42', id), oldId);
  await page.reload();
  const mobile = page.getByRole('region', { name: mobilePrinterSetup });
  await expect(mobile.getByText(/não sabe se o app ainda está instalado/)).toBeVisible();
  await expect(mobile.getByRole('link', { name: 'Baixar KÔMA Print', exact: true })).toBeVisible();
  await expect(mobile.locator('a[href^="intent://start"]')).toHaveCount(0);
  await expect(mobile.getByRole('link', { name: 'Abrir KÔMA Print', exact: true })).toHaveCount(0);
  await expect(mobile.getByRole('button', { name: 'Imprimir teste' })).toHaveCount(0);
  expect(attempts).toBe(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
  await mobile.getByRole('button', { name: 'Conectar à loja no KÔMA Print', exact: true }).click();
  await expect(mobile.getByRole('link', { name: 'Abrir KÔMA Print', exact: true })).toHaveAttribute('href', /^intent:\/\/pair\?.*tenant=42.*code=synthetic_code_/);
  await expect(mobile.getByText(/confirme a loja Loja de teste/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('koma_print_mobile_agent_id:42'))).toBe(oldId);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic_code_');
  // Refreshing without opening the intent simulates an abandoned handoff.
  await page.reload();
  await expect(mobile.getByRole('button', { name: 'Conectar à loja no KÔMA Print', exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('koma_print_mobile_agent_id:42'))).toBe(oldId);
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
    ...monitor, restaurante_id: 42, agents: [
      { ...agent(oldId), online: false, last_seen_at: '2026-01-01T00:00:00Z' },
      { ...agent(newId), online: true, last_seen_at: new Date().toISOString() },
    ],
  } }));
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('koma_print_mobile_agent_id:42'))).toBe(newId);
  expect(attempts).toBe(1);
});

for (const wrongTenant of [false, true]) {
  test(`Android uses a temporary code only for the active restaurant (wrong tenant: ${wrongTenant})`, async ({ page }) => {
    await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/145.0 Mobile', 5);
    const { reads, writes } = await setup(page, 'denied');
    await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
      ...monitor, restaurante_id: 42,
    } }));
    await page.route('**/api/print-agents/android-pairing', route => {
      expect(route.request().postData()).toBeNull();
      return route.fulfill({ json: { restaurante_id: wrongTenant ? 43 : 42,
        restaurant_name: 'Loja de teste', code: 'synthetic_code_'.repeat(7), expires_in: 300, agent_id: 'android-bt-' + 'a'.repeat(32) } });
    });
    await page.reload();
    const connect = page.getByRole('button', { name: 'Já instalei · Conectar', exact: true });
    await expect(connect).toBeEnabled();
    await connect.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    const launch = page.getByRole('link', { name: 'Abrir KÔMA Print' });
    if (wrongTenant) {
      await expect(page.getByRole('alert').getByText(/O KÔMA não confirmou/)).toBeVisible();
      await expect(launch).toHaveCount(0);
    } else {
      await expect(launch).toHaveAttribute('href', /^intent:\/\/pair\?.*tenant=42.*code=synthetic_code_/);
      const href = await launch.getAttribute('href');
      expect(href).toContain('package=br.com.koma.print.app;');
      expect(href).not.toContain('agent_token');
      const fallback = decodeURIComponent(href?.match(/S\.browser_fallback_url=([^;]+)/)?.[1] ?? '');
      expect(new URL(fallback).pathname).toBe('/conectar-impressora');
      expect(fallback).not.toContain('synthetic_code_');
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic_code_');
    }
    expect(writes.filter(url => url.includes('/print-agents/register'))).toHaveLength(0);
    expect(writes.filter(url => url.endsWith('/print-agents/android-pairing'))).toHaveLength(1);
    expect(reads).toHaveLength(0);
  });
}

test('Android disables new pairing if the official release cannot be verified', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Pixel 8) Chrome/145.0 Mobile', 5);
  await page.addInitScript(() => {
    Object.defineProperty(SubtleCrypto.prototype, 'verify', { configurable: true, value: async () => false });
  });
  const { writes } = await setup(page, 'denied');
  const mobile = page.getByRole('region', { name: mobilePrinterSetup });
  await expect(mobile.getByText(/Não foi possível verificar a versão oficial/)).toBeVisible();
  await expect(mobile.getByRole('link', { name: 'Baixar KÔMA Print', exact: true })).toHaveCount(0);
  const pair = mobile.getByRole('button', { name: 'Já instalei · Conectar', exact: true });
  await expect(pair).toBeDisabled();
  await pair.evaluate(button => { (button as HTMLButtonElement).click(); });
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('Android moves from this phone to the test receipt only on fresh local printer diagnostics', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Pixel 8) Chrome/145.0 Mobile', 5);
  const { writes } = await setup(page, 'denied');
  let localPrinterReported = false;
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
    ...monitor,
    restaurante_id: 42,
    agents: [
      { ...agent('different-online-device'), is_primary: true },
      { ...agent(localId), online: true, last_seen_at: new Date().toISOString(),
        printer_diagnostics: { ...agent(localId).printer_diagnostics, agent_version: '1.4.1',
          printers: localPrinterReported ? agent(localId).printer_diagnostics.printers : [] } },
    ],
  } }));
  await page.evaluate(id => localStorage.setItem('koma_print_mobile_agent_id:42', id), localId);
  await page.reload();
  const mobile = page.getByRole('region', { name: mobilePrinterSetup });
  await expect(mobile.getByText(/ligue o Bluetooth/)).toBeVisible();
  await expect(mobile.getByRole('link', { name: 'Abrir KÔMA Print' })).toHaveAttribute('href', /^intent:\/\/start\?tenant=42#Intent;/);
  await expect(mobile.getByRole('button', { name: 'Imprimir teste' })).toHaveCount(0);

  localPrinterReported = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma_print_monitor_refresh')));
  await expect(mobile.getByText(/O Bluetooth pode conectar só na hora do envio\./)).toBeVisible();
  await expect(mobile.getByText(/Impressora pronta/)).toHaveCount(0);
  const target: string[] = [];
  await page.route('**/impressao/teste?*', route => {
    target.push(new URL(route.request().url()).searchParams.get('agent_id') || '');
    return route.fulfill({ json: { status: 'enqueued', job_id: 'android-test-fixture' } });
  });
  const print = mobile.getByRole('button', { name: 'Imprimir teste', exact: true });
  await expect(print).toBeEnabled();
  await print.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(page.getByText('Teste enviado para a fila.', { exact: true })).toBeVisible();
  expect(target).toEqual([localId]);
  expect(writes.some(url => url.includes('teste-extremo'))).toBe(false);
});


test('Android distinguishes multiple bonded printers from the current selection and the actual connection', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Galaxy) Chrome/145.0 Mobile', 5);
  const { writes } = await setup(page, 'denied');
  let selected = false;
  let stale = false;
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
    ...monitor,
    restaurante_id: 42,
    agents: [{ ...agent(localId), online: true, last_seen_at: new Date().toISOString(),
      diagnostics_fresh: !stale,
      printer_diagnostics: { ...agent(localId).printer_diagnostics, agent_version: '1.4.4',
        printers: [
          { ...printer, uri:'bluetooth://11:22:33:44:55:66', name:'Térmica do balcão',
            is_default:selected, connected:true, available:true, present:true },
          { ...printer, uri:'bluetooth://22:33:44:55:66:77', name:'Térmica da cozinha',
            is_default:false, connected:true, available:true, present:true },
        ] },
    }],
  } }));
  await page.evaluate(id => localStorage.setItem('koma_print_mobile_agent_id:42', id), localId);
  await page.reload();
  const panel = page.getByRole('region', { name: 'Monitor de impressão' });
  await expect(panel.getByRole('heading', { name: 'Selecione a impressora' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Abrir KÔMA Print' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Imprimir teste' })).toHaveCount(0);
  await devicesDisclosure(page).click();
  const printers = page.getByRole('region', { name:'Impressoras disponíveis' });
  await expect(printers.getByText('Pareada no Android', { exact:true })).toHaveCount(2);
  await expect(printers.getByText('Selecionada no app', { exact:true })).toHaveCount(0);
  await expect(printers.getByText('Pronta para imprimir', { exact:true })).toHaveCount(0);
  await printers.scrollIntoViewIfNeeded();
  await capture(page, 'android-multiplas-pareadas', false);
  selected = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma_print_monitor_refresh')));
  await expect(panel.getByRole('heading', { name: 'Térmica do balcão selecionada' })).toBeVisible();
  await expect(printers.getByText('Selecionada no app', { exact:true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Imprimir teste' })).toBeEnabled();
  stale = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma_print_monitor_refresh')));
  await expect(panel.getByRole('heading', { name: 'Verificando as impressoras' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Imprimir teste' })).toHaveCount(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('iPad with desktop user agent generates only a temporary QR for another Android', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1.15', 5);
  const { writes } = await setup(page, 'denied');
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {...monitor, restaurante_id: 42} }));
  await page.route('**/api/print-agents/android-pairing', route => route.fulfill({ json: {
    restaurante_id: 42, code: 'synthetic_code_'.repeat(7), expires_in: 300, agent_id: 'android-bt-' + 'a'.repeat(32),
  } }));
  await page.reload();
  await devicesDisclosure(page).click();
  const mobileSetup = page.getByRole('region', { name: mobilePrinterSetup });
  await expect(mobileSetup.getByText('Conectar outro Android')).toBeVisible();
  await mobileSetup.getByRole('button', { name: 'Gerar QR Code' }).click();
  await expect(mobileSetup.getByLabel('QR Code de vínculo temporário')).toBeVisible();
  await expect(mobileSetup.getByRole('link', { name: 'Abrir KÔMA Print' })).toHaveCount(0);
  expect(writes.filter(url => url.endsWith('/print-agents/android-pairing'))).toHaveLength(1);
  expect(writes.some(url => url.endsWith('/print-agents/register'))).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('koma_print_mobile_agent_id:42'))).toBeNull();
});

test('Android QR handoff uses configured backend, clears fragment and falls back to the printing tab', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Galaxy) Chrome/145.0 Mobile', 5);
  const code = 'synthetic_code_'.repeat(7);
  await page.goto('/conectar-impressora#tenant=42&code=' + code + '&backend=https://example.invalid');
  const launch = page.getByRole('link', { name: 'Abrir KÔMA Print' });
  await expect(launch).toHaveAttribute('href', /^intent:\/\/pair\?.*tenant=42.*code=synthetic_code_/);
  expect(await launch.getAttribute('href')).not.toContain('example.invalid');
  await expect(page).toHaveURL(/\/conectar-impressora$/);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(code);
  await page.reload();
  await expect(launch).toHaveCount(0);
  await expect(page.getByText(/O navegador não confirmou a abertura/)).toBeVisible();
  await expect(page.getByText('Downloads do Chrome', { exact: true })).toBeVisible();
  await expect(page.getByText('Meus Arquivos → Downloads', { exact: true })).toBeHidden();
  await expect(page.getByText(/Não desinstale nem volte para uma versão mais antiga/)).toBeVisible();
  await capture(page, 'android-abertura-nao-confirmada', false);
  await expect(page.getByRole('link', { name: 'Voltar à impressão' })).toHaveAttribute('href', '/?go=config_impressao');
});

test('printing prioritizes status and queue, with optional settings collapsed', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/145.0 Mobile', 5);
  const { writes } = await setup(page, 'denied');
  const heading = page.getByRole('heading', { name: 'Impressão', exact: true });
  await expect(heading).toHaveClass(/sr-only/);
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  await expect(queue.getByText('Nenhum trabalho aguardando')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Impressões de hoje' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Áreas de impressão' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: mobilePrinterSetup })).toBeVisible();
  await capture(page, 'painel-fila');
  await devicesDisclosure(page).focus();
  await page.keyboard.press('Enter');
  await expect(queue).toBeVisible();
  await expect(page.getByRole('region', { name: mobilePrinterSetup })).toBeVisible();
  const art = page.getByRole('region', { name: 'Impressoras disponíveis' }).locator('img[src="/brand/cashier/detail-print-v2.svg"]');
  await expect(art).toBeVisible();
  await expect.poll(() => art.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const receipt = page.locator('details[aria-labelledby="printing-receipt-heading"]');
  const delivery = page.locator('details[aria-labelledby="printing-delivery-heading"]');
  await expect(receipt.locator('summary')).toBeVisible();
  await expect(delivery.locator('summary')).toContainText('Vias separadas');
  await expect(receipt).not.toHaveAttribute('open', '');
  await expect(delivery.getByRole('radiogroup')).toBeHidden();
  await capture(page, 'painel-ajustes');
  await receipt.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(receipt).toHaveAttribute('open', '');
  await expect(receipt.getByText('Nome do restaurante no cupom:', { exact: true })).toBeVisible();
  await expect(receipt.getByText('Itens do pedido', { exact: true })).toBeVisible();
  await expect(receipt.getByText('PEDIDO #305', { exact: true })).toHaveCount(0);
  await delivery.locator('summary').click();
  await expect(delivery.getByRole('radiogroup')).toBeVisible();
  expect(writes.filter(url => url.includes('/print-agents/') || url.includes('/caixa/configuracoes'))).toHaveLength(0);
});

test('print updates after reconciliation signal without a refresh indicator', async ({ page }) => {
  const { writes } = await setup(page, 'denied');
  const panel = page.getByRole('region', { name: 'Monitor de impressão' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/Status atualizado automaticamente|Atualização automática/)).toHaveCount(0);
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  await expect(queue).toContainText('Nenhum trabalho aguardando');
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json: {
      ...monitor,
      generated_at: new Date().toISOString(),
      summary: { ...monitor.summary, pending: 2, oldest_unresolved_seconds: 18 },
    },
  }));
  await page.evaluate(() => window.dispatchEvent(new Event('koma_print_monitor_refresh')));
  await expect(queue).toContainText('2 em aberto');
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('history finds a real monitor entry, filters its state and explains duplicate reprints', async ({ page }) => {
  await setup(page, 'denied');
  const now = new Date().toISOString();
  const fixture = { id:'qa-cupom', source_type:'order', document_type:'producao', status:'printed',
    display_status:'spooler_accepted', created_at:now, printed_at:now, reference:'Pedido QA #42',
    order_number:'42', table_number:'7', can_reprint:true, agent_id:localId,
    accepted_by_spooler:true, destination:'COZINHA', printer_name:printer.name };
  const other = { ...fixture, id:'qa-falha', order_number:'72', table_number:'2', reference:'Pedido QA #72',
    status:'failed', display_status:'failed', accepted_by_spooler:false, can_reprint:false };
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json:{ ...monitor, history_limit:20, history_jobs:[fixture,other] },
  }));
  await page.reload();
  await expect(page.getByRole('region', { name: 'Fila de impressão' })).toBeVisible();
  const search = page.getByRole('searchbox',{ name:'Buscar pedido, mesa ou impressora' });
  await search.fill('42');
  await expect(page.getByText('Pedido QA #42',{exact:true})).toBeVisible();
  await expect(page.getByText('Pedido QA #72',{exact:true})).toHaveCount(0);
  await page.getByRole('combobox',{name:'Estado',exact:true}).selectOption('failed');
  await expect(page.getByText('Nenhum trabalho corresponde aos filtros.',{exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Estado',exact:true}).selectOption('all');
  const calls: string[] = [];
  await page.route('**/api/print-agents/jobs/qa-cupom/reprint', route => {
    calls.push(route.request().method());
    return route.fulfill({json:{status:calls.length===1?'created':'already_queued',new_job_id:'qa-segunda-via'}});
  });
  const reprint = page.getByRole('button',{name:'Reimprimir',exact:true});
  await reprint.click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Pedido QA #42');
  expect(calls).toEqual([]);
  await confirmation.getByRole('button', { name: 'Cancelar' }).click();
  expect(calls).toEqual([]);
  await reprint.click();
  await confirmation.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Segunda via solicitada. Veja o andamento na fila acima.',{exact:true})).toBeVisible();
  await reprint.click();
  await confirmation.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Essa impressão já foi solicitada. Nenhuma cópia extra foi enviada.',{exact:true})).toBeVisible();
  expect(calls).toEqual(['POST','POST']);
  await expect(page.getByRole('region', { name: 'Impressões de hoje' })).toBeVisible();
  await expect(search).toHaveValue('42');
  await search.clear();
  const historicalPanel = page.getByRole('region', { name: 'Impressões de hoje' });
  expect(await historicalPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture(page, 'painel-historico');
});

test('desktop fallback opens the existing local app without registering a new agent', async ({ page }) => {
  const { writes } = await setup(page, 'granted');
  const launched: string[] = [];
  await page.exposeFunction('recordPrintLaunch', (url:string) => { launched.push(url); });
  await page.addInitScript(() => {
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.href.startsWith('koma-print:')) {
        void (window as any).recordPrintLaunch(this.href);
        return;
      }
      original.call(this);
    };
  });
  await page.route(/http:\/\/127\.0\.0\.1:176\d{2}\/agent\/identity/, route => route.abort('connectionrefused'));
  await page.reload();
  await page.clock.install();
  const button = page.getByRole('button',{name:'Preparar impressão',exact:true});
  await button.click();
  await expect.poll(() => launched.length).toBe(1);
  await page.clock.fastForward(3600);
  await button.click();
  await expect.poll(() => launched.length).toBe(2);
  expect(launched).toEqual(['koma-print://start','koma-print://start']);
  expect(writes.filter(url => url.endsWith('/register'))).toHaveLength(0);
});

test('local diagnostics show agent version and signal from the monitor only', async ({ page }) => {
  await setup(page,'granted');
  const local = agent(localId);
  await page.route('**/api/print-agents/monitor?*', route=>route.fulfill({
    json:{ ...monitor, agents:[agent('remote-fixture'),{
      ...local, seconds_since_heartbeat:18, diagnostics_age_seconds:23,
      printer_diagnostics:{ ...local.printer_diagnostics, agent_version:'2026.11.24.1', platform:'windows' },
    }] },
  }));
  await page.reload();
  const diagnostic = page.getByRole('button',{name:/Detalhes para o suporte/});
  await diagnostic.click();
  await expect(page.getByText('O agente deste aparelho não foi identificado.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Preparar impressão',exact:true}).click();
  await expect(page.getByText('2026.11.24.1',{exact:true})).toBeVisible();
  await expect(page.getByText('há 18s',{exact:true})).toBeVisible();
  await expect(page.getByText('há 23s',{exact:true})).toBeVisible();
  for (const art of ['print-queue-v1','print-history-v1','print-diagnostics-v1']) {
    const img = page.locator(`img[src="/brand/cashier/${art}.svg"]`).first();
    await expect.poll(() => img.evaluate((el:HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
  await capture(page,'operations-diagnostic');
});

test('queue shows pending jobs and retries only the selected failed document', async ({ page }) => {
  const { writes } = await setup(page, 'granted');
  const job = {
    id: 'qa-local-failed', age_seconds: 150, created_at: new Date().toISOString(),
    source_type: 'order', origin_label: 'Automática', document_type: 'producao', reference: 'Comanda da cozinha QA #427', status: 'failed',
    display_status: 'failed', destination: 'COZINHA', can_reprint: true, agent_id: localId,
    last_error: 'A fila local da impressora não aceitou o cupom.',
  };
  const local = agent(localId);
  const calls: unknown[] = [];
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json: {
      ...monitor,
      summary: { ...monitor.summary, pending: 1, failed: 2, delayed: 1, oldest_unresolved_seconds: 150 },
      agents: [{ ...local, printer_diagnostics: { printers: [{ ...printer, name: 'Térmica QA', connection: 'usb', available: true, present: true }] } }],
      queue_jobs: [
        job,
        { ...job, id: 'qa-other-failed', reference: 'Segunda comanda QA', agent_id: 'outro-agente' },
        { ...job, id: 'qa-pending', reference: 'Pedido QA #999', status: 'pending', display_status: 'pending', last_error: null },
      ],
    },
  }));
  await page.route('**/api/print-agents/jobs/retry-batch', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { retried_job_ids: [job.id] } });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  await expect(queue.getByText('Pedido QA #999', { exact: true })).toBeVisible();
  await expect(queue).toContainText('mais antiga primeiro');
  await expect(queue).toContainText('Automática');
  const order = await queue.getByText(/Comanda da cozinha QA #427|Pedido QA #999/).allTextContents();
  expect(order).toEqual(['Comanda da cozinha QA #427', 'Pedido QA #999']);
  await expect(queue.getByText('2 com falha hoje · 1 há mais de 2 min')).toBeVisible();
  const recover = queue.getByRole('button', { name: 'Tentar novamente: Comanda da cozinha QA #427', exact: true });
  await expect(recover).toHaveCount(1);
  expect(await queue.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(page.getByText('A fila local da impressora não aceitou o cupom.', { exact: false })).toHaveCount(0);
  await capture(page, 'painel-fila-operacao');
  await recover.click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Comanda da cozinha QA #427');
  expect(calls).toEqual([]);
  await confirmation.getByRole('button', { name: 'Cancelar' }).click();
  expect(calls).toEqual([]);
  await recover.click();
  await confirmation.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('1 impressão voltou para a fila.')).toBeVisible();
  expect(calls).toEqual([{ job_ids: [job.id] }]);
  expect(writes.filter(url => url.endsWith('/retry-batch'))).toHaveLength(1);
  await page.getByRole('button', { name: 'Detalhes para o suporte' }).click();
  await expect(page.getByText('A fila local da impressora não aceitou o cupom.', { exact: false }).first()).toBeVisible();
});

test('archived failures remain filterable history without retry controls or queue alerts', async ({ page }) => {
  await emulatePrintDevice(page, 'Mozilla/5.0 (Linux; Android 16; Galaxy) Chrome/145.0 Mobile', 5);
  const { writes } = await setup(page, 'denied');
  const archived = {
    id:'old-failure', reference:'Comanda antiga', source_type:'order', document_type:'producao',
    agent_id:localId, status:'failed', display_status:'failed_archived', created_at:new Date().toISOString(),
    destination:'COZINHA', can_retry:false, can_reprint:false,
  };
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: {
    ...monitor,
    restaurante_id:42,
    summary: { ...monitor.summary, failed: 0, failed_today: 1 },
    history_jobs:[archived], jobs:[archived],
  } }));
  await page.evaluate(id => localStorage.setItem('koma_print_mobile_agent_id:42', id), localId);
  await page.reload();
  const panel = page.getByRole('region', { name:'Monitor de impressão' });
  await expect(panel.getByRole('heading', { name:'Impressora pareada' })).toBeVisible();
  await expect(panel.getByText('O último envio falhou', { exact:true })).toHaveCount(0);
  const queue = page.getByRole('region', { name:'Fila de impressão' });
  const history = page.getByRole('region', { name:'Impressões de hoje' });
  await expect(queue.getByText('Nenhum trabalho aguardando', { exact:true })).toBeVisible();
  await expect(queue.getByText(/com falha/)).toHaveCount(0);
  await history.getByRole('combobox', { name:'Estado' }).selectOption('failed_archived');
  await expect(history.getByText('Comanda antiga', { exact:true })).toBeVisible();
  await expect(history.getByText('Falha arquivada', { exact:true })).toBeVisible();
  await expect(history.getByText('Prazo de nova tentativa encerrado.', { exact:true })).toBeVisible();
  await expect(history.getByRole('button', { name:/Tentar novamente|Reimprimir/ })).toHaveCount(0);
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('waiting for the first monitor read is not a queue or history error', async ({ page }) => {
  await setup(page, 'denied');
  let unblock!: () => void;
  const held = new Promise<void>(resolve => { unblock = resolve; });
  await page.route('**/api/print-agents/monitor?*', async route => {
    await held;
    await route.fulfill({ json: monitor });
  });
  await page.reload();
  try {
    await expect(page.getByText('Consultando fila de impressão…', { exact: true })).toBeVisible();
    await expect(page.getByText('Consultando impressões de hoje…', { exact: true })).toBeVisible();
    await expect(page.getByText('Fila não disponível', { exact: true })).toHaveCount(0);
  } finally {
    unblock();
  }
  await expect(page.getByText('Nenhum trabalho aguardando', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum trabalho registrado hoje', { exact: true })).toBeVisible();
});

test('missing monitor data is never presented as an empty queue or history', async ({ page }) => {
  const { writes } = await setup(page, 'denied');
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await expect(page.getByText('Fila não disponível', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum trabalho aguardando', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Histórico não disponível', { exact: true })).toBeVisible();
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('search finds older rows without opening an inner tab or expanding recent prints', async ({ page }) => {
  const { writes } = await setup(page, 'denied');
  const now = new Date().toISOString();
  const historyJobs = Array.from({ length: 20 }, (_, idx) => ({
    id: `qa-${idx}`, source_type: 'order', document_type: 'producao', status: 'printed',
    display_status: 'spooler_accepted', created_at: now, printed_at: now,
    reference: `Pedido de teste ${200 + idx}`, order_number: String(200 + idx), table_number: '3',
    can_reprint: true, accepted_by_spooler: true, destination: 'COZINHA',
  }));
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json: { ...monitor, history_limit: 20, history_jobs: historyJobs },
  }));
  await page.reload();
  const history = page.getByRole('region', { name: 'Impressões de hoje' });
  await expect(history.getByText('Pedido de teste 200', { exact: true })).toBeVisible();
  await expect(history.getByText('Pedido de teste 219', { exact: true })).toHaveCount(0);
  const searchbox = history.getByRole('searchbox');
  await searchbox.fill('219');
  await expect(history.getByText('Pedido de teste 219', { exact: true })).toBeVisible();
  await expect(history.getByRole('button', { name: 'Reimprimir' })).toHaveCount(1);
  await searchbox.fill('9999');
  await expect(history.getByText('A busca cobre as 20 impressões mais recentes de hoje.')).toBeVisible();
  await searchbox.clear();
  await history.getByRole('button', { name: 'Ver mais impressões' }).click();
  await expect(history.getByText('Pedido de teste 219', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Fila de impressão' })).toBeVisible();
  expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(0);
});

test('printing separates title, document and metadata without losing reprint at large text', async ({ page }) => {
  await setup(page, 'denied');
  const now = new Date().toISOString();
  const reference = 'Pedido QA 314 · Mesa de atendimento externo';
  const job = { id: 'qa-dense', source_type: 'order', document_type: 'producao',
    status: 'printed', display_status: 'spooler_accepted', created_at: now, printed_at: now,
    reference, order_number: '314', can_reprint: true, accepted_by_spooler: true,
    destination: 'COZINHA', printer_name: 'Impressora térmica da cozinha principal' };
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({
    json: { ...monitor, history_limit: 20, history_jobs: [job] },
  }));
  await page.reload();
  const history = page.getByRole('region', { name: 'Impressões de hoje' });
  const search = history.getByRole('searchbox');
  await expect(search).toBeVisible();
  await expect(history.getByRole('button', { name: 'Reimprimir' })).toBeVisible();
  const type = await history.evaluate(el => {
    const size = (selector: string) => parseFloat(getComputedStyle(el.querySelector(selector)!).fontSize);
    return { title: size('h4'), reference: size('li strong'), secondary: size('li strong + span') };
  });
  expect(type.title).toBeGreaterThan(type.reference);
  expect(type.reference).toBeGreaterThan(type.secondary);
  await page.getByRole('button', { name: 'Usar tema claro' }).click();
  await expect(page.getByRole('button', { name: 'Usar tema escuro' })).toBeVisible();
  await page.getByRole('button', { name: 'Texto grande' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-text-size', 'grande');
  await search.fill('314');
  const reprint = history.getByRole('button', { name: 'Reimprimir' });
  await expect(history.getByText(reference, { exact: true })).toBeVisible();
  await expect(reprint).toBeVisible();
  expect((await reprint.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await history.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await page.locator('[data-print-workspace]').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const directory = process.env.KOMA_PRINT_CAPTURE_DIR;
  if (directory) {
    await history.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(directory, `${test.info().project.name}-impressao-tema-claro.png`) });
  }
});

test('monitor retains one follow-up without overlapping a slow GET and preserves last good data on failure', async ({ page }) => {
  await setup(page, 'denied');
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  await expect(queue).toContainText('Nenhum trabalho aguardando');
  let requestCount = 0, active = 0, peak = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/print-agents/monitor?*', async route => {
    const request = ++requestCount;
    peak = Math.max(peak, ++active);
    try {
      if (request === 1) await held;
      if (request === 3) await route.fulfill({ status: 503, json: {} });
      else await route.fulfill({ json: { ...monitor, summary: { ...monitor.summary, pending: request } } });
    } finally { active--; }
  });
  const signal = () => page.evaluate(() => {
    window.dispatchEvent(new Event('koma_print_monitor_refresh'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await signal();
  await expect.poll(() => requestCount).toBe(1);
  try {
    await signal();
    await signal();
    await expect(queue).toContainText('Nenhum trabalho aguardando');
    expect(requestCount).toBe(1);
  } finally { release(); }
  await expect(queue).toContainText('2 em aberto');
  expect(peak).toBe(1);
  await signal();
  await expect(page.getByRole('alert')).toContainText('Mostrando a última informação recebida.');
  await expect(queue).toContainText('2 em aberto');
  await signal();
  await expect(queue).toContainText('4 em aberto');
  await expect(page.getByText('Não foi possível consultar a impressão.', { exact: false })).toHaveCount(0);
});

test('monitor cancels the old request and ignores its snapshot after an A → B → A switch', async ({ page }) => {
  let aReads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/print-agents/monitor?*', async route => {
    const tenant = route.request().headers()['x-restaurante-id'];
    if (tenant === 'A' && ++aReads === 1) {
      await held;
      await route.fulfill({ json: { ...monitor, summary: { ...monitor.summary, pending: 99 } } }).catch(() => {});
      return;
    }
    await route.fulfill({ json: { ...monitor, summary: { ...monitor.summary, pending: tenant === 'A' ? 2 : 8 } } });
  });
  await page.goto('/e2e/fixtures/print-monitor-scope.html');
  await expect.poll(() => aReads).toBe(1);
  const change = page.getByRole('button', { name: 'Trocar restaurante de teste' });
  const queue = page.getByRole('region', { name: 'Fila de impressão' });
  try {
    await change.click();
    await expect(queue).toContainText('8 em aberto');
    await change.click();
    await expect(queue).toContainText('2 em aberto');
  } finally { release(); }
  await expect(queue).toContainText('2 em aberto');
  await expect(queue.getByText('99 em aberto', { exact: false })).toHaveCount(0);
});

for (const [description, expires, externalInvalidation] of [
  ['stops fallback polling after a completion without a new event', false, false],
  ['retains exactly one focus/visibility refresh during completion', false, true],
  ['stops fallback polling at timeout and retains the focus/visibility refresh', true, true],
] as const) {
test(`pending USB command ${description}`, async ({ page }) => {
  await setup(page, 'granted');
  await page.clock.install();
  const command = { id: 'qa-command', action: 'connect_usb' };
  const usb = { name: 'USB QA', connection: 'usb', present: true, configured: false, available: false };
  let pending = false, done = false, holdFallback = false, holding = false, requestCount = 0, active = 0, peak = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/print-agents/monitor?*', async route => {
    requestCount++;
    peak = Math.max(peak, ++active);
    try {
      if (pending && holdFallback && !holding) { holding = true; await held; }
      const currentPending = pending && !done;
      const now = new Date().toISOString();
      await route.fulfill({ json: { ...monitor, generated_at: now, command_timeout_seconds: expires ? 2 : 45,
        agents: [{ ...agent(localId), supports_usb_commands: true,
          printer_diagnostics: { printers: [usb] },
          pending_command: currentPending ? command : null,
          command_requested_at: currentPending ? now : null,
          last_command_result: currentPending
            ? { id: 'old-command', success: true, message: 'Resultado antigo', completed_at: now }
            : done ? { id: command.id, success: true, message: 'Busca USB concluída em QA.', completed_at: now } : null,
        }],
      } });
    } finally { active--; }
  });
  await page.route('**/api/print-agents/actions/connect-usb', route => {
    pending = true;
    return route.fulfill({ json: { command } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('koma_print_monitor_refresh')));
  await page.clock.runFor(250);
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Conectar impressora', exact: true })).toBeVisible();
  // Leave a margin for heavily loaded browser workers before pausing;
  // the USB command and its fast timer have not started yet.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2_000));
  const beforeCommand = requestCount;
  await page.getByRole('button', { name: 'Conectar impressora', exact: true }).click();
  await expect(page.getByText('Procurando a impressora no USB…')).toBeVisible();

  // Consume the immediate post-action refresh, then prove that the fast timer
  // really starts a GET before the normal 30-second reconciliation.
  await page.clock.runFor(250);
  await expect.poll(() => requestCount).toBe(beforeCommand + 1);
  await expect.poll(() => active).toBe(0);
  holdFallback = true;
  await page.clock.runFor(1_500);
  await expect.poll(() => holding).toBe(true);
  const during = requestCount;
  expect(during).toBe(beforeCommand + 2);
  try {
    if (externalInvalidation) {
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    // Poll several times while the fallback GET itself is in flight; these
    // timer ticks must not queue a GET that survives command completion.
    await page.clock.runFor(4_000);
    expect(requestCount).toBe(during);
    done = !expires;
  } finally { release(); }
  await expect.poll(() => active).toBe(0);
  if (expires) await page.clock.runFor(1_500);
  await expect(page.getByText(expires ? 'O comando de impressão não respondeu dentro do prazo.' : 'Busca USB concluída em QA.', { exact: true })).toBeVisible();
  await expect(page.getByText('Resultado antigo', { exact: true })).toHaveCount(0);
  // Do not set a baseline while a retained focus refresh is still about to
  // fire. Assert exactly one when it was sent and zero for timer-only traffic.
  await page.clock.runFor(1_000);
  await expect.poll(() => requestCount).toBe(during + Number(externalInvalidation));
  expect(peak).toBe(1);
  await page.clock.runFor(6_000);
  expect(requestCount).toBe(during + Number(externalInvalidation));
});
}

test('Windows desktop offers the pinned official installer without automatic writes', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  });
  const { reads, writes } = await setup(page, 'granted');
  const download = page.getByRole('link', { name: /Baixar.*Windows/ });
  await expect(download).toHaveAttribute('href', /^https:\/\/github\.com\/Georlan\/koma-print-distribution\/releases\/download\/print-agent-[^/]+\/KOMA-print-agent\.zip$/);
  expect(reads).toHaveLength(0);
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  await expect(download).toBeVisible();
  await expect(page.getByRole('button', { name: /Baixar.*Windows/ })).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

for (const [device, userAgent, platform] of [
  ['Linux', 'X11; Linux x86_64', 'Linux'],
  ['Android', 'Linux; Android 15', 'Android'],
  ['Mac', 'Macintosh; Intel Mac OS X 14_0', 'macOS'],
] as const) {
  test(`${device} never shows the Windows installation block`, async ({ page }) => {
    await page.addInitScript(({ userAgent, platform }) => {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent });
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform } });
    }, { userAgent, platform });
    await setup(page, 'denied');
    await expect(page.getByText(device === 'Android' ? 'Impressão neste Android' : 'Sem acesso à impressora neste aparelho', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'KÔMA Print para Windows', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Fila de impressão' })).toBeVisible();
  });
}

test('Windows client hint still shows the download when the browser hides Windows in its user agent', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0' });
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Windows' } });
  });
  await setup(page, 'granted');
  await expect(page.getByRole('heading', { name: 'KÔMA Print para Windows', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Baixar.*Windows/ })).toBeVisible();
});

test('Imprimir teste sends only the compact endpoint to the positively identified local device', async ({ page }) => {
  const { writes } = await setup(page, 'granted');
  const target: string[] = [];
  await page.route('**/impressao/teste?*', async route => {
    target.push(new URL(route.request().url()).searchParams.get('agent_id') || '');
    await route.fulfill({ json: { status: 'enqueued', job_id: 'short-test-fixture' } });
  });
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  const button = page.getByRole('button', { name: 'Imprimir teste', exact: true });
  await expect(button).toBeEnabled();
  await button.evaluate(el => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect(page.getByText('Teste enviado para a fila.', { exact: true })).toBeVisible();
  expect(target).toEqual([localId]);
  expect(writes.some(url => url.includes('teste-extremo'))).toBe(false);
  await expect(page.getByText('Testes avançados', { exact: true })).toHaveCount(0);
});

const replacementOrigin = 'retired-windows-fixture';
function replacementMonitor(transferred = false, multipleQueues = false) {
  const windows = (id: string) => ({
    ...agent(id), printer_ready: true, has_multiple_print_queues: false,
    printer_diagnostics: { ...agent(id).printer_diagnostics, platform: 'windows' },
  });
  return {
    ...monitor, restaurante_id: 97,
    agents: [
      ...(transferred ? [] : [{ ...windows(replacementOrigin), is_primary: true, online: false,
        has_multiple_print_queues: multipleQueues }]),
      { ...windows(localId), is_primary: transferred },
      { ...agent('other-linux'), printer_ready: true, printer_diagnostics: { platform: 'linux', printers: [] } },
    ],
    summary: { ...monitor.summary, pending: 2, primary_agent_id: transferred ? localId : replacementOrigin },
  };
}

for (const outcome of ['accepted', 'response lost', 'conflict'] as const) {
  test(`explicit Windows maintenance, ${outcome}, reconciles existing jobs without reprinting`, async ({ page }) => {
    const { writes } = await setup(page, 'denied');
    let transferred = false;
    let readsAfterAttempt = 0;
    const transfers: unknown[] = [];
    await page.route('**/api/print-agents/monitor?*', async route => {
      if (transfers.length) readsAfterAttempt++;
      await route.fulfill({ json: replacementMonitor(transferred) });
    });
    await page.route('**/api/print-agents/transfer-primary', async route => {
      transfers.push(route.request().postDataJSON());
      if (outcome === 'conflict') return route.fulfill({ status: 409, json: { detail: 'O computador antigo possui destinos configurados.' } });
      transferred = true;
      if (outcome === 'response lost') return route.abort('connectionreset');
      return route.fulfill({ json: { status: 'transferred', primary_agent_id: localId, restaurante_id: 97 } });
    });
    await page.reload();
    await devicesDisclosure(page).click();
    await page.getByText('Trocar de computador', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Transferir para other-linux' })).toHaveCount(0);
    const transfer = page.getByRole('button', { name: `Transferir para ${localId}` });
    await transfer.click();
    const confirmation = page.getByRole('alertdialog');
    await confirmation.getByRole('button', { name: 'Cancelar' }).click();
    expect(transfers).toHaveLength(0);
    await transfer.click();
    for (const text of [replacementOrigin, localId, '2 via(s)', 'agente antigo está parado', 'nenhuma outra rota']) {
      await expect(confirmation).toContainText(text);
    }
    await confirmation.getByRole('button', { name: 'Substituir principal', exact: true }).click();
    await expect.poll(() => readsAfterAttempt).toBeGreaterThan(0);
    if (outcome === 'conflict') await expect(page.getByRole('alert')).toContainText('destinos configurados');
    else {
      await expect(transfer).toHaveCount(0);
      await expect(page.getByRole('status').filter({ hasText: 'Principal confirmado' })).toContainText(localId);
    }
    expect(transfers).toEqual([{
      previous_agent_id: replacementOrigin, agent_id: localId,
      old_agent_stopped_and_queue_checked: true, no_other_print_routes_on_previous_agent: true,
    }]);
    expect(writes.filter(url => url.includes('/print-agents/'))).toHaveLength(1);
  });
}

test('maintenance preserves a principal with multiple queues when a new computer connects', async ({ page }) => {
  const { writes } = await setup(page, 'granted');
  await page.route('**/api/print-agents/monitor?*', route => route.fulfill({ json: replacementMonitor(false, true) }));
  await page.reload();
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  await devicesDisclosure(page).click();
  await expect(page.getByText('Impressora principal do restaurante', { exact: true })).toBeVisible();
  await expect(page.getByText('Trocar de computador', { exact: true })).toHaveCount(0);
  expect(writes.filter(url => /transfer-primary|set-primary/.test(url))).toHaveLength(0);
});

test('a paired computer can still configure the first primary', async ({ page }) => {
  await setup(page, 'granted');
  const assignments: unknown[] = [];
  await page.route('**/api/print-agents/set-primary', route => {
    assignments.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: 'updated', primary_agent_id: localId } });
  });
  await page.getByRole('button', { name: 'Preparar impressão', exact: true }).click();
  await devicesDisclosure(page).click();
  await page.getByRole('button', { name: 'Usar este aparelho como principal' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Este aparelho é o principal' })).toBeVisible();
  expect(assignments).toEqual([{ agent_id: localId }]);
});

test('destination setup keeps exact printer IDs on different computers and preserves unavailable assignments', async ({ page }) => {
  await setup(page, 'granted');
  const requests: unknown[] = [];
  const routes = [{ destination: 'BAR', agent_id: 'old-pc', printer_endpoint_id: 'bt-locked' }];
  const endpoints = [
    { agent_id: 'new-pc', printer_endpoint_id: 'usb-one', label: 'POS80', online: true, eligible: true },
    { agent_id: 'new-pc', printer_endpoint_id: 'usb-two', label: 'POS80', online: true, eligible: true },
    { agent_id: 'old-pc', printer_endpoint_id: 'bt-locked', label: 'Térmica BT', online: false, eligible: false },
  ];
  const snapshot = { revision: 5, routes, endpoints, available_destinations: ['COZINHA', 'BAR'] };
  let reads = 0;
  await page.route('**/api/print-agents/destination-routes', async route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: snapshot });
    }
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      return route.fulfill({ status: 409, json: { detail: 'A rota tem uma comanda em andamento.' } });
    }
    return route.fulfill({ json: { ...snapshot, revision: 6, routes: (requests[1] as {routes: unknown[]}).routes } });
  });
  expect(reads).toBe(0);
  await devicesDisclosure(page).click();
  await page.locator('summary').filter({ hasText: /^Impressoras por destino$/ }).click();
  const kitchen = page.getByRole('combobox', { name: 'Cozinha', exact: true });
  await expect(kitchen).toBeVisible();
  await kitchen.selectOption(JSON.stringify(['new-pc', 'usb-two']));
  const save = page.getByRole('button', { name: 'Salvar impressoras' });
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'comanda em andamento' })).toBeVisible();
  await expect(kitchen).toHaveValue(JSON.stringify(['new-pc', 'usb-two']));
  await save.click();
  await expect(page.getByText('Impressoras por destino salvas.', { exact: true })).toBeVisible();
  expect(requests).toEqual(Array(2).fill({ revision: 5, routes: [
    { destination: 'COZINHA', agent_id: 'new-pc', printer_endpoint_id: 'usb-two' },
    ...routes,
  ] }));
  await expect(save).toBeDisabled();
});
