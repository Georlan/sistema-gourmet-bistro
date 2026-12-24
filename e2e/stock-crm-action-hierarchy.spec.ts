import { test, expect, type Locator, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function start(page: Page, theme: 'light'|'dark') {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(theme => localStorage.setItem('@koma:theme',theme),theme);
  await page.route('https://fonts.googleapis.com/**', route=>route.fulfill({contentType:'text/css',body:''}));
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme',theme);
}
async function section(page: Page, label: RegExp) {
  if (!(await page.locator('.cashier-sidebar:visible').count())) {
    const full = page.getByRole('button', {name:'Abrir menu completo',exact:true});
    if(await full.isVisible())await full.click();
    else await page.getByRole('button',{name:'Abrir menu principal',exact:true}).click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button',{name:label}).click();
}
async function visual(button: Locator, primary: boolean) {
  await expect(button).toBeVisible();
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ratio:1});
  // Wait for the real entry animation to settle before checking its final touch target.
  await expect.poll(async()=> (await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  if(primary)await expect.poll(()=>button.evaluate(el=>{
    const probe=document.createElement('span');probe.style.position='absolute';probe.style.backgroundColor=el.matches(':hover')?'var(--koma-action-hover)':'var(--koma-action-bg)';el.appendChild(probe);
    try{return getComputedStyle(el).backgroundColor===getComputedStyle(probe).backgroundColor;}finally{probe.remove();}
  })).toBe(true);
  const style = await button.evaluate(el=>{
    const css=getComputedStyle(el), probe=document.createElement('span');probe.style.position='absolute';
    probe.style.backgroundColor='var(--koma-action-bg)'; probe.style.color='var(--koma-action-text)';
    el.appendChild(probe); const bg=getComputedStyle(probe).backgroundColor,text=getComputedStyle(probe).color;
    probe.style.backgroundColor='var(--koma-action-hover)';const hoverBg=getComputedStyle(probe).backgroundColor;probe.remove();
    const bounds=el.getBoundingClientRect();
    const icon=el.querySelector('svg')?.getBoundingClientRect();
    return {bg:css.backgroundColor,text:css.color,expectedBg:bg,expectedHoverBg:hoverBg,hovered:el.matches(':hover'),expectedText:text,display:css.display,align:css.alignItems,
      height:bounds.height,width:bounds.width,iconOffset:icon?Math.abs((icon.y+icon.height/2)-(bounds.y+bounds.height/2)):null};
  });
  if(primary){expect(style.bg).toBe(style.hovered?style.expectedHoverBg:style.expectedBg);expect(style.text).toBe(style.expectedText);}
  else expect(style.bg).not.toBe(style.expectedBg);
  expect(style.height).toBeGreaterThanOrEqual(44);
  expect(style.width).toBeGreaterThanOrEqual(44);
  if(style.iconOffset!==null) {expect(style.display).toMatch(/flex/);expect(style.align).toBe('center');expect(style.iconOffset).toBeLessThanOrEqual(2);}
  if(primary){
    const disabled=await button.evaluate(el=>{const native=el as HTMLButtonElement; native.disabled=true; try{const style=getComputedStyle(native);return {cursor:style.cursor,opacity:Number(style.opacity),bg:style.backgroundColor};}finally{native.disabled=false;}});
    expect(disabled.cursor).toBe('not-allowed');expect(disabled.opacity).toBeLessThan(1);expect(disabled.bg).toBe(style.expectedBg);
  }
}
for(const theme of ['light','dark'] as const){
  test(`estoque · ações sólidas e ficha alinhada · ${theme}`,async({page},info)=>{
    await start(page,theme);await section(page,/^Estoque & compras/i);
    // The data-backed row distinguishes the toolbar from the transient empty branch.
    await expect(page.getByRole('region',{name:'Ingredientes em estoque'})).toContainText('Arroz arbóreo');
    const ingredient=page.getByRole('button',{name:'Novo ingrediente',exact:true});
    await expect(ingredient).toBeVisible({timeout:15000});
    await ingredient.scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath('estoque.png')});
    const edit=page.getByRole('button',{name:'Editar fichas',exact:true});
    await visual(ingredient,true);await visual(edit,false);
    await page.screenshot({path:info.outputPath('ficha-editar.png')});
    await visual(page.getByRole('button',{name:'Importar NF-e',exact:true}),false);
    await ingredient.click();await expect(page.getByText('Cadastrar Novo Ingrediente',{exact:true})).toBeVisible();
    await visual(page.getByRole('button',{name:'Criar Ingrediente'}),true);
    await page.screenshot({path:info.outputPath('ingrediente-modal.png')});
    await page.getByRole('button',{name:'Cancelar',exact:true}).click();
    await edit.click();await expect(page.getByText('Fichas técnicas universais',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Fechar fichas técnicas'}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  });
  test(`clientes · ação sólida e formulário consistente · ${theme}`,async({page},info)=>{
    await start(page,theme);await section(page,/^Relacionamento/i);
    const create=page.getByRole('button',{name:'Novo cliente',exact:true});
    await expect(create).toBeVisible({timeout:15000});
    await page.screenshot({path:info.outputPath('clientes-oportunidades.png')});
    await visual(create,true);
    await create.click();await expect(page.getByText('Cadastrar Novo Cliente',{exact:true})).toBeVisible();
    const modal=page.locator('.cashier-customer-modal').filter({hasText:'Cadastrar Novo Cliente'});
    const submit=modal.getByRole('button',{name:'Salvar',exact:true});
    await visual(submit,true);
    await visual(modal.getByRole('button',{name:'Cancelar',exact:true}),false);
    await page.screenshot({path:info.outputPath('cliente-modal.png')});
    await modal.getByRole('button',{name:'Cancelar',exact:true}).click();
    await page.locator('#clientes-subtab-clientes:visible').click();
    await expect(create).toBeVisible();await visual(create,true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:info.outputPath('clientes-lista.png')});
  });
}

for(const theme of ['light','dark'] as const){
  test(`estoque vazio · mantém criação e importação distintas · ${theme}`,async({page},info)=>{
    await start(page,theme);
    await page.route('**/estoque/insumos',route=>route.fulfill({json:[]}));
    await section(page,/^Estoque & compras/i);
    await expect(page.getByText('Cadastre os ingredientes da operação',{exact:true})).toBeVisible();
    const create=page.getByRole('button',{name:'Novo ingrediente',exact:true});
    await expect(create).toHaveCount(1);await visual(create,true);
    await visual(page.getByRole('button',{name:'Importar NF-e',exact:true}),false);
    await page.screenshot({path:info.outputPath('estoque-vazio.png')});
    await create.click();await expect(page.getByText('Cadastrar Novo Ingrediente',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Cancelar',exact:true}).click();
    await expect(create).toBeVisible();
  });
}
