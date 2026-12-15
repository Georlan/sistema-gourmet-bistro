import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveProductCostMetrics } from '../src/components/relatorios/MenuProductDetail';

const readRepo = (relPath: string) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

test('resolveProductCostMetrics never treats missing or zero cost as R$ 0,00 or 100% margin', () => {
  for (const rawCost of [null, undefined, 0, -5, Number.NaN]) {
    const metrics = resolveProductCostMetrics({
      preco_cardapio: 25,
      custo_unitario: rawCost as number | null,
      margem_unitaria_cardapio: 25,
      margem_pct_cardapio: 100,
    });
    assert.equal(metrics.hasKnownCost, false);
    assert.equal(metrics.unitCost, null);
    assert.equal(metrics.theoreticalMargin, null);
    assert.equal(metrics.theoreticalMarginPct, null);
    assert.equal(metrics.theoreticalCmvPct, null);
  }

  const known = resolveProductCostMetrics({
    preco_cardapio: 42,
    custo_unitario: 3.6,
    margem_unitaria_cardapio: 38.4,
    margem_pct_cardapio: 91.4,
  });
  assert.equal(known.hasKnownCost, true);
  assert.equal(known.unitCost, 3.6);
  assert.equal(known.theoreticalMargin, 38.4);
  assert.equal(known.theoreticalMarginPct, 91.4);
  assert.ok(known.theoreticalCmvPct != null && Math.abs(known.theoreticalCmvPct - 8.5714) < 0.01);
});

test('componentes de ficha, cardápio e promoções seguem contrato visual e regras B3/B8', () => {
  const files = [
    'src/components/estoque/FichaTecnicaModal.tsx',
    'src/components/relatorios/RelatoriosCardapioTab.tsx',
    'src/components/relatorios/MenuIntelligenceMatrix.tsx',
    'src/components/relatorios/MenuIntelligenceSimulator.tsx',
    'src/components/relatorios/MenuProductDetail.tsx',
    'src/components/cardapio/CardapioDiarioEditor.tsx',
    'src/components/cardapio/PromotionsSettings.tsx',
  ];

  for (const file of files) {
    const src = readRepo(file);
    assert.doesNotMatch(src, /backdrop-blur/, `${file} não deve usar backdrop-blur`);
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}]/u, `${file} não deve usar emojis`);
  }

  const relatoriosTab = readRepo('src/components/relatorios/RelatoriosCardapioTab.tsx');
  assert.match(relatoriosTab, /Sem custo cadastrado/);
  assert.match(relatoriosTab, /Preencher ficha/);
  assert.match(relatoriosTab, /CMV e resultado do período/);
  assert.match(relatoriosTab, /Margem teórica/);
  assert.match(relatoriosTab, /<FichaTecnicaModal/);

  const fichaModal = readRepo('src/components/estoque/FichaTecnicaModal.tsx');
  assert.match(fichaModal, /Sem custo cadastrado/);
  assert.match(fichaModal, /Margem teórica estimada pela ficha/);
  assert.match(fichaModal, /initialProductId/);

  const dailyEditor = readRepo('src/components/cardapio/CardapioDiarioEditor.tsx');
  assert.match(dailyEditor, /Disponibilizar todas de/);
  assert.match(dailyEditor, /Pausar todas de/);

  const promoSettings = readRepo('src/components/cardapio/PromotionsSettings.tsx');
  assert.match(promoSettings, /Vigência contínua/);
  assert.match(promoSettings, /Produto pausado no catálogo/);
  assert.match(promoSettings, /O encerramento da campanha precisa ser posterior ao início programado/);
});
