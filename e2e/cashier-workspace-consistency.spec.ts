import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('shell keeps a common content edge across Hoje, Vendas, Caixa and Relatórios', async ({page}, info) => {
  test.skip(!['desktop-1366','desktop-1920','mobile-360','mobile-390'].includes(info.project.name));
  await mockCashierBackend(page);
  await seedCashierSession(page, {preserveNavigationOnReload:true});
  await page.routeWebSocket(/\/ws\//, s=>s.onMessage(()=>{}));
  await page.addInitScript(()=>localStorage.setItem('@koma:theme','dark'));
  await page.goto('/?view=caixa');
  const dir=process.env.KOMA_WORKSPACE_SCREENSHOTS;
  if(dir) await mkdir(dir,{recursive:true});
  const edges: number[]=[];
  for(const [name,tab,subtab,selector] of [
    ['Hoje','inicio','resumo','.cashier-today'],
    ['Vendas','operacao','pedidos','.orders-workspace'],
    ['Caixa','financeiro','turno_atual','.orders-workspace'],
    ['Relatorios','relatorios','visao_geral','#reports-overview-heading'],
    ['Entregas','operacao','entregas','.cashier-content'],
  ]) {
    await page.evaluate(([tab,subtab])=>{sessionStorage.setItem('koma_active_tab',tab);sessionStorage.setItem('koma_active_subtab',subtab);},[tab,subtab]);
    await page.reload();
    await page.locator(selector).first().waitFor({state:'visible'});
    if(dir){await page.waitForTimeout(200);await page.screenshot({path:`${dir}/${info.project.name}-${name}.png`,animations:'disabled'});}
    const box=await page.locator(selector).first().boundingBox();
    if(name!=='Entregas' && box) edges.push(box.x);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth)+1);
  }
  console.log(info.project.name, edges);
  expect(Math.max(...edges)-Math.min(...edges)).toBeLessThanOrEqual(4);
});
