import { expect, test, type Locator } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const days = Array.from({ length: 26 }, (_, i) => ({
  data: `2026-12-${String(i + 1).padStart(2, '0')}`,
  bruto: 100, estornos: 0, liquido: 100, pedidos: 4, parcial: i === 25,
}));
const previous = days.map(row => ({
  data: row.data.replace('2026-12-', '2026-11-'), liquido: 80, pedidos: 4,
}));
const panorama = {
  periodo: { inicio: '2026-12-01', fim: '2026-12-26', hora_inicio: '00:00', hora_fim: '23:59',
    inclui_hoje: true, parcial_ate: '14:30', corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza' },
  comparacao: { inicio: '2026-11-01', fim: '2026-11-26', rotulo: '01/11 — 26/11', tem_base: true },
  kpis: {
    valor_total: { atual: 2600, anterior: 2080, variacao_pct: 25, pedidos_atual: 104, pedidos_anterior: 104 },
    ticket_medio: { atual: 25, anterior: 20, variacao_pct: 25, pedidos_atual: 104, pedidos_anterior: 104 },
  },
  series: { diario: days, diario_anterior: previous, horario: [] },
  meta: { valor: 5000, realizada: 2600, percentual: 52 },
  composicao: [], origens: [],
};

/** SVG computed paint, including its actual opacity over an opaque surface.
 * Missing/unsupported paint is a failure, never a default contrast pass.
 */
async function paintContrast(element: Locator, paint: 'fill' | 'stroke') {
  return element.evaluate((node, property) => {
    const rgba = (value: string): number[] => {
      if (!/^rgba?\(/.test(value)) throw Error(`Unsupported color: ${value}`);
      const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
      if (channels.length === 3) channels.push(1);
      if (channels.length !== 4) throw Error(`Invalid color: ${value}`);
      return channels;
    };
    const composite = (f: number[], b: number[]) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3]));
    const luminance = (c: number[]) => c.slice(0, 3).map(v => v / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(node);
    const value = style.getPropertyValue(property);
    if (value === 'none') return { ratio: 0, paint: value, background: 'none' };

    let parent = node.parentElement;
    const layers: number[][] = [];
    let opacity = Number(style.opacity);
    while (parent) {
      const s = getComputedStyle(parent);
      if (s.backgroundImage !== 'none') throw Error('Gradient background requires explicit pixel measurement');
      const color = rgba(s.backgroundColor);
      layers.unshift(color);
      opacity *= Number(s.opacity);
      if (color[3] === 1) break;
      parent = parent.parentElement;
    }
    if (!layers.length || layers[0][3] !== 1) throw Error('No opaque chart background found');
    const background = layers.reduce((result, color) => composite(color, result), layers[0].slice(0, 3));
    const fg = rgba(value);
    fg[3] *= opacity * Number(property === 'fill' ? style.fillOpacity : style.strokeOpacity);
    const a = luminance(composite(fg, background));
    const b = luminance(background);
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), paint: value, background: background.map(v => Math.round(v)).join(',') };
  }, paint);
}

for (const theme of ['light', 'dark'] as const) {
  test(`Início: data parcial, barras e linha da meta preservam contraste real — ${theme}`, async ({ page }, info) => {
    test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
    await page.clock.setFixedTime(new Date('2026-12-26T17:30:00Z'));
    await mockCashierBackend(page);
    await seedCashierSession(page, { scopedTheme: true });
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    await page.route('**/relatorios/inicio-panorama*', route => route.fulfill({ json: panorama }));
    await page.addInitScript((selected) => {
      localStorage.setItem('@koma:theme:v2:caixa:99001', selected);
      sessionStorage.setItem('koma_active_tab', 'inicio');
      sessionStorage.setItem('koma_active_subtab', 'resumo');
    }, theme);
    await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    const chart = page.getByRole('region', { name: 'Gráfico de vendas por período' });
    await expect(chart).toBeVisible();
    await chart.getByRole('button', { name: 'Diário', exact: true }).click();
    const currentDay = chart.locator('.koma-hoje__svg-axis.is-today').first();
    const regularBar = chart.locator('.koma-hoje__svg-bar:not(.is-today)').first();
    const todayBar = chart.locator('.koma-hoje__svg-bar.is-today').first();
    await page.locator('.koma-hoje__period-details > summary').click();
    const goal = page.getByRole('region', { name: 'Acumulado no período' }).locator('.koma-hoje__svg-goal-line');
    for (const [name, target, paint, minimum] of [
      ['Data parcial', currentDay, 'fill', 4.5],
      ['Barra diária', regularBar, 'fill', 3],
      ['Barra parcial', todayBar, 'fill', 3],
      ['Linha da meta', goal, 'stroke', 3],
    ] as const) {
      // SVG <line> has a zero-height geometric box even when its stroke paints.
      if (paint === 'stroke') await expect(target, name).toBeAttached();
      else await expect(target, name).toBeVisible();
      const contrast = await paintContrast(target, paint);
      console.log(`${theme} ${info.project.name} ${name}: ${JSON.stringify(contrast)}`);
      expect.soft(contrast.ratio, `${name}: ${contrast.paint} em ${contrast.background}`).toBeGreaterThanOrEqual(minimum);
    }
    expect.soft(await currentDay.evaluate(el => getComputedStyle(el).fill)).not.toBe('rgb(0, 0, 0)');
    expect(await todayBar.evaluate(el => getComputedStyle(el).fill)).not.toBe(await regularBar.evaluate(el => getComputedStyle(el).fill));
    expect(await goal.evaluate(el => getComputedStyle(el).strokeDasharray)).not.toBe('none');
    if (process.env.KOMA_SVG_CONTRAST_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.KOMA_SVG_CONTRAST_SCREENSHOTS}/${theme}-${info.project.name}.png`, animations: 'disabled', fullPage: true });
    }
  });
}
