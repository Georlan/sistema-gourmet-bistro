import { useMemo, useState } from 'react';
import '../caixa/inventory/stockCrmActions.css';
import clsx from 'clsx';
import { Edit3, FileUp, Link2, PackageOpen, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import type { FichaTecnicaProduto, Insumo } from '../../types';
import { KomaEmptyState } from '../shared/KomaEmptyState';

type StockFilter = 'todos' | 'baixo' | 'normal' | 'negativo';

interface EstoqueIngredientesTabProps {
  insumos: Insumo[];
  fichasTecnicas: FichaTecnicaProduto[];
  onCreate: () => void;
  onEdit: (insumo: Insumo) => void;
  onAdjust: (insumo: Insumo) => void;
  onImportXml: () => void;
  onOpenRecipes: () => void;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function EstoqueIngredientesTab({
  insumos,
  fichasTecnicas,
  onCreate,
  onEdit,
  onAdjust,
  onImportXml,
  onOpenRecipes,
}: EstoqueIngredientesTabProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StockFilter>('todos');
  const linkedIngredientIds = useMemo(
    () => new Set(fichasTecnicas.flatMap(ficha => ficha.itens.map(item => item.insumo_id))),
    [fichasTecnicas],
  );
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('pt-BR');
    return insumos.filter(insumo => {
      const current = Number(insumo.estoque_atual || 0);
      const minimum = Number(insumo.estoque_minimo || 0);
      if (filter === 'baixo' && !(current <= minimum && current >= 0)) return false;
      if (filter === 'normal' && current <= minimum) return false;
      if (filter === 'negativo' && current >= 0) return false;
      return !term || insumo.nome.toLocaleLowerCase('pt-BR').includes(term);
    });
  }, [filter, insumos, search]);

  const clearFilters = () => {
    setSearch('');
    setFilter('todos');
  };

  return (
    <div className="space-y-3.5 text-left animate-fade-in">
      {insumos.length > 0 && <section className="koma-toolbar">
        <div className="koma-toolbar__search">
          <Search size={14} aria-hidden="true" />
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar ingrediente…" aria-label="Buscar ingredientes" />
          {search && <button type="button" onClick={() => setSearch('')} aria-label="Limpar busca"><X size={13} /></button>}
        </div>
        <select className="koma-toolbar__select" value={filter} onChange={event => setFilter(event.target.value as StockFilter)} aria-label="Filtrar ingredientes por situação">
          <option value="todos">Todas as situações</option>
          <option value="baixo">Precisam de reposição</option>
          <option value="negativo">Saldo negativo</option>
          <option value="normal">Estoque normal</option>
        </select>
        <div className="koma-toolbar__actions">
          <button type="button" onClick={onOpenRecipes} className="koma-btn-secondary stock-crm-action min-h-11"><Link2 size={14} aria-hidden="true" /> Fichas técnicas</button>
          <button type="button" onClick={onImportXml} className="koma-btn-secondary stock-crm-action min-h-11"><FileUp size={14} aria-hidden="true" /> Importar NF-e</button>
          <button type="button" onClick={onCreate} className="koma-workspace-primary stock-crm-action min-h-11"><Plus size={14} aria-hidden="true" /> Novo ingrediente</button>
        </div>
      </section>}

      {filtered.length === 0 ? (
        <KomaEmptyState
          icon={PackageOpen}
          title={insumos.length === 0 ? 'Cadastre os ingredientes da operação' : 'Nenhum ingrediente encontrado'}
          description={insumos.length === 0
            ? 'Comece importando uma NF-e ou cadastrando manualmente. Depois, vincule os ingredientes aos produtos nas fichas técnicas.'
            : 'Ajuste a busca ou a situação selecionada.'}
          action={insumos.length === 0
            ? <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={onCreate} className="koma-workspace-primary stock-crm-action inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold"><Plus size={14} aria-hidden="true" /> Novo ingrediente</button>
                <button type="button" onClick={onImportXml} className="koma-btn-secondary stock-crm-action inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold"><FileUp size={14} aria-hidden="true" /> Importar NF-e</button>
              </div>
            : { label: 'Limpar filtros', onClick: clearFilters, variant: 'secondary' }}
        />
      ) : (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-label="Ingredientes em estoque">
          <header className="flex items-center justify-between gap-3 border-b border-koma-border bg-koma-raised/40 px-3 py-2.5 sm:px-4">
            <p className="text-[11px] text-koma-muted"><strong className="font-mono tabular-nums text-koma-foreground">{filtered.length}</strong> de {insumos.length} ingredientes · <strong className="tabular-nums">{linkedIngredientIds.size}</strong> usados em fichas técnicas</p>
          </header>
          <div className="hidden grid-cols-[minmax(14rem,1fr)_8rem_8rem_8rem_7rem] items-center gap-3 border-b border-koma-border bg-koma-raised/20 px-4 py-2 text-[10px] font-extrabold uppercase tracking-[0.08em] text-koma-muted lg:grid">
            <span>Ingrediente</span><span>Saldo atual</span><span>Mínimo</span><span>Custo médio</span><span className="text-right">Ações</span>
          </div>
          {filtered.map(insumo => {
            const current = Number(insumo.estoque_atual || 0);
            const minimum = Number(insumo.estoque_minimo || 0);
            const negative = current < 0;
            const low = current <= minimum;
            return (
              <article key={insumo.id} className={clsx('grid gap-3 border-b border-koma-border px-3 py-3 last:border-b-0 hover:bg-koma-raised/50 sm:px-4 lg:grid-cols-[minmax(14rem,1fr)_8rem_8rem_8rem_7rem] lg:items-center', low && 'bg-amber-500/5')}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-xs font-bold text-koma-foreground">{insumo.nome}</h2>
                    <span className={clsx('koma-status-badge', negative ? 'koma-badge-danger' : low ? 'koma-badge-warning' : 'koma-badge-success')}>{negative ? 'Corrigir saldo' : low ? 'Repor' : 'Em dia'}</span>
                    {linkedIngredientIds.has(insumo.id) && <span className="koma-status-badge koma-badge-info"><Link2 size={10} aria-hidden="true" /> Em uso</span>}
                  </div>
                  <p className="mt-1 font-mono tabular-nums text-[11px] text-koma-muted lg:hidden">Atual {current.toFixed(2)} {insumo.unidade_medida} · mín. {minimum.toFixed(2)} · {currency.format(Number(insumo.preco_medio_custo || 0))}</p>
                </div>
                <strong className={clsx('hidden font-mono tabular-nums text-xs lg:block', negative ? 'text-rose-700 dark:text-rose-300' : low ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300')}>{current.toFixed(2)} <span className="text-[10px] text-koma-muted">{insumo.unidade_medida}</span></strong>
                <span className="hidden font-mono tabular-nums text-[11px] text-koma-secondary lg:block">{minimum.toFixed(2)} {insumo.unidade_medida}</span>
                <span className="hidden font-mono tabular-nums text-[11px] text-koma-secondary lg:block">{currency.format(Number(insumo.preco_medio_custo || 0))}</span>
                <div className="flex items-center justify-end gap-1">
                  <button type="button" onClick={() => onAdjust(insumo)} className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-xs font-bold text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground"><SlidersHorizontal size={13} aria-hidden="true" /> Ajustar</button>
                  <button type="button" onClick={() => onEdit(insumo)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl p-2 text-koma-muted hover:bg-koma-raised hover:text-koma-foreground" aria-label={`Editar ${insumo.nome}`} title="Editar ingrediente"><Edit3 size={14} /></button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
