import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Link2, Plus, Save, Trash2, X } from 'lucide-react';
import type { B8OpcaoModificador, B8SubReceita } from '../../contracts/b8Contracts';
import type { FichaTecnicaProduto, Insumo, Product } from '../../types';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

interface FichaTecnicaModalProps {
  produtos: Product[];
  insumos: Insumo[];
  fichas: FichaTecnicaProduto[];
  apiBaseUrl?: string;
  authHeaders?: Record<string, string>;
  showToast?: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  onClose: () => void;
  onSave: (produtoId: string, itens: Array<{ insumo_id: string; quantidade: number }>) => Promise<boolean>;
  initialProductId?: string;
  initialEntidadeTipo?: 'produto' | 'opcao_modificador';
  onSavedUniversal?: () => void | Promise<void>;
}

interface UniversalRow {
  insumo_id: string | null;
  sub_receita_id: string | null;
  quantidade: number;
  unidade_medida: string;
  papel: string;
}

type ProductRecipeStatus = 'sem_ficha' | 'sem_custo' | 'completa';

const formatBrl = (value: number) =>
  value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function FichaTecnicaModal({
  produtos,
  insumos,
  fichas,
  apiBaseUrl,
  authHeaders,
  showToast,
  onClose,
  onSave,
  initialProductId,
  initialEntidadeTipo = 'produto',
  onSavedUniversal,
}: FichaTecnicaModalProps) {
  const orderedProducts = useMemo(
    () => [...produtos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [produtos],
  );
  const orderedInsumos = useMemo(
    () => [...insumos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [insumos],
  );
  const insumoById = useMemo(
    () => new Map(orderedInsumos.map((item) => [item.id, item])),
    [orderedInsumos],
  );
  const fichaByProductId = useMemo(
    () => new Map(fichas.map((item) => [item.produto_id, item])),
    [fichas],
  );

  const productRecipeStatus = useMemo(() => {
    const map = new Map<string, { status: ProductRecipeStatus; cost: number | null }>();
    for (const product of orderedProducts) {
      const ficha = fichaByProductId.get(product.id);
      if (!ficha || ficha.itens.length === 0) {
        map.set(product.id, { status: 'sem_ficha', cost: null });
        continue;
      }
      let total = 0;
      let complete = true;
      for (const item of ficha.itens) {
        const ins = insumoById.get(item.insumo_id) || item.insumo;
        const unitCost = Number(ins?.preco_medio_custo || 0);
        const qty = Number(item.quantidade || 0);
        if (unitCost <= 0 || qty <= 0) {
          complete = false;
        } else {
          total += unitCost * qty;
        }
      }
      map.set(product.id, {
        status: complete && total > 0 ? 'completa' : 'sem_custo',
        cost: complete && total > 0 ? total : null,
      });
    }
    return map;
  }, [fichaByProductId, insumoById, orderedProducts]);

  const missingCostCount = useMemo(
    () =>
      orderedProducts.filter((product) => {
        const st = productRecipeStatus.get(product.id)?.status;
        return st === 'sem_ficha' || st === 'sem_custo';
      }).length,
    [orderedProducts, productRecipeStatus],
  );

  const resolvedInitialProductId = useMemo(() => {
    if (initialProductId && orderedProducts.some((p) => p.id === initialProductId)) {
      return initialProductId;
    }
    return orderedProducts[0]?.id || '';
  }, [initialProductId, orderedProducts]);

  const [entidadeTipo, setEntidadeTipo] = useState<'produto' | 'opcao_modificador'>(initialEntidadeTipo);
  const [entidadeId, setEntidadeId] = useState(resolvedInitialProductId);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [opcoesMod, setOpcoesMod] = useState<B8OpcaoModificador[]>([]);
  const [subReceitas, setSubReceitas] = useState<B8SubReceita[]>([]);
  const [rows, setRows] = useState<UniversalRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose, saving]);

  useEffect(() => {
    if (initialProductId && orderedProducts.some((p) => p.id === initialProductId)) {
      setEntidadeTipo('produto');
      setEntidadeId(initialProductId);
    }
  }, [initialProductId, orderedProducts]);

  useEffect(() => {
    if (!apiBaseUrl || !authHeaders) return;
    let active = true;
    void Promise.all([
      fetch(`${apiBaseUrl}/b8/supply/modificadores-opcoes`, { headers: authHeaders }).catch(() => null),
      fetch(`${apiBaseUrl}/b8/supply/sub-receitas`, { headers: authHeaders }).catch(() => null),
    ]).then(async ([mRes, srRes]) => {
      if (!active) return;
      if (mRes?.ok) {
        const list = await mRes.json().catch(() => []);
        setOpcoesMod(Array.isArray(list) ? list : []);
      }
      if (srRes?.ok) {
        const list = await srRes.json().catch(() => []);
        setSubReceitas(Array.isArray(list) ? list : []);
      }
    });
    return () => {
      active = false;
    };
  }, [apiBaseUrl, authHeaders]);

  const filteredProducts = useMemo(() => {
    if (!onlyMissing) return orderedProducts;
    return orderedProducts.filter((product) => {
      const st = productRecipeStatus.get(product.id)?.status;
      return st !== 'completa' || product.id === entidadeId;
    });
  }, [entidadeId, onlyMissing, orderedProducts, productRecipeStatus]);

  useEffect(() => {
    if (entidadeTipo === 'produto' && !orderedProducts.some((p) => p.id === entidadeId)) {
      setEntidadeId(orderedProducts[0]?.id || '');
    } else if (entidadeTipo === 'opcao_modificador' && !opcoesMod.some((o) => o.id === entidadeId)) {
      setEntidadeId(opcoesMod[0]?.id || '');
    }
  }, [entidadeId, entidadeTipo, opcoesMod, orderedProducts]);

  useEffect(() => {
    setFormError('');
    if (!entidadeId) {
      setRows([]);
      return;
    }
    let active = true;
    setLoadingRows(true);
    const loadUniversal = async () => {
      try {
        if (apiBaseUrl && authHeaders) {
          const res = await fetch(`${apiBaseUrl}/b8/supply/fichas/${entidadeTipo}/${entidadeId}`, {
            headers: authHeaders,
          }).catch(() => null);
          if (res?.ok && active) {
            const data = await res.json().catch(() => null);
            const comps = Array.isArray(data)
              ? data
              : Array.isArray(data?.componentes)
                ? data.componentes
                : [];
            if (comps.length > 0) {
              setRows(
                comps.map((c: any) => ({
                  insumo_id: c.insumo_id || null,
                  sub_receita_id: c.sub_receita_id || null,
                  quantidade: Number(c.quantidade || 1),
                  unidade_medida: c.unidade_medida || 'un',
                  papel: c.papel || (entidadeTipo === 'opcao_modificador' ? 'complemento' : 'ingrediente'),
                })),
              );
              return;
            }
          }
        }
        if (!active) return;
        if (entidadeTipo === 'produto') {
          const ficha = fichas.find((item) => item.produto_id === entidadeId);
          setRows(
            (ficha?.itens || []).map((item) => ({
              insumo_id: item.insumo_id,
              sub_receita_id: null,
              quantidade: Number(item.quantidade || 1),
              unidade_medida: item.insumo?.unidade_medida || insumoById.get(item.insumo_id)?.unidade_medida || 'un',
              papel: 'ingrediente',
            })),
          );
        } else {
          setRows([]);
        }
      } finally {
        if (active) setLoadingRows(false);
      }
    };
    void loadUniversal();
    return () => {
      active = false;
    };
  }, [apiBaseUrl, authHeaders, entidadeId, entidadeTipo, fichas, insumoById]);

  const selectedProduct = entidadeTipo === 'produto' ? orderedProducts.find((p) => p.id === entidadeId) : undefined;
  const selectedOpt = entidadeTipo === 'opcao_modificador' ? opcoesMod.find((o) => o.id === entidadeId) : undefined;

  const costSummary = useMemo(() => {
    let total = 0;
    let complete = rows.length > 0;
    const missingNames: string[] = [];
    for (const r of rows) {
      const qty = Number(r.quantidade || 0);
      if (r.insumo_id) {
        const ins = insumoById.get(r.insumo_id);
        const unit = Number(ins?.preco_medio_custo || 0);
        if (unit <= 0 || qty <= 0) {
          complete = false;
          if (ins?.nome) missingNames.push(ins.nome);
        } else {
          total += qty * unit;
        }
      } else if (r.sub_receita_id) {
        const sr = subReceitas.find((s) => s.id === r.sub_receita_id);
        if (!sr || !sr.custo_completo || sr.custo_unitario_estimado === null || sr.custo_unitario_estimado <= 0 || qty <= 0) {
          complete = false;
          if (sr?.nome) missingNames.push(sr.nome);
        } else {
          total += qty * Number(sr.custo_unitario_estimado);
        }
      } else {
        complete = false;
      }
    }
    if (total <= 0) complete = false;
    const salePrice = selectedProduct
      ? Number(selectedProduct.preco_promocional ?? selectedProduct.preco ?? 0)
      : Number(selectedOpt?.preco ?? 0);
    const margin = complete && salePrice > 0 ? salePrice - total : null;
    const marginPct = margin !== null && salePrice > 0 ? (margin / salePrice) * 100 : null;
    const theoreticalCmvPct = complete && salePrice > 0 ? (total / salePrice) * 100 : null;
    return { total, complete, salePrice, margin, marginPct, theoreticalCmvPct, missingNames };
  }, [insumoById, rows, selectedOpt, selectedProduct, subReceitas]);

  const addInsumoRow = () => {
    setFormError('');
    const usedIds = new Set(rows.map((r) => r.insumo_id).filter(Boolean));
    const candidate = orderedInsumos.find((ins) => !usedIds.has(ins.id)) || orderedInsumos[0];
    if (!candidate) return;
    setRows((cur) => [
      ...cur,
      {
        insumo_id: candidate.id,
        sub_receita_id: null,
        quantidade: 1,
        unidade_medida: candidate.unidade_medida || 'un',
        papel: entidadeTipo === 'opcao_modificador' ? 'complemento' : 'ingrediente',
      },
    ]);
  };

  const addSubReceitaRow = () => {
    setFormError('');
    const usedIds = new Set(rows.map((r) => r.sub_receita_id).filter(Boolean));
    const candidate = subReceitas.find((sr) => !usedIds.has(sr.id)) || subReceitas[0];
    if (!candidate) return;
    setRows((cur) => [
      ...cur,
      {
        insumo_id: null,
        sub_receita_id: candidate.id,
        quantidade: 1,
        unidade_medida: candidate.unidade_rendimento || 'kg',
        papel: 'ingrediente',
      },
    ]);
  };

  const handleSave = async () => {
    setFormError('');
    if (!entidadeId) return;
    if (rows.some((r) => (!r.insumo_id && !r.sub_receita_id) || !Number.isFinite(Number(r.quantidade)) || Number(r.quantidade) <= 0)) {
      setFormError('Informe um componente válido e quantidade maior que zero em todas as linhas.');
      return;
    }
    const insumoIds = rows.map((r) => r.insumo_id).filter(Boolean);
    if (new Set(insumoIds).size !== insumoIds.length) {
      setFormError('Não repita o mesmo ingrediente na ficha técnica; some as quantidades na mesma linha.');
      return;
    }
    const subIds = rows.map((r) => r.sub_receita_id).filter(Boolean);
    if (new Set(subIds).size !== subIds.length) {
      setFormError('Não repita a mesma sub-receita na ficha técnica.');
      return;
    }

    setSaving(true);
    try {
      if (apiBaseUrl && authHeaders) {
        const res = await fetch(`${apiBaseUrl}/b8/supply/fichas/${entidadeTipo}/${entidadeId}`, {
          method: 'PUT',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            componentes: rows.map((r) => ({
              insumo_id: r.insumo_id,
              sub_receita_id: r.sub_receita_id,
              quantidade: Number(r.quantidade),
              unidade_medida: r.unidade_medida || 'un',
              papel: r.papel || 'ingrediente',
            })),
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          const detail = err.detail || 'Erro ao salvar ficha técnica.';
          setFormError(detail);
          showToast?.(detail, 'error');
          return;
        }
      }
      if (entidadeTipo === 'produto' && rows.every((r) => r.insumo_id !== null)) {
        const savedOk = await onSave(
          entidadeId,
          rows.map((r) => ({ insumo_id: String(r.insumo_id), quantidade: Number(r.quantidade) })),
        );
        if (savedOk) {
          await onSavedUniversal?.();
          onClose();
        }
      } else {
        await onSavedUniversal?.();
        showToast?.('Ficha técnica salva.', 'success');
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-3"
      style={{ background: 'var(--koma-surface-overlay, rgba(0, 0, 0, 0.75))' }}
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !saving) onClose();
      }}
    >
      <section
        className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-koma-border bg-koma-dialog text-koma-foreground shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recipe-title"
      >
        <header className="flex items-start justify-between gap-4 border-b border-koma-border bg-koma-panel px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <p className="orders-eyebrow">
              <span /> FICHAS TÉCNICAS E CUSTO TEÓRICO
            </p>
            <h2
              id="recipe-title"
              className="mt-1 flex items-center gap-2 text-base font-bold text-koma-foreground sm:text-lg"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              <Link2 size={18} className="shrink-0" style={{ color: 'var(--koma-accent-text)' }} aria-hidden="true" />
              Fichas técnicas universais
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-koma-muted">
              Vincule ingredientes, embalagens e sub-receitas. O custo atual calcula a margem teórica sem alterar o CMV histórico de vendas passadas.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            disabled={saving}
            className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-card text-koma-muted transition hover:bg-koma-raised hover:text-koma-foreground"
            aria-label="Fechar fichas técnicas"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Tipo de item da ficha">
              <button
                type="button"
                onClick={() => setEntidadeTipo('produto')}
                className="min-h-11 rounded-xl border px-3.5 text-xs font-bold transition tabular-nums"
                style={
                  entidadeTipo === 'produto'
                    ? {
                        background: 'var(--koma-action-bg)',
                        borderColor: 'var(--koma-action-bg)',
                        color: 'var(--koma-action-text)',
                      }
                    : {
                        background: 'var(--koma-surface-panel)',
                        borderColor: 'var(--koma-border-default)',
                        color: 'var(--koma-text-secondary)',
                      }
                }
              >
                Produtos ({orderedProducts.length})
              </button>
              <button
                type="button"
                onClick={() => setEntidadeTipo('opcao_modificador')}
                className="min-h-11 rounded-xl border px-3.5 text-xs font-bold transition tabular-nums"
                style={
                  entidadeTipo === 'opcao_modificador'
                    ? {
                        background: 'var(--koma-action-bg)',
                        borderColor: 'var(--koma-action-bg)',
                        color: 'var(--koma-action-text)',
                      }
                    : {
                        background: 'var(--koma-surface-panel)',
                        borderColor: 'var(--koma-border-default)',
                        color: 'var(--koma-text-secondary)',
                      }
                }
              >
                Modificadores / Complementos ({opcoesMod.length})
              </button>
            </div>

            {entidadeTipo === 'produto' && missingCostCount > 0 && (
              <button
                type="button"
                aria-pressed={onlyMissing}
                onClick={() => setOnlyMissing((v) => !v)}
                className="min-h-11 rounded-xl border px-3 text-xs font-semibold transition tabular-nums"
                style={
                  onlyMissing
                    ? {
                        background: 'var(--koma-warning-bg)',
                        borderColor: 'var(--koma-warning-border)',
                        color: 'var(--koma-warning-text)',
                      }
                    : {
                        background: 'var(--koma-surface-panel)',
                        borderColor: 'var(--koma-border-default)',
                        color: 'var(--koma-text-secondary)',
                      }
                }
              >
                {onlyMissing ? `Mostrando pendentes (${missingCostCount})` : `Filtrar sem ficha ou custo (${missingCostCount})`}
              </button>
            )}
          </div>

          {orderedInsumos.length === 0 ? (
            <div className="rounded-xl border border-dashed border-koma-border bg-koma-panel p-6 text-center">
              <strong className="text-sm text-koma-foreground">Cadastre ingredientes primeiro</strong>
              <p className="mt-1 text-xs text-koma-muted">
                A ficha técnica precisa de ao menos um ingrediente cadastrado no estoque para calcular custo e baixa automática.
              </p>
            </div>
          ) : (
            <>
              <div className="grid gap-3 rounded-xl border border-koma-border bg-koma-panel p-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <label className="block min-w-0">
                  <span className="mb-1.5 block text-xs font-semibold text-koma-secondary">
                    {entidadeTipo === 'produto' ? 'Produto vendido' : 'Opção de modificador / complemento'}
                  </span>
                  <select
                    className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground"
                    value={entidadeId}
                    onChange={(e) => setEntidadeId(e.target.value)}
                    aria-label="Item da ficha técnica"
                  >
                    {entidadeTipo === 'produto'
                      ? filteredProducts.map((product) => {
                          const info = productRecipeStatus.get(product.id);
                          const statusSuffix =
                            info?.status === 'completa' && info.cost != null
                              ? ` · Custo ${formatBrl(info.cost)}`
                              : info?.status === 'sem_custo'
                                ? ' · Sem custo cadastrado'
                                : ' · Sem ficha';
                          return (
                            <option key={product.id} value={product.id}>
                              {product.nome} ({formatBrl(Number(product.preco_promocional ?? product.preco ?? 0))})
                              {statusSuffix}
                              {product.ativo === false ? ' · pausado' : ''}
                            </option>
                          );
                        })
                      : opcoesMod.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.grupo_nome} → {opt.nome}
                          </option>
                        ))}
                  </select>
                </label>

                <div className="rounded-xl border border-koma-border bg-koma-card px-3.5 py-2.5 text-xs tabular-nums">
                  <span className="block text-koma-muted">Preço no cardápio</span>
                  <strong className="text-sm font-bold text-koma-foreground">
                    {costSummary.salePrice > 0 ? formatBrl(costSummary.salePrice) : 'Sem preço'}
                  </strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm font-bold text-koma-foreground">Componentes da composição</strong>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={addInsumoRow}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-raised"
                  >
                    <Plus size={14} aria-hidden="true" /> Ingrediente / Embalagem
                  </button>
                  {subReceitas.length > 0 && (
                    <button
                      type="button"
                      onClick={addSubReceitaRow}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-raised"
                    >
                      <Plus size={14} aria-hidden="true" /> Sub-receita
                    </button>
                  )}
                </div>
              </div>

              {loadingRows ? (
                <p role="status" className="rounded-xl border border-koma-border bg-koma-panel p-4 text-xs text-koma-muted">
                  Carregando composição da ficha…
                </p>
              ) : rows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-koma-border bg-koma-panel p-5 text-center text-xs text-koma-muted">
                  <strong className="block text-sm text-koma-foreground">Sem ficha técnica cadastrada</strong>
                  <p className="mt-1">
                    Sem custo cadastrado (nunca tratado como R$ 0,00). Adicione um ingrediente, embalagem ou sub-receita.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {rows.map((row, index) => {
                    const isSub = Boolean(row.sub_receita_id);
                    const ins = row.insumo_id ? insumoById.get(row.insumo_id) : undefined;
                    const sr = row.sub_receita_id ? subReceitas.find((s) => s.id === row.sub_receita_id) : undefined;
                    const unitCost = isSub
                      ? (sr?.custo_completo && sr.custo_unitario_estimado != null ? Number(sr.custo_unitario_estimado) : 0)
                      : Number(ins?.preco_medio_custo || 0);
                    const qty = Number(row.quantidade || 0);
                    const rowCost = unitCost > 0 && qty > 0 ? unitCost * qty : null;

                    return (
                      <div
                        key={index}
                        className="space-y-2 rounded-xl border border-koma-border bg-koma-panel p-3"
                      >
                        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_8.5rem_7rem_2.75rem] sm:items-end">
                          <label className="min-w-0">
                            <span className="mb-1 block text-xs font-semibold text-koma-secondary">
                              {isSub ? 'Sub-receita' : 'Ingrediente'}
                            </span>
                            {isSub ? (
                              <select
                                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground"
                                value={row.sub_receita_id || ''}
                                onChange={(e) => {
                                  const nextSr = subReceitas.find((s) => s.id === e.target.value);
                                  setRows((cur) =>
                                    cur.map((c, i) =>
                                      i === index
                                        ? {
                                            ...c,
                                            sub_receita_id: e.target.value,
                                            unidade_medida: nextSr?.unidade_rendimento || c.unidade_medida,
                                          }
                                        : c,
                                    ),
                                  );
                                }}
                              >
                                {subReceitas.map((item) => (
                                  <option key={item.id} value={item.id}>
                                    {item.nome} ({item.unidade_rendimento}) —{' '}
                                    {item.custo_completo && item.custo_unitario_estimado != null
                                      ? formatBrl(Number(item.custo_unitario_estimado))
                                      : 'Sem custo cadastrado'}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <select
                                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground"
                                value={row.insumo_id || ''}
                                onChange={(e) => {
                                  const nextIns = insumoById.get(e.target.value);
                                  setRows((cur) =>
                                    cur.map((c, i) =>
                                      i === index
                                        ? {
                                            ...c,
                                            insumo_id: e.target.value,
                                            unidade_medida: nextIns?.unidade_medida || 'un',
                                          }
                                        : c,
                                    ),
                                  );
                                }}
                              >
                                {orderedInsumos.map((item) => {
                                  const itemCost = Number(item.preco_medio_custo || 0);
                                  return (
                                    <option key={item.id} value={item.id}>
                                      {item.nome} ({item.unidade_medida}) —{' '}
                                      {itemCost > 0 ? `${formatBrl(itemCost)}/${item.unidade_medida}` : 'Sem custo cadastrado'}
                                    </option>
                                  );
                                })}
                              </select>
                            )}
                          </label>
                          <label>
                            <span className="mb-1 block text-xs font-semibold text-koma-secondary">Papel</span>
                            <select
                              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground"
                              value={row.papel}
                              onChange={(e) =>
                                setRows((cur) => cur.map((c, i) => (i === index ? { ...c, papel: e.target.value } : c)))
                              }
                            >
                              <option value="ingrediente">Ingrediente</option>
                              <option value="complemento">Complemento</option>
                              <option value="embalagem">Embalagem</option>
                            </select>
                          </label>
                          <label>
                            <span className="mb-1 block text-xs font-semibold text-koma-secondary">
                              Qtd ({row.unidade_medida})
                            </span>
                            <input
                              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm font-semibold text-koma-foreground tabular-nums"
                              type="number"
                              min="0.0001"
                              step="0.0001"
                              value={row.quantidade}
                              onChange={(e) =>
                                setRows((cur) =>
                                  cur.map((c, i) => (i === index ? { ...c, quantidade: Number(e.target.value) } : c)),
                                )
                              }
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => setRows((cur) => cur.filter((_, i) => i !== index))}
                            className="grid min-h-11 min-w-11 place-items-center rounded-xl border border-koma-border bg-koma-card transition hover:bg-koma-raised"
                            style={{ color: 'var(--koma-danger-text)' }}
                            aria-label="Remover componente"
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-koma-border-subtle pt-2 text-xs tabular-nums">
                          {rowCost !== null ? (
                            <span className="text-koma-muted">
                              Custo na receita: <strong className="text-koma-foreground">{formatBrl(rowCost)}</strong>
                              {' '}({qty} × {formatBrl(unitCost)}/{row.unidade_medida})
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1.5 font-semibold"
                              style={{ color: 'var(--koma-warning-text)' }}
                            >
                              <AlertTriangle size={13} aria-hidden="true" /> Sem custo cadastrado neste componente — atualize o custo médio no estoque
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid gap-3 rounded-xl border border-koma-border bg-koma-panel p-3.5 sm:grid-cols-3 tabular-nums">
                <div>
                  <span className="block text-xs text-koma-muted">Custo teórico da ficha</span>
                  <strong className="mt-0.5 block text-sm font-bold text-koma-foreground">
                    {costSummary.complete ? formatBrl(costSummary.total) : 'Sem custo cadastrado'}
                  </strong>
                </div>
                <div>
                  <span className="block text-xs text-koma-muted">CMV teórico (sobre catálogo)</span>
                  <strong className="mt-0.5 block text-sm font-bold text-koma-foreground">
                    {costSummary.complete && costSummary.theoreticalCmvPct !== null
                      ? `${costSummary.theoreticalCmvPct.toFixed(1)}%`
                      : 'Sem custo cadastrado'}
                  </strong>
                </div>
                <div>
                  <span className="block text-xs text-koma-muted">Margem teórica estimada pela ficha</span>
                  {costSummary.complete && costSummary.margin !== null && costSummary.marginPct !== null ? (
                    <strong
                      className="mt-0.5 inline-flex items-center gap-1.5 text-sm font-bold"
                      style={{
                        color:
                          costSummary.margin <= 0
                            ? 'var(--koma-danger-text)'
                            : 'var(--koma-success-text)',
                      }}
                    >
                      <CheckCircle2 size={14} aria-hidden="true" />
                      {formatBrl(costSummary.margin)} ({costSummary.marginPct.toFixed(1)}%)
                    </strong>
                  ) : (
                    <strong className="mt-0.5 block text-sm font-bold" style={{ color: 'var(--koma-warning-text)' }}>
                      Sem custo cadastrado
                    </strong>
                  )}
                </div>
              </div>

              {!costSummary.complete && rows.length > 0 && (
                <p
                  className="flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold"
                  style={{
                    background: 'var(--koma-warning-bg)',
                    borderColor: 'var(--koma-warning-border)',
                    color: 'var(--koma-warning-text)',
                  }}
                >
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    Sem custo cadastrado completo{costSummary.missingNames.length > 0 ? ` (${costSummary.missingNames.join(', ')})` : ''}.
                    Itens sem custo não são tratados como R$ 0,00 nem margem 100%.
                  </span>
                </p>
              )}
            </>
          )}

          {formError && (
            <p
              role="alert"
              className="rounded-xl border px-3.5 py-2.5 text-xs font-semibold"
              style={{
                background: 'var(--koma-danger-bg)',
                borderColor: 'var(--koma-danger-border)',
                color: 'var(--koma-danger-text)',
              }}
            >
              {formError}
            </p>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-koma-border bg-koma-panel px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-11 rounded-xl border border-koma-border bg-koma-card px-4 text-xs font-semibold text-koma-secondary transition hover:bg-koma-raised hover:text-koma-foreground"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !entidadeId || orderedInsumos.length === 0}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-xs font-bold transition disabled:cursor-wait disabled:opacity-50"
            style={{
              background: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
          >
            <Save size={15} aria-hidden="true" /> {saving ? 'Salvando…' : 'Salvar ficha'}
          </button>
        </footer>
      </section>
    </div>
  );
}
