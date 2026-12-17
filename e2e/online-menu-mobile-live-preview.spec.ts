import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const width of [320, 390]) {
  test(`prévia real em ${width}px acompanha mudanças sem publicar e recarrega catálogo`, async ({page}) => {
    await page.setViewportSize({width, height: 720});
    await mockCashierBackend(page);
    await seedCashierSession(page);
    const profile = {id: 99, nome: 'Cozinha de QA', slug: 'cozinha-qa', cor_primaria:'#ec4899', banner_url:'/qa-banner.webp', socials:{whatsapp:'85999999999'}};
    const assetCalls: string[] = [];
    let loaded=0, published=0, name='Prato da casa';
    let changeCatalog: (()=>void) | undefined;
    await page.routeWebSocket(/\/ws\//, socket => {
      if (socket.url().includes('/ws/cliente') && socket.url().includes('99')) {
        changeCatalog = () => socket.send(JSON.stringify({event:'catalog_updated'}));
      }
      socket.onMessage(() => {});
    });
    await page.route('**/api/cardapio-digital/assets/*', async r => {
      assetCalls.push(r.request().method() + ' ' + new URL(r.request().url()).pathname.split('/').at(-1));
      await r.fulfill({json:{logo_url:'/qa-logo.webp',banner_url:''}});
    });
    await page.route('**/api/cardapio-digital/config', async r => {
      if(r.request().method()==='PUT') published++;
      await r.fulfill({json:{...profile,...(r.request().method()==='PUT'?r.request().postDataJSON():{})}});
    });
    await page.route('**/api/cardapio-digital/public?*', async r => {
      expect(new URL(r.request().url()).searchParams.get('restaurante_id')).toBe('99');
      expect(r.request().headers().authorization).toBeUndefined();
      loaded++;
      await r.fulfill({json:{restaurante:{...profile,aceitando_pedidos:true},categorias:[{id:1,nome:'Almoço'}],produtos:[{id:9901,nome:name,preco:19.9,categoria_id:1}] }});
    });
    await page.goto('/?view=caixa&go=online_perfil');
    const input=page.getByPlaceholder('Ex.: Pizzeria Bella Italia');
    await expect(input).toHaveValue(profile.nome);
    expect(loaded).toBe(0);
    const button=page.getByRole('button',{name:'Prévia',exact:true});
    await button.click();
    const dialog=page.getByRole('dialog',{name:'Prévia do cardápio'});
    await expect(dialog.locator('.km-store-name')).toHaveText(profile.nome);
    await expect(dialog.locator('.km-product-grid')).toContainText('Prato da casa');
    await expect(dialog.locator('.km-product-grid')).toContainText(/19,90/);
    await expect.poll(()=>Boolean(changeCatalog)).toBe(true);
    const beforeRefresh = loaded;
    name='Prato atualizado';changeCatalog?.();
    await expect(dialog.locator('.km-product-grid')).toContainText('Prato atualizado');
    expect(loaded).toBe(beforeRefresh + 1);
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await input.fill('Nome em edição');
    await button.click();
    await expect(dialog.locator('.km-store-name')).toHaveText('Nome em edição');
    await dialog.getByRole('button',{name:'Fechar prévia'}).click();
    await expect(input).toHaveValue('Nome em edição');
    await expect(button).toHaveAttribute('aria-expanded','false');
    expect(published).toBe(0);
    if (width === 390) {
      const logo=page.locator('#online-menu-brand-section input[type=file]').first();
      await logo.setInputFiles({name:'logo.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#afa"/></svg>')});
      await expect(page.getByText('Use PNG, JPG ou WEBP.',{exact:true})).toBeVisible();
      expect(assetCalls).toEqual([]);
      const png = await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=64;canvas.height=64;return canvas.toDataURL('image/png').split(',')[1];});
      await logo.setInputFiles({name:'logo.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
      await expect.poll(()=>assetCalls).toEqual(['POST logo']);
      await page.getByRole('button',{name:'Remover banner',exact:true}).click();
      await expect.poll(()=>assetCalls).toEqual(['POST logo','DELETE banner']);
      await expect(input).toHaveValue('Nome em edição');
    }
    await page.getByRole('button',{name:'Salvar e publicar',exact:true}).click();
    await expect.poll(()=>published).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
  });
}
