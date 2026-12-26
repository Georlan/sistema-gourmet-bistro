import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Minus, Plus, Search } from 'lucide-react';

import type { CatalogModifierGroup } from '../../catalog/catalog';
import {
  canIncrementModifierQuantity,
  modifierGroupSelectionValid,
  modifierOptionQuantity,
  modifierTypeCount,
} from '../../domain/modifierQuantity';

type Props = {
  groups: CatalogModifierGroup[];
  selectedIds: string[];
  onToggle?: (group: CatalogModifierGroup, optionId: string) => void;
  onQuantityChange?: (group: CatalogModifierGroup, optionId: string, delta: -1 | 1) => void;
  compact?: boolean;
};

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();

export default function ModifierPicker({
  groups,
  selectedIds,
  onToggle,
  onQuantityChange,
  compact = false,
}: Props) {
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');

  // Keep catalog order within each tier; required choices lead the configuration.
  const orderedGroups = useMemo(() => [...groups].sort((a, b) =>
    Number(Number(b.min_selecoes || 0) > 0 || b.tipo === 'obrigatorio') -
    Number(Number(a.min_selecoes || 0) > 0 || a.tipo === 'obrigatorio')), [groups]);

  const mandatoryOrRecommended = useMemo(
    () => orderedGroups.filter((group) => group.recomendado !== false || Number(group.min_selecoes || 0) > 0 || group.tipo === 'obrigatorio'),
    [orderedGroups],
  );
  const additionalGroups = useMemo(
    () => orderedGroups.filter((group) => !mandatoryOrRecommended.some((recommended) => recommended.id === group.id)),
    [orderedGroups, mandatoryOrRecommended],
  );

  const normalizedQuery = normalize(query);
  const visibleGroups = useMemo(() => {
    if (normalizedQuery) {
      return orderedGroups.filter((group) => {
        if (normalize(group.nome).includes(normalizedQuery)) return true;
        return group.opcoes.some((option) => normalize(option.nome).includes(normalizedQuery));
      });
    }
    if (showAll || mandatoryOrRecommended.length === 0) return orderedGroups;
    return mandatoryOrRecommended;
  }, [orderedGroups, mandatoryOrRecommended, normalizedQuery, showAll]);

  if (groups.length === 0) {
    return <p className="text-[10px] text-koma-muted">Nenhum adicional disponível neste restaurante.</p>;
  }

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-3'}>
      <div className="relative">
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-koma-subtle" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar opção ou adicional..."
          className="w-full rounded-xl border border-koma-border bg-koma-input py-2 pl-8 pr-3 text-[11px] text-koma-foreground outline-none focus:border-emerald-500"
        />
      </div>

      {!normalizedQuery && additionalGroups.length > 0 && mandatoryOrRecommended.length > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((current) => !current)}
          className="flex w-full items-center justify-between rounded-xl border border-koma-border bg-koma-raised px-3 py-2 text-left text-[10px] font-semibold text-koma-muted hover:text-koma-foreground"
        >
          <span>{showAll ? 'Mostrar somente recomendados' : `Ver todos os adicionais (+${additionalGroups.length} grupos)`}</span>
          {showAll ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      )}

      {visibleGroups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-koma-border px-3 py-5 text-center text-[10px] text-koma-muted">
          Nenhum adicional encontrado para “{query}”.
        </p>
      ) : (
        visibleGroups.map((group) => {
          const activeOptions = group.opcoes.filter((option) => option.ativo !== false).filter((option) => {
            if (!normalizedQuery) return true;
            return normalize(group.nome).includes(normalizedQuery) || normalize(option.nome).includes(normalizedQuery);
          });
          if (activeOptions.length === 0) return null;

          const selectedCount = modifierTypeCount(group, selectedIds);
          const min = Number(group.min_selecoes || 0);
          const max = Math.max(1, Number(group.max_selecoes || 1));
          const valid = modifierGroupSelectionValid(group, selectedIds);
          const recommended = group.recomendado !== false || min > 0 || group.tipo === 'obrigatorio';
          const quantityMode = Boolean(onQuantityChange);

          return (
            <div
              key={group.id}
              data-testid="modifier-group"
              data-group-id={group.id}
              className={`rounded-2xl border p-3.5 transition-all ${
                valid
                  ? 'border-koma-border bg-koma-card/80'
                  : 'border-koma-danger-border bg-koma-danger-bg'
              }`}
            >
              <div className="mb-2.5 flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-koma-foreground">{group.nome}</span>
                    {(min > 0 || group.tipo === 'obrigatorio' || recommended) && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider border ${
                          min > 0 || group.tipo === 'obrigatorio'
                            ? valid
                              ? 'bg-koma-success-bg border-koma-success-border text-koma-success-text'
                              : 'bg-koma-danger-bg border-koma-danger-border text-koma-danger-text'
                            : 'bg-koma-raised border-koma-border text-koma-muted'
                        }`}
                      >
                        {min > 0 || group.tipo === 'obrigatorio' ? (valid ? 'Concluído' : 'Obrigatório') : 'Recomendado'}
                      </span>
                    )}
                  </div>
                  <span className="block text-[9px] text-koma-muted mt-0.5">
                    {group.modo_selecao
                      ? `Escolha de ${min} até ${max} ${group.modo_selecao === "porcoes" ? "porções (pode repetir)" : "tipos diferentes"}`
                      : quantityMode
                      ? max === 1
                        ? 'Escolha 1 opção'
                        : min > 0
                          ? `Escolha de ${min} a ${max} tipos · quantidade livre por adicional`
                          : `Até ${max} tipos · quantidade livre por adicional`
                      : min > 0
                        ? `Escolha de ${min} a ${max}`
                        : `Escolha até ${max}`}
                  </span>
                </div>
                <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border ${
                  valid
                    ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text'
                    : 'border-koma-danger-border bg-koma-danger-bg text-koma-danger-text'
                }`}>
                  {quantityMode && max > 1 ? `${selectedCount}/${max} ${group.modo_selecao === "porcoes" ? "porções" : "tipos"}` : `${selectedCount}/${max}`}
                </span>
              </div>

              <div className="space-y-1.5">
                {activeOptions.map((option) => {
                  const optionQuantity = modifierOptionQuantity(selectedIds, option.id);
                  const selected = optionQuantity > 0;
                  const canIncrement = canIncrementModifierQuantity(group, selectedIds, option.id);

                  if (onQuantityChange) {
                    return (
                      <div
                        key={option.id}
                        className={`group flex w-full items-center justify-between gap-3 rounded-xl border p-2.5 transition-all ${
                          selected
                            ? 'border-koma-success-border bg-koma-success-bg shadow-xs'
                            : 'border-koma-border bg-koma-card hover:border-koma-border-strong'
                        }`}
                      >
                        <div
                          className="min-w-0 flex-1 cursor-pointer select-none flex items-center gap-2.5"
                          onClick={() => {
                            if (optionQuantity === 0 && canIncrement) {
                              onQuantityChange(group, option.id, 1);
                            } else if (max === 1 && selected) {
                              if (min === 0) onQuantityChange(group, option.id, -1);
                            }
                          }}
                        >
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-all ${
                              selected
                                ? 'border-[var(--koma-action-bg)] bg-[var(--koma-action-bg)] text-[var(--koma-action-text)]'
                                : 'border-koma-border bg-koma-raised group-hover:border-koma-border-strong'
                            }`}
                          >
                            {selected && <span className="h-1.5 w-1.5 rounded-full bg-[var(--koma-action-text)]" />}
                          </span>
                          <div className="min-w-0">
                            <span className={`block truncate text-xs ${selected ? 'font-bold text-koma-foreground' : 'font-medium text-koma-foreground'}`}>
                              {option.nome}
                            </span>
                            <span className="font-mono text-[10px] font-bold text-emerald-400">
                              {Number(option.preco_adicional || 0) > 0 ? `+ R$ ${Number(option.preco_adicional).toFixed(2)}${max > 1 ? ' cada' : ''}` : 'Incluso'}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 rounded-lg border border-koma-border bg-koma-raised p-0.5">
                          <button
                            type="button"
                            onClick={() => onQuantityChange(group, option.id, -1)}
                            disabled={optionQuantity <= 0}
                            className="grid h-7 w-7 place-items-center rounded-md text-koma-muted transition hover:bg-koma-card hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-20"
                            aria-label={`Remover uma unidade de ${option.nome}`}
                          >
                            <Minus size={12} />
                          </button>
                          <span
                            className={`w-6 text-center font-mono text-xs font-bold ${
                              selected ? 'text-emerald-400' : 'text-koma-muted'
                            }`}
                            aria-label={`${optionQuantity} unidade(s) de ${option.nome}`}
                          >
                            {optionQuantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => onQuantityChange(group, option.id, 1)}
                            disabled={!canIncrement}
                            className="grid h-7 w-7 place-items-center rounded-md text-koma-muted transition hover:bg-koma-card hover:text-emerald-400 disabled:cursor-not-allowed disabled:opacity-20"
                            aria-label={`Adicionar uma unidade de ${option.nome}`}
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => onToggle?.(group, option.id)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition ${selected ? 'border-koma-success-border bg-koma-success-bg' : 'border-koma-border bg-koma-card hover:border-koma-border-strong'}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? 'border-emerald-500 bg-emerald-500 text-black' : 'border-koma-border'}`}>
                          {selected && <Check size={11} strokeWidth={3} />}
                        </span>
                        <span className="truncate text-xs font-medium text-koma-foreground">{option.nome}</span>
                      </span>
                      <span className="whitespace-nowrap font-mono text-[11px] font-bold text-emerald-400">
                        {Number(option.preco_adicional || 0) > 0 ? `+ R$ ${Number(option.preco_adicional).toFixed(2)}` : 'Incluso'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
