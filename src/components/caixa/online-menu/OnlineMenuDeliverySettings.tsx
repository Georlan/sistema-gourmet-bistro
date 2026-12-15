import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { fetchCaixaConfiguracoes, invalidateCaixaConfiguracoesCache } from '../../../utils/caixaConfigClient';
import clsx from 'clsx';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  MapPin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Truck,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

type BairroTaxaRow = {
  id: string;
  bairro: string;
  taxa: string;
};

type DeliveryConfig = {
  delivery_ativo: boolean;
  pedido_minimo: string;
  pedido_minimo_retirada: boolean;
  frete_gratis_valor: string;
  tipo_taxa_entrega: 'bairro';
  taxa_entrega_fixa: string;
  tabela_taxas_bairros: BairroTaxaRow[];
};

type DeliveryValidation = {
  fixedFeeError: string | null;
  minOrderError: string | null;
  freeShippingError: string | null;
  freeShippingWarning: string | null;
  rowErrors: Record<string, { bairro?: string; taxa?: string }>;
  summaryErrors: string[];
  hasErrors: boolean;
};

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  publicMenuUrl?: string | null;
}

const MAX_DELIVERY_FEE = 10000;
const MAX_NEIGHBORHOOD_LENGTH = 120;

const currencyFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

function formatMoneyInput(value: unknown): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  return Number(numeric.toFixed(2)).toString();
}

function parseMoneyValue(raw: string): number {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return 0;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function normalizeNeighborhoodKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function normalizeNeighborhoods(value: unknown): BairroTaxaRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item, index) => {
      const row = item as Record<string, unknown>;
      return {
        id: `bairro-${index}-${String(row.bairro || '').trim()}`,
        bairro: String(row.bairro || '').trim(),
        taxa: formatMoneyInput(row.taxa),
      };
    })
    .filter((row) => row.bairro);
}

function normalizeConfig(data: Record<string, unknown>): DeliveryConfig {
  return {
    delivery_ativo: data.delivery_ativo !== false,
    pedido_minimo: formatMoneyInput(data.pedido_minimo),
    pedido_minimo_retirada: Boolean(data.pedido_minimo_retirada),
    frete_gratis_valor: formatMoneyInput(data.frete_gratis_valor),
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: formatMoneyInput(data.taxa_entrega_fixa ?? 0),
    tabela_taxas_bairros: normalizeNeighborhoods(data.tabela_taxas_bairros),
  };
}

function persistedPayload(config: DeliveryConfig) {
  const neighborhoods = config.tabela_taxas_bairros
    .map(({ bairro, taxa }) => ({
      bairro: bairro.trim().replace(/\s+/g, ' '),
      taxa: Math.max(0, Number(parseMoneyValue(taxa).toFixed(2)) || 0),
    }))
    .filter((row) => row.bairro);
  return {
    delivery_ativo: config.delivery_ativo,
    pedido_minimo: Math.max(0, Number(parseMoneyValue(config.pedido_minimo).toFixed(2)) || 0),
    pedido_minimo_retirada: Boolean(config.pedido_minimo_retirada),
    frete_gratis_valor: Math.max(0, Number(parseMoneyValue(config.frete_gratis_valor).toFixed(2)) || 0),
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: Math.max(0, Number(parseMoneyValue(config.taxa_entrega_fixa).toFixed(2)) || 0),
    tabela_taxas_bairros: neighborhoods,
    tabela_taxas_km: [],
  };
}

function validateMoneyField(raw: string, label: string): string | null {
  const parsed = parseMoneyValue(raw);
  if (!Number.isFinite(parsed)) return `${label} deve ser um valor numérico válido.`;
  if (parsed < 0) return `${label} não pode ser negativo.`;
  if (parsed > MAX_DELIVERY_FEE) {
    return `${label} deve ser de até ${currencyFormatter.format(MAX_DELIVERY_FEE)}.`;
  }
  return null;
}

export function validateDeliveryConfig(config: DeliveryConfig): DeliveryValidation {
  const fixedFeeError = validateMoneyField(config.taxa_entrega_fixa, 'Taxa padrão');
  const minOrderError = validateMoneyField(config.pedido_minimo, 'Pedido mínimo');
  const freeShippingError = validateMoneyField(config.frete_gratis_valor, 'Frete grátis');

  const rowErrors: Record<string, { bairro?: string; taxa?: string }> = {};
  const seenByKey = new Map<string, string[]>();

  for (const row of config.tabela_taxas_bairros) {
    const cleanName = row.bairro.trim().replace(/\s+/g, ' ');
    const key = normalizeNeighborhoodKey(cleanName);
    if (!key) {
      rowErrors[row.id] = {
        ...rowErrors[row.id],
        bairro: 'Informe o nome do bairro ou remova esta linha.',
      };
    } else if (cleanName.length > MAX_NEIGHBORHOOD_LENGTH) {
      rowErrors[row.id] = {
        ...rowErrors[row.id],
        bairro: `Use no máximo ${MAX_NEIGHBORHOOD_LENGTH} caracteres.`,
      };
    } else {
      const existingIds = seenByKey.get(key) ?? [];
      seenByKey.set(key, [...existingIds, row.id]);
    }

    const rowFeeError = validateMoneyField(row.taxa, 'Taxa do bairro');
    if (rowFeeError) {
      rowErrors[row.id] = { ...rowErrors[row.id], taxa: rowFeeError };
    }
  }

  for (const ids of seenByKey.values()) {
    if (ids.length > 1) {
      for (const id of ids) {
        rowErrors[id] = {
          ...rowErrors[id],
          bairro: 'Bairro duplicado. Mantenha apenas uma regra por bairro.',
        };
      }
    }
  }

  const minOrderVal = parseMoneyValue(config.pedido_minimo);
  const freeShipVal = parseMoneyValue(config.frete_gratis_valor);
  const freeShippingWarning =
    !minOrderError &&
    !freeShippingError &&
    freeShipVal > 0 &&
    minOrderVal > 0 &&
    freeShipVal < minOrderVal
      ? `O frete grátis (${currencyFormatter.format(freeShipVal)}) está abaixo do pedido mínimo (${currencyFormatter.format(minOrderVal)}).`
      : null;

  const summaryErrors: string[] = [];
  if (fixedFeeError) summaryErrors.push(fixedFeeError);
  if (minOrderError) summaryErrors.push(minOrderError);
  if (freeShippingError) summaryErrors.push(freeShippingError);

  const rowErrorCount = Object.keys(rowErrors).length;
  if (rowErrorCount > 0) {
    summaryErrors.push(
      rowErrorCount === 1
        ? 'Corrija 1 bairro com erro antes de publicar.'
        : `Corrija ${rowErrorCount} bairros com erro antes de publicar.`,
    );
  }

  return {
    fixedFeeError,
    minOrderError,
    freeShippingError,
    freeShippingWarning,
    rowErrors,
    summaryErrors,
    hasErrors: summaryErrors.length > 0,
  };
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.06em] text-koma-muted">
      {children}
    </span>
  );
}

export function OnlineMenuDeliverySettings({ apiBaseUrl, authHeaders, publicMenuUrl }: Props) {
  const [config, setConfig] = useState<DeliveryConfig>({
    delivery_ativo: true,
    pedido_minimo: '',
    pedido_minimo_retirada: false,
    frete_gratis_valor: '',
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: '',
    tabela_taxas_bairros: [],
  });
  const [savedConfig, setSavedConfig] = useState<DeliveryConfig | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [neighborhoodQuery, setNeighborhoodQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await fetchCaixaConfiguracoes(apiBaseUrl, authHeaders);
      if (!result.ok || !result.data) {
        throw new Error('Não foi possível carregar as regras de entrega.');
      }
      const next = normalizeConfig(result.data as Record<string, unknown>);
      setConfig(next);
      setSavedConfig(next);
      setSavedSnapshot(JSON.stringify(persistedPayload(next)));
      setShowValidation(false);
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : 'Falha ao carregar entrega e áreas.' });
    } finally {
      setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!feedback || feedback.type === 'error') return;
    const timer = window.setTimeout(() => setFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const payload = useMemo(() => persistedPayload(config), [config]);
  const validation = useMemo(() => validateDeliveryConfig(config), [config]);

  // Include blank/invalid draft rows in dirty detection so the operator notices unsaved rows.
  const hasBlankDraftRow = config.tabela_taxas_bairros.some((row) => !row.bairro.trim());
  const hasUnsavedChanges = JSON.stringify(payload) !== savedSnapshot || hasBlankDraftRow;

  const filteredNeighborhoods = useMemo(() => {
    const query = normalizeNeighborhoodKey(neighborhoodQuery);
    if (!query) return config.tabela_taxas_bairros;
    return config.tabela_taxas_bairros.filter(
      (row) => normalizeNeighborhoodKey(row.bairro).includes(query) || Boolean(validation.rowErrors[row.id]),
    );
  }, [config.tabela_taxas_bairros, neighborhoodQuery, validation.rowErrors]);

  const addNeighborhoodRow = () => {
    setNeighborhoodQuery('');
    setConfig((current) => ({
      ...current,
      tabela_taxas_bairros: [
        ...current.tabela_taxas_bairros,
        { id: `bairro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, bairro: '', taxa: '' },
      ],
    }));
  };

  const discardChanges = () => {
    if (!savedConfig) return;
    setConfig(savedConfig);
    setShowValidation(false);
    setFeedback(null);
  };

  const save = async () => {
    setShowValidation(true);
    if (validation.hasErrors) {
      setFeedback({
        type: 'error',
        text: validation.summaryErrors[0] || 'Revise os campos destacados antes de publicar.',
      });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      const response = await fetch(`${apiBaseUrl}/caixa/configuracoes`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível salvar as regras de entrega.');
      invalidateCaixaConfiguracoesCache();
      const next = normalizeConfig(data as Record<string, unknown>);
      setConfig(next);
      setSavedConfig(next);
      setSavedSnapshot(JSON.stringify(persistedPayload(next)));
      setShowValidation(false);
      setFeedback({ type: 'success', text: 'Configurações de entrega salvas e publicadas no cardápio.' });
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : 'Erro ao salvar entrega e áreas.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="grid min-h-[360px] place-items-center rounded-2xl border border-koma-border bg-koma-panel">
        <div className="flex items-center gap-2 text-xs font-semibold text-koma-muted">
          <Loader2 size={16} className="animate-spin" /> Carregando entrega e áreas…
        </div>
      </div>
    );
  }

  const fixedFeeAmount = Math.max(0, parseMoneyValue(config.taxa_entrega_fixa) || 0);
  const minOrderAmount = Math.max(0, parseMoneyValue(config.pedido_minimo) || 0);
  const freeShippingAmount = Math.max(0, parseMoneyValue(config.frete_gratis_valor) || 0);
  const configuredNeighborhoodCount = config.tabela_taxas_bairros.filter((row) => row.bairro.trim()).length;

  return (
    <div className="space-y-4 animate-fade-in">
      <header className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
              style={
                config.delivery_ativo
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-success-text)',
                    }
                  : {
                      background: 'var(--koma-surface-raised)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-muted)',
                    }
              }
            >
              <Truck size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  className="text-base font-bold text-koma-foreground"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  Entrega e taxas
                </h2>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                  style={
                    config.delivery_ativo
                      ? {
                          background: 'var(--koma-success-bg)',
                          borderColor: 'var(--koma-success-border)',
                          color: 'var(--koma-success-text)',
                        }
                      : {
                          background: 'var(--koma-surface-card)',
                          borderColor: 'var(--koma-border-default)',
                          color: 'var(--koma-text-muted)',
                        }
                  }
                >
                  {config.delivery_ativo ? 'Aceitando delivery' : 'Delivery pausado'}
                </span>
              </div>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                Defina a taxa padrão, exceções por bairro, pedido mínimo e faixa de frete grátis exibidas no cardápio online.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={config.delivery_ativo}
              onClick={() => setConfig((current) => ({ ...current, delivery_ativo: !current.delivery_ativo }))}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3.5 text-xs font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              style={
                config.delivery_ativo
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-success-text)',
                    }
                  : {
                      background: 'var(--koma-surface-raised)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-foreground)',
                    }
              }
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ background: config.delivery_ativo ? 'var(--koma-success-text)' : 'var(--koma-text-muted)' }}
                aria-hidden="true"
              />
              {config.delivery_ativo ? 'Delivery ativo' : 'Delivery pausado'}
            </button>
            {publicMenuUrl && (
              <a
                href={publicMenuUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card"
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>Ver cardápio</span>
              </a>
            )}
          </div>
        </div>

        <dl
          aria-label="Resumo das regras de entrega"
          className="mt-4 grid grid-cols-2 gap-2.5 border-t border-koma-border pt-3.5 lg:grid-cols-4"
        >
          <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2.5">
            <dt className="text-[11px] font-medium text-koma-muted">Taxa padrão</dt>
            <dd className="mt-0.5 text-sm font-bold text-koma-foreground tabular-nums">
              {fixedFeeAmount === 0 ? 'Grátis (R$ 0,00)' : currencyFormatter.format(fixedFeeAmount)}
            </dd>
          </div>
          <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2.5">
            <dt className="text-[11px] font-medium text-koma-muted">Bairros cadastrados</dt>
            <dd className="mt-0.5 text-sm font-bold text-koma-foreground tabular-nums">
              {configuredNeighborhoodCount} {configuredNeighborhoodCount === 1 ? 'bairro' : 'bairros'}
            </dd>
          </div>
          <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2.5">
            <dt className="text-[11px] font-medium text-koma-muted">Pedido mínimo</dt>
            <dd className="mt-0.5 text-sm font-bold text-koma-foreground tabular-nums">
              {minOrderAmount === 0 ? 'Sem mínimo' : currencyFormatter.format(minOrderAmount)}
            </dd>
          </div>
          <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2.5">
            <dt className="text-[11px] font-medium text-koma-muted">Frete grátis</dt>
            <dd className="mt-0.5 text-sm font-bold text-koma-foreground tabular-nums">
              {freeShippingAmount === 0 ? 'Não configurado' : `A partir de ${currencyFormatter.format(freeShippingAmount)}`}
            </dd>
          </div>
        </dl>
      </header>

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised text-koma-accent"
          >
            <MapPin size={18} aria-hidden="true" />
          </div>
          <div>
            <h3
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              Taxas de Entrega por Bairro
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
              A taxa padrão vale para qualquer bairro não listado abaixo, evitando bloqueio de pedido. Cadastre bairros específicos apenas onde o valor for diferente.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-koma-border bg-koma-card p-3.5 sm:p-4">
          <label className="block max-w-sm">
            <FieldLabel>Taxa padrão / mínima (R$)</FieldLabel>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-koma-muted">
                R$
              </span>
              <input
                type="number"
                min="0"
                max={MAX_DELIVERY_FEE}
                step="0.01"
                inputMode="decimal"
                value={config.taxa_entrega_fixa}
                aria-invalid={Boolean(validation.fixedFeeError)}
                onChange={(event) => setConfig((current) => ({ ...current, taxa_entrega_fixa: event.target.value }))}
                className={clsx(
                  'min-h-11 w-full rounded-xl border bg-koma-input pl-9 pr-3 text-sm font-semibold text-koma-foreground tabular-nums outline-none transition',
                  validation.fixedFeeError
                    ? 'border-[var(--koma-danger-border)]'
                    : 'border-koma-border focus:border-[var(--koma-focus-ring)]',
                )}
                placeholder="0,00"
              />
            </div>
            {validation.fixedFeeError ? (
              <span role="alert" className="mt-1.5 flex items-center gap-1 text-xs font-semibold text-[var(--koma-danger-text)]">
                <AlertCircle size={13} aria-hidden="true" /> {validation.fixedFeeError}
              </span>
            ) : (
              <span className="mt-1.5 block text-xs leading-relaxed text-koma-muted">
                Cobrada quando o cliente não selecionar um bairro da lista abaixo.
              </span>
            )}
          </label>
        </div>

        <div className="border-t border-koma-border pt-4 space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-[0.06em] text-koma-foreground">
                Bairros com taxa diferenciada ({config.tabela_taxas_bairros.length})
              </h4>
              <p className="mt-0.5 text-xs leading-relaxed text-koma-muted">
                O cliente escolhe o bairro no checkout e a taxa é aplicada automaticamente.
              </p>
            </div>
            <button
              type="button"
              onClick={addNeighborhoodRow}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold transition"
              style={{
                background: 'var(--koma-success-bg)',
                borderColor: 'var(--koma-success-border)',
                color: 'var(--koma-success-text)',
              }}
            >
              <Plus size={15} aria-hidden="true" /> Adicionar bairro
            </button>
          </div>

          {config.tabela_taxas_bairros.length >= 6 && (
            <label className="relative block max-w-sm">
              <span className="sr-only">Filtrar bairros cadastrados</span>
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" aria-hidden="true" />
              <input
                type="search"
                value={neighborhoodQuery}
                onChange={(event) => setNeighborhoodQuery(event.target.value)}
                placeholder="Filtrar bairro..."
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
              />
            </label>
          )}

          {config.tabela_taxas_bairros.length === 0 ? (
            <div className="rounded-xl border border-dashed border-koma-border bg-koma-card p-4 text-center">
              <p className="text-xs font-semibold text-koma-foreground">Nenhum bairro específico cadastrado.</p>
              <p className="mt-1 text-xs text-koma-muted">
                Todos os pedidos usarão a taxa padrão configurada acima ({currencyFormatter.format(fixedFeeAmount)}).
              </p>
            </div>
          ) : filteredNeighborhoods.length === 0 ? (
            <div className="rounded-xl border border-koma-border bg-koma-card p-4 text-center text-xs text-koma-muted">
              Nenhum bairro encontrado para “{neighborhoodQuery}”.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredNeighborhoods.map((row, index) => {
                const rowError = validation.rowErrors[row.id];
                const showBairroError = Boolean(rowError?.bairro) && (showValidation || row.bairro.trim().length > 0);
                const showTaxaError = Boolean(rowError?.taxa);

                return (
                  <div
                    key={row.id}
                    className={clsx(
                      'grid gap-2.5 rounded-xl border bg-koma-card p-3 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-start',
                      (showBairroError || showTaxaError) ? 'border-[var(--koma-danger-border)]' : 'border-koma-border',
                    )}
                  >
                    <label className="min-w-0">
                      <FieldLabel>Bairro #{index + 1}</FieldLabel>
                      <input
                        value={row.bairro}
                        maxLength={MAX_NEIGHBORHOOD_LENGTH + 1}
                        aria-invalid={showBairroError}
                        onChange={(event) => setConfig((current) => ({
                          ...current,
                          tabela_taxas_bairros: current.tabela_taxas_bairros.map((item) =>
                            item.id === row.id ? { ...item, bairro: event.target.value } : item,
                          ),
                        }))}
                        className={clsx(
                          'min-h-11 w-full rounded-xl border bg-koma-input px-3 text-sm text-koma-foreground outline-none transition',
                          showBairroError
                            ? 'border-[var(--koma-danger-border)]'
                            : 'border-koma-border focus:border-[var(--koma-focus-ring)]',
                        )}
                        placeholder="Ex.: Centro"
                      />
                      {showBairroError && (
                        <span role="alert" className="mt-1 flex items-center gap-1 text-xs font-semibold text-[var(--koma-danger-text)]">
                          <AlertCircle size={12} aria-hidden="true" /> {rowError?.bairro}
                        </span>
                      )}
                    </label>

                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:contents">
                      <label className="min-w-0">
                        <FieldLabel>Taxa (R$)</FieldLabel>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-koma-muted">
                            R$
                          </span>
                          <input
                            type="number"
                            min="0"
                            max={MAX_DELIVERY_FEE}
                            step="0.01"
                            inputMode="decimal"
                            value={row.taxa}
                            aria-invalid={showTaxaError}
                            onChange={(event) => setConfig((current) => ({
                              ...current,
                              tabela_taxas_bairros: current.tabela_taxas_bairros.map((item) =>
                                item.id === row.id ? { ...item, taxa: event.target.value } : item,
                              ),
                            }))}
                            className={clsx(
                              'min-h-11 w-full rounded-xl border bg-koma-input pl-9 pr-3 text-sm font-semibold text-koma-foreground tabular-nums outline-none transition',
                              showTaxaError
                                ? 'border-[var(--koma-danger-border)]'
                                : 'border-koma-border focus:border-[var(--koma-focus-ring)]',
                            )}
                            placeholder="0,00"
                          />
                        </div>
                        {showTaxaError && (
                          <span role="alert" className="mt-1 flex items-center gap-1 text-xs font-semibold text-[var(--koma-danger-text)]">
                            <AlertCircle size={12} aria-hidden="true" /> {rowError?.taxa}
                          </span>
                        )}
                      </label>

                      <div className="sm:pt-[22px]">
                        <button
                          type="button"
                          onClick={() => setConfig((current) => ({
                            ...current,
                            tabela_taxas_bairros: current.tabela_taxas_bairros.filter((item) => item.id !== row.id),
                          }))}
                          className="grid h-11 w-11 place-items-center rounded-xl border transition hover:opacity-90"
                          style={{
                            background: 'var(--koma-danger-bg)',
                            borderColor: 'var(--koma-danger-border)',
                            color: 'var(--koma-danger-text)',
                          }}
                          aria-label={`Remover bairro ${row.bairro || index + 1}`}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div>
          <h3
            className="text-sm font-bold text-koma-foreground"
            style={{ fontFamily: 'var(--koma-font-display)' }}
          >
            Pedido mínimo e frete grátis
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-koma-muted">
            Deixe em zero ou vazio para não exigir valor mínimo nem aplicar faixa de entrega grátis.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-koma-border bg-koma-card p-3.5">
            <label className="block">
              <FieldLabel>Pedido mínimo (R$)</FieldLabel>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-koma-muted">
                  R$
                </span>
                <input
                  type="number"
                  min="0"
                  max={MAX_DELIVERY_FEE}
                  step="0.01"
                  inputMode="decimal"
                  value={config.pedido_minimo}
                  aria-invalid={Boolean(validation.minOrderError)}
                  onChange={(event) => setConfig((current) => ({ ...current, pedido_minimo: event.target.value }))}
                  className={clsx(
                    'min-h-11 w-full rounded-xl border bg-koma-input pl-9 pr-3 text-sm font-semibold text-koma-foreground tabular-nums outline-none transition',
                    validation.minOrderError
                      ? 'border-[var(--koma-danger-border)]'
                      : 'border-koma-border focus:border-[var(--koma-focus-ring)]',
                  )}
                  placeholder="0,00"
                />
              </div>
              {validation.minOrderError ? (
                <span role="alert" className="mt-1.5 flex items-center gap-1 text-xs font-semibold text-[var(--koma-danger-text)]">
                  <AlertCircle size={13} aria-hidden="true" /> {validation.minOrderError}
                </span>
              ) : (
                <span className="mt-1.5 block text-xs leading-relaxed text-koma-muted">
                  {config.pedido_minimo_retirada
                    ? 'Valor mínimo aplicado para entrega e retirada no balcão.'
                    : 'Valor mínimo aplicado apenas aos pedidos de entrega.'}
                </span>
              )}
            </label>

            <label className="mt-3 flex min-h-11 cursor-pointer select-none items-center gap-2.5 rounded-xl border border-koma-border bg-koma-panel px-3 py-2">
              <input
                type="checkbox"
                checked={Boolean(config.pedido_minimo_retirada)}
                onChange={(event) => setConfig((current) => ({ ...current, pedido_minimo_retirada: event.target.checked }))}
                className="h-4 w-4 shrink-0 rounded border-koma-border bg-koma-input"
                style={{ accentColor: 'var(--koma-action-bg)' }}
              />
              <span className="text-xs font-semibold text-koma-foreground">
                Exigir valor mínimo também para retirada no balcão
              </span>
            </label>
          </div>

          <div className="rounded-xl border border-koma-border bg-koma-card p-3.5">
            <label className="block">
              <FieldLabel>Frete grátis a partir de (R$)</FieldLabel>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-koma-muted">
                  R$
                </span>
                <input
                  type="number"
                  min="0"
                  max={MAX_DELIVERY_FEE}
                  step="0.01"
                  inputMode="decimal"
                  value={config.frete_gratis_valor}
                  aria-invalid={Boolean(validation.freeShippingError)}
                  onChange={(event) => setConfig((current) => ({ ...current, frete_gratis_valor: event.target.value }))}
                  className={clsx(
                    'min-h-11 w-full rounded-xl border bg-koma-input pl-9 pr-3 text-sm font-semibold text-koma-foreground tabular-nums outline-none transition',
                    validation.freeShippingError
                      ? 'border-[var(--koma-danger-border)]'
                      : 'border-koma-border focus:border-[var(--koma-focus-ring)]',
                  )}
                  placeholder="0,00"
                />
              </div>
              {validation.freeShippingError ? (
                <span role="alert" className="mt-1.5 flex items-center gap-1 text-xs font-semibold text-[var(--koma-danger-text)]">
                  <AlertCircle size={13} aria-hidden="true" /> {validation.freeShippingError}
                </span>
              ) : (
                <span className="mt-1.5 block text-xs leading-relaxed text-koma-muted">
                  Pedidos cujo subtotal atingir este valor recebem entrega gratuita.
                </span>
              )}
            </label>

            {validation.freeShippingWarning && (
              <div
                role="status"
                className="mt-3 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs"
                style={{
                  background: 'var(--koma-warning-bg)',
                  borderColor: 'var(--koma-warning-border)',
                  color: 'var(--koma-warning-text)',
                }}
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{validation.freeShippingWarning}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {(feedback || hasUnsavedChanges || (showValidation && validation.hasErrors)) && (
        <div
          className="flex flex-col gap-3 rounded-2xl border border-koma-border bg-koma-panel p-3.5 sm:flex-row sm:items-center sm:justify-between"
          role={feedback?.type === 'error' || (showValidation && validation.hasErrors) ? 'alert' : 'status'}
        >
          <div className="min-w-0">
            {feedback ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs font-bold"
                style={{
                  color: feedback.type === 'success' ? 'var(--koma-success-text)' : 'var(--koma-danger-text)',
                }}
              >
                {feedback.type === 'success' ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertCircle size={15} aria-hidden="true" />}
                {feedback.text}
              </span>
            ) : showValidation && validation.hasErrors ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--koma-danger-text)]">
                <AlertCircle size={15} aria-hidden="true" />
                {validation.summaryErrors[0]}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--koma-warning-text)]">
                <AlertCircle size={14} aria-hidden="true" />
                Alterações ainda não publicadas no cardápio.
              </span>
            )}
          </div>

          {hasUnsavedChanges && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {savedConfig && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={discardChanges}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card disabled:opacity-50"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  Descartar
                </button>
              )}
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void save()}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-xs font-bold transition disabled:cursor-wait disabled:opacity-60"
                style={{
                  background: 'var(--koma-action-bg)',
                  color: 'var(--koma-action-text)',
                }}
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
                {isSaving ? 'Publicando…' : 'Salvar e publicar'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
