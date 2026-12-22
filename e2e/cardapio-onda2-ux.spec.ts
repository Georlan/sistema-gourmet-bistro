import { expect, test } from '@playwright/test';

const buildCatalog = (overrides: {
  closed?: boolean;
  nextOpeningLabel?: string;
  availabilitySource?: string;
  price?: number;
} = {}) => ({
  restaurante: {
    id: 420,
    nome: 'Sabor da Serra Marmitaria',
    slug: 'sabor-da-serra-onda2',
    logo_url: '',
    banner_url: '',
    subtitulo: 'Marmitas do dia e bebidas',
    sobre_nos: 'Feito na hora.',
    endereco: 'Rua das Flores, 240 - Centro',
    google_maps_url: '',
    status_override: overrides.closed ? 'Fechado pelo Horário' : 'Forçado Aberto',
    aceitando_pedidos: !overrides.closed,
    origem_disponibilidade: overrides.availabilitySource ?? (overrides.closed ? 'schedule' : 'automatic'),
    proxima_abertura_texto: overrides.nextOpeningLabel ?? (overrides.closed ? 'amanhã às 11:00' : undefined),
    motivo_indisponibilidade: overrides.closed ? 'Voltamos no próximo turno.' : '',
    delivery_ativo: true,
    retirada_ativa: true,
    tipos_pedido_ativos: ['delivery', 'retirada'],
    pedido_minimo: 35,
    frete_gratis_valor: 80,
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: 8,
    tabela_taxas_bairros: [
      { bairro: 'Centro', taxa: 5 },
      { bairro: 'Jardins', taxa: 9 },
    ],
    formas_pagamento_aceitas: ['Pix', 'Dinheiro'],
    pagamento_online_ativo: false,
    cor_primaria: '#05c49d',
    beneficios: { coupons: false, loyalty: false, cashback: false },
  },
  categorias: [
    { id: 10, nome: 'Marmitas' },
    { id: 20, nome: 'Bebidas' },
  ],
  produtos: [
    {
      id: 101,
      nome: 'Marmita Executiva M',
      descricao: 'Arroz, feijão e proteínas.',
      preco: overrides.price ?? 28,
      imagem_url: '',
      imagens_galeria: [],
      categoria_id: 10,
      marmitaria: true,
      destaque: true,
      grupos_modificadores: [
        {
          id: 'grp-prot',
          nome: 'Proteínas',
          min_selecoes: 1,
          max_selecoes: 2,
          modo_selecao: 'tipos',
          tipo: 'obrigatorio',
          opcoes: [
            { id: 'prot-frango', nome: 'Filé de Frango', preco_adicional: 0, ativo: true },
            { id: 'prot-bife', nome: 'Bife Acebolado', preco_adicional: 4, ativo: true },
          ],
        },
        {
          id: 'grp-guarn',
          nome: 'Guarnições',
          min_selecoes: 0,
          max_selecoes: 20,
          modo_selecao: 'porcoes',
          tipo: 'opcional',
          opcoes: [
            { id: 'g-arroz', nome: 'Arroz Branco', preco_adicional: 0, ativo: true },
          ],
        },
      ],
    },
    {
      id: 201,
      nome: 'Refrigerante Lata 350ml',
      descricao: 'Bem gelado.',
      preco: 7,
      imagem_url: '',
      imagens_galeria: [],
      categoria_id: 20,
      grupos_modificadores: [],
    },
  ],
  promocoes: [],
});

test('Onda 2: erro inicial com nova tentativa, retorno fluido, edição na sacola, mínimo, checkout e fechamento sem perder sacola', async ({ page }) => {
  let failPublic = true;
  let closed = false;
  let summaryFail = true;

  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/cardapio-digital/public') {
      if (failPublic) {
        await route.fulfill({ status: 503, json: { detail: 'Falha temporária' } });
        return;
      }
      await route.fulfill({ status: 200, json: buildCatalog({ closed }) });
      return;
    }
    if (url.pathname === '/api/cardapio-digital/populares') {
      await new Promise((r) => setTimeout(r, 120));
      await route.fulfill({ status: 200, json: { produtos: [{ produto_id: '101', escolhas: 8 }] } });
      return;
    }
    if (url.pathname.includes('/cardapio/clientes/reconhecer')) {
      await route.fulfill({ status: 200, json: { reconhecido: false } });
      return;
    }
    if (url.pathname === '/cardapio/pedidos') {
      await route.fulfill({
        status: 200,
        json: {
          comanda_id: 'cmd-420',
          numero_pedido: 420,
          total: 39,
          tracking_token: 'tok-420',
          tracking_url: '/acompanhar/tok-420',
        },
      });
      return;
    }
    if (url.pathname.includes('/summary')) {
      if (summaryFail) {
        await route.fulfill({ status: 503, json: { detail: 'Erro temporário' } });
        return;
      }
      await route.fulfill({
        status: 200,
        json: { status: 'pendente', tipo: 'Retirada', conversa: { unread_count: 0 } },
      });
      return;
    }
    await route.fulfill({ status: 200, json: {} });
  });

  await page.goto('/c/sabor-da-serra-onda2');
  await expect(page.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();
  failPublic = false;
  await page.getByRole('button', { name: 'Tentar novamente' }).click();

  await expect(page.locator('#km-top')).toBeVisible();
  await expect(page.locator('#popular-products-home').getByRole('listitem')).toHaveCount(1);

  // Abre Marmita Executiva M e testa aviso de obrigatório antes de selecionar
  await page.locator('#btn-hero-fast-add-101').click();
  const modal = page.locator('#product-details-modal');
  await expect(modal).toBeVisible();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toContainText('Confira as escolhas em Proteínas (falta 1)');

  await modal.getByText('Filé de Frango').click();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toBeHidden();

  // Abre sacola e confere mínimo no botão principal + retorno fluido
  const cart = page.locator('#cart-drawer-container');
  if (!(await cart.isVisible())) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await expect(cart).toBeVisible();
  await expect(cart.locator('#btn-confirm-order')).toContainText('Faltam R$ 7,00 para entrega · Adicionar itens');

  await cart.locator('#btn-confirm-order').click();
  await expect(cart).toBeHidden();

  // Adiciona bebida e volta para a sacola
  await page.locator('#btn-fast-add-201').click();
  if (!(await cart.isVisible())) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await expect(cart).toBeVisible();
  await expect(cart).toContainText('Refrigerante Lata 350ml');

  // Edita item na sacola preservando outros itens
  await cart.getByRole('button', { name: 'Editar montagem de Marmita Executiva M', exact: true }).click();
  await expect(modal).toBeVisible();
  await modal.getByText('Bife Acebolado').click();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toBeHidden();
  await expect(cart).toContainText('Bife Acebolado');
  await expect(cart).toContainText('Refrigerante Lata 350ml');

  // Testa loja fechando mantendo rascunho na sacola e informando próxima janela
  closed = true;
  await cart.getByRole('button', { name: 'Fechar sacola' }).click();
  await page.reload();
  await expect(page.locator('#menu-availability')).toContainText('Abre amanhã às 11:00');
  await expect(page.locator('#menu-availability')).toContainText('Sua sacola continua salva');

  if (!(await cart.isVisible())) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await expect(cart.locator('#cart-closed-notice')).toContainText('Abre amanhã às 11:00');
  await expect(cart.locator('#cart-closed-notice')).toContainText('Seus itens montados continuam salvos na sacola');
  await expect(cart).toContainText('Marmita Executiva M');

  // Reabre loja para concluir checkout e acompanhar pedido (com erro + retry no resumo)
  closed = false;
  await page.reload();
  if (!(await cart.isVisible())) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await cart.getByRole('button', { name: /Continuar para receber/i }).click();
  await cart.getByRole('button', { name: /Retirada/i }).click();
  await cart.getByRole('button', { name: /Continuar para contato/i }).click();
  await cart.locator('#input-guest-phone').fill('85999887766');
  await cart.locator('#input-guest-name').fill('Maria Onda2');
  await cart.getByRole('button', { name: /Continuar para pagamento/i }).click();
  await cart.locator('#cart-payment-methods-content [id^=payment-option-]').first().click();
  await cart.locator('#btn-confirm-order').click();

  await expect(page.locator('#checkout-card')).toBeVisible();
  await page.locator('#btn-place-order-final').click();
  await expect(page.locator('#btn-track-created-order')).toBeVisible();
  await page.locator('#btn-track-created-order').click();

  const ordersDrawer = page.locator('#orders-drawer-panel');
  await expect(ordersDrawer).toBeVisible();
  await expect(ordersDrawer).toContainText('Pedido #420');
  await expect(ordersDrawer).toContainText('Não foi possível atualizar agora.');
  summaryFail = false;
  await ordersDrawer.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(ordersDrawer).not.toContainText('Não foi possível atualizar agora.');
});
