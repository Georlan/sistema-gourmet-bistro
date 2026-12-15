import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChefHat, ChevronDown, Play, Plus, RefreshCw, Scale, X } from 'lucide-react';
import type { B8BuffetLote, B8OrdemProducao, B8SubReceita } from '../../contracts/b8Contracts';
import type { Insumo } from '../../types';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

interface EstoqueProducaoTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  insumos: Insumo[];
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  onChanged: () => void;
}

type ActivePanel = 'executar' | 'subreceita' | 'buffet' | null;

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function EstoqueProducaoTab({
  apiBaseUrl,
  authHeaders,
  insumos,
  showToast,
  onChanged,
}: EstoqueProducaoTabProps) {
  const [subReceitas, setSubReceitas] = useState<B8SubReceita[]>([]);
  const [ordens, setOrdens] = useState<B8OrdemProducao[]>([]);
  const [buffet, setBuffet] = useState<B8BuffetLote[]>([]);
  const [loading, setLoading] = useState(true);
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);

  // Nova sub-receita
  const [srNome, setSrNome] = useState('');
  const [srUnidade, setSrUnidade] = useState('kg');
  const [srRendimento, setSrRendimento] = useState('1');
  const [srInsumoSaidaId, setSrInsumoSaidaId] = useState('');
  const [srIngredientes, setSrIngredientes] = useState<Array<{ insumo_id: string; quantidade: string; perda_tecnica_pct: string }>>([]);

  // Executar ordem de produção
  const [opSubId, setOpSubId] = useState('');
  const [opPlanejada, setOpPlanejada] = useState('1');
  const [opProduzida, setOpProduzida] = useState('1');
  const [opPerda, setOpPerda] = useState('0');
  const [opValidade, setOpValidade] = useState('');

  // Buffet
  const [bfData, setBfData] = useState(todayIso);
  const [bfNome, setBfNome] = useState('');
  const [bfProd, setBfProd] = useState('');
  const [bfRep, setBfRep] = useState('0');
  const [bfSobra, setBfSobra] = useState('0');
  const [bfDesc, setBfDesc] = useState('0');
  const [bfCusto, setBfCusto] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [srRes, opRes, bfRes] = await Promise.all([
        fetch(`${apiBaseUrl}/b8/supply/sub-receitas`, { headers: authHeaders }),
        fetch(`${apiBaseUrl}/b8/supply/ordens-producao`, { headers: authHeaders }),
        fetch(`${apiBaseUrl}/b8/supply/buffet-lotes`, { headers: authHeaders }),
      ]);
      if (srRes.ok) {
        const list = await srRes.json();
        const arr: B8SubReceita[] = Array.isArray(list) ? list : [];
        setSubReceitas(arr);
        if (!opSubId && arr[0]?.id) setOpSubId(arr[0].id);
      }
      if (opRes.ok) {
        const list = await opRes.json();
        setOrdens(Array.isArray(list) ? list : []);
      }
      if (bfRes.ok) {
        const list = await bfRes.json();
        setBuffet(Array.isArray(list) ? list : []);
      }
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, authHeaders, opSubId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (srIngredientes.length === 0 && insumos[0]?.id) {
      setSrIngredientes([{ insumo_id: insumos[0].id, quantidade: '1', perda_tecnica_pct: '0' }]);
    }
  }, [insumos, srIngredientes.length]);

  const avgYieldPct = useMemo(() => {
    const valid = ordens.filter((o) => o.rendimento_pct !== null && Number.isFinite(o.rendimento_pct));
    if (!valid.length) return null;
    const sum = valid.reduce((acc, o) => acc + Number(o.rendimento_pct || 0), 0);
    return Math.round(sum / valid.length);
  }, [ordens]);

  const handleCreateSubReceita = async (e: React.FormEvent) => {
    e.preventDefault();
    const validIngs = srIngredientes
      .filter((i) => i.insumo_id && Number(i.quantidade) > 0)
      .map((i) => ({
        insumo_id: i.insumo_id,
        quantidade: Number(i.quantidade),
        unidade_medida: insumos.find((ins) => ins.id === i.insumo_id)?.unidade_medida || 'un',
        perda_tecnica_pct: Number(i.perda_tecnica_pct) || 0,
      }));
    if (!srNome.trim() || validIngs.length === 0 || Number(srRendimento) <= 0) {
      showToast('Informe nome, rendimento esperado e ao menos um ingrediente.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/sub-receitas`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nome: srNome.trim(),
        unidade_rendimento: srUnidade,
        rendimento_esperado: Number(srRendimento),
        insumo_saida_id: srInsumoSaidaId || null,
        ingredientes: validIngs,
      }),
    });
    if (res.ok) {
      setSrNome('');
      setActivePanel(null);
      showToast('Sub-receita criada.', 'success');
      await loadAll();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao criar sub-receita.', 'error');
    }
  };

  const handleExecutarOrdem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opSubId || Number(opPlanejada) <= 0 || Number(opProduzida) <= 0) {
      showToast('Informe sub-receita, quantidade planejada e quantidade efetivamente produzida.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/ordens-producao`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sub_receita_id: opSubId,
        quantidade_planejada: Number(opPlanejada),
        quantidade_produzida: Number(opProduzida),
        perda_producao: Number(opPerda) || 0,
        data_validade: opValidade || null,
      }),
    });
    if (res.ok) {
      setActivePanel(null);
      showToast('Produção executada: matéria-prima baixada e lote gerado.', 'success');
      await loadAll();
      onChanged();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao executar ordem de produção.', 'error');
    }
  };

  const handleRegistrarBuffet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bfNome.trim() || Number(bfProd) < 0) {
      showToast('Informe o nome da preparação do buffet.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/buffet-lotes`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data_operacional: bfData,
        nome_preparacao: bfNome.trim(),
        unidade_medida: 'kg',
        quantidade_produzida: Number(bfProd) || 0,
        quantidade_reposicao: Number(bfRep) || 0,
        sobra: Number(bfSobra) || 0,
        descarte: Number(bfDesc) || 0,
        custo_lote: bfCusto ? Number(bfCusto) : null,
      }),
    });
    if (res.ok) {
      setBfNome('');
      setBfProd('');
      setBfRep('0');
      setBfSobra('0');
      setBfDesc('0');
      setBfCusto('');
      setActivePanel(null);
      showToast('Lote de buffet registrado.', 'success');
      await loadAll();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao registrar lote de buffet.', 'error');
    }
  };

  const primaryAction = subReceitas.length > 0 ? 'executar' : 'subreceita';

  return (
    <div className="space-y-4 text-left animate-fade-in">
      {/* Cabeçalho com 1 ação primária forte no topo */}
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-sm font-bold text-koma-foreground">Produção Interna, Sub-receitas e Buffet</h3>
            <p className="mt-0.5 text-xs text-koma-muted">
              Controle preparo prévio, rendimento real e lotes por peso sem duplicar CMV.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {primaryAction === 'executar' ? (
              <button
                type="button"
                onClick={() => setActivePanel((cur) => (cur === 'executar' ? null : 'executar'))}
                className="koma-btn-success inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
              >
                <Play size={14} aria-hidden="true" />
                <span>Executar produção</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActivePanel((cur) => (cur === 'subreceita' ? null : 'subreceita'))}
                className="koma-btn-success inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
              >
                <Plus size={15} aria-hidden="true" />
                <span>Nova sub-receita</span>
              </button>
            )}
            {primaryAction === 'executar' && (
              <button
                type="button"
                onClick={() => setActivePanel((cur) => (cur === 'subreceita' ? null : 'subreceita'))}
                className="koma-btn-secondary inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
              >
                <ChefHat size={14} aria-hidden="true" />
                <span>Nova sub-receita</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActivePanel((cur) => (cur === 'buffet' ? null : 'buffet'))}
              className="koma-btn-secondary inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <Scale size={14} aria-hidden="true" />
              <span>Lote de buffet</span>
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              aria-label="Atualizar produção"
              className="koma-btn-secondary inline-flex min-h-10 min-w-10 items-center justify-center rounded-xl px-2.5 py-2 text-xs font-semibold"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 border-t border-koma-border pt-3 text-xs">
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Sub-receitas</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">{subReceitas.length}</strong>
          </div>
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Rendimento médio</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">
              {avgYieldPct !== null ? `${avgYieldPct}%` : '—'}
            </strong>
          </div>
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Lotes buffet</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">{buffet.length}</strong>
          </div>
        </div>
      </section>

      {/* Apenas 1 formulário sob demanda por vez */}
      {activePanel === 'executar' && subReceitas.length > 0 && (
        <form onSubmit={handleExecutarOrdem} className="space-y-3 rounded-2xl border border-emerald-500/35 bg-koma-panel p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-koma-foreground">
              <Play size={14} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              Executar Ordem de Produção
            </h4>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              aria-label="Fechar ordem de produção"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
            >
              <X size={15} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 sm:items-end">
            <label className="lg:col-span-2">
              <span className="mb-1 block text-[10px] font-bold uppercase text-koma-muted">Sub-receita</span>
              <select value={opSubId} onChange={(e) => setOpSubId(e.target.value)} className="koma-toolbar__select w-full max-w-none">
                {subReceitas.map((sr) => (
                  <option key={sr.id} value={sr.id}>
                    {sr.nome} ({sr.rendimento_esperado} {sr.unidade_rendimento})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase text-koma-muted">Planejado</span>
              <input type="number" step="0.01" min="0.01" value={opPlanejada} onChange={(e) => setOpPlanejada(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase text-koma-muted">Produzido real *</span>
              <input type="number" step="0.01" min="0.01" value={opProduzida} onChange={(e) => setOpProduzida(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase text-koma-muted">Validade lote</span>
              <input type="date" value={opValidade} onChange={(e) => setOpValidade(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setActivePanel(null)} className="koma-btn-secondary inline-flex min-h-10 items-center rounded-xl px-3.5 text-xs font-semibold">
              Cancelar
            </button>
            <button type="submit" className="koma-btn-success inline-flex min-h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold">
              <Play size={13} aria-hidden="true" /> Confirmar produção
            </button>
          </div>
        </form>
      )}

      {activePanel === 'subreceita' && (
        <form onSubmit={handleCreateSubReceita} className="space-y-3 rounded-2xl border border-emerald-500/35 bg-koma-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-koma-foreground">
              <ChefHat size={14} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              Nova Sub-receita
            </h4>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              aria-label="Fechar sub-receita"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
            >
              <X size={15} />
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input placeholder="Nome (ex.: Molho da casa)" value={srNome} onChange={(e) => setSrNome(e.target.value)} className="min-h-10 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground" />
            <div className="flex gap-2">
              <input type="number" step="0.01" min="0.01" placeholder="Rendimento" value={srRendimento} onChange={(e) => setSrRendimento(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
              <select value={srUnidade} onChange={(e) => setSrUnidade(e.target.value)} className="koma-toolbar__select w-24">
                <option value="kg">kg</option>
                <option value="L">L</option>
                <option value="un">un</option>
              </select>
            </div>
            <select value={srInsumoSaidaId} onChange={(e) => setSrInsumoSaidaId(e.target.value)} className="koma-toolbar__select sm:col-span-2 max-w-none">
              <option value="">Insumo de saída (opcional para gerar lote no estoque)</option>
              {insumos.map((i) => <option key={i.id} value={i.id}>Gera lote de: {i.nome} ({i.unidade_medida})</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            {srIngredientes.map((ing, idx) => (
              <div key={idx} className="flex gap-2">
                <select
                  value={ing.insumo_id}
                  onChange={(e) => setSrIngredientes((cur) => cur.map((r, i) => i === idx ? { ...r, insumo_id: e.target.value } : r))}
                  className="koma-toolbar__select flex-1 max-w-none"
                >
                  {insumos.map((i) => <option key={i.id} value={i.id}>{i.nome} ({i.unidade_medida})</option>)}
                </select>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  placeholder="Qtd"
                  value={ing.quantidade}
                  onChange={(e) => setSrIngredientes((cur) => cur.map((r, i) => i === idx ? { ...r, quantidade: e.target.value } : r))}
                  className="min-h-10 w-24 rounded-xl border border-koma-border bg-koma-input px-2 font-mono text-xs text-koma-foreground"
                />
              </div>
            ))}
            <button
              type="button"
              onClick={() => insumos[0]?.id && setSrIngredientes((cur) => [...cur, { insumo_id: insumos[0].id, quantidade: '1', perda_tecnica_pct: '0' }])}
              className="min-h-9 text-xs font-semibold text-emerald-700 hover:underline dark:text-emerald-300"
            >
              + Adicionar ingrediente
            </button>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setActivePanel(null)} className="koma-btn-secondary inline-flex min-h-10 items-center rounded-xl px-3.5 text-xs font-semibold">
              Cancelar
            </button>
            <button type="submit" className="koma-btn-success inline-flex min-h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold">
              <Plus size={14} aria-hidden="true" /> Salvar sub-receita
            </button>
          </div>
        </form>
      )}

      {activePanel === 'buffet' && (
        <form onSubmit={handleRegistrarBuffet} className="space-y-3 rounded-2xl border border-koma-border bg-koma-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-koma-foreground">
              <Scale size={14} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              Lote de Buffet / Peso
            </h4>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              aria-label="Fechar lote de buffet"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
            >
              <X size={15} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Preparação</span>
              <input placeholder="Preparação (ex.: Buffet Almoço)" value={bfNome} onChange={(e) => setBfNome(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Data</span>
              <input type="date" value={bfData} onChange={(e) => setBfData(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Produzido (kg)</span>
              <input type="number" step="0.01" min="0" placeholder="Produzido (kg)" value={bfProd} onChange={(e) => setBfProd(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Reposição (kg)</span>
              <input type="number" step="0.01" min="0" placeholder="Reposição (kg)" value={bfRep} onChange={(e) => setBfRep(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Sobra (kg)</span>
              <input type="number" step="0.01" min="0" placeholder="Sobra (kg)" value={bfSobra} onChange={(e) => setBfSobra(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Descarte (kg)</span>
              <input type="number" step="0.01" min="0" placeholder="Descarte (kg)" value={bfDesc} onChange={(e) => setBfDesc(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
            <label className="space-y-1 text-xs sm:col-span-2 lg:col-span-3">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Custo total do lote (R$)</span>
              <input type="number" step="0.01" min="0" placeholder="Custo total do lote (R$)" value={bfCusto} onChange={(e) => setBfCusto(e.target.value)} className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setActivePanel(null)} className="koma-btn-secondary inline-flex min-h-10 items-center rounded-xl px-3.5 text-xs font-semibold">
              Cancelar
            </button>
            <button type="submit" className="koma-btn-success inline-flex min-h-10 items-center rounded-xl px-4 text-xs font-bold">
              Registrar lote de buffet
            </button>
          </div>
        </form>
      )}

      {/* Sub-receitas cadastradas com ação direta para produzir */}
      {subReceitas.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
          <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
            <span>Sub-receitas disponíveis</span>
            <span className="font-mono text-[11px] font-semibold text-koma-muted">{subReceitas.length}</span>
          </header>
          <div className="divide-y divide-koma-border text-xs">
            {subReceitas.map((sr) => (
              <div key={sr.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div>
                  <strong className="text-koma-foreground">{sr.nome}</strong>
                  <span className="ml-2 font-mono tabular-nums text-koma-muted">
                    Rendimento esperado: {sr.rendimento_esperado} {sr.unidade_rendimento}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOpSubId(sr.id);
                    setOpPlanejada(String(sr.rendimento_esperado || 1));
                    setOpProduzida(String(sr.rendimento_esperado || 1));
                    setActivePanel('executar');
                  }}
                  className="koma-btn-secondary inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold"
                >
                  <Play size={12} aria-hidden="true" /> Produzir
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
        <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
          <span>Ordens de Produção Executadas</span>
          <span className="font-mono text-[11px] font-semibold text-koma-muted">{ordens.length}</span>
        </header>
        {ordens.length === 0 ? (
          <p className="p-6 text-center text-xs text-koma-muted">Nenhuma ordem de produção executada ainda.</p>
        ) : (
          <div className="divide-y divide-koma-border text-xs">
            {ordens.map((op) => (
              <div key={op.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-koma-foreground">{op.sub_receita_nome || op.sub_receita_id}</strong>
                    <span className="koma-status-badge koma-badge-success">{op.status}</span>
                  </div>
                  <span className="mt-0.5 block font-mono tabular-nums text-[11px] text-koma-muted">
                    Planejado: {op.quantidade_planejada} · Produzido: <strong className="text-koma-foreground">{op.quantidade_produzida}</strong>
                    {op.rendimento_pct !== null && Number.isFinite(op.rendimento_pct) ? ` (${op.rendimento_pct}% rendimento)` : ''}
                    {op.concluida_em ? ` · ${op.concluida_em.slice(0, 10)}` : ''}
                  </span>
                </div>
                {op.custo_unitario_produzido !== null && Number.isFinite(op.custo_unitario_produzido) ? (
                  <span className="font-mono font-semibold tabular-nums text-koma-foreground">
                    {currency.format(op.custo_unitario_produzido)}/un
                    {op.custo_total_insumos !== null && Number.isFinite(op.custo_total_insumos)
                      ? ` · Total ${currency.format(op.custo_total_insumos)}`
                      : ''}
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    Sem custo cadastrado
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {buffet.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
          <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
            <span>Registros de Buffet / Peso</span>
            <span className="font-mono text-[11px] font-semibold text-koma-muted">{buffet.length}</span>
          </header>
          <div className="divide-y divide-koma-border text-xs">
            {buffet.map((b) => (
              <div key={b.id} className="space-y-1.5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-koma-foreground">{b.nome_preparacao}</strong>
                    <span className="ml-2 font-mono text-[11px] text-koma-muted">{b.data_operacional}</span>
                  </div>
                  <span className="font-mono font-semibold tabular-nums text-koma-foreground">
                    {b.quantidade_produzida} {b.unidade_medida}
                    {b.custo_lote !== null ? ` · ${currency.format(b.custo_lote)}` : ''}
                  </span>
                </div>
                <details className="text-[11px] text-koma-muted">
                  <summary className="inline-flex min-h-7 cursor-pointer items-center gap-1 font-semibold text-koma-secondary hover:text-koma-foreground">
                    <ChevronDown size={13} aria-hidden="true" /> Reposição, sobra e descarte
                  </summary>
                  <p className="mt-1 font-mono tabular-nums text-koma-muted">
                    Reposição: {b.quantidade_reposicao} {b.unidade_medida} · Sobra: {b.sobra} {b.unidade_medida} · Descarte: {b.descarte} {b.unidade_medida}
                  </p>
                </details>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
