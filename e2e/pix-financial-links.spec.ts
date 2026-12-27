import { test, expect } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const subTab of ['financeiro', 'fluxo_caixa']) {
  test(`Pix em ${subTab} explica escopo e abre cobranças nas mesmas datas`, async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page, { scopedTheme: true });
    await page.addInitScript(tab => {
      sessionStorage.setItem('koma_active_tab', 'relatorios');
      sessionStorage.setItem('koma_active_subtab', tab);
    }, subTab);
    let period: {data_inicio: string; data_fim: string} | undefined;
    const report = subTab === 'financeiro';
    const endpoint = report ? 'comandas/estatisticas/geral' : 'b8/financeiro/fluxo-caixa';
    await page.route(`**/${endpoint}?*`, route => {
      const q = new URL(route.request().url()).searchParams;
      period = { data_inicio: q.get('data_inicio')!, data_fim: q.get('data_fim')! };
      const json = report ? {
        vendas_brutas: 62, vendas_liquidas: 58, estornos: 4, total_pedidos: 3, ticket_medio: 19.33,
        faturamento_hoje: 0, breakdown_pagamentos: {pix: 58}, breakdown_bruto: {pix: 62}, breakdown_estornos: {pix: 4},
        pix_por_provedor: [
          {provider: 'mercado_pago', count: 2, amount: 50, fee_count: 1, fee_amount: 0.32, net_amount: 22.68},
          {provider: null, count: 1, amount: 12, fee_count: 0, fee_amount: null, net_amount: null},
        ],
      } : {
        periodo: period, saldo_inicial: 10, entradas_realizadas: 58, entradas_financeiras: 0,
        entradas_operacionais_por_meio: {dinheiro: 0, pix: 58, cartao: 0}, saidas_realizadas: 0,
        saldo_final_realizado: 68, saldo_projetado: 68, entradas_previstas: 0, saidas_previstas: 0,
        contas: [], movimentacoes: [], vencimentos_futuros: [],
      };
      return route.fulfill({json});
    });
    await page.route('**/payments/pix-receipts?*', route => {
      const q = new URL(route.request().url()).searchParams;
      expect(q.get('period')).toBe('custom');
      expect(q.get('start')).toBe(period?.data_inicio);
      expect(q.get('end')).toBe(period?.data_fim);
      const none = {amount:'0.00', count:0};
      return route.fulfill({json: {
        connection: {state:'disconnected', provider:null, account:null, last_confirmation_at:null},
        timezone:'America/Fortaleza', can_export:false, page:1, page_size:20, total:0, items:[],
        summary: {confirmed:none, awaiting:none, refunded:none, cancelled:none, by_provider:[], fee_count:0},
      }});
    });
    await page.goto('/?view=caixa');
    const area = report ? page.getByRole('region', {name:'Composição do Pix bruto'})
      : page.locator('div').filter({hasText:'O saldo do fluxo não representa'}).last();
    await expect(area).toBeVisible({timeout: 20000});
    if (report) {
      await expect(area).toContainText('0,32');
      await expect(area).toContainText('22,68 (1 de 2)');
      await expect(area).toContainText('Outros Pix');
    } else {
      await expect(page.getByText('Saldo do fluxo', {exact:true})).toBeVisible();
      await expect(page.getByText(/Sem lançamentos nas contas financeiras/)).toBeVisible();
    }
    const link = area.getByRole('button', {name: 'Recebimentos Pix', exact:true});
    await link.scrollIntoViewIfNeeded();
    if (process.env.KOMA_PIX_CAPTURE) await page.screenshot({
      path: `${process.env.KOMA_PIX_CAPTURE}/${subTab}-${page.viewportSize()?.width}.png`,
      animations: 'disabled',
    });
    await link.click();
    await expect(page.locator('.pix-receipts')).toContainText('Sem conexão ativa');
  });
}
