import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  Printer,
  Receipt,
  RefreshCw,
  Smartphone,
  Truck,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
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
  const [isTestingWaiterPrinter, setIsTestingWaiterPrinter] = useState(false);
  const [waiterTestFeedback, setWaiterTestFeedback] = useState('');
  const [showAdvancedTests, setShowAdvancedTests] = useState(false);

  const [isConnectingMobile, setIsConnectingMobile] = useState(false);
  const [mobileConnectError, setMobileConnectError] = useState('');
  const [mobileDeepLink, setMobileDeepLink] = useState<string | null>(null);
  const [copiedMobileLink, setCopiedMobileLink] = useState(false);

  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroidClient = /android/i.test(userAgent);
  const isIosClient = /iphone|ipad|ipod/i.test(userAgent)
    || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && /macintosh/i.test(userAgent));

  const showMobilePrinterSetup = isAndroidClient || isIosClient;

  if (printingSettingsTab !== 'impressao') {
    return null;
  }

  const handleConnectMobilePrinter = async () => {
    if (!showMobilePrinterSetup || isConnectingMobile) return;
    setIsConnectingMobile(true);
    setMobileConnectError('');
    try {
      const suffix = Math.random().toString(36).substring(2, 7);
      const requestedAgentId = `android-bt-${suffix}`;
      const response = await fetch(`${apiBaseUrl}/api/print-agents/register`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        // Pair this device without displacing an existing primary printer.
        body: JSON.stringify({ agent_id: requestedAgentId, is_primary: false }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.detail || 'Não foi possível registrar o celular no servidor.');
      }
      const tenantId = data.restaurante_id || 1;
      const agentId = data.agent_id || requestedAgentId;
      const agentToken = data.agent_token;
      if (typeof window !== 'undefined') {
        localStorage.setItem(`koma_print_mobile_agent_id:${tenantId}`, agentId);
      }
      const restaurantName = printHeader || data.restaurant_name || 'KOMA GOURMET';
      const deepLink = `koma-print://connect?backend=${encodeURIComponent(apiBaseUrl)}&tenant=${tenantId}&name=${encodeURIComponent(restaurantName)}&agent_id=${encodeURIComponent(agentId)}&token=${encodeURIComponent(agentToken)}`;

      setMobileDeepLink(deepLink);

      // Apenas Android suporta o app nativo Bluetooth Classic SPP via intent.
      if (isAndroidClient) {
        window.location.href = deepLink;
      }
    } catch (err) {
      setMobileConnectError(err instanceof Error ? err.message : 'Falha ao gerar conexão.');
    } finally {
      setIsConnectingMobile(false);
    }
  };

  const handleTestWaiterPrinter = async (agentId: string | null) => {
    if (isTestingWaiterPrinter) return;
    if (!agentId) {
      setWaiterTestFeedback('Este computador ainda não foi identificado pelo KÔMA Print.');
      return;
    }
    setIsTestingWaiterPrinter(true);
    setWaiterTestFeedback('');
    try {
      const response = await fetch(
        `${apiBaseUrl}/impressao/teste-extremo-garcom?agent_id=${encodeURIComponent(agentId)}`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.detail || 'Não foi possível enviar o teste extremo do garçom.');
      }
      window.dispatchEvent(new Event('koma_print_monitor_refresh'));
      setWaiterTestFeedback('Teste extremo do App do Garçom enviado para a impressora.');
    } catch (error) {
      setWaiterTestFeedback(
        error instanceof Error ? error.message : 'Não foi possível comunicar com a fila de impressão.',
      );
    } finally {
      setIsTestingWaiterPrinter(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Estado e diagnóstico */}
      <section className="space-y-3" aria-labelledby="printing-status-heading">
        <h3 id="printing-status-heading" className="sr-only">Impressão</h3>

        {!hasPrinting ? (
          <div className="bg-koma-card border border-amber-500/20 rounded-3xl p-8 text-center max-w-xl mx-auto space-y-3">
            <Lock size={24} className="text-amber-400 mx-auto" />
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
            setupSlot={
              <>
              {showMobilePrinterSetup && (
                <section aria-label="Configuração de impressão no celular" className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel p-4 shadow-xs space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Smartphone size={16} className="text-emerald-500" />
                        <strong className="text-xs font-bold text-koma-foreground">
                          Celular Android • Impressora Bluetooth (58 mm e 80 mm)
                        </strong>
                      </div>
                      <p className="text-[11px] text-koma-muted leading-relaxed">
                        Conecte a térmica Bluetooth ao Android.
                      </p>
                      {mobileConnectError && (
                        <p className="text-[11px] font-semibold text-rose-500">{mobileConnectError}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleConnectMobilePrinter}
                      disabled={isConnectingMobile}
                      className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl koma-btn-success px-4 text-xs font-bold transition disabled:cursor-wait disabled:opacity-60 cursor-pointer shadow-xs"
                    >
                      {isConnectingMobile ? (
                        <RefreshCw size={15} className="animate-spin" />
                      ) : (
                        <Smartphone size={15} />
                      )}
                      {isConnectingMobile ? 'Gerando conexão…' : 'Conectar Celular'}
                    </button>
                  </div>

                  <details className="border-t border-koma-border pt-3">
                    <summary className="cursor-pointer text-[11px] font-semibold text-koma-foreground">
                      Ver passos de configuração
                    </summary>
                    <ol className="grid grid-cols-1 gap-2 pt-2 text-[11px] text-koma-muted sm:grid-cols-4">
                      <li className="rounded-xl border border-koma-border bg-koma-card/60 px-3 py-2">
                        <strong className="block text-koma-foreground">1. Parear Bluetooth</strong>
                        <span>Ligue a térmica e pareie nas configurações Bluetooth do Android.</span>
                      </li>
                      <li className="rounded-xl border border-koma-border bg-koma-card/60 px-3 py-2">
                        <strong className="block text-koma-foreground">2. Abrir KÔMA Print</strong>
                        <span>Tenha o aplicativo KÔMA Print Android instalado no aparelho.</span>
                      </li>
                      <li className="rounded-xl border border-koma-border bg-koma-card/60 px-3 py-2">
                        <strong className="block text-koma-foreground">3. Vincular loja</strong>
                        <span>Toque em Conectar Celular ou leia o QR Code gerado no outro aparelho.</span>
                      </li>
                      <li className="rounded-xl border border-koma-border bg-koma-card/60 px-3 py-2">
                        <strong className="block text-koma-foreground">4. Conferir papel</strong>
                        <span>Envie o teste e confirme fisicamente a saída do cupom no papel.</span>
                      </li>
                    </ol>
                  </details>

                  {isIosClient && (
                    <div
                      role="note"
                      className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-koma-foreground"
                    >
                      <strong>iPhone / iPad (iOS):</strong> o Safari e o iOS não liberam conexão direta Bluetooth Classic (SPP) para impressoras térmicas pelo navegador. Use este iPhone para acompanhar os pedidos e conecte um celular Android (pelo QR Code gerado em Conectar Celular) para imprimir.
                    </div>
                  )}
                </section>
              )}

              {showMobilePrinterSetup && mobileDeepLink && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
                  <div className="relative w-full max-w-sm rounded-3xl border border-koma-border bg-koma-panel p-6 shadow-2xl space-y-4 text-center">
                    <button
                      type="button"
                      onClick={() => setMobileDeepLink(null)}
                      aria-label="Fechar janela de conexão mobile"
                      className="absolute top-3 right-3 grid min-h-11 min-w-11 place-items-center text-koma-muted hover:text-koma-foreground transition cursor-pointer"
                      title="Fechar"
                    >
                      <X size={18} />
                    </button>

                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-koma-foreground">
                        Conectar Celular ao KÔMA Print
                      </h4>
                      <p className="text-[11px] text-koma-muted leading-relaxed">
                        Aponte a câmera do celular Android para o QR Code abaixo ou abra diretamente no app.
                      </p>
                    </div>

                    <div className="flex justify-center p-3 bg-white rounded-2xl w-fit mx-auto shadow-inner">
                      <QRCodeSVG value={mobileDeepLink} size={180} level="M" />
                    </div>

                    <div className="flex flex-col gap-2 pt-1">
                      {!isIosClient && (
                        <a
                          href={mobileDeepLink}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer"
                        >
                          <ExternalLink size={15} />
                          Abrir no KÔMA Print deste celular
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(mobileDeepLink);
                          setCopiedMobileLink(true);
                          window.setTimeout(() => setCopiedMobileLink(false), 2000);
                        }}
                        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card hover:bg-koma-raised text-koma-foreground text-xs font-semibold transition cursor-pointer"
                      >
                        {copiedMobileLink ? <Check size={15} className="text-emerald-500" /> : <Copy size={15} />}
                        {copiedMobileLink ? 'Link copiado!' : 'Copiar link de conexão'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
              </>
            }
            advancedTestsSlot={({ localAgentId }) => (
              <div className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel shadow-xs">
                <button
                  type="button"
                  onClick={() => setShowAdvancedTests(current => !current)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-koma-raised cursor-pointer"
                  aria-expanded={showAdvancedTests}
                >
                  <span>
                    <strong className="block text-xs font-bold text-koma-foreground">Testes avançados</strong>
                    <span className="block text-[10px] text-koma-muted">
                      Ferramentas de homologação; não são necessárias na operação diária.
                    </span>
                  </span>
                  {showAdvancedTests ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>

                {showAdvancedTests && (
                  <div className="flex flex-col gap-3 border-t border-koma-border p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <strong className="text-xs font-bold text-koma-foreground">Teste extremo do App do Garçom</strong>
                      <p className="text-[11px] text-koma-muted leading-relaxed">
                        Gera uma comanda sintética extrema sem criar pedido real, estoque ou movimento de caixa.
                      </p>
                      {waiterTestFeedback && (
                        <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                          {waiterTestFeedback}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={isTestingWaiterPrinter}
                      onClick={() => void handleTestWaiterPrinter(localAgentId)}
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card px-4 text-xs font-bold text-koma-foreground transition hover:border-emerald-500/40 hover:text-emerald-600 disabled:cursor-wait disabled:opacity-60 dark:hover:text-emerald-300 cursor-pointer"
                    >
                      {isTestingWaiterPrinter ? (
                        <RefreshCw size={15} className="animate-spin text-emerald-500" />
                      ) : (
                        <Printer size={15} />
                      )}
                      {isTestingWaiterPrinter ? 'Enviando…' : 'Gerar comanda de teste'}
                    </button>
                  </div>
                )}
              </div>
            )}
          >
            {({ activePaperWidthMm }) => (
              <>
                {/* 3. Cupom */}
                <details className="group overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby="printing-receipt-heading">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm font-bold text-koma-foreground hover:bg-koma-raised [&::-webkit-details-marker]:hidden">
                    <Receipt size={16} aria-hidden="true" className="shrink-0 text-koma-muted" />
                    <span id="printing-receipt-heading" className="flex-1">Cupom</span>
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
                            : 'SALVO NO RESTAURANTE'}
                    </span>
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

                    {/* Prévia aproximada: adaptada à largura da impressora ativa (58 mm ou 80 mm). */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-serif font-bold text-koma-secondary">
                          Prévia aproximada
                        </span>
                        <span className="rounded-full border border-koma-border px-2 py-1 text-[8px] text-koma-muted">
                          {activePaperWidthMm ? `exemplo em escala (${activePaperWidthMm} mm)` : 'exemplo em escala'}
                        </span>
                      </div>
                      <div className={`mx-auto w-full ${activePaperWidthMm === 58 ? 'max-w-[285px] text-[9px]' : 'max-w-[380px] text-[10px]'} bg-[#FFFFFC] text-black px-5 py-4 rounded-sm border border-gray-300 font-mono leading-[1.25] shadow-[0_14px_30px_rgba(0,0,0,0.35)] transition-all`}>
                        {printNamePosition === 'cabecalho' && printHeader && (
                          <>
                            <div className="text-center font-bold uppercase text-[12px] leading-tight">
                              {printHeader}
                            </div>
                            <div className="border-t border-dashed border-gray-500 my-1.5" />
                          </>
                        )}

                        <div className="text-center font-bold text-[12px]">CONSUMO NO LOCAL</div>
                        <div className="border-t border-dashed border-gray-500 my-1.5" />
                        <div className="text-center font-bold text-[11px]">MESA: 3</div>
                        <div className="text-center font-bold text-[11px]">PEDIDO #305</div>
                        <div className="flex justify-between">
                          <span>DATA: 28/07/2026</span>
                          <span>HORA: 18:01</span>
                        </div>
                        <div>GARÇOM: GEORLAN</div>
                        <div className="border-t border-dashed border-gray-500 my-1.5" />

                        <div className="space-y-1">
                          <div className="flex justify-between gap-3">
                            <span>3x HAMBÚRGUER TRADICIONAL</span>
                            <span className="shrink-0">R$ 57,00</span>
                          </div>
                          <div className="pl-3 text-[8px] text-gray-700">OBS: SEM CHEDDAR</div>
                          <div className="flex justify-between gap-3">
                            <span>2x HEINEKEN LONG NECK</span>
                            <span className="shrink-0">R$ 24,00</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span>1x BAGUETE DE COSTELA</span>
                            <span className="shrink-0">R$ 36,00</span>
                          </div>
                          <div className="pl-3 text-[8px] text-gray-700">OBS: SEM SALADA</div>
                        </div>

                        <div className="border-t border-dashed border-gray-500 my-1.5" />
                        <div className="text-center font-bold">CLIENTE: PAULO</div>
                        <div className="flex justify-between gap-3">
                          <span>1x CHEESE BACON</span>
                          <span className="shrink-0">R$ 25,00</span>
                        </div>
                        <div className="flex justify-between gap-3">
                          <span>1x HAMBÚRGUER SUÍNO</span>
                          <span className="shrink-0">R$ 19,00</span>
                        </div>
                        <div className="border-t border-dashed border-gray-500 my-1.5" />
                        <div className="flex justify-between">
                          <span>SUBTOTAL CONSUMO GERAL</span>
                          <span>R$ 117,00</span>
                        </div>
                        <div className="flex justify-between">
                          <span>SUBTOTAL PAULO</span>
                          <span>R$ 44,00</span>
                        </div>
                        <div className="border-y border-double border-koma-border my-1.5 py-1 flex justify-between font-bold text-[11px]">
                          <span>TOTAL GERAL DA MESA</span>
                          <span>R$ 161,00</span>
                        </div>

                        <div className="text-center text-[9px] mt-2">
                          <span className="block">Gerenciado por Kôma</span>
                          <span className="block">Documento não fiscal</span>
                          {printFooter && <span className="block mt-1 uppercase">{printFooter}</span>}
                          {printNamePosition === 'rodape' && printHeader && (
                            <span className="block font-bold mt-1 uppercase">{printHeader}</span>
                          )}
                        </div>
                      </div>
                      <p className="text-[8px] leading-relaxed text-koma-muted">
                        O nome, a posição e o rodapé acima atualizam esta simulação. A impressão real usa o formatador
                        do servidor e ajusta as quebras à largura da térmica.
                      </p>
                    </div>
                  </div>
                </details>

                {/* 4. Delivery */}
                <details className="group overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby="printing-delivery-heading">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm font-bold text-koma-foreground hover:bg-koma-raised [&::-webkit-details-marker]:hidden">
                    <Truck size={16} aria-hidden="true" className="shrink-0 text-koma-muted" />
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
