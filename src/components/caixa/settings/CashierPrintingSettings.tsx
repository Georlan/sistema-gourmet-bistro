import { ChevronDown, Lock } from 'lucide-react';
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

/**
 * Configurações de impressão do Caixa estruturadas em três contextos operacionais:
 * 1. Estado e diagnóstico (status da fila, monitor e testes)
 * 2. Cupom (personalização do comprovante e prévia visual)
 * 3. Delivery (regra e efeito operacional da unificação de vias)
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
  if (printingSettingsTab !== 'impressao') return null;

  return (
    <div className="space-y-6">
      {/* 1. Estado e diagnóstico */}
      <section className="space-y-3" aria-labelledby="printing-status-heading">
        <h3 id="printing-status-heading" className="sr-only">Impressão</h3>

        {!hasPrinting ? (
          <div className="bg-koma-card border border-amber-500/20 rounded-3xl p-8 text-center max-w-xl mx-auto space-y-3">
            <Lock size={24} className="text-amber-700 dark:text-amber-300 mx-auto" />
            <h4 className="text-koma-foreground font-bold">Impressão não incluída no Kôma Pocket</h4>
            <p className="text-[11px] text-koma-subtle leading-relaxed">
              O Pocket acompanha o preparo pela tela, sem impressora. Migre para o Kôma Pro ou Premium para
              liberar impressão automática e monitoramento de fila.
            </p>
            <button
              type="button"
              onClick={() => {
                setActiveTab('assinatura_pix');
                setActiveSubTab('planos_upgrade');
              }}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold uppercase tracking-wider cursor-pointer transition"
            >
              Comparar planos
            </button>
          </div>
        ) : (
          <>
            <PrintMonitorPanel
                isWsConnected={isWsConnected}
            apiBaseUrl={apiBaseUrl}
            authHeaders={authHeaders}
            onTestPrint={handleTestPrinter}
            testInProgress={isTestingPrinter}
          >
            {({ activePaperWidthMm }) => (
              <>
                {/* 3. Cupom */}
                <details className="group overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby="printing-receipt-heading">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-2 text-sm font-bold text-koma-foreground hover:bg-koma-raised [&::-webkit-details-marker]:hidden">
                    <img src="/brand/cashier/detail-print-v2.svg" width={24} height={24} alt="" className="shrink-0" />
                    <span id="printing-receipt-heading" className="flex-1">Cupom</span>
                    {printSettingsSaveState !== 'saved' && <span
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
                    </span>}
                    <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-koma-muted group-open:rotate-180" />
                  </summary>

                  <div className="grid grid-cols-1 gap-6 border-t border-koma-border p-4 xl:grid-cols-2">
                    <div className="space-y-4">
                      <div className="space-y-1">
                        <label htmlFor="print-restaurant-name" className="text-[9px] font-bold text-koma-muted uppercase tracking-wider block">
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
                          className="w-full px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs font-medium focus:outline-none focus:border-emerald-500/60 transition"
                        />
                        <p className="text-[10px] text-koma-subtle">Identificador comercial exibido no impresso térmico.</p>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="print-name-position" className="text-[9px] font-bold text-koma-muted uppercase tracking-wider block">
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
                          className="w-full px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs font-medium focus:outline-none focus:border-emerald-500/60 transition"
                        >
                          <option value="cabecalho">Cabeçalho — maior destaque</option>
                          <option value="rodape">Rodapé</option>
                          <option value="oculto">Não imprimir</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="print-footer-message" className="text-[9px] font-bold text-koma-muted uppercase tracking-wider block">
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
                          className="w-full px-3.5 py-2.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-xs focus:outline-none focus:border-emerald-500/60 transition"
                        />
                        <p className="text-[10px] text-koma-subtle">Linhas extras no final da comanda térmica.</p>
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

                {/* 4. Delivery */}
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
                      className={`rounded-2xl border p-4 text-left transition cursor-pointer ${
                        !unificarViasDelivery
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-koma-border bg-koma-panel hover:bg-koma-raised'
                      }`}
                    >
                      <span className="flex items-center justify-between gap-3">
                        <strong className="text-xs text-koma-foreground">Vias separadas</strong>
                        {!unificarViasDelivery && (
                          <span className="rounded-full koma-badge-success px-2 py-0.5 text-[8px] font-extrabold">ATUAL</span>
                        )}
                      </span>
                      <span className="mt-1.5 block text-[10px] leading-relaxed text-koma-muted">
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
                      className={`rounded-2xl border p-4 text-left transition cursor-pointer ${
                        unificarViasDelivery
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-koma-border bg-koma-panel hover:bg-koma-raised'
                      }`}
                    >
                      <span className="flex items-center justify-between gap-3">
                        <strong className="text-xs text-koma-foreground">Via única</strong>
                        {unificarViasDelivery && (
                          <span className="rounded-full koma-badge-success px-2 py-0.5 text-[8px] font-extrabold">ATUAL</span>
                        )}
                      </span>
                      <span className="mt-1.5 block text-[10px] leading-relaxed text-koma-muted">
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
