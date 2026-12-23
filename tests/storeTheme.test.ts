import test from 'node:test';
import assert from 'node:assert/strict';
import { readStoreTheme, storeTokens } from '../src/cardapio/theme/storeTheme';
import { getContrastRatio } from '../src/cardapio/theme/komaMenuTheme';

test('identidade por loja mantém contraste AA sem contaminar o cache de outra loja', () => {
  const colors = ['#fffacd', '#080912', '#ff0055', '#777777', '#ffffff', '#000000'];
  for (const mode of ['dark', 'light'] as const) for (const primary of colors) for (const bg of colors) {
    const { vars } = storeTokens(primary, mode, bg, readStoreTheme({ raio: 24, fonte: 'serif' }));
    for (const [text, surface] of [['ink', 'page'], ['ink', 'card'], ['on-accent', 'accent'], ['on-accent', 'accent-hover']]) {
      assert.ok(getContrastRatio(vars['--km-' + text], vars['--km-' + surface]) >= 4.5, [primary, bg, mode, text].join(' '));
    }
    assert.equal(storeTokens(primary, mode).vars['--km-radius'], '16px');
  }
  assert.deepEqual(readStoreTheme(JSON.parse('{"fonte":"url(x)","raio":999,"capa":"video"}')), readStoreTheme());
});
