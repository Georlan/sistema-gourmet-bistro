import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { buildPanoramaMock } from './fixtures/inicio-panorama';

const capture = process.env.KOMA_PIX_CAPTURE;
if (process.env.KOMA_PIX_VIDEO) test.use({ video: { mode: 'on', size: { width: 1366, height: 768 } } });

async function setup(page: Page, theme: 'light' | 'dark', manager = false) {
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, ws => ws.onMessage(() => {}));
  await page.addInitScript(({ theme, manager }) => {
    localStorage.setItem('@koma:theme:v2:caixa:99001', theme);
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
    if (manager) {
      const key = 'koma_operator_session_caixa';
      const session = JSON.parse(sessionStorage.getItem(key)!);
      session.user.role = 'gerente';
      sessionStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('koma_caixa_role', 'gerente');
    }
  }, { theme, manager });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
  const manual = {
    id: 'pix-702', comanda_id: 'cmd-e2e-3', order_number: 702, amount: '18.50',
    created_at: ago(82), provider: 'direct_pix', provider_label: 'Pix Direto', status: 'pending',
    comanda_open: true, turno_id: 500, shift_scope: 'previous_shift', situation: 'awaiting_payment',
    situation_label: 'Aguardando pagamento', blocks_disconnect: true, reason_title: 'Confira o extrato bancário',
    reason_detail: 'Confirme apenas se o crédito estiver no extrato.', evidence_code: 'direct_pix_pending_receipt',
    can_direct_pix_confirm: true, can_direct_pix_cancel: true, allowed_actions: ['confirm_direct_pix', 'cancel_direct_pix'],
    recommended_action: 'confirm_direct_pix', review_history: [],
  };
  const rows = Array.from({length: 23}, (_, i) => ({
    id: 'pix-' + (704 - i), comanda_id: 'cmd-e2e-' + (5 - i), order_number: 704 - i,
    shift_id: i === 2 ? 500 : 501, channel: 'Cardápio online',
    fee_amount: i === 0 ? '0.11' : null, net_amount: i === 0 ? '18.39' : null,
    released_at: null,
    amount: '18.50', provider: i === 2 ? 'direct_pix' : i % 3 === 0 ? 'mercado_pago' : 'pagbank',
    status: i === 1 || i === 2 ? 'pending' : i === 3 ? 'cancelled' : 'approved',
    created_at: i === 2 ? manual.created_at : ago(4 + i * 2),
    confirmed_at: i > 0 && i < 4 ? null : ago(3 + i * 2), external_ref: i === 2 ? null : '••••' + (6200 - i),
    refund_payment_id: manager && i === 0 ? 'pay-704' : null,
    refunded_amount: i === 0 ? '3.20' : i === 6 ? '18.50' : '0.00',
    refunds: i === 0 || i === 6 ? [{amount: i === 0 ? '3.20' : '18.50', confirmed_at: ago(1)}] : [],
  }));
  const state = { resolved: false, cancelled: false, confirmations: 0, queries: [] as URLSearchParams[], queues: [] as URLSearchParams[],
    connection: 'active', fail: false, csv: '', details: 0, audits: 0, closed: false };
  await page.route('**/relatorios/hoje', route => route.fulfill({json: {
    financeiro_disponivel: true, corte_local: ago(0), fuso: 'America/Fortaleza',
    hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
    pix_connection: {provider: 'pagbank', state: 'active', last_confirmation_at: ago(11)},
    pix_review: state.resolved ? undefined : {count: 1, current_count: 0, previous_count: 1, oldest_at: manual.created_at},
  }}));
  await page.route('**/relatorios/inicio-panorama*', route => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({json: buildPanoramaMock(q.get('data_inicio')!, q.get('data_fim')!)});
  });
  await page.route('**/payments/pending-review?*', route => {
    state.queues.push(new URL(route.request().url()).searchParams);
    const n = state.resolved ? 0 : 1;
    const amount = state.resolved ? '0.00' : manual.amount;
    return route.fulfill({json: {items: state.resolved ? [] : [manual], history_items: [], summary: {
      blocking_count: n, blocking_total_amount: amount, current_shift_id: 501,
      current_shift_blocking_count: 0, current_shift_blocking_total_amount: '0.00',
      previous_shift_blocking_count: n, previous_shift_blocking_total_amount: amount,
      by_situation: { awaiting_payment: n, creation_failed: 0, uncertain: 0, provider_query_failed: 0 },
      by_provider: { direct_pix: n, mercado_pago: 0, pagbank: 0 },
    }}});
  });
  await page.route('**/payments/direct-pix/pix-702/confirm', async route => {
    state.confirmations++;
    expect(route.request().postDataJSON()).toMatchObject({received_amount: '18.50', checked_bank_statement: true});
    await new Promise(resolve => setTimeout(resolve, 200));
    state.resolved = true;
    rows[2].status = 'approved';
    rows[2].confirmed_at = ago(0);
    return route.fulfill({json: {status: 'approved', already_confirmed: false}});
  });
  await page.route('**/payments/pix-receipts?*', route => {
    const q = new URL(route.request().url()).searchParams;
    state.queries.push(q);
    if (state.closed && q.get('period') === 'shift') return route.fulfill({status: 409, json: {}});
    if (state.fail) return route.fulfill({status: 503, json: {}});
    const filtered = rows.filter(row => (!q.has('order_number') || q.get('order_number') === String(row.order_number))
      && (!q.has('comanda_id') || q.get('comanda_id') === row.comanda_id)
      && (!q.has('provider') || q.get('provider') === row.provider)
      && (!q.has('status') || q.get('status') === row.status));
    const current = Number(q.get('page'));
    return route.fulfill({json: {
      connection: {provider: state.connection === 'disconnected' ? null : 'pagbank', state: state.connection,
        account: state.connection === 'active' ? '••••9812' : null, last_confirmation_at: state.connection === 'active' ? ago(11) : null},
      timezone: 'America/Fortaleza', can_export: manager, page: current, page_size: 20, total: filtered.length,
      items: filtered.slice((current - 1) * 20, current * 20).map(row =>
        state.cancelled && row.id === manual.id ? { ...row, status: 'cancelled' } : row),
      summary: {
        by_provider: [
          {provider: 'mercado_pago', count: 7, amount: '129.50'},
          {provider: 'pagbank', count: 13, amount: '240.50'},
          ...(state.confirmations ? [{provider: 'direct_pix', count: 1, amount: '18.50'}] : []),
        ],
        fee_count: 1, fee_amount: '0.11', net_amount: '18.39',
        confirmed: state.confirmations ? {count: 21, amount: '388.50'} : {count: 20, amount: '370.00'},
        awaiting: state.resolved ? {count: 1, amount: '18.50'} : {count: 2, amount: '37.00'},
        refunded: {count: 2, amount: '21.70'}, cancelled: state.cancelled ? {count: 2, amount: '37.00'} : {count: 1, amount: '18.50'} },
    }});
  });
  await page.route('**/payments/pix-receipts/*/detail', route => {
    state.details++;
    const row = rows.find(item => route.request().url().endsWith('/' + item.id + '/detail'));
    if (!row) return route.fulfill({status: 404, json: {}});
    return route.fulfill({json: {
      ...row, timezone: 'America/Fortaleza', customer: manager ? 'Cliente de teste' : null,
      items: [{name: 'Prato do dia', quantity: 2}],
      terminal_at: row.status === 'cancelled' ? ago(1) : null,
      reason: row.status === 'cancelled' ? 'Extrato conferido sem recebimento' : null,
      external_id: manager && row.external_ref ? 'ref-teste-6200' : null,
      events: [{label: 'Provedor consultado pelo operador', at: ago(1), actor: 'Equipe de teste'}],
    }});
  });
  await page.route('**/payments/pix-receipts/connection', route => route.fulfill({json: {
    provider: 'pagbank', state: 'active', last_confirmation_at: ago(11),
  }}));
  await page.route('**/payments/pix-receipts/audit', route => {
    state.audits++;
    return route.fulfill({json: {items: [{at: ago(3), actor: 'Gerente de teste', rows: 23}]}});
  });
  await page.route('**/payments/pix-receipts.csv?*', route => {
    state.csv = new URL(route.request().url()).search;
    return route.fulfill({contentType: 'text/csv', body: 'Pedido;Valor\n704;18,50\n'});
  });
  await page.goto('/?view=caixa');
  return state;
}

async function assertContrast(scope: Locator) {
  const results = await scope.evaluate(root => {
    const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true})!;
    const blend = (value: string, base: number[]) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const rgba = ctx.getImageData(0, 0, 1, 1).data;
      return base.map((channel, i) => channel + (rgba[i] - channel) * rgba[3] / 255);
    };
    const luminance = (rgb: number[]) => rgb.reduce((sum, channel, i) => {
      const v = channel / 255;
      return sum + [.2126, .7152, .0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    }, 0);
    const ratios = new Map<string, number>();
    for (const node of root.querySelectorAll('*')) {
      if (!node.getClientRects().length || node.matches(':disabled, option')) continue;
      const text = [...node.childNodes].find(child => child.nodeType === 3 && child.textContent?.trim())?.textContent;
      if (!text && !node.matches('select,input[placeholder]')) continue;
      const layers: Element[] = [];
      for (let el: Element | null = node; el; el = el.parentElement) layers.unshift(el);
      let bg = [255,255,255];
      for (const el of layers) {
        bg = blend(getComputedStyle(el).backgroundColor, bg);
        if (el.matches('.pix-period') && node.matches('[aria-pressed=true]')) {
          bg = blend(getComputedStyle(el, '::before').backgroundColor, bg);
        }
      }
      const style = getComputedStyle(node, node.matches('input') ? '::placeholder' : null);
      const fg = luminance(blend(style.color, bg));
      const back = luminance(bg);
      const ratio = (Math.max(fg,back) + .05) / (Math.min(fg,back) + .05);
      ratios.set((text || node.tagName).trim().slice(0,42), ratio);
    }
    return [...ratios.entries()].sort((a,b) => a[1] - b[1]);
  });
  expect(results.length).toBeGreaterThan(0);
  if (capture) console.log('Contraste mínimo', results[0]);
  expect(results.filter(([,ratio]) => ratio < 4.5)).toEqual([]);
}

async function shot(page: Page, name: string) {
  if (process.env.KOMA_PIX_VIDEO) await page.waitForTimeout(1750);
  if (capture) await page.screenshot({path: `${capture}/${name}-${page.viewportSize()?.width}.png`, animations: 'disabled'});
}
const alertName = /Recebimentos Pix · 1 para conferir/;
for (const theme of ['light', 'dark'] as const) {
  test(`Início → fila Pix e detalhe por pedido (${theme})`, async ({page}) => {
    await page.emulateMedia({reducedMotion: 'reduce'});
    const state = await setup(page, theme);
    const alert = page.getByRole('button', {name: alertName});
    await expect(alert).toContainText('1 anterior', {timeout: 20000});
    await expect(alert).toContainText('Mais antiga há');
    expect(state.queries).toHaveLength(0);
    expect(state.queues).toHaveLength(0);
    await expect(page.getByRole('region', {name: 'Panorama de vendas'})).toBeVisible({timeout: 10000});
    await alert.scrollIntoViewIfNeeded();
    await shot(page, 'inicio-' + theme);
    await assertContrast(alert);
    await alert.click();
    const pix = page.locator('.pix-receipts');
    await expect(pix).toContainText('370,00', {timeout: 15000});
    await expect(pix).toContainText('21,70');
    await expect(pix).toContainText('Estorno parcial');
    await expect(pix.getByRole('button', {name: 'Exportar CSV'})).toHaveCount(0);
    const item = page.getByTestId('pending-review-item-702');
    await expect(item).toBeVisible();
    await shot(page, 'recebimentos-' + theme);
    await assertContrast(pix);
    expect(state.queries).toHaveLength(1);
    expect(state.queues).toHaveLength(1);
    expect(state.queues[0].get('actionable_only')).toBe('true');
    expect(state.queues[0].get('include_resolved')).toBe('false');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    const open = pix.getByRole('button', {name: /Abrir recebimento do pedido #704/});
    expect(state.details).toBe(0);
    expect(state.audits).toBe(0);
    await open.evaluate(node => node.scrollIntoView({block: 'center'}));
    await shot(page, 'historico-' + theme);
    await open.focus();
    await page.keyboard.press('Enter');
    const detail = page.getByRole('dialog', {name: 'Pedido #704'});
    await expect(detail).toContainText('Estorno confirmado');
    await expect(detail).toContainText('Mercado Pago');
    await expect(detail).toContainText('3,20');
    await expect(detail).toContainText('Equipe de teste');
    await expect(detail).toContainText('Confirmação em 1 min');
    await expect(detail).toContainText('18,39');
    await expect(detail).not.toContainText('Cliente de teste');
    await expect(detail.getByRole('button', {name:'Copiar referência'})).toHaveCount(0);
    expect(state.details).toBe(1);
    await shot(page, 'detalhe-' + theme);
    await assertContrast(detail);
    await detail.getByRole('button', {name:'Ver pedido'}).click();
    await expect(detail).toContainText('2 × Prato do dia');
    await shot(page, 'pedido-historico-' + theme);
    await detail.getByRole('button', {name:'Voltar ao recebimento'}).click();
    await expect(detail).toContainText('Estorno confirmado');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await item.getByRole('button', {name: /extrato/i}).click();
    const approve = item.getByRole('button', {name: 'Aprovar recebimento'});
    await expect(approve).toBeDisabled();
    await item.getByRole('checkbox').check();
    await approve.scrollIntoViewIfNeeded();
    await shot(page, 'conferencia-' + theme);
    await approve.dblclick();
    await expect(item).toHaveCount(0);
    await expect(pix).toContainText('388,50');
    await pix.locator('h2').first().scrollIntoViewIfNeeded();
    await shot(page, 'resolvido-' + theme);
    expect(state.confirmations).toBe(1);
    await page.getByText('Início',{exact:true}).filter({visible:true}).first().click();
    await expect(page.locator('.koma-hoje')).toBeVisible();
    await expect(alert).toHaveCount(0);
    const connection = page.locator('.koma-hoje').getByRole('button', {name: /Recebimentos Pix.*PagBank/});
    await expect(connection).toContainText('Confirmação automática');
    await connection.scrollIntoViewIfNeeded();
    await shot(page, 'inicio-resolvido-' + theme);
  });
}

test('Falha sem falso zero, recuperação, histórico após desconexão, filtros, páginas e CSV', async ({page}) => {
  const state = await setup(page, 'dark', true);
  state.fail = true;
  await page.getByRole('button', {name: alertName}).click({timeout: 20000});
  const pix = page.locator('.pix-receipts');
  await expect(pix.getByRole('alert')).toContainText('Não foi possível consultar', {timeout: 15000});
  await expect(pix.locator('.pix-summary')).toHaveCount(0);
  state.fail = false;
  state.connection = 'disconnected';
  await pix.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(pix).toContainText('Sem conexão ativa');
  await expect(pix).toContainText('Estorno parcial');
  await pix.getByRole('button', {name: 'Próxima página'}).click();
  await expect(pix).toContainText('2 / 2');
  expect(state.queries.at(-1)?.get('page')).toBe('2');
  await pix.getByRole('button', {name: '7 dias'}).click();
  await expect(pix).toContainText('1 / 2');
  state.connection = 'incomplete';
  await pix.getByLabel('Provedor', {exact:true}).selectOption('mercado_pago');
  await expect(pix).toContainText('Configuração incompleta');
  state.connection = 'error';
  await pix.getByLabel('Status', {exact:true}).selectOption('approved');
  await expect(pix).toContainText('Erro de conexão');
  await pix.getByLabel('Número do pedido').fill('704');
  await pix.getByLabel('Número do pedido').press('Enter');
  await expect(pix.locator('tbody tr')).toHaveCount(1);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    pix.getByRole('button', {name: 'Exportar CSV'}).click(),
  ]);
  expect(file.suggestedFilename()).toBe('recebimentos-pix.csv');
  expect(Object.fromEntries(new URLSearchParams(state.csv))).toEqual({
    period: '7d', provider: 'mercado_pago', status: 'approved', order_number: '704',
  });
  expect(state.queues).toHaveLength(1);
  expect(state.audits).toBe(0);
  await pix.getByRole('button', {name: 'Exportações recentes'}).click();
  await expect(pix).toContainText('Gerente de teste · 23 registros');
  expect(state.audits).toBe(1);
  await pix.getByRole('button', {name: 'Gerenciar conexão'}).click();
  const payments = page.getByRole('tabpanel', {name: 'Integrações de pagamento'});
  await expect(payments).toBeVisible();
  await expect(payments).toContainText('PagBank · Confirmação automática');
  await payments.getByRole('button', {name: 'Recebimentos Pix', exact: true}).click();
  await expect(pix.getByLabel('Número do pedido')).toHaveValue('704');
  await expect(pix.getByRole('button', {name:'7 dias'})).toHaveAttribute('aria-pressed', 'true');
  await expect(pix.locator('tbody tr')).toHaveCount(1);
  expect(state.queries.at(-1)?.get('provider')).toBe('mercado_pago');
});

test('Pix Direto exige declaração para cancelar e estorno indisponível não abre outra venda', async ({ page }) => {
  const state = await setup(page, 'light', true);
  let cancels = 0;
  let lists = 0;
  await page.route('**/payments/direct-pix/pix-702/cancel', async route => {
    expect(route.request().postDataJSON()).toEqual({checked_no_receipt: true});
    cancels++;
    state.cancelled = true;
    state.resolved = true;
    return route.fulfill({json: {status: 'cancelled'}});
  });
  await page.route('**/caixa/pagamentos/pay-704/estornavel', route => route.fulfill({status: 403, json: {}}));
  await page.route('**/caixa/pagamentos/estornaveis?*', route => {
    lists++;
    return route.fulfill({json: []});
  });
  await page.getByRole('button', {name: alertName}).click({timeout: 20000});
  const item = page.getByTestId('pending-review-item-702');
  const cancel = item.getByRole('button', {name: 'Cancelar tentativa sem recebimento'});
  await cancel.click();
  await item.getByRole('button', {name:'Voltar'}).click();
  expect(cancels).toBe(0);
  await cancel.click();
  await item.getByRole('button', {name: /Conferi o extrato e não recebi/}).click();
  await expect(item).toHaveCount(0);
  expect(cancels).toBe(1);
  expect(state.confirmations).toBe(0);
  await page.getByRole('button', {name: /Abrir recebimento do pedido #704/}).click();
  await page.getByRole('button', {name:'Abrir estorno'}).click();
  await expect(page.getByRole('dialog', {name:'Devolver um pagamento'})).toContainText('Não foi possível validar');
  expect(lists).toBe(0);
});

test('Resumo, escopo, privacidade, evidência do provedor e orientação de turno fechado', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  const state = await setup(page, 'light', true);
  await page.getByRole('button', {name: alertName}).click({timeout: 20000});
  const root = page.locator('.pix-receipts');
  await expect(root).toContainText('370,00', {timeout: 15000});
  await root.locator('.pix-breakdown summary').click();
  const breakdown = root.locator('.pix-breakdown');
  await expect(breakdown).toContainText('1 de 20 confirmações');
  await expect(breakdown).toContainText('18,39');
  await breakdown.evaluate(node => node.scrollIntoView({block: 'center'}));
  await shot(page, 'taxas');
  await root.getByRole('button', {name:'Ocultar valores'}).click();
  await expect(root).not.toContainText('R$');
  await expect(root.getByRole('button', {name:'Exportar CSV'})).toBeDisabled();
  await expect(root.getByRole('button', {name:/Confirmar recebimento no extrato/})).toHaveCount(0);
  await shot(page, 'privacidade');
  const open = root.getByRole('button', {name:/Abrir recebimento do pedido #704/});
  await open.click();
  const detail = root.locator('.pix-detail');
  await expect(detail).toContainText('Equipe de teste');
  await expect(detail).not.toContainText('R$');
  await expect(detail.getByRole('button', {name:'Abrir estorno'})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await root.getByRole('button', {name:'Mostrar valores'}).click();
  await open.click();
  await expect(detail.getByRole('button', {name:'Copiar referência'})).toBeVisible();
  await expect(detail).not.toContainText('ref-teste-6200');
  await page.keyboard.press('Escape');
  await root.getByRole('button', {name:/Abrir recebimento do pedido #701/}).click();
  await expect(detail).toContainText('Encerramento', {ignoreCase:true});
  await expect(detail).toContainText('Extrato conferido sem recebimento');
  await shot(page, 'cancelada');
  await page.keyboard.press('Escape');
  state.closed = true;
  await root.getByRole('button', {name:'Turno', exact:true}).click();
  await expect(root).toContainText('Não há turno aberto');
  await expect(root).toContainText('Conectado');
  await expect(root.locator('.pix-summary')).toContainText('370,00');
  await root.getByRole('button', {name:'Personalizado'}).click();
  await root.getByLabel('De', {exact:true}).fill('2026-10-11');
  await root.getByLabel('Até', {exact:true}).fill('2026-10-20');
  await root.getByRole('button', {name:'Aplicar período'}).click();
  await expect.poll(() => state.queries.at(-1)?.get('start')).toBe('2026-10-11');
  await root.getByLabel('Número do pedido').fill('404');
  await root.getByLabel('Número do pedido').press('Enter');
  await expect(root).toContainText('Nenhum recebimento com esses filtros');
  await expect(root).toContainText('sem filtros do histórico');
  await expect(root.getByRole('button', {name:'Exportar CSV'})).toBeDisabled();
  await root.getByRole('button', {name:'Limpar filtros'}).click();
  await expect(root.locator('tbody tr')).toHaveCount(20);
  await root.getByLabel('Status', {exact:true}).selectOption('review');
  await expect(root.locator('.pix-queue')).toBeFocused();
  expect(state.queues).toHaveLength(1);
});
