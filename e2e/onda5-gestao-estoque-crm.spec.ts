import { expect, test, type Page } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function setupOnda5Mocks(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));

  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: {
      ...cashierConfig,
      plano: 'premium',
      plano_efetivo: 'premium',
      entitlements: { ...cashierConfig.entitlements, loyalty: true, coupons: true, inventory: true, advanced_reports: true },
    },
  }));

  await page.route('**/b8/supply/lotes', route => route.fulfill({
    json: [{ id: 'l1', insumo_id: 'ins-arroz', insumo_nome: 'Arroz arbóreo', codigo_lote: 'L-01', origem_tipo: 'xml_nfe', quantidade_disponivel: 4, custo_unitario: 18, data_validade: '2026-12-28' }],
  }));
  await page.route('**/b8/supply/pedidos-compra', route => route.fulfill({
    json: [{ id: 'pc1', numero_pedido: 'PC-19', fornecedor_nome: 'Distribuidora E2E', status: 'aberto', data_emissao: '2026-12-12', valor_total_previsto: 540, itens: [{ id: 1, insumo_id: 'ins-arroz', quantidade_pedida: 30, quantidade_recebida: 0, preco_unitario_previsto: 18 }] }],
  }));
  await page.route('**/b8/supply/perdas', route => route.fulfill({ json: [] }));
  await page.route('**/b8/supply/sub-receitas', route => route.fulfill({
    json: [{ id: 'sr1', nome: 'Molho da casa', unidade_rendimento: 'L', rendimento_esperado: 5, ingredientes: [{ insumo_id: 'ins-arroz', quantidade: 1 }] }],
  }));
  await page.route('**/b8/supply/ordens-producao', route => route.fulfill({ json: [] }));
  await page.route('**/b8/supply/buffet-lotes', route => route.fulfill({ json: [] }));

  await page.route('**/b8/financeiro/setup', route => route.fulfill({
    json: {
      categorias: [{ id: 'cat1', nome: 'Insumos', tipo: 'despesa_variavel' }],
      contas: [{ id: 'cta1', nome: 'Banco Inter', tipo: 'conta_bancaria' }],
    },
  }));
  await page.route('**/b8/financeiro/contas-pagar', route => route.fulfill({
    json: [{ id: 'cp1', descricao: 'Fatura Distribuidora', favorecido_nome: 'Distribuidora E2E', data_competencia: '2026-12-01', valor_original: 540, total_parcelas: 1, status: 'aberto', parcelas: [{ id: 1, numero_parcela: 1, data_vencimento: '2026-12-20', saldo_aberto: 540 }] }],
  }));
  await page.route('**/b8/financeiro/contas-receber', route => route.fulfill({ json: [] }));
  await page.route('**/b8/financeiro/recorrencias', route => route.fulfill({ json: [] }));
  await page.route('**/b8/financeiro/movimentacoes', route => route.fulfill({ json: [] }));

  await page.route('**/caixa/cupons', route => route.fulfill({
    json: [
      { id: 'c1', codigo: 'VOLTE10', tipo_desconto: 'porcentagem', valor_desconto: 10, valor_minimo_pedido: 40, limite_usos: 50, usos_atuais: 12, valido_ate: '2026-12-31T23:59:59Z', apenas_primeira_compra: false, ativo: true, criado_em: '2026-12-01T10:00:00Z' },
      { id: 'c2', codigo: 'PAUSADO15', tipo_desconto: 'fixo', valor_desconto: 15, valor_minimo_pedido: 60, limite_usos: null, usos_atuais: 2, valido_ate: null, apenas_primeira_compra: true, ativo: false, criado_em: '2026-11-20T10:00:00Z' },
    ],
  }));
  await page.route('**/fidelidade/crm/whatsapp/policy', route => route.fulfill({ json: { enabled: false, consent_available: true } }));
  await page.route('**/fidelidade/crm/resumo*', route => route.fulfill({
    json: {
      oportunidades: [],
      campanhas: [],
      resultados: { retorno_apos_abordagem: { status_mensuracao: 'NAO_MENSURADO', clientes_abordados_no_periodo: 0 }, valor_pago_pedidos_associados: { status_mensuracao: 'NAO_MENSURADO' } },
    },
  }));
}

async function openTab(page: Page, tab: string, subTab: string) {
  await page.goto('/?view=caixa', { waitUntil: 'domcontentloaded' });
  await page.evaluate(([t, s]) => {
    sessionStorage.setItem('koma_active_tab', t);
    sessionStorage.setItem('koma_active_subtab', s);
  }, [tab, subTab]);
  await page.goto('/?view=caixa', { waitUntil: 'networkidle' });
}

test('Onda 5 Gestão/B5/B8/B9: Estoque sob demanda, Conciliação separada do Caixa e CRM/Cupons com estados claros', async ({ page }) => {
  await setupOnda5Mocks(page);

  // 1. Estoque -> Lotes e perdas: 1 CTA primário e formulário sob demanda
  await openTab(page, 'estoque', 'lotes');
  await expect(page.getByRole('button', { name: 'Novo pedido de compra' })).toBeVisible();
  await expect(page.getByPlaceholder('Observação')).toHaveCount(0);
  await page.getByRole('button', { name: 'Registrar perda' }).click();
  await expect(page.getByPlaceholder('Observação')).toBeVisible();
  await page.getByRole('button', { name: 'Novo pedido de compra' }).click();
  await expect(page.getByPlaceholder('Observação')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Criar pedido' })).toBeVisible();

  // 2. Estoque -> Produção: 1 formulário por vez sob demanda
  await openTab(page, 'estoque', 'producao');
  await expect(page.getByRole('button', { name: 'Executar produção' })).toBeVisible();
  await expect(page.getByPlaceholder('Nome (ex.: Molho da casa)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Nova sub-receita' }).click();
  await expect(page.getByPlaceholder('Nome (ex.: Molho da casa)')).toBeVisible();

  // 3. Relatórios -> Recebimentos: separação explícita de Conciliação por Período vs Fechamento de Turno
  await openTab(page, 'relatorios', 'financeiro');
  await expect(page.getByText('Esta tela: Conciliação por período')).toBeVisible();
  await expect(page.getByText('Aba Caixa: Fechamento de turno')).toBeVisible();

  // 4. Relatórios -> Contas a pagar e receber: formulário sob demanda + totais
  await openTab(page, 'relatorios', 'contas_financeiras');
  await expect(page.getByRole('button', { name: 'Nova conta a pagar' })).toBeVisible();
  await expect(page.getByPlaceholder('Ex.: Aluguel')).toHaveCount(0);
  await page.getByRole('button', { name: 'Nova conta a pagar' }).click();
  await expect(page.getByPlaceholder('Ex.: Aluguel')).toBeVisible();

  // 5. CRM -> Cupons: estados Ativo e Pausado + filtros
  await openTab(page, 'clientes', 'cupons');
  await expect(page.getByText('VOLTE10')).toBeVisible();
  await expect(page.getByText('PAUSADO15')).toBeVisible();
  await page.getByRole('button', { name: /^Pausados \(1\)$/ }).click();
  await expect(page.getByText('PAUSADO15')).toBeVisible();
  await expect(page.getByText('VOLTE10')).toHaveCount(0);

  // 6. CRM -> Campanhas: estado de ambiente autorizado explícito sem disparo automático
  await openTab(page, 'clientes', 'campanhas');
  await expect(page.getByText('Envio KÔMA pausado · apenas ambiente autorizado')).toBeVisible();
  await expect(page.getByText('Modo rascunho · sem disparo automático')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
});
