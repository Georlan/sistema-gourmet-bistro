import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

for (const profile of ['marmitaria', 'acai'] as const) {
  test(`${profile} abre em grupos e mantém ações de gestão no contexto`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: profile } }));
    await page.addInitScript(() => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'complementos');
    });
    const group = { id: 'sauces', nome: 'Molhos', tipo: 'opcional', min_selecoes: 0, max_selecoes: 2, produto_ids: [], opcoes: [
      { id: 'herbs', nome: 'Ervas da casa', preco_adicional: 0, ativo: true },
      { id: 'garlic', nome: 'Alho assado', preco_adicional: 4, ativo: false },
    ] };
    let writes = 0;
    await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [group,
      { ...group, id: 'drinks', nome: 'Bebida do combo', tipo: 'obrigatorio', min_selecoes: 1, max_selecoes: 1, opcoes: [{ id: 'tea', nome: 'Chá gelado', preco_adicional: 0, ativo: true }] },
      { ...group, id: 'extras', nome: 'Adicionais pagos', opcoes: [{ id: 'cheese', nome: 'Queijo extra', preco_adicional: 5, ativo: true }] },
      { ...group, id: 'salads', nome: 'Saladas', opcoes: [{ id: 'leaf', nome: 'Salada verde', preco_adicional: 0, ativo: false }] },
    ] }));
    await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
    await page.route('**/cardapio/modificadores/opcoes/herbs/disponibilidade', route => {
      expect(route.request().method()).toBe('PATCH');
      const data = route.request().postDataJSON();
      expect(data.ativo_anterior).toBe(group.opcoes[0].ativo);
      group.opcoes[0].ativo = data.ativo;
      writes++;
      return route.fulfill({ json: group.opcoes[0] });
    });
    await page.goto('/?view=caixa');
    const list = page.getByRole('region', { name: 'Grupos de complementos' });
    await expect(list.getByRole('heading', { name: 'Molhos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Grupos', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cadastros', exact: true })).toHaveCount(0);
    if (process.env.KOMA_GROUP_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.KOMA_GROUP_SCREENSHOTS}/inicio-${profile}-${info.project.name}.png` });
    }
    await list.getByRole('searchbox', { name: 'Buscar grupo ou opção' }).fill('ALHO');
    await expect(list.getByRole('heading', { name: 'Molhos' })).toBeVisible();
    await list.getByRole('button', { name: 'Vincular produtos' }).click();
    await page.getByRole('dialog', { name: 'Atribuir a produtos' }).getByRole('button', { name: 'Cancelar' }).click();
    await expect(list.getByRole('button', { name: 'Vincular produtos' })).toBeFocused();
    await expect(list.getByRole('button', { name: 'Opções (2)' })).toHaveAttribute('aria-expanded', 'true');
    await expect(list.getByRole('button', { name: 'Editar opção Alho assado' })).toBeVisible();
    await list.getByRole('button', { name: 'Pausar Ervas da casa' }).click();
    await list.getByRole('button', { name: 'Reativar Ervas da casa' }).click();
    await expect(list.getByRole('button', { name: 'Pausar Ervas da casa' })).toBeVisible();
    expect(writes).toBe(2);
    expect(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.KOMA_GROUP_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.KOMA_GROUP_SCREENSHOTS}/grupos-${profile}-${info.project.name}.png` });
    }
    await list.getByTitle('Editar', { exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Editar Grupo de Complementos' });
    await expect(editor).toBeVisible();
    if (profile === 'marmitaria') await editor.getByRole('button', { name: 'Limites de seleção' }).click();
    await expect(editor.getByLabel('Máximo de seleções do grupo')).toHaveValue('2');
    if (process.env.KOMA_GROUP_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.KOMA_GROUP_SCREENSHOTS}/editor-${profile}-${info.project.name}.png` });
    }
    await page.keyboard.press('Escape');
    if (profile === 'marmitaria') {
      await page.getByRole('button', { name: 'Disponibilidade em lote', exact: true }).click();
      const batch = page.getByRole('dialog', { name: 'Disponibilidade em lote' });
      await expect(batch.getByRole('heading', { name: 'O que vamos servir?' })).toBeVisible();
      await expect(batch.getByRole('button', { name: 'Novo Grupo', exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(list.getByRole('button', { name: 'Disponibilidade em lote' })).toBeFocused();
    }
  });
}
