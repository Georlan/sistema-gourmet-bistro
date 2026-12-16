import { useRef } from 'react';
import { ChefHat, ChevronDown, Info, Lock } from 'lucide-react';
import { PrintMonitorPanel } from '../../printing/PrintMonitorPanel';
import type { CashierTab } from '../cashierContracts';
import type { useCashierSettings } from './useCashierSettings';

type BoundaryProps = Pick<
  ReturnType<typeof useCashierSettings>,
  | 'handleTestPrinter'
  | 'isTestingPrinter'
  | 'printSettingsSaveState'
  | 'printHeader'
  | 'setPrintHeader'
  | 'setPrintSettingsSaveState'
  | 'updateConfiguracoes'
  | 'printNamePosition'
  | 'printFooter'
  | 'setPrintFooter'
  | 'unificarViasDelivery'
  | 'setUnificarViasDelivery'
> & {
  printingSettingsTab: 'impressao' | 'mesas' | 'garcom' | 'taxa';
  hasPrinting: boolean;
  setActiveTab: (tab: CashierTab) => void;
  setActiveSubTab: (tab: string) => void;
  isWsConnected?: boolean;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
};

type PrintingStepTarget = 'monitor' | 'destinations' | 'test' | 'queue';

/**
 * Configurações de equipamentos e impressão do Caixa em sequência operacional:
 * 1. Status e diagnóstico do agente
 * 2. Praças e destinos de impressão
 * 3. Teste controlado (sem prometer confirmação física no papel)
 * 4. Fila de jobs e ajustes de cupom/delivery
 */
export function CashierPrintingSettings({
  printingSettingsTab,
  hasPrinting,
  setActiveTab,
  setActiveSubTab,
  isWsConnected = false,
  apiBaseUrl,
  authHeaders,
  handleTestPrinter,
  isTestingPrinter,
  printSettingsSaveState,
  printHeader,
  setPrintHeader,
  setPrintSettingsSaveState,
  updateConfiguracoes,
  printNamePosition,
  printFooter,
  setPrintFooter,
  unificarViasDelivery,
  setUnificarViasDelivery,
}: BoundaryProps) {
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  if (printingSettingsTab !== 'impressao') return null;

  const focusStep = (target: PrintingStepTarget) => {
    const root = workspaceRef.current;
    if (!root) return;

    const scrollAndFocus = (el: HTMLElement | null) => {
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus({ preventScroll: true });
    };

    if (target === 'monitor') {
      const monitor = root.querySelector<HTMLElement>('section[aria-label="Monitor de impressão"]');
      const focusable = monitor?.querySelector<HTMLElement>('button:not(:disabled), summary, [tabindex]') ?? monitor;
      scrollAndFocus(focusable);
      return;
    }

    if (target === 'destinations') {
      const summaries = Array.from(root.querySelectorAll<HTMLElement>('details > summary'));
      const printersSummary = summaries.find((el) => el.textContent?.trim() === 'Impressoras');
      const printersDetails = printersSummary?.parentElement as HTMLDetailsElement | null;
      if (printersDetails && !printersDetails.open) {
        printersDetails.open = true;
      }
      window.requestAnimationFrame(() => {
        const updatedSummaries = Array.from(root.querySelectorAll<HTMLElement>('details > summary'));
        const destSummary = updatedSummaries.find((el) => el.textContent?.trim() === 'Impressoras por destino') ?? null;
        const destDetails = destSummary?.parentElement as HTMLDetailsElement | null;
        if (destDetails && !destDetails.open) {
          destDetails.open = true;
        }
        scrollAndFocus(destSummary ?? printersSummary ?? null);
      });
      return;
    }

    if (target === 'test') {
      const monitor = root.querySelector<HTMLElement>('section[aria-label="Monitor de impressão"]');
      const buttons = Array.from(monitor?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      const testButton = buttons.find((btn) => /Imprimir teste/i.test(btn.textContent || ''));
      const connectButton = buttons.find((btn) => /Preparar impressão|Conectar/i.test(btn.textContent || ''));
      scrollAndFocus(testButton ?? connectButton ?? monitor);
      return;
    }

    if (target === 'queue') {
      const queueSection = root.querySelector<HTMLElement>('section[aria-labelledby$="-queue-heading"]');
      const focusTarget = queueSection?.querySelector<HTMLElement>('button, input, select') ?? queueSection;
      scrollAndFocus(focusTarget);
    }
  };

  const operationalSteps: ReadonlyArray<{
    step: string;
    title: string;
    detail: string;
    actionLabel: string;
    target: PrintingStepTarget;
  }> = [
    {
      step: '1',
      title: 'Status e diagnóstico do agente',
      detail: 'Conexão local do KÔMA Print e aparelho principal.',
      actionLabel: 'Ver status',
      target: 'monitor',
    },
    {
      step: '2',
      title: 'Praças e destinos',
      detail: 'Vincule Cozinha, Bar, Caixa e Entrega às impressoras.',
      actionLabel: 'Abrir destinos',
      target: 'destinations',
    },
    {
      step: '3',
      title: 'Teste controlado',
      detail: 'Envia via curta ao agente; confira a saída no papel.',
      actionLabel: 'Ir para teste',
      target: 'test',
    },
    {
      step: '4',
      title: 'Fila de jobs',
      detail: 'Acompanhe envios em ordem FIFO e reenvie falhas.',
      actionLabel: 'Ver fila de jobs',
      target: 'queue',
    },
  ];

  return (
    <div ref={workspaceRef} className="space-y-6">
      {/* 1. Estado e diagnóstico */}
      <section className="space-y-3" aria-labelledby="printing-status-heading">
        <h3 id="printing-status-heading" className="sr-only">Impressão</h3>

        {!hasPrinting ? (
          <div className="bg-koma-card border border-koma-warning-border rounded-3xl p-6 sm:p-8 text-center max-w-xl mx-auto space-y-3">
            <Lock size={24} className="text-koma-warning-text mx-auto" aria-hidden="true" />
            <h4 className="font-display text-base font-bold text-koma-foreground">Impressão não incluída no Kôma Pocket</h4>
            <p className="text-xs text-koma-secondary leading-relaxed">
              O Pocket acompanha o preparo pela tela na fila da <strong>Cozinha</strong>, sem impressora física. Migre para o
              Kôma Pro ou Premium para liberar impressão automática, destinos por praça e monitoramento de jobs.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('operacao');
                  setActiveSubTab('kds');
                }}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-panel px-4 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised cursor-pointer transition"
              >
                <ChefHat size={15} aria-hidden="true" />
                <span>Abrir fila da Cozinha</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('assinatura_pix');
                  setActiveSubTab('planos_upgrade');
                }}
                className="min-h-11 px-4 py-2 rounded-xl bg-[var(--koma-action-bg)] hover:bg-[var(--koma-action-hover)] text-[var(--koma-action-text)] text-xs font-bold uppercase tracking-wider cursor-pointer transition"
              >
                Comparar planos
              </button>
            </div>
          </div>
        ) : (
          <>
            <section
              aria-labelledby="printing-flow-heading"
              className="rounded-2xl border border-koma-border bg-koma-panel p-3.5 sm:p-4 space-y-3"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <h4 id="printing-flow-heading" className="font-display text-base font-bold text-koma-foreground">
                    Equipamentos e impressão
                  </h4>
                  <p className="text-xs leading-relaxed text-koma-secondary">
                    Configure aqui o agente, os destinos por praça e a fila técnica de jobs. O preparo dos pedidos acontece na fila da <strong>Cozinha</strong>, independente de papel ou impressora ligada.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('operacao');
                    setActiveSubTab('kds');
                  }}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card px-3.5 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                >
                  <ChefHat size={15} aria-hidden="true" />
                  <span>Abrir fila da Cozinha</span>
                </button>
              </div>

              <ol
                aria-label="Sequência operacional de equipamentos e impressão"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
              >
                {operationalSteps.map((item) => (
                  <li
                    key={item.step}
                    className="flex flex-col justify-between gap-2 rounded-xl border border-koma-border bg-koma-card p-3"
                  >
                    <div className="space-y-1">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-koma-accent-text">
                        <span>Passo {item.step}</span>
                      </span>
                      <p className="text-xs font-bold text-koma-foreground leading-snug">{item.title}</p>
                      <p className="text-[11px] leading-snug text-koma-muted">{item.detail}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => focusStep(item.target)}
                      className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-koma-border bg-koma-raised px-3 py-1.5 text-xs font-semibold text-koma-foreground hover:border-koma-accent-border cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    >
                      {item.actionLabel}
                    </button>
                  </li>
                ))}
              </ol>

              <p className="flex items-start gap-2 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-[11px] leading-relaxed text-koma-muted">
                <Info size={14} className="mt-0.5 shrink-0 text-koma-accent-text" aria-hidden="true" />
                <span>
                  O monitoramento acompanha até o agente e o spooler. O KÔMA não confirma saída física no papel — confira o cupom impresso na bancada antes de reenviar.
                </span>
              </p>
            </section>

            <PrintMonitorPanel
              isWsConnected={isWsConnected}
              apiBaseUrl={apiBaseUrl}
              authHeaders={authHeaders}
              onTestPrint={handleTestPrinter}
              testInProgress={isTestingPrinter}
            >
              {({ activePaperWidthMm }) => (
                <>
                  {/* Cupom */}
                  <details className="group overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby="printing-receipt-heading">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-2 text-sm font-bold text-koma-foreground hover:bg-koma-raised [&::-webkit-details-marker]:hidden">
                      <img src="/brand/cashier/detail-print-v2.svg" width={24} height={24} alt="" className="shrink-0" />
                      <span id="printing-receipt-heading" className="flex-1">Cupom</span>
                      {printSettingsSaveState !== 'saved' && (
                        <span
                          className={`self-start sm:self-auto shrink-0 rounded-full px-2.5 py-1 text-[8px] font-extrabold tracking-wider ${
                            printSettingsSaveState === 'error'
                              ? 'koma-badge-danger'
                              : printSettingsSaveState === 'dirty'
                                ? 'koma-badge-warning'
                                : 'koma-badge-success'
                          }`}
                        >
                          {printSettingsSaveState === 'saving'
                            ? 'SALVANDO…'
                            : printSettingsSaveState === 'dirty'
                              ? 'ALTERAÇÕES PENDENTES'
                              : printSettingsSaveState === 'error'
                                ? 'NÃO FOI SALVO'
                                : ''}
                        </span>
                      )}
                      <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-koma-muted group-open:rotate-180" />
                    </summary>

                    <div className="grid grid-cols-1 gap-6 border-t border-koma-border p-4 xl:grid-cols-2">
                      <div className="space-y-4">
                        <div className="space-y-1">
                          <label htmlFor="print-restaurant-name" className="text-[11px] font-bold text-koma-muted uppercase tracking-wider block">
                            Nome do restaurante no cupom:
                          </label>
                          <input
                            id="print-restaurant-name"
                            type="text"
                            value={printHeader}
                            maxLength={80}
                            placeholder="Ex.: Gourmet Bistrô"
                            onChange={(e) => {
                              setPrintHeader(e.target.value);
                              setPrintSettingsSaveState('dirty');
                            }}
                            onBlur={() => updateConfiguracoes({ impressao_nome_restaurante: printHeader })}
                            className="w-full min-h-11 px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs font-medium focus:outline-none focus:border-[var(--koma-focus-ring)] transition"
                          />
                          <p className="text-[11px] text-koma-subtle">Identificador comercial exibido no impresso térmico.</p>
                        </div>

                        <div className="space-y-1">
                          <label htmlFor="print-name-position" className="text-[11px] font-bold text-koma-muted uppercase tracking-wider block">
                            Onde imprimir o nome:
                          </label>
                          <select
                            id="print-name-position"
                            value={printNamePosition}
                            onChange={(e) =>
                              updateConfiguracoes({
                                impressao_nome_posicao: e.target.value as 'cabecalho' | 'rodape' | 'oculto',
                              })
                            }
                            className="w-full min-h-11 px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs font-medium focus:outline-none focus:border-[var(--koma-focus-ring)] transition"
                          >
                            <option value="cabecalho">Cabeçalho — maior destaque</option>
                            <option value="rodape">Rodapé</option>
                            <option value="oculto">Não imprimir</option>
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label htmlFor="print-footer-message" className="text-[11px] font-bold text-koma-muted uppercase tracking-wider block">
                            Mensagem adicional de rodapé:
                          </label>
                          <input
                            id="print-footer-message"
                            type="text"
                            value={printFooter}
                            maxLength={160}
                            placeholder="Ex.: Wi-Fi, chave PIX, endereço ou agradecimento"
                            onChange={(e) => {
                              setPrintFooter(e.target.value);
                              setPrintSettingsSaveState('dirty');
                            }}
                            onBlur={() => updateConfiguracoes({ impressao_mensagem_rodape: printFooter })}
                            className="w-full min-h-11 px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs focus:outline-none focus:border-[var(--koma-focus-ring)] transition"
                          />
                          <p className="text-[11px] text-koma-subtle">Linhas extras no final da comanda térmica.</p>
                        </div>
                      </div>

                      <div className="space-y-2" aria-label="Prévia do layout do cupom">
                        <div className="flex items-center gap-2 text-xs font-semibold text-koma-secondary">
                          <img src="/brand/cashier/detail-print-v2.svg" width={28} height={28} alt="" />
                          Prévia do layout {activePaperWidthMm ? `· ${activePaperWidthMm} mm` : ''}
                        </div>
                        <div className={`mx-auto w-full ${activePaperWidthMm === 58 ? 'max-w-[285px]' : 'max-w-[380px]'} space-y-2 rounded-sm border border-koma-border bg-koma-panel px-4 py-3 text-center text-xs text-koma-foreground`}>
                          {printNamePosition === 'cabecalho' && printHeader && (
                            <strong className="block break-words uppercase">{printHeader}</strong>
                          )}
                          <p className="border-y border-dashed border-koma-border py-2 text-koma-muted">Itens do pedido</p>
                          {printFooter && <p className="break-words">{printFooter}</p>}
                          {printNamePosition === 'rodape' && printHeader && (
                            <strong className="block break-words uppercase">{printHeader}</strong>
                          )}
                        </div>
                        <p className="text-xs text-koma-muted">Mostra nome e rodapé configurados, sem pedido de exemplo.</p>
                      </div>
                    </div>
                  </details>

                  {/* Delivery */}
                  <details className="group overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby="printing-delivery-heading">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-2 text-sm font-bold text-koma-foreground hover:bg-koma-raised [&::-webkit-details-marker]:hidden">
                      <span id="printing-delivery-heading" className="flex-1">Delivery</span>
                      <span className="text-xs font-medium text-koma-muted">{unificarViasDelivery ? 'Via única' : 'Vias separadas'}</span>
                      <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-koma-muted group-open:rotate-180" />
                    </summary>

                    <div
                      className="grid grid-cols-1 gap-3 border-t border-koma-border p-4 sm:grid-cols-2"
                      role="radiogroup"
                      aria-label="Formato das vias de delivery"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!unificarViasDelivery}
                        onClick={() => {
                          setUnificarViasDelivery(false);
                          updateConfiguracoes({ unificar_vias_delivery: false });
                        }}
                        className={`min-h-11 rounded-2xl border p-4 text-left transition cursor-pointer ${
                          !unificarViasDelivery
                            ? 'border-koma-accent-border bg-koma-accent-soft'
                            : 'border-koma-border bg-koma-panel hover:bg-koma-raised'
                        }`}
                      >
                        <span className="flex items-center justify-between gap-3">
                          <strong className="text-xs text-koma-foreground">Vias separadas</strong>
                          {!unificarViasDelivery && (
                            <span className="rounded-full koma-badge-success px-2 py-0.5 text-[10px] font-extrabold">ATUAL</span>
                          )}
                        </span>
                        <span className="mt-1.5 block text-xs leading-relaxed text-koma-muted">
                          Produção recebe a via de cozinha/bar e a expedição recebe a via com cliente e endereço.
                        </span>
                      </button>

                      <button
                        type="button"
                        role="radio"
                        aria-checked={unificarViasDelivery}
                        onClick={() => {
                          setUnificarViasDelivery(true);
                          updateConfiguracoes({ unificar_vias_delivery: true });
                        }}
                        className={`min-h-11 rounded-2xl border p-4 text-left transition cursor-pointer ${
                          unificarViasDelivery
                            ? 'border-koma-accent-border bg-koma-accent-soft'
                            : 'border-koma-border bg-koma-panel hover:bg-koma-raised'
                        }`}
                      >
                        <span className="flex items-center justify-between gap-3">
                          <strong className="text-xs text-koma-foreground">Via única</strong>
                          {unificarViasDelivery && (
                            <span className="rounded-full koma-badge-success px-2 py-0.5 text-[10px] font-extrabold">ATUAL</span>
                          )}
                        </span>
                        <span className="mt-1.5 block text-xs leading-relaxed text-koma-muted">
                          Um único cupom reúne cliente, endereço, itens e pagamento para reduzir papel e passos na expedição.
                        </span>
                      </button>
                    </div>
                  </details>
                </>
              )}
            </PrintMonitorPanel>
          </>
        )}
      </section>
    </div>
  );
}
