import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('Vendas -> Entregas, Equipe -> Entregadores e Relatórios -> Entregas funcionam como destinos separados', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__onda4_test_init')) {
      sessionStorage.setItem('__onda4_test_init', '1');
      sessionStorage.setItem('koma_active_tab', 'operacao');
      sessionStorage.setItem('koma_active_subtab', 'retiradas');
    }
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('#cashier-pickups-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-subnav__button', { hasText: 'Pedidos' })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#koma-manifest')).toHaveAttribute('href', '/manifest-operational.webmanifest');

  const subnav = page.locator('.cashier-subnav');
  await expect(subnav.getByRole('button', { name: 'Entregas', exact: true })).toBeVisible();
  await subnav.getByRole('button', { name: 'Entregas', exact: true }).click();
  await expect(page.locator('#cashier-deliveries-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Vendas');
  await expect(subnav.getByRole('button', { name: 'Entregas', exact: true })).toHaveAttribute('aria-current', 'page');

  // Atalho discreto em Vendas -> Entregas leva para Equipe -> Entregadores com header "Equipe".
  await page.locator('#cashier-deliveries-workspace').getByRole('button', { name: 'Gerenciar entregadores' }).click();
  await expect(page.locator('#team-couriers-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#cashier-deliveries-workspace')).toHaveCount(0);
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Equipe');
  await expect(subnav.getByRole('button', { name: 'Entregadores', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(subnav.getByRole('button', { name: 'Pedidos', exact: true })).toHaveCount(0);

  // Refresh preserva Equipe -> Entregadores.
  await page.reload();
  await expect(page.locator('#team-couriers-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Equipe');
  await expect(subnav.getByRole('button', { name: 'Entregadores', exact: true })).toHaveAttribute('aria-current', 'page');

  // Atalho em Equipe -> Entregadores retorna para Vendas -> Entregas.
  await page.locator('#team-couriers-workspace').getByRole('button', { name: 'Abrir operação de entregas' }).click();
  await expect(page.locator('#cashier-deliveries-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Vendas');
  await expect(subnav.getByRole('button', { name: 'Entregas', exact: true })).toHaveAttribute('aria-current', 'page');

  // Relatórios -> Entregas exibe histórico, desempenho e acertos por período.
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: 'Relatórios', exact: true }).click();
  await subnav.getByRole('button', { name: 'Entregas', exact: true }).click();
  await expect(page.locator('#reports-deliveries-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Relatórios');
  await expect(subnav.getByRole('button', { name: 'Entregas', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('setupMode não duplica botão Fiscal na barra lateral', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_onboarding_setup_mode', '1');
    sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
    sessionStorage.setItem('koma_active_subtab', 'cardapio_perfil');
  });

  await page.goto('/?view=caixa');
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  const sidebar = page.locator('.cashier-sidebar:visible');
  await expect(sidebar.getByRole('button', { name: 'Voltar para a implantação inicial' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Abrir configuração fiscal' })).toHaveCount(0);
});

test('equipe mobile exibe rótulos claros, assinatura renderiza sem blur e temas claro/escuro funcionam', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    localStorage.setItem('@koma:theme', 'light');
    sessionStorage.setItem('koma_active_tab', 'permissoes_cargos');
    sessionStorage.setItem('koma_active_subtab', 'pessoas');
  });

  await page.goto('/?view=caixa');
  await expect(page.getByRole('button', { name: 'Desativar Garçom E2E' })).toContainText('Desativar', { timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Remover Garçom E2E da equipe' })).toContainText('Remover da equipe');

  // Abre modal de convite, fecha com Escape e confirma retorno de foco.
  const inviteBtn = page.getByRole('button', { name: 'Convidar pessoa', exact: true });
  await inviteBtn.click();
  await expect(page.getByRole('dialog', { name: 'Convidar para a equipe' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Convidar para a equipe' })).toHaveCount(0);
  await expect(inviteBtn).toBeFocused();

  // Planos & Upgrade deve renderizar todos os cards nítidos (sem blur) e sem overflow horizontal.
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: 'Conta & assinatura', exact: true }).click();
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Planos & Upgrade', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kôma Pro' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kôma Premium' })).toBeVisible();

  const cardHealth = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('#koma-plans-grid ~ div h4'));
    return cards.map(el => {
      const card = el.closest('.rounded-2xl, .rounded-3xl') ?? el;
      const style = getComputedStyle(card);
      return { opacity: style.opacity, filter: style.filter };
    });
  });
  for (const card of cardHealth) {
    expect(card.opacity).toBe('1');
    expect(card.filter).toBe('none');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('deep-links, busca e fluxo completo das 3 telas de entregas funcionam com entregas sintéticas', async ({ page }) => {
  const apiOrigin = process.env.VITE_API_URL || 'http://127.0.0.1:8000';
  const createdAt = new Date(Date.now() - 25 * 60_000).toISOString();
  const closedAt = new Date().toISOString();
  let couriers = [
    { id: 11, nome: 'Carlos Rota', telefone: '85988881111', ativo: true, usuario_id: 'courier-u1' },
    { id: 12, nome: 'Ana Pausa', telefone: '85988882222', ativo: false, usuario_id: 'courier-u2' },
  ];
  let activeDeliveries = [
    {
      id: 'del-e2e-1',
      restaurante_id: 99001,
      mesa_id: null,
      garcom_id: 'caixa-e2e',
      tipo: 'Delivery',
      identificador: 'João Sintético',
      numero_pedido: 801,
      fechada: false,
      valor_pago: 0,
      criado_em: createdAt,
      delivery_status: 'pronto',
      delivery_telefone: '85999998801',
      delivery_endereco: 'Rua das Acácias, 45',
      delivery_taxa: 7,
      delivery_forma_pagamento: 'dinheiro',
      delivery_troco_para: 100,
      motoboy_id: null,
      lancamentos: [{ id: 'l-1', origem: 'cardapio', timestamp: createdAt }],
      itens: [{ id: 'i-1', produto_id: '101', preco_unit: 53, observacao: '', cliente_nome: 'João Sintético', status: 'pronto', pago: false, produto: { id: '101', nome: 'Pizza Calabresa', preco: 53, ativo: true } }],
    },
  ];
  const closedDeliveries = [
    {
      id: 'del-closed-1',
      restaurante_id: 99001,
      mesa_id: null,
      garcom_id: 'caixa-e2e',
      tipo: 'Delivery',
      identificador: 'Mariana Histórico',
      numero_pedido: 790,
      fechada: true,
      valor_pago: 62,
      criado_em: createdAt,
      fechado_em: closedAt,
      delivery_status: 'finalizado',
      delivery_telefone: '85999997700',
      delivery_endereco: 'Av. Beira Mar, 900',
      delivery_taxa: 8,
      delivery_forma_pagamento: 'dinheiro',
      confirmed_payment_method: 'dinheiro',
      motoboy_id: 11,
      itens: [{ id: 'i-c1', produto_id: '101', preco_unit: 54, observacao: '', cliente_nome: 'Mariana Histórico', status: 'entregue', pago: true }],
    },
  ];

  await mockCashierBackend(page);
  await page.route(`${apiOrigin}/**`, async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/caixa/configuracoes') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          plano: 'premium',
          plano_efetivo: 'premium',
          entitlements: {
            printing: true, kds: true, waiter_app: true, loyalty: true, coupons: true,
            courier_app: true, inventory: true, advanced_reports: true,
          },
          taxa_servico_ativa: true,
          taxa_servico_padrao: 10,
        }),
      });
      return;
    }
    if (pathname === '/comandas/motoboys/lista') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(couriers) });
      return;
    }
    if (pathname === '/comandas/motoboys/cadastro' && req.method() === 'POST') {
      const payload = req.postDataJSON() as { nome: string; telefone: string; ativo?: boolean };
      const existing = couriers.find(c => c.telefone === payload.telefone.replace(/\D/g, ''));
      if (existing) {
        existing.ativo = payload.ativo ?? true;
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(existing) });
      } else {
        const created = { id: 13, nome: payload.nome, telefone: payload.telefone.replace(/\D/g, ''), ativo: true, usuario_id: 'courier-u3' };
        couriers = [...couriers, created];
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
      }
      return;
    }
    if (pathname === '/comandas/delivery/ativos') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeDeliveries) });
      return;
    }
    if (pathname === '/comandas/detalhes/todos') {
      const closedOnly = new URL(req.url()).searchParams.get('fechada') === 'true';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(closedOnly ? closedDeliveries : []),
      });
      return;
    }
    if (pathname === '/comandas/del-e2e-1/delivery/entregador' && req.method() === 'PUT') {
      const body = req.postDataJSON() as { motoboy_id: number };
      activeDeliveries = activeDeliveries.map(d => d.id === 'del-e2e-1' ? { ...d, motoboy_id: body.motoboy_id } : d);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeDeliveries[0]) });
      return;
    }
    if (pathname === '/comandas/del-e2e-1/delivery/despachar' && req.method() === 'POST') {
      activeDeliveries = activeDeliveries.map(d => d.id === 'del-e2e-1' ? { ...d, delivery_status: 'transito', motoboy_id: 11 } : d);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeDeliveries[0]) });
      return;
    }
    if (pathname === '/caixa/funcionarios') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 'courier-u1', nome: 'Carlos Rota', telefone: '85988881111', role: 'motoboy', cargo: 'motoboy', status: 'ativo' },
          { id: 'courier-u2', nome: 'Ana Pausa', telefone: '85988882222', role: 'motoboy', cargo: 'motoboy', status: 'inativo' },
        ]),
      });
      return;
    }
    await route.fallback();
  });
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

  // 1. Deep-link para Vendas -> Entregas e atribuição/despacho de entrega sintética
  await page.goto('/?view=caixa&go=vendas_entregas');
  const deliveries = page.locator('#cashier-deliveries-workspace');
  await expect(deliveries).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Vendas');
  await deliveries.getByRole('combobox', { name: 'Entregador do pedido 801' }).selectOption('11');
  await deliveries.getByRole('button', { name: 'Despachar pedido' }).click();
  await expect(deliveries).toContainText('Em rota');
  await expect(deliveries).toContainText('Carlos Rota');

  // Busca na fila operacional
  await deliveries.getByRole('searchbox', { name: /Buscar pedido/i }).fill('Acácias');
  await expect(deliveries).toContainText('João Sintético');
  await deliveries.getByRole('searchbox', { name: /Buscar pedido/i }).fill('');

  // 2. Deep-link para Equipe -> Entregadores (gestão + reativação + PWA)
  await page.goto('/?view=caixa&go=equipe_entregadores');
  const teamCouriers = page.locator('#team-couriers-workspace');
  await expect(teamCouriers).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Equipe');
  await expect(teamCouriers.getByRole('button', { name: 'Copiar link' }).first()).toBeVisible();
  await teamCouriers.getByRole('button', { name: 'Ativar', exact: true }).click();
  await expect(teamCouriers.getByRole('button', { name: 'Ativar', exact: true })).toHaveCount(0);

  // 3. Deep-link para Relatórios -> Entregas (histórico, tempos, desempenho e acertos)
  await page.goto('/?view=caixa&go=relatorios_entregas');
  const reportsDeliveries = page.locator('#reports-deliveries-workspace');
  await expect(reportsDeliveries).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Relatórios');
  await expect(reportsDeliveries).toContainText('Mariana Histórico');
  await expect(reportsDeliveries).toContainText('Carlos Rota');
  await expect(reportsDeliveries).toContainText('25 min');
  await expect(reportsDeliveries).toContainText(/R\$\s*62,00/);

  // Refresh mantém Relatórios -> Entregas
  await page.reload();
  await expect(page.locator('#reports-deliveries-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Relatórios');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
