import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('Estoque Lotes/Perdas e Produção mantêm formulário único sob demanda sem cards competindo', () => {
  const lotes = read('src/components/estoque/EstoqueLotesPerdasTab.tsx');
  assert.match(lotes, /type ActiveComposer = 'compra' \| 'perda' \| null/);
  assert.match(lotes, /activeComposer === 'compra'/);
  assert.match(lotes, /activeComposer === 'perda'/);
  assert.match(lotes, /status === 'recebido_parcial'/);
  assert.doesNotMatch(lotes, /backdrop-blur/);

  const producao = read('src/components/estoque/EstoqueProducaoTab.tsx');
  assert.match(producao, /type ActivePanel = 'executar' \| 'subreceita' \| 'buffet' \| null/);
  assert.match(producao, /activePanel === 'executar'/);
  assert.match(producao, /activePanel === 'subreceita'/);
  assert.match(producao, /activePanel === 'buffet'/);
  assert.doesNotMatch(producao, /backdrop-blur/);
});

test('Conciliação financeira por período separa fechamento de turno do Caixa e não duplica DRE', () => {
  const recebimentos = read('src/components/relatorios/RelatorioFinanceiroTab.tsx');
  assert.match(recebimentos, /CONCILIAÇÃO FINANCEIRA POR PERÍODO/);
  assert.match(recebimentos, /Fechamento de turno/);
  assert.match(recebimentos, /DRE Gerencial/);
  assert.doesNotMatch(recebimentos, /Receita Bruta de Vendas|Lucro Líquido Gerencial/);

  const gestao = read('src/components/relatorios/FinanceiroGestaoTab.tsx');
  assert.match(gestao, /separado do fechamento de turno do Caixa/i);
  assert.match(gestao, /showComposer/);
});

test('CRM, Cupons e Campanhas exibem estados claros sem disparo real e preservam tokens claros/escuros', () => {
  const cupons = read('src/components/clientes/CuponsTab.tsx');
  assert.match(cupons, /type CouponStatusFilter = 'todos' \| 'ativos' \| 'pausados'/);
  assert.match(cupons, /label: 'Pausado'/);
  assert.match(cupons, /label: 'Ativo'/);
  assert.match(cupons, /label: 'Expirado'/);

  const campanhas = read('src/components/caixa/customers/CustomerCampaignsWorkspace.tsx');
  assert.match(campanhas, /Envio KÔMA autorizado neste ambiente/);
  assert.match(campanhas, /Envio KÔMA pausado · apenas ambiente autorizado/);
  assert.match(campanhas, /sem disparo automático/);

  const clientes = read('src/components/caixa/customers/CashierCustomers.tsx');
  assert.match(clientes, /Resumo de segmentos e fidelidade/);
});
