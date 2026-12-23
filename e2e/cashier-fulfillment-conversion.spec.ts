import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const failure of [false, true]) {
  test(`conversão de retirada em entrega ${failure ? 'rejeita estado antigo sem mudar UI' : 'revisa total e atualiza modalidade e CTA'}`, async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    let type = 'Retirada';
    let fee = 0;
    let commits = 0;
    const order = () => ({
      id: 'conversion-e2e', restaurante_id: 99001, numero_pedido: 87, tipo: type,
      identificador: 'Cliente conversão', fechada: false, garcom_id: 'caixa-e2e', valor_pago: 0,
      delivery_status: 'producao', delivery_taxa: fee, delivery_telefone: '85999999999',
      delivery_forma_pagamento: 'dinheiro', motoboy_id: null, criado_em: new Date().toISOString(),
      lancamentos: [{ id: 'conversion-launch', origem: 'cardapio', status: 'producao' }],
      itens: [{ id: 'conversion-item', produto_id: '101', produto: { nome: 'Risoto da casa' },
        preco_unit: 42, pago: false, status: 'preparando', lancamento_id: 'conversion-launch' }],
    });
    await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [order()] }));
    await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
    await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [order()] }));
    await page.route('**/comandas/conversion-e2e/modalidade/opcoes', route => route.fulfill({ json: { options: type === 'Retirada' ? ['delivery'] : ['pickup', 'delivery'], address_snapshot: null } }));
    await page.route('**/comandas/conversion-e2e/modalidade/previa', async route => {
      const payload = route.request().postDataJSON();
      expect(payload.fulfillment).toBe('delivery');
      expect(payload.address_snapshot.logradouro).toBe('Rua das Flores');
      expect(payload.address_snapshot.numero).toBe('10');
      await route.fulfill({ json: { token: 'preview-test', previous_fee: 0, delivery_fee: 7, previous_total: 42, total: 49 } });
    });
    await page.route('**/comandas/conversion-e2e/modalidade', async route => {
      commits += 1;
      expect(route.request().postDataJSON().token).toBe('preview-test');
      if (failure) await route.fulfill({ status: 409, json: { detail: 'O pedido mudou. Recalcule.' } });
      else { type = 'Delivery'; fee = 7; await route.fulfill({ json: order() }); }
    });
    await page.goto('/?view=caixa');
    const pickupTab = page.getByRole('tab', { name: /^Retiradas/ });
    if ((page.viewportSize()?.width || 1366) <= 768) {
      await expect(pickupTab).toBeVisible();
      await pickupTab.click();
    }
    const card = page.locator('.orders-card--digital').filter({ hasText: 'Cliente conversão' });
    await card.click();
    const detail = page.locator('.orders-detail-modal');
    await expect(detail.getByRole('button', { name: 'Marcar pronto para retirada' })).toHaveCount(0);
    await detail.getByText('Mais opções', { exact: true }).click();
    const associate = detail.getByRole('button', { name: 'Vincular mesa' });
    await associate.click();
    const chooser = detail.getByRole('region', { name: 'Vincular mesa' });
    await expect(chooser).toBeVisible();
    expect((await associate.boundingBox())!.height).toBeLessThan(100);
    await chooser.getByRole('button', { name: 'Fechar escolha de mesa' }).click();
    await expect(chooser).toHaveCount(0);
    await detail.getByRole('button', { name: 'Tipo e endereço' }).click();
    const dialog = page.getByRole('dialog', { name: 'Alterar tipo do pedido' });
    const addressInput = dialog.locator('#conversion-address-logradouro');
    const addressLabel = addressInput.locator('..').locator('span').first();
    expect(parseFloat(await addressLabel.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(12);
    expect(parseFloat(await addressInput.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(14);
    await addressInput.fill('Rua das Flores');
    await dialog.locator('#conversion-address-numero').fill('10');
    await dialog.getByRole('textbox', { name: 'Motivo da alteração', exact: true }).fill('Cliente pediu entrega');
    await dialog.getByRole('button', { name: 'Calcular e revisar' }).click();
    await expect(dialog.getByRole('status')).toContainText('R$ 49,00');
    expect(commits).toBe(0);
    await expect(dialog.locator('#conversion-address-logradouro')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
    if (failure) {
      await expect(dialog.getByRole('alert')).toContainText('Alteração não confirmada');
      await expect(detail.getByRole('button', { name: 'Marcar pronto para retirada' })).toHaveCount(0);
      expect(type).toBe('Retirada');
      await expect(dialog.getByRole('button', { name: 'Calcular e revisar' })).toBeVisible();
    } else {
      await expect(dialog).toHaveCount(0);
      const deliveriesTab = page.getByRole('tab', { name: /^Entregas/ });
      if (await deliveriesTab.isVisible()) await deliveriesTab.click();
      await expect(card).toContainText('R$ 49,00');
      await card.click();
      await expect(detail.getByRole('button', { name: 'Marcar como pronto', exact: true })).toBeEnabled();
      await expect(detail.getByRole('button', { name: 'Marcar entregue', exact: true })).toHaveCount(0);
      await expect(detail.getByRole('button', { name: 'Marcar pronto para retirada' })).toHaveCount(0);
      await detail.getByRole('button', { name: 'Tipo e endereço' }).click();
      const revisionDialog = page.getByRole('dialog', { name: 'Alterar tipo do pedido' });
      const selector = revisionDialog.getByLabel('Novo tipo do pedido');
      await expect(selector).toBeFocused();
      await selector.selectOption('delivery');
      await expect(revisionDialog.locator('#conversion-address-logradouro')).toBeVisible();
      await selector.selectOption('pickup');
      await expect(revisionDialog.locator('#conversion-address-logradouro')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(revisionDialog).toHaveCount(0);
      await expect(detail.getByRole('button', { name: 'Tipo e endereço' })).toBeFocused();

    }
    expect(commits).toBe(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
}

test('mostra conferência e não reabre janela após resposta tardia', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const order = { id: 'latency-e2e', restaurante_id: 99001, numero_pedido: 88, tipo: 'Retirada', identificador: 'Cliente latência', fechada: false, garcom_id: 'caixa-e2e', valor_pago: 0, delivery_status: 'producao', delivery_taxa: 0, criado_em: new Date().toISOString(), lancamentos: [{ id: 'latency-launch', origem: 'cardapio', status: 'producao' }], itens: [{ id: 'latency-item', produto_id: '101', produto: { nome: 'Risoto' }, preco_unit: 42, pago: false, status: 'preparando', lancamento_id: 'latency-launch' }] };
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [order] }));
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [order] }));
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  let calls = 0;
  await page.route('**/comandas/latency-e2e/modalidade/opcoes', async route => {
    calls += 1;
    if (calls === 1) await first;
    else if (calls === 2) await second;
    await route.fulfill({ json: { options: ['delivery'], address_snapshot: null } }).catch(() => {});
  });
  try {
    await page.goto('/?view=caixa');
    if ((page.viewportSize()?.width || 1366) <= 768) await page.getByRole('tab', { name: /^Retiradas/ }).click();
    await page.locator('.orders-card--digital').filter({ hasText: 'Cliente latência' }).click();
    const detail = page.locator('.orders-detail-modal');
    await expect(detail.getByRole('button', { name: 'Verificando alteração de tipo' })).toBeDisabled();
    releaseFirst();
    await detail.getByRole('button', { name: 'Tipo e endereço' }).click();
    const dialog = page.getByRole('dialog', { name: 'Alterar tipo do pedido' });
    await expect(dialog.getByRole('status')).toHaveText('Consultando opções do pedido…');
    await expect(dialog.getByRole('button', { name: 'Calcular e revisar' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    releaseSecond();
    await expect(dialog).toHaveCount(0);
  } finally { releaseFirst(); releaseSecond(); }
});

test('permite repetir a conferência quando a consulta inicial falha', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const order = { id: 'retry-e2e', restaurante_id: 99001, numero_pedido: 89, tipo: 'Retirada', identificador: 'Cliente nova consulta', fechada: false, garcom_id: 'caixa-e2e', valor_pago: 0, delivery_status: 'producao', delivery_taxa: 0, criado_em: new Date().toISOString(), lancamentos: [{ id: 'retry-launch', origem: 'cardapio', status: 'producao' }], itens: [{ id: 'retry-item', produto_id: '101', produto: { nome: 'Risoto' }, preco_unit: 42, pago: false, status: 'preparando', lancamento_id: 'retry-launch' }] };
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [order] }));
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [order] }));
  let calls = 0;
  await page.route('**/comandas/retry-e2e/modalidade/opcoes', route => {
    calls += 1;
    return calls === 1 ? route.fulfill({ status: 503, json: { detail: 'Indisponível' } }) : route.fulfill({ json: { options: ['delivery'], address_snapshot: null } });
  });
  await page.goto('/?view=caixa');
  if ((page.viewportSize()?.width || 1366) <= 768) await page.getByRole('tab', { name: /^Retiradas/ }).click();
  await page.locator('.orders-card--digital').filter({ hasText: 'Cliente nova consulta' }).click();
  await page.locator('.orders-detail-modal').getByRole('button', { name: 'Tentar verificar alteração de tipo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Alterar tipo do pedido' });
  await expect(dialog.getByLabel('Novo tipo do pedido')).toBeVisible();
  expect(calls).toBe(2);
});
