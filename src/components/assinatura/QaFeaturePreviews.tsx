import React, { useState } from 'react';
import { Eye, Scale, TabletSmartphone, Users } from 'lucide-react';
import {
  QA_FEATURE_PREVIEWS,
  QA_PREVIEWS_STATUS_LABEL,
  type QaPreviewId,
} from '../../config/qaPreviews';
import { formatCurrency } from '../../config/subscriptionPlans';

const PREVIEW_ICONS: Record<QaPreviewId, React.ComponentType<{ size?: number; className?: string }>> = {
  totem_tablet: TabletSmartphone,
  balanca_peso: Scale,
  rodizio: Users,
};

interface TotemPreviewItem {
  id: string;
  name: string;
  price: number;
}

interface TotemPreviewCategory {
  id: string;
  name: string;
  items: TotemPreviewItem[];
}

const TOTEM_CATEGORIES: readonly TotemPreviewCategory[] = [
  {
    id: 'pratos',
    name: 'Pratos principais',
    items: [
      { id: 't1', name: 'Executivo grelhado', price: 34.9 },
      { id: 't2', name: 'Massa artesanal', price: 38.5 },
    ],
  },
  {
    id: 'bebidas',
    name: 'Bebidas',
    items: [
      { id: 't3', name: 'Suco natural 400ml', price: 11.0 },
      { id: 't4', name: 'Água sem gás', price: 5.5 },
    ],
  },
];

export function QaFeaturePreviews({ contextLabel }: { contextLabel?: string }) {
  const [activePreview, setActivePreview] = useState<QaPreviewId>('totem_tablet');
  const [totemStep, setTotemStep] = useState<'categoria' | 'revisao'>('categoria');
  const [totemCategoryId, setTotemCategoryId] = useState<string>('pratos');
  const [totemSelectedId, setTotemSelectedId] = useState<string>('t1');
  const [weightKg, setWeightKg] = useState<number>(0.48);
  const [tareKg, setTareKg] = useState<number>(0.08);
  const [rodizioAdults, setRodizioAdults] = useState<number>(2);
  const [rodizioHalf, setRodizioHalf] = useState<number>(1);
  const [rodizioDrinks, setRodizioDrinks] = useState<number>(2);

  const selectedSpec = QA_FEATURE_PREVIEWS.find((item) => item.id === activePreview) ?? QA_FEATURE_PREVIEWS[0];
  const currentCategory = TOTEM_CATEGORIES.find((cat) => cat.id === totemCategoryId) ?? TOTEM_CATEGORIES[0];
  const selectedTotemItem = TOTEM_CATEGORIES.flatMap((cat) => cat.items).find((item) => item.id === totemSelectedId) ?? TOTEM_CATEGORIES[0].items[0];

  const netWeightKg = Math.max(0, Number((weightKg - tareKg).toFixed(3)));
  const pricePerKg = 74.9;
  const weightSubtotal = Number((netWeightKg * pricePerKg).toFixed(2));

  const rodizioTotal = Number((rodizioAdults * 79.9 + rodizioHalf * 39.95 + rodizioDrinks * 12.0).toFixed(2));

  return (
    <section
      data-testid="qa-feature-previews"
      aria-label="Prévias navegáveis somente em QA"
      className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Eye size={16} className="text-koma-accent shrink-0" aria-hidden="true" />
            <h3
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              Prévias navegáveis de modalidades futuras
            </h3>
            <span className="koma-badge-warning rounded-full border px-2.5 py-0.5 text-[11px] font-bold">
              {QA_PREVIEWS_STATUS_LABEL}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-koma-muted">
            Ambiente isolado de inspeção em QA{contextLabel ? ` (${contextLabel})` : ''}, fora do fluxo de atendimento de pico.
            Nenhuma alteração aqui salva configuração, gera cobrança ou define prazo de lançamento.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Selecionar prévia QA">
        {QA_FEATURE_PREVIEWS.map((spec) => {
          const Icon = PREVIEW_ICONS[spec.id];
          const selected = activePreview === spec.id;
          return (
            <button
              key={spec.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActivePreview(spec.id)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
                selected
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-koma-foreground'
                  : 'border-koma-border bg-koma-raised text-koma-secondary hover:text-koma-foreground'
              }`}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{spec.title}</span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" aria-label={selectedSpec.title} className="rounded-xl border border-koma-border bg-koma-page p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-koma-border pb-3">
          <div>
            <p className="text-sm font-bold text-koma-foreground">{selectedSpec.title}</p>
            <p className="text-xs text-koma-muted">{selectedSpec.subtitle}</p>
          </div>
          <span className="text-xs font-semibold text-koma-secondary">{selectedSpec.contractScope}</span>
        </div>

        {activePreview === 'totem_tablet' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setTotemStep('categoria')}
                aria-pressed={totemStep === 'categoria'}
                className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                  totemStep === 'categoria'
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-koma-foreground'
                    : 'border-koma-border bg-koma-panel text-koma-muted'
                }`}
              >
                Etapa 1: Escolha no totem
              </button>
              <button
                type="button"
                onClick={() => setTotemStep('revisao')}
                aria-pressed={totemStep === 'revisao'}
                className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                  totemStep === 'revisao'
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-koma-foreground'
                    : 'border-koma-border bg-koma-panel text-koma-muted'
                }`}
              >
                Etapa 2: Resumo na tela
              </button>
            </div>

            {totemStep === 'categoria' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {TOTEM_CATEGORIES.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      onClick={() => setTotemCategoryId(category.id)}
                      className={`min-h-11 rounded-lg border px-3 py-2 text-xs font-semibold cursor-pointer ${
                        totemCategoryId === category.id
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-koma-foreground'
                          : 'border-koma-border bg-koma-panel text-koma-muted'
                      }`}
                    >
                      {category.name}
                    </button>
                  ))}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {currentCategory.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setTotemSelectedId(item.id);
                        setTotemStep('revisao');
                      }}
                      className="flex min-h-11 items-center justify-between rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-left text-xs hover:border-emerald-500/40 cursor-pointer"
                    >
                      <span className="font-semibold text-koma-foreground">{item.name}</span>
                      <span className="font-mono font-bold tabular-nums text-koma-secondary">{formatCurrency(item.price)}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-koma-border bg-koma-panel p-3 text-xs space-y-2">
                <p className="font-bold text-koma-foreground">Item selecionado na prévia: {selectedTotemItem.name}</p>
                <p className="text-koma-muted tabular-nums">
                  Valor de referência local: {formatCurrency(selectedTotemItem.price)} · fluxo somente visual (não envia pedido nem cobra).
                </p>
              </div>
            )}
          </div>
        )}

        {activePreview === 'balanca_peso' && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3 text-xs">
              <label className="block">
                <span className="font-bold text-koma-secondary">Peso bruto simulado (kg)</span>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="5"
                  value={weightKg}
                  onChange={(e) => setWeightKg(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-panel px-3 text-sm font-mono tabular-nums text-koma-foreground"
                />
              </label>
              <label className="block">
                <span className="font-bold text-koma-secondary">Tara do prato (kg)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="1"
                  value={tareKg}
                  onChange={(e) => setTareKg(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-panel px-3 text-sm font-mono tabular-nums text-koma-foreground"
                />
              </label>
              <div className="rounded-xl border border-koma-border bg-koma-panel p-3 tabular-nums">
                <span className="block text-koma-muted">Leitura líquida ({formatCurrency(pricePerKg)}/kg)</span>
                <strong className="mt-1 block text-sm text-koma-foreground">
                  {netWeightKg.toFixed(3)} kg · {formatCurrency(weightSubtotal)}
                </strong>
              </div>
            </div>
            <p className="text-xs text-koma-muted">
              Simulação local sem hardware conectado; homologação física e protocolo de integridade de peso são requisitos futuros.
            </p>
          </div>
        )}

        {activePreview === 'rodizio' && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3 text-xs">
              <div className="rounded-xl border border-koma-border bg-koma-panel p-3 space-y-2">
                <span className="block font-bold text-koma-secondary">Inteiras ({formatCurrency(79.9)})</span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setRodizioAdults((v) => Math.max(0, v - 1))} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Diminuir rodízio inteira">-</button>
                  <span className="min-w-8 text-center font-mono font-bold tabular-nums">{rodizioAdults}</span>
                  <button type="button" onClick={() => setRodizioAdults((v) => v + 1)} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Aumentar rodízio inteira">+</button>
                </div>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-panel p-3 space-y-2">
                <span className="block font-bold text-koma-secondary">Meias ({formatCurrency(39.95)})</span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setRodizioHalf((v) => Math.max(0, v - 1))} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Diminuir rodízio meia">-</button>
                  <span className="min-w-8 text-center font-mono font-bold tabular-nums">{rodizioHalf}</span>
                  <button type="button" onClick={() => setRodizioHalf((v) => v + 1)} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Aumentar rodízio meia">+</button>
                </div>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-panel p-3 space-y-2">
                <span className="block font-bold text-koma-secondary">Bebidas avulsas ({formatCurrency(12)})</span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setRodizioDrinks((v) => Math.max(0, v - 1))} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Diminuir bebidas avulsas">-</button>
                  <span className="min-w-8 text-center font-mono font-bold tabular-nums">{rodizioDrinks}</span>
                  <button type="button" onClick={() => setRodizioDrinks((v) => v + 1)} className="min-h-11 min-w-11 rounded-lg border border-koma-border bg-koma-raised font-bold cursor-pointer" aria-label="Aumentar bebidas avulsas">+</button>
                </div>
              </div>
            </div>
            <p className="text-xs font-semibold tabular-nums text-koma-foreground">
              Composição simulada da mesa: {formatCurrency(rodizioTotal)} (venda mista: rodízio por pessoa + bebidas por unidade).
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
