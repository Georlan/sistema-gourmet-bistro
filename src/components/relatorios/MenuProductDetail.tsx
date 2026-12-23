import { useEffect, useRef } from 'react';
import { AlertTriangle, Link2 } from 'lucide-react';
import { menuMoney, menuPercent, quadrantLabels, type MenuCategory, type MenuProduct } from '../../domain/menuIntelligence';

export function resolveProductCostMetrics(
  p: Pick<MenuProduct, 'preco_cardapio' | 'custo_unitario' | 'margem_unitaria_cardapio' | 'margem_pct_cardapio'>,
) {
  const unitCostRaw = p.custo_unitario == null ? null : Number(p.custo_unitario);
  const hasKnownCost = unitCostRaw !== null && Number.isFinite(unitCostRaw) && unitCostRaw > 0;
  if (!hasKnownCost) {
    return {
      hasKnownCost: false,
      unitCost: null,
      theoreticalMargin: null,
      theoreticalMarginPct: null,
      theoreticalCmvPct: null,
    };
  }
  const catalogPrice = Number(p.preco_cardapio || 0);
  const theoreticalMargin =
    p.margem_unitaria_cardapio != null
      ? Number(p.margem_unitaria_cardapio)
      : catalogPrice > 0
        ? catalogPrice - unitCostRaw
        : null;
  const theoreticalMarginPct =
    p.margem_pct_cardapio != null
      ? Number(p.margem_pct_cardapio)
      : theoreticalMargin != null && catalogPrice > 0
        ? (theoreticalMargin / catalogPrice) * 100
        : null;
  const theoreticalCmvPct = catalogPrice > 0 ? (unitCostRaw / catalogPrice) * 100 : null;
  return {
    hasKnownCost: true,
    unitCost: unitCostRaw,
    theoreticalMargin,
    theoreticalMarginPct,
    theoreticalCmvPct,
  };
}

export function MenuProductDetail({ product, category, onClose, onSimulate, onEditRecipe }: {
  product: MenuProduct;
  category?: MenuCategory;
  onClose: () => void;
  onSimulate: () => void;
  onEditRecipe?: (productId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const node = dialog.current;
    node?.showModal();
    return () => { node?.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  // Ignore the queued close event from StrictMode cleanup if the dialog was reopened.
  const p = product;
  const cost = resolveProductCostMetrics(p);

  return (
    <dialog
      ref={dialog}
      onClose={() => { if (!dialog.current?.open) onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      aria-labelledby="menu-product-detail-title"
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-2xl border border-koma-border bg-koma-dialog p-5 text-left text-koma-foreground backdrop:bg-black/70"
    >
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h2 id="menu-product-detail-title" className="text-lg font-bold" style={{ fontFamily: 'var(--koma-font-display)' }}>
            {p.nome}
          </h2>
          <p className="text-xs text-koma-muted">{p.categoria} · {p.ativo ? 'Ativo hoje' : 'Pausado hoje'}</p>
        </div>
        <button
          autoFocus
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-xs font-semibold text-koma-foreground hover:bg-koma-raised"
        >
          Fechar análise
        </button>
      </div>

      {!cost.hasKnownCost && (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-xs font-semibold"
          style={{
            background: 'var(--koma-warning-bg)',
            borderColor: 'var(--koma-warning-border)',
            color: 'var(--koma-warning-text)',
          }}
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle size={15} aria-hidden="true" />
            Sem custo cadastrado na ficha técnica (nunca tratado como R$ 0,00 ou margem 100%).
          </span>
          {onEditRecipe && (
            <button
              type="button"
              onClick={() => onEditRecipe(p.produto_id)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-current/30 bg-koma-panel px-3 text-xs font-bold text-koma-foreground hover:bg-koma-raised"
            >
              <Link2 size={13} aria-hidden="true" /> Preencher ficha
            </button>
          )}
        </div>
      )}

      <div className="space-y-4">
        <section className="rounded-xl border border-koma-border bg-koma-panel p-3.5">
          <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-koma-muted">
            CMV e resultado do período (demanda observada)
          </h3>
          <dl className="grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2 tabular-nums">
            {[
              ['Unidades pedidas / anterior', `${p.unidades} / ${p.unidades_anteriores}`],
              ['Preço médio praticado no período', p.preco_medio == null ? 'Sem saída' : menuMoney(p.preco_medio)],
              ['Unidades com custo coberto', `${cost.hasKnownCost ? (p.unidades_cobertas ?? 0) : 0} de ${p.unidades}`],
              ['CMV estimado do período', cost.hasKnownCost ? menuPercent(p.cmv_pct_estimado) : 'Não calculado'],
              ['Margem unitária observada no período', cost.hasKnownCost ? menuMoney(p.margem_unitaria_observada) : 'Não calculado'],
              ['Contribuição do período / anterior', cost.hasKnownCost ? `${menuMoney(p.contribuicao_estimada)} / ${menuMoney(p.contribuicao_anterior_estimada)}` : 'Não calculado'],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-koma-raised p-3">
                <dt className="text-xs text-koma-muted">{label}</dt>
                <dd className="mt-1 font-semibold text-koma-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-xl border border-koma-border bg-koma-panel p-3.5">
          <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-koma-muted">
            Margem teórica estimada pela ficha (catálogo atual)
          </h3>
          <dl className="grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2 tabular-nums">
            {[
              ['Preço atual no cardápio', menuMoney(p.preco_cardapio)],
              ['Custo unitário da ficha', cost.hasKnownCost ? menuMoney(cost.unitCost) : 'Sem custo cadastrado'],
              [
                'Margem teórica pela ficha',
                cost.hasKnownCost
                  ? `${menuMoney(cost.theoreticalMargin)} (${menuPercent(cost.theoreticalMarginPct)})`
                  : 'Sem custo cadastrado',
              ],
              ['Classificação na matriz', p.classificacao ? quadrantLabels[p.classificacao] : 'Não classificável'],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl bg-koma-raised p-3">
                <dt className="text-xs text-koma-muted">{label}</dt>
                <dd className="mt-1 font-semibold text-koma-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <div className="mt-5 space-y-2.5 text-xs text-koma-muted">
        <p>{p.motivo_classificacao || 'Complete os custos e confira a amostra antes de classificar.'}</p>
        {category && (
          <p>
            Limites na categoria: {menuPercent(category.limite_popularidade_pct)} de popularidade e {menuMoney(category.limite_margem_unitaria)} de margem/un. · {category.pedidos_distintos} pedidos distintos.
          </p>
        )}
        <p>
          CMV do período estima o custo das unidades sem modificadores usando os ingredientes atuais da ficha. O CMV histórico real das baixas registradas em cada venda fica no DRE Gerencial. Descontos, taxas e impostos ficam fora.
        </p>
        {p.sugestoes.map((s) => (
          <div key={s.tipo}>
            <strong className="text-koma-foreground">{s.titulo}</strong>
            <p>{s.motivo}</p>
          </div>
        ))}
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onSimulate}
          className="min-h-11 rounded-xl px-4 text-sm font-semibold"
          style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
        >
          Simular este produto
        </button>
        {onEditRecipe && (
          <button
            type="button"
            onClick={() => onEditRecipe(p.produto_id)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-4 text-sm font-semibold text-koma-foreground hover:bg-koma-raised"
          >
            <Link2 size={14} aria-hidden="true" />
            {cost.hasKnownCost ? 'Editar ficha' : 'Preencher ficha'}
          </button>
        )}
      </div>
    </dialog>
  );
}
