import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const completeAddress = 'Rua do Teste, 42, Casa 2, Centro, Limoeiro do Norte - CE, CEP 62930-000, Ref.: Portão azul';
const makeOrder = (n: number, age: number, type = 'Delivery') => ({
  id: `operational-compact-${n}`, restaurante_id: 99001, numero_pedido: n,
  tipo: type, identificador: `Cliente QA ${n}`, fechada: false, valor_pago: 0,
  delivery_status: 'producao', delivery_telefone: '85999999999', delivery_forma_pagamento: 'dinheiro',
  delivery_endereco: type === 'Delivery' ? completeAddress : null,
  delivery_bairro: type === 'Delivery' ? 'Centro' : null,
  criado_em: new Date(Date.now() - age * 60000).toISOString(),
  lancamentos: [{ id: `launch-${n}`, origem: 'cardapio', status: 'producao' }],
  itens: [{ id: `item-${n}`, produto_id: '101', produto: { id: '101', nome: 'Quentinha G', preco: 29.9 },
    preco_unit: 29.9, status: 'preparando', lancamento_id: `launch-${n}`,
    observacao: 'Sem cebola; proteínas e salada separadas' }],
});

for (const theme of ['dark', 'light']) {
  test(`compact operational card ${theme}: address, age and exception state`, async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript(theme => localStorage.setItem('@koma:theme', theme), theme);
    const orders = [
      makeOrder(101, 2), makeOrder(102, 16), makeOrder(103, 32),
      makeOrder(104, 262), makeOrder(105, 10, 'Retirada'),
      { ...makeOrder(106, 10), impressao_primeira_via_falhou: true },
    ];
    await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: orders }));
    await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
    await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: orders }));
    await page.goto('/?view=caixa');
    await expect(page.locator('.orders-board')).toBeVisible();
    const tabs = page.getByRole('tablist', { name: 'Filas de atendimento' });
    if (await tabs.isVisible()) await tabs.getByRole('tab', { name: /Entregas/ }).click();
    const newest = page.locator('.orders-card--digital').filter({ hasText: 'Cliente QA 101' });
    await expect(newest).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`operational-${theme}.png`), fullPage: true });
    await expect(newest.locator('.orders-card__destination')).toContainText('Centro');
    await expect(newest.locator('.orders-card__destination')).toContainText('Portão azul');
    await expect(newest).not.toContainText('Limoeiro do Norte');
    await expect(newest.locator('.orders-card__destination')).toContainText('Rua do Teste, 42, Casa 2, Centro, CEP 62930-000, Ref.: Portão azul');
    expect(await newest.locator('.orders-card__destination span').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await expect(newest.locator('.orders-card__identity-subtitle')).toContainText('85999999999');
    await expect(newest.getByText('Online', { exact: true })).toHaveCount(0);
    await expect(newest.getByText('Em preparo', { exact: true })).toHaveCount(0);
    await expect(newest.getByRole('button', { name: 'Marcar como pronto' })).toBeVisible();
    await expect(newest.locator('.orders-card__payment')).toContainText('A cobrar');
    for (const [n, label] of [[101,'Novo'], [102,'Atenção'], [103,'Atrasado'], [104,'Antigo']] as const) {
      const card = page.locator('.orders-card--digital').filter({ hasText: `Cliente QA ${n}` });
      const age = card.locator('.orders-card__age');
      await expect(age).toContainText(label);
      const colors = await age.locator('span').first().evaluate(el => {
        const rgb = (v: string) => v.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const lum = (v: string) => rgb(v).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
          .reduce((a, c, i) => a + c * [.2126, .7152, .0722][i], 0);
        const fg = lum(getComputedStyle(el).color), bg = lum(getComputedStyle(el.closest('.orders-card')!).backgroundColor);
        return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
      });
      expect(colors).toBeGreaterThanOrEqual(4.5);
    }
    await expect(page.locator('.orders-card--digital').filter({ hasText: 'Cliente QA 106' })).toContainText('Via de produção não enfileirada');
    await expect(newest).not.toContainText('Via de produção não enfileirada');
    const composition = newest.locator('.orders-card__composition');
    const visual = await composition.evaluate(el => {
      const style = getComputedStyle(el);
      const rgb = (v: string) => v.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const lum = (v: string) => rgb(v).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
        .reduce((a, c, i) => a + c * [.2126, .7152, .0722][i], 0);
      const fg = lum(style.color), bg = lum(getComputedStyle(el.closest('.orders-card')!).backgroundColor);
      return { fontSize: parseFloat(style.fontSize), contrast: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) };
    });
    console.log('KANBAN_COMPOSITION', theme, visual);
    expect(visual.fontSize).toBeGreaterThanOrEqual(14);
    expect(visual.contrast).toBeGreaterThanOrEqual(4.5);
    if (!await tabs.isVisible()) {
      const pickup = await page.locator('.orders-column--digital').boundingBox();
      const delivery = await page.locator('.orders-column--delivery').boundingBox();
      expect(delivery!.width).toBeGreaterThan(pickup!.width);
    }
    const details = page.getByRole('dialog', { name: 'Pedido #101' });
    await newest.locator('.orders-card__identity-title').click();
    await expect(details).toContainText(completeAddress);
    await expect(details).toContainText('85999999999');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}
