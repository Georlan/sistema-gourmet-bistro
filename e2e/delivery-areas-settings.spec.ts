import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('entrega valida bairros duplicados, remove resumo repetido e publica alterações sem overflow', async ({ page }) => {
  await mockCashierBackend(page);

  let savedPayload: Record<string, unknown> | null = null;
  const deliveryConfig = {
    ...cashierConfig,
    delivery_ativo: true,
    pedido_minimo: 30,
    pedido_minimo_retirada: false,
    frete_gratis_valor: 120,
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: 7,
    tabela_taxas_bairros: [
      { bairro: 'Centro', taxa: 5 },
      { bairro: 'Jardins', taxa: 9 },
    ],
  };

  await page.route('**/caixa/configuracoes', async (route) => {
    if (route.request().method() === 'PUT') {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: { ...deliveryConfig, ...savedPayload } });
    }
    return route.fulfill({ json: deliveryConfig });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=online_entrega');

  await expect(page.getByRole('heading', { name: 'Entrega e retirada', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Taxas de Entrega por Bairro', exact: true })).toBeVisible();
  await expect(page.getByRole('switch', { name: /Delivery ativo/i })).toBeVisible();
  await expect(page.getByLabel('Resumo das regras de entrega')).toHaveCount(0);

  // Adiciona bairro duplicado e valida bloqueio com feedback claro antes do PUT
  await page.getByRole('button', { name: 'Adicionar bairro' }).click();
  const bairroInputs = page.locator('input[placeholder="Ex.: Centro"]');
  await bairroInputs.nth(2).fill('centro');
  await page.getByRole('button', { name: 'Salvar e publicar' }).click();

  await expect(page.getByText(/Bairro duplicado/i).first()).toBeVisible();
  expect(savedPayload).toBeNull();

  // Corrige para um bairro único e publica
  await bairroInputs.nth(2).fill('Meireles');
  const feeInputs = page.locator('input[placeholder="0,00"]');
  await feeInputs.nth(3).fill('11.5');

  await page.getByRole('button', { name: 'Salvar e publicar' }).click();
  await expect.poll(() => savedPayload).not.toBeNull();
  expect(savedPayload).toMatchObject({
    delivery_ativo: true,
    taxa_entrega_fixa: 7,
    tabela_taxas_bairros: [
      { bairro: 'Centro', taxa: 5 },
      { bairro: 'Jardins', taxa: 9 },
      { bairro: 'Meireles', taxa: 11.5 },
    ],
  });
  await expect(page.getByText('Configurações de entrega salvas e publicadas no cardápio.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const theme of ['light', 'dark'] as const) {
  test(`fonte única de entrega e retirada (${theme}) não repete valores editáveis e reflete no checkout público`, async ({ page }) => {
    await mockCashierBackend(page);

    let state = {
      ...cashierConfig,
      delivery_ativo: true,
      pedido_minimo: 30,
      pedido_minimo_retirada: false,
      frete_gratis_valor: 120,
      tipo_taxa_entrega: 'bairro',
      taxa_entrega_fixa: 7.5,
      tabela_taxas_bairros: [] as Array<{ bairro: string; taxa: number }>,
    };

    await page.route('**/caixa/configuracoes', async (route) => {
      if (route.request().method() === 'PUT') {
        const patch = route.request().postDataJSON() as Record<string, unknown>;
        state = { ...state, ...patch };
        return route.fulfill({ json: state });
      }
      return route.fulfill({ json: state });
    });

    await page.route('**/api/cardapio-digital/public*', async (route) => {
      return route.fulfill({
        json: {
          restaurante: {
            id: 99001,
            nome: 'Restaurante QA Entrega',
            slug: 'restaurante-qa-entrega',
            aceitando_pedidos: true,
            status_override: 'Forçado Aberto',
            delivery_ativo: state.delivery_ativo,
            tipos_pedido_ativos: ['delivery', 'retirada'],
            formas_pagamento_aceitas: ['Dinheiro'],
            pedido_minimo: state.pedido_minimo,
            pedido_minimo_retirada: state.pedido_minimo_retirada,
            frete_gratis_valor: state.frete_gratis_valor,
            tipo_taxa_entrega: state.tipo_taxa_entrega,
            taxa_entrega_fixa: state.taxa_entrega_fixa,
            taxa_entrega_padrao: state.taxa_entrega_fixa,
            tabela_taxas_bairros: state.tabela_taxas_bairros,
          },
          categorias: [{ id: 'cat-1', nome: 'Pratos' }],
          produtos: [
            {
              id: 'prod-1',
              nome: 'Prato Executivo',
              descricao: 'Arroz, feijão e grelhado',
              preco: 25,
              categoria_id: 'cat-1',
              grupos_modificadores: [],
            },
          ],
        },
      });
    });

    await page.route('**/api/cardapio-digital/populares*', (route) => route.fulfill({ json: { produtos: [] } }));

    await seedCashierSession(page);
    await page.addInitScript((t) => localStorage.setItem('@koma:theme', t), theme);
    await page.goto('/?view=caixa&go=online_entrega');

    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await expect(page.getByRole('heading', { name: 'Entrega e retirada', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Taxas de Entrega por Bairro', exact: true })).toBeVisible();
    await expect(page.getByRole('switch', { name: /Delivery ativo/i })).toBeVisible();

    // Nenhum resumo duplicado nem repetição da taxa padrão no texto de bairros
    const section = page.locator('[data-online-menu-section="entrega"]');
    await expect(section.locator('dl')).toHaveCount(0);
    await expect(section.getByText('R$ 7,50')).toHaveCount(0);
    await expect(section.getByText('R$ 30,00')).toHaveCount(0);
    await expect(section.getByText('R$ 120,00')).toHaveCount(0);
    await expect(section.getByText('Todos os pedidos usarão a taxa padrão configurada acima.', { exact: true })).toBeVisible();

    // Rótulos claros para entrega, retirada e cadastro único de frete grátis
    await expect(section.getByText('Pedido mínimo para entrega (R$)', { exact: true })).toBeVisible();
    await expect(section.getByText('Pedido mínimo para retirada', { exact: true })).toBeVisible();
    await expect(section.getByText('Frete grátis a partir de (R$)', { exact: true })).toHaveCount(1);

    // Edita na fonte única e salva
    await section.getByLabel(/Taxa padrão \/ mínima/i).fill('9.5');
    await section.getByLabel(/Pedido mínimo para entrega/i).fill('45');
    await section.getByLabel(/Exigir o mesmo pedido mínimo na retirada no balcão/i).check();
    await section.getByLabel(/Frete grátis a partir de/i).fill('150');

    await section.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(section.getByText('Configurações de entrega salvas e publicadas no cardápio.')).toBeVisible();
    expect(state.taxa_entrega_fixa).toBe(9.5);
    expect(state.pedido_minimo).toBe(45);
    expect(state.pedido_minimo_retirada).toBe(true);
    expect(state.frete_gratis_valor).toBe(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

    // Abre o cardápio público e verifica que as alterações refletem no checkout (entrega e retirada)
    await page.goto('/c/restaurante-qa-entrega');
    const addBtn = page.locator('#btn-fast-add-prod-1');
    await expect(addBtn).toBeVisible();
    await addBtn.click();

    const mobileCartBtn = page.locator('#mobile-nav-cart');
    if (await mobileCartBtn.isVisible()) {
      await mobileCartBtn.click();
    } else {
      await page.locator('#btn-cart-header').click();
    }
    const drawer = page.locator('#cart-drawer-container');
    await expect(drawer).toBeVisible();

    // Entrega: mostra taxa (R$ 9,50), frete grátis restante (R$ 125,00) e mínimo (R$ 45,00)
    await expect(drawer).toContainText('R$ 9,50');
    await expect(drawer).toContainText('R$ 125,00');
    await expect(drawer).toContainText('R$ 45,00');

    // A escolha da modalidade vem após a identificação do visitante.
    await drawer.locator('[data-step-id=contact]').click();
    await drawer.locator('#input-guest-phone').fill('85999991111');
    await drawer.locator('#input-guest-name').fill('Visitante QA');
    await drawer.locator('[data-step-id=delivery]').click();
    const pickupBtn = drawer.getByRole('button', { name: /Retirar no local|Retirada/i }).first();
    await expect(pickupBtn).toBeVisible();
    await pickupBtn.click();
    await expect(drawer).toContainText('R$ 45,00');
    await expect(drawer).toContainText(/20,00/);
  });
}
