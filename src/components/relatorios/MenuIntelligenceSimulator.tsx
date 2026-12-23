import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Link2 } from 'lucide-react';
import { menuMoney, simulationMoneyInput, simulationQuantityInput, type MenuProduct, type MenuReport, type MenuSimulationInput, type MenuSimulationResult } from '../../domain/menuIntelligence';
import { resolveProductCostMetrics } from './MenuProductDetail';

type Values = { price: string; cost: string; qty: string; newPrice: string; newCost: string; variable: string; spend: string; low: string; middle: string; high: string };
function baseline(product?: MenuProduct): Values {
  const costInfo = product ? resolveProductCostMetrics(product) : null;
  const price = product && product.unidades_cobertas && product.valor_coberto != null ? product.valor_coberto / product.unidades_cobertas : product?.preco_cardapio;
  const qty = product?.unidades_cobertas || product?.unidades || 0;
  const knownCostStr = costInfo?.hasKnownCost && costInfo.unitCost != null ? costInfo.unitCost.toFixed(2) : '';
  return { price: price?.toFixed(2) || '', cost: knownCostStr, qty: String(qty),
    newPrice: price?.toFixed(2) || '', newCost: knownCostStr, variable: '0', spend: '0',
    low: String(qty), middle: String(qty), high: String(qty) };
}
const fields: { key: keyof Values; label: string; money?: boolean }[] = [
  { key: 'price', label: 'Preço de referência (R$)', money: true },
  { key: 'cost', label: 'Custo de referência (R$)', money: true },
  { key: 'qty', label: 'Unidades de referência' },
  { key: 'newPrice', label: 'Preço proposto (R$)', money: true },
  { key: 'newCost', label: 'Custo proposto (R$)', money: true },
  { key: 'variable', label: 'Outras despesas variáveis por unidade (R$)', money: true },
  { key: 'spend', label: 'Gasto adicional da ação (R$)', money: true },
];

export function MenuIntelligenceSimulator({ report, apiBaseUrl, authHeaders, initialProductId, onEditRecipe }: {
  report: MenuReport;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  initialProductId: string;
  onEditRecipe?: (productId: string) => void;
}) {
  const initialProduct = report.produtos.find(p => p.produto_id === initialProductId);
  const [productId, setProductId] = useState(initialProduct?.produto_id || '');
  const [values, setValues] = useState<Values>(() => baseline(initialProduct));
  const [result, setResult] = useState<MenuSimulationResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const invalidate = () => { request.current?.abort(); setResult(null); setError(''); setBusy(false); };
  const update = (key: keyof Values, value: string) => { invalidate(); setValues(prev => ({ ...prev, [key]: value })); };
  const choose = (id: string) => { invalidate(); setProductId(id); setValues(baseline(report.produtos.find(p => p.produto_id === id))); };
  const selectedProduct = report.produtos.find(p => p.produto_id === productId);
  const selectedCost = selectedProduct ? resolveProductCostMetrics(selectedProduct) : null;
  const submit = async (event: FormEvent) => {
    event.preventDefault(); invalidate();
    const price = simulationMoneyInput(values.price), cost = simulationMoneyInput(values.cost), newPrice = simulationMoneyInput(values.newPrice), newCost = simulationMoneyInput(values.newCost);
    const variable = simulationMoneyInput(values.variable), spend = simulationMoneyInput(values.spend);
    const qty = simulationQuantityInput(values.qty), low = simulationQuantityInput(values.low), middle = simulationQuantityInput(values.middle), high = simulationQuantityInput(values.high);
    if ([price, cost, newPrice, newCost, variable, spend, qty, low, middle, high].some(v => v == null)) {
      setError('Informe valores de 0 a 1.000.000, dinheiro com até duas casas decimais e quantidades inteiras. Custo desconhecido precisa ser informado como hipótese.'); return;
    }
    const payload: MenuSimulationInput = { preco_atual: price!, custo_atual: cost!, preco_proposto: newPrice!, custo_proposto: newCost!, despesa_variavel_unitaria: variable!, gasto_acao: spend!, quantidade_atual: qty!, quantidades: [low!, middle!, high!] };
    const controller = new AbortController(); request.current = controller; setBusy(true);
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
    try {
      const response = await fetch(`${apiBaseUrl}/relatorios/inteligencia-cardapio/simulacoes`, {
        method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
      });
      if (!response.ok) throw new Error(response.status === 403 ? 'Este acesso não permite calcular relatórios avançados.' : 'Não foi possível calcular. Confira os dados e tente novamente.');
      const next: MenuSimulationResult = await response.json();
      if (!controller.signal.aborted) setResult(next);
    } catch (err) {
      if (timedOut) setError('O cálculo demorou mais que o esperado. Tente novamente.');
      else if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Não foi possível calcular.');
    } finally {
      window.clearTimeout(timer);
      if (!controller.signal.aborted || timedOut) setBusy(false);
    }
  };
  return <div className="space-y-5">
    <div className="rounded-2xl border border-koma-border bg-koma-panel p-4 text-xs text-koma-muted">
      <strong className="text-koma-foreground">Simulação de margem teórica hipotética</strong>
      <p className="mt-2">Compara cenários teóricos de preço e custo sem alterar o catálogo nem o CMV histórico. Valores preenchidos na seleção usam o preço das unidades cobertas e o custo atual da ficha técnica; quando não há ficha com custo, o campo fica em branco para evitar assumir R$ 0,00 ou margem 100%.</p>
      <p className="mt-2">Não é lucro: impostos, taxas, adicionais e despesas fixas não informados ficam fora. Ao editar os dados, o resultado anterior é descartado.</p>
    </div>
    {selectedProduct && selectedCost && !selectedCost.hasKnownCost && (
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-semibold"
        style={{
          background: 'var(--koma-warning-bg)',
          borderColor: 'var(--koma-warning-border)',
          color: 'var(--koma-warning-text)',
        }}
      >
        <span className="inline-flex items-center gap-2">
          <AlertTriangle size={15} aria-hidden="true" />
          {selectedProduct.nome}: Sem custo cadastrado na ficha técnica. Preencha a ficha ou informe uma hipótese manual abaixo.
        </span>
        {onEditRecipe && (
          <button
            type="button"
            onClick={() => onEditRecipe(selectedProduct.produto_id)}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-current/30 bg-koma-panel px-3 text-xs font-bold text-koma-foreground hover:bg-koma-raised"
          >
            <Link2 size={13} aria-hidden="true" /> Preencher ficha
          </button>
        )}
      </div>
    )}
    <form onSubmit={submit} className="space-y-5">
      <label className="block text-sm font-semibold text-koma-foreground">Produto de referência
        <select value={productId} onChange={e => choose(e.target.value)} className="mt-2 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input p-3 text-sm">
          <option value="">Hipótese manual</option>
          {report.produtos.map(p => {
            const c = resolveProductCostMetrics(p);
            return (
              <option key={p.produto_id} value={p.produto_id}>
                {p.nome}{!c.hasKnownCost ? ' · Sem custo cadastrado' : ''}
              </option>
            );
          })}
        </select>
      </label>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">{fields.map(({ key, label, money }) => <label key={key} className="text-xs font-semibold text-koma-foreground">{label}
        <input value={values[key]} onChange={e => update(key, e.target.value)} inputMode={money ? 'decimal' : 'numeric'} required maxLength={16} placeholder={key === 'cost' || key === 'newCost' ? 'Informe ou preencha a ficha' : undefined} className="mt-2 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input p-3 text-sm font-normal tabular-nums" />
      </label>)}</div>
      <fieldset className="rounded-2xl border border-koma-border p-4"><legend className="px-2 text-sm font-semibold text-koma-foreground">Volumes hipotéticos para comparar</legend>
        <p className="mb-3 text-xs text-koma-muted">Edite os três volumes. Todos começam no volume de referência; nenhuma reação dos clientes é prevista.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{([{ key: 'low', label: 'Cenário conservador (unidades)' }, { key: 'middle', label: 'Cenário intermediário (unidades)' }, { key: 'high', label: 'Cenário otimista (unidades)' }] as const).map(f => <label key={f.key} className="text-xs text-koma-foreground">{f.label}<input value={values[f.key]} onChange={e => update(f.key, e.target.value)} inputMode="numeric" required maxLength={7} className="mt-2 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input p-3 tabular-nums" /></label>)}</div>
      </fieldset>
      {error && <p role="alert" className="text-sm font-semibold" style={{ color: 'var(--koma-danger-text)' }}>{error}</p>}
      <button type="submit" disabled={busy} className="min-h-11 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60" style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}>{busy ? 'Calculando…' : 'Calcular cenários'}</button>
    </form>
    {result && <section aria-label="Resultado da simulação" className="space-y-4 rounded-2xl border border-koma-border bg-koma-panel p-5 tabular-nums" aria-live="polite">
      <h3 className="text-base font-semibold text-koma-foreground">Resultado hipotético</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[
        ['Margem por unidade: antes → proposta', `${menuMoney(result.margem_atual)} → ${menuMoney(result.margem_proposta)}`],
        ['Contribuição de referência', menuMoney(result.contribuicao_referencia)],
        ['Unidades para preservar a contribuição', result.unidades_para_preservar ?? 'Não calculável'],
      ].map(([label, value]) => <div key={label} className="rounded-xl bg-koma-raised p-4"><p className="text-xs text-koma-muted">{label}</p><strong className="mt-2 block text-lg text-koma-foreground">{value}</strong></div>)}</div>
      {result.vendas_que_pode_perder != null && <p className="text-sm text-koma-foreground">{result.vendas_adicionais_necessarias ? `Precisa de ${result.vendas_adicionais_necessarias} vendas adicionais para preservar a contribuição.` : `Pode perder até ${result.vendas_que_pode_perder} vendas inteiras sob estes custos.`} Para superar: {result.unidades_para_superar} unidades.</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{result.cenarios.map((c, index) => <div key={index} className="rounded-xl border border-koma-border p-4 text-sm text-koma-foreground"><strong>{['Conservador', 'Intermediário', 'Otimista'][index]}</strong><p className="mt-2">{c.quantidade} unidades · {menuMoney(c.contribuicao)}</p><p className="text-xs text-koma-muted">Diferença: {menuMoney(c.diferenca)}</p></div>)}</div>
      {result.avisos.map(w => <p key={w} className="text-xs text-koma-muted">{w}</p>)}
    </section>}
  </div>;
}
