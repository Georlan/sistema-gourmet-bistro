import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const CRM_CONTRACT = JSON.parse(readFileSync(new URL('./fixtures/crm-api-contract.json', import.meta.url), 'utf8'));

for (const theme of ['light', 'dark'] as const) {
  test(`bloqueios em Relacionamento, deep link legado e horários rotulados (${theme})`, async ({ page }) => {
    await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
    await mockCashierBackend(page);
    await seedCashierSession(page, { preserveNavigationOnReload: true });
    await page.addInitScript((selectedTheme) => localStorage.setItem('@koma:theme', selectedTheme), theme);
    await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));

    let released = false;
    let secondBlockCreated = false;
    await page.route('**/caixa/configuracoes', (route) => route.fulfill({
      json: {
        ...cashierConfig,
        plano: 'premium',
        plano_efetivo: 'premium',
        entitlements: { ...cashierConfig.entitlements, loyalty: true, coupons: true },
      },
    }));
    await page.route('**/api/online-orders/control', (route) => route.fulfill({
      json: {
        paused: false,
        pause_reason: null,
        pause_until: null,
        max_active_orders: 20,
        auto_pause: false,
        auto_accept: false,
        counts: { analise: 0, pendente: 1, producao: 2, pronto: 0, active: 3 },
        capacity_ratio: 0.15,
        level: 'normal',
      },
    }));
    await page.route('**/api/cardapio-digital/config*', (route) => route.fulfill({
      json: {
        id: 99001,
        slug: 'loja-qa',
        nome: 'Loja QA Sintética',
        status_override: 'Automático',
        horarios_funcionamento: [
          { days: 'Terça a Sexta', hours: '18:00 - 23:00' },
          { days: 'Sábado e Domingo', hours: '17:00 - 23:30' },
        ],
        formas_pagamento_aceitas: ['Pix', 'Dinheiro'],
        delivery_ativo: true,
        aceitando_pedidos: true,
        origem_disponibilidade: 'open',
      },
    }));
    await page.route('**/api/restaurant-features/scheduled-orders', (route) => route.fulfill({ json: { enabled: false } }));
    await page.route('**/api/online-orders/blocks/blk-1/release', (route) => {
      released = true;
      return route.fulfill({ json: { id: 'blk-1', active: false, status: 'released' } });
    });
    await page.route('**/api/online-orders/blocks', (route) => route.fulfill({
      json: [
        {
          id: 'blk-1',
          cliente_id: 'cli-1',
          reason: 'Pedidos recorrentes recusados na entrega',
          expires_at: '2027-01-15T23:59:00Z',
          created_at: '2026-12-20T18:30:00Z',
          active: !released,
          status: released ? 'released' : 'active',
        },
        ...(secondBlockCreated ? [{
          id: 'blk-2',
          cliente_id: 'cli-2',
          reason: 'Novo bloqueio criado após rejeição no caixa',
          expires_at: '2027-02-01T23:59:00Z',
          created_at: '2026-12-22T20:10:00Z',
          active: true,
          status: 'active',
        }] : []),
      ],
    }));
    await page.route(/\/fidelidade\/clientes(?:\?.*)?$/, (route) => route.fulfill({ json: CRM_CONTRACT.customers }));
    await page.route('**/fidelidade/crm/resumo**', (route) => route.fulfill({ json: CRM_CONTRACT.summary }));
    await page.route('**/fidelidade/config', (route) => route.fulfill({ json: { ativo: true, tipo_recompensa: 'PONTOS', taxa_conversao: 1, valor_ponto_em_dinheiro: 0.05 } }));
    await page.route('**/caixa/cupons*', (route) => route.fulfill({ json: [] }));

    // 1) Horários e pedidos não exibe Bloqueios de clientes e rotula explicitamente Horários do cardápio online
    await page.goto('/?view=caixa&go=online_pedidos');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await expect(page.locator('#online-menu-operating-hours')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Horários do cardápio online', exact: true })).toBeVisible();
    await expect(page.locator('details').filter({ hasText: 'Bloqueios de clientes' })).toHaveCount(0);
    await expect(page.locator('#online-order-customer-blocks')).toHaveCount(0);

    // 2) Deep link legado ?go=online_bloqueios abre Relacionamento -> Bloqueios e permite desbloquear
    await page.goto('/?view=caixa&go=online_bloqueios');
    await expect(page.locator('#online-order-customer-blocks')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Clientes bloqueados', exact: true })).toBeVisible();
    await expect(page.getByText('Pedidos recorrentes recusados na entrega')).toBeVisible();

    await page.getByRole('button', { name: 'Desbloquear', exact: true }).click();
    const confirmDialog = page.getByRole('alertdialog');
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Nenhum cliente bloqueado no momento.')).toBeVisible();

    // 2b) Sair de Bloqueios, criar novo bloqueio no backend e voltar revalida a lista sem dados obsoletos
    await page.locator('#clientes-subtab-clientes:visible').click();
    await expect(page.locator('#online-order-customer-blocks')).toHaveCount(0);
    secondBlockCreated = true;
    await page.locator('#clientes-subtab-bloqueios:visible').click();
    await expect(page.locator('#online-order-customer-blocks')).toBeVisible();
    await expect(page.getByText('Novo bloqueio criado após rejeição no caixa')).toBeVisible();

    // 3) Estado legado salvo em sessionStorage (cardapio_digital + cardapio_bloqueios) redireciona para Relacionamento -> Bloqueios
    await page.evaluate(() => {
      sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
      sessionStorage.setItem('koma_active_subtab', 'cardapio_bloqueios');
    });
    await page.reload();
    await expect(page.locator('#online-order-customer-blocks')).toBeVisible();

    // 4) Configurações -> Atendimento não duplica editor de horários
    await page.goto('/?view=caixa&go=config_atendimento');
    await expect(page.locator('#service-tax-title')).toBeVisible();
    await expect(page.locator('#online-menu-operating-hours')).toHaveCount(0);
  });
}
