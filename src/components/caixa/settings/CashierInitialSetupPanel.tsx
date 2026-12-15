import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  CircleHelp,
  FileSpreadsheet,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { isQaPreviewsEnabled } from '../../../config/qaPreviews';
import { openCustomerSupport } from '../../app/customerSupportEvents';
import { CatalogAssistanceUpload, type CatalogAssistanceSnapshot } from '../../onboarding/CatalogAssistanceUpload';
import type { CashierTab } from '../cashierContracts';

const QaFeaturePreviews = React.lazy(() =>
  import('../../assinatura/QaFeaturePreviews').then((module) => ({ default: module.QaFeaturePreviews })),
);

interface OnboardingSummary {
  progress?: { completed?: number; total?: number; percent?: number };
  steps?: {
    profile?: boolean;
    hours?: boolean;
    catalog?: boolean;
    operations?: boolean;
  };
  catalogAssistance?: CatalogAssistanceSnapshot;
}

interface CashierInitialSetupPanelProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onOpenInitialSetup: () => void;
  setActiveTab: (tab: CashierTab) => void;
  setActiveSubTab: (subTab: string) => void;
}

function extractBearerToken(authHeaders: Record<string, string>): string {
  const raw = authHeaders.Authorization || authHeaders.authorization || '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

export function CashierInitialSetupPanel({
  apiBaseUrl,
  authHeaders,
  onOpenInitialSetup,
  setActiveTab,
  setActiveSubTab,
}: CashierInitialSetupPanelProps) {
  const [summary, setSummary] = useState<OnboardingSummary | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const loadControllerRef = useRef<AbortController | null>(null);
  const token = extractBearerToken(authHeaders);
  const qaPreviewsEnabled = isQaPreviewsEnabled();

  const loadSummary = useCallback(async () => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setLoadState('loading');
    try {
      const response = await fetch(`${apiBaseUrl}/api/onboarding/status`, {
        headers: authHeaders,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('STATUS_UNAVAILABLE');
      const payload = (await response.json()) as OnboardingSummary;
      if (!controller.signal.aborted) {
        setSummary(payload);
        setLoadState('loaded');
      }
    } catch {
      if (!controller.signal.aborted) {
        setSummary(null);
        setLoadState('error');
      }
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadSummary();
    return () => {
      loadControllerRef.current?.abort();
    };
  }, [loadSummary]);

  const steps = [
    {
      id: 'profile',
      label: 'Dados do restaurante',
      detail: 'Nome público, WhatsApp e endereço.',
      done: summary?.steps?.profile === true,
      action: () => {
        setActiveTab('cardapio_digital');
        setActiveSubTab('cardapio_perfil');
      },
      actionLabel: 'Abrir dados',
    },
    {
      id: 'hours',
      label: 'Horários de funcionamento',
      detail: 'Agenda exibida no cardápio digital.',
      done: summary?.steps?.hours === true,
      action: () => {
        setActiveTab('cardapio_digital');
        setActiveSubTab('cardapio_pedidos');
      },
      actionLabel: 'Abrir horários',
    },
    {
      id: 'catalog',
      label: 'Cardápio publicado',
      detail: 'Pelo menos um produto ativo no cardápio.',
      done: summary?.steps?.catalog === true,
      action: () => {
        setActiveTab('cardapio');
        setActiveSubTab('produtos');
      },
      actionLabel: 'Ir para Cardápio',
    },
    {
      id: 'operations',
      label: 'Modalidades de pedido',
      detail: 'Retirada, consumo no local ou delivery.',
      done: summary?.steps?.operations === true,
      action: onOpenInitialSetup,
      actionLabel: 'Ajustar na implantação',
    },
  ];

  const completed = summary?.progress?.completed ?? 0;
  const total = summary?.progress?.total ?? 4;

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-5 sm:p-6" aria-labelledby="cashier-initial-setup-title">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised text-emerald-700 dark:text-emerald-300">
              <Sparkles size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="cashier-initial-setup-title" className="text-base font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
                Implantação inicial
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                Fluxo direto para concluir os primeiros passos, importar ou enviar seu cardápio para migração assistida e acionar ajuda operacional sem sair desta área.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenInitialSetup}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 cursor-pointer"
          >
            Reabrir implantação inicial
          </button>
        </div>

        <div className="mt-5 border-t border-koma-border pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-koma-secondary">
              1. Primeiros passos da implantação
            </h3>
            {loadState === 'loaded' ? (
              <span className="text-xs font-semibold tabular-nums text-koma-muted">
                {completed} de {total} essenciais concluídos
              </span>
            ) : loadState === 'loading' ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-koma-muted">
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                Consultando estado real…
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void loadSummary()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3 text-xs font-semibold text-koma-foreground cursor-pointer"
              >
                <RefreshCw size={13} aria-hidden="true" />
                Tentar consultar novamente
              </button>
            )}
          </div>

          <div className="grid gap-2.5 md:grid-cols-2">
            {steps.map((step) => (
              <div
                key={step.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-page p-3.5"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {loadState === 'loaded' && step.done ? (
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Circle size={16} className="mt-0.5 shrink-0 text-koma-muted" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-koma-foreground">{step.label}</p>
                    <p className="mt-0.5 text-xs text-koma-muted">{step.detail}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={step.action}
                  className="min-h-11 shrink-0 rounded-xl border border-koma-border bg-koma-raised px-3 text-xs font-semibold text-koma-foreground hover:border-emerald-500/40 cursor-pointer"
                >
                  {step.actionLabel}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section
        aria-label="Importação e migração assistida"
        className="rounded-2xl border border-koma-border bg-koma-panel p-5 sm:p-6 space-y-4"
      >
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-koma-secondary">
            2. Importação de cardápio e migração assistida
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-koma-muted">
            Traga produtos de planilha/texto no Cardápio ou envie uma foto/PDF do seu cardápio atual para a equipe KÔMA preparar a base antes da conferência.
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-koma-border bg-koma-page p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-koma-foreground">
                <FileSpreadsheet size={15} className="text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <span>Cadastro e importação rápida</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                Cadastre pratos direto no Cardápio ou cole a lista por texto/planilha pelo fluxo de implantação inicial.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('cardapio');
                  setActiveSubTab('produtos');
                }}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-bold text-koma-foreground hover:border-emerald-500/40 cursor-pointer"
              >
                Abrir Cardápio <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-koma-border bg-koma-page p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-koma-foreground">
                <FileText size={15} className="text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <span>Migração fiscal de outro sistema</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                Mantenha o emissor atual ativo até validar certificado A1, CSC e série NFC-e com seu responsável fiscal.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setActiveSubTab('fiscal')}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-bold text-koma-foreground hover:border-emerald-500/40 cursor-pointer"
              >
                Revisar Fiscal do restaurante <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {token && loadState === 'loaded' && summary !== null ? (
          <CatalogAssistanceUpload
            accessToken={token}
            assistance={summary.catalogAssistance ?? null}
            onSubmitted={() => void loadSummary()}
          />
        ) : token && loadState === 'loading' ? (
          <div
            role="status"
            data-testid="catalog-assistance-loading"
            className="mt-6 flex items-center gap-2 rounded-2xl border border-koma-border bg-koma-page p-4 text-xs text-koma-muted"
          >
            <Loader2 size={15} className="animate-spin shrink-0" aria-hidden="true" />
            <span>Consultando estado da migração assistida do cardápio…</span>
          </div>
        ) : token && loadState === 'error' ? (
          <div
            role="alert"
            data-testid="catalog-assistance-unavailable"
            className="mt-6 flex flex-col gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-xs leading-relaxed text-amber-950 dark:text-amber-100">
              Não foi possível verificar se já existe cardápio enviado para migração assistida. Consulte novamente antes de enviar outro arquivo para evitar substituição indevida.
            </p>
            <button
              type="button"
              onClick={() => void loadSummary()}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-xs font-bold text-koma-foreground cursor-pointer"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Tentar novamente</span>
            </button>
          </div>
        ) : null}
      </section>

      <section
        aria-label="Ajuda operacional na implantação"
        className="rounded-2xl border border-koma-border bg-koma-panel p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised text-emerald-700 dark:text-emerald-300">
            <CircleHelp size={18} aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-koma-secondary">
              3. Ajuda operacional e suporte
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-koma-muted">
              Dúvidas sobre cardápio, impressora, pagamentos ou conferência fiscal? Abra o diagnóstico guiado e fale com a equipe KÔMA sem sair do painel.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openCustomerSupport()}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-4 text-xs font-bold text-koma-foreground hover:border-emerald-500/40 cursor-pointer"
        >
          <CircleHelp size={15} aria-hidden="true" />
          <span>Abrir ajuda e feedback</span>
        </button>
      </section>

      {qaPreviewsEnabled && (
        <Suspense fallback={null}>
          <QaFeaturePreviews contextLabel="Implantação inicial" />
        </Suspense>
      )}
    </div>
  );
}
