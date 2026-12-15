import { SubscriptionControl } from './SubscriptionControl';
import React, { useState, useEffect, useRef } from 'react';
import clsx from 'clsx';
import { motion } from 'motion/react';
import { Card, CardContent, CardHeader } from '../ui/card';
import {
  CheckCircle2,
  Sparkles,
  MessageSquare,
  ArrowUpRight,
  ShieldCheck,
  Check,
  CheckCheck,
  X,
  Info,
  ChevronDown,
  ChevronUp,
  Layers,
} from 'lucide-react';
import {
  SUBSCRIPTION_PLANS,
  PLAN_COMPARISON_MATRIX,
  SubscriptionPlanId,
  SubscriptionEntitlements,
  getSubscriptionPlan,
  resolveAccountCapabilityMatrix,
  FeatureComparisonRow,
  ANNUAL_DISCOUNT_RATE,
  ONBOARDING_OFFER,
  formatCurrency,
  formatPercentage,
  getSubscriptionPricing
} from '../../config/subscriptionPlans';
import { KOMA_LANDING_CONFIG } from '../../landing/config/landingConfig';
import { ContractDocumentsPanel } from './ContractDocumentsPanel';
import { CommercialModulesCatalog } from './CommercialModulesCatalog';

interface AssinaturaPixTabProps {
  currentPlanId: SubscriptionPlanId;
  hasPrinting: boolean;
  hasOnlineMenu: boolean;
  entitlements?: SubscriptionEntitlements;
  activeSubTab: string;
  setActiveSubTab: (tab: string) => void;
  onOpenFiscal?: () => void;
  isTestPlan?: boolean;
  bannerNotice?: string | null;
}

const PricingSwitch = ({ isYearly, onSwitch }: { isYearly: boolean; onSwitch: (yearly: boolean) => void }) => {
  return (
    <div className="flex justify-center my-3">
      <div className="relative z-10 mx-auto flex w-fit rounded-full bg-koma-panel border border-koma-border p-1">
        <button
          type="button"
          aria-pressed={!isYearly}
          onClick={() => onSwitch(false)}
          className={`relative z-10 w-fit min-h-11 rounded-full sm:px-5 px-4 py-1 text-xs font-bold transition-colors cursor-pointer ${
            !isYearly ? "text-zinc-950" : "text-koma-subtle hover:text-koma-foreground"
          }`}
        >
          {!isYearly && (
            <motion.span
              layoutId="switch_koma"
              className="absolute inset-0 rounded-full bg-emerald-500 shadow-md shadow-emerald-950/50"
              transition={{ type: "spring", stiffness: 500, damping: 30 }}
            />
          )}
          <span className="relative">Mensal</span>
        </button>

        <button
          type="button"
          aria-pressed={isYearly}
          onClick={() => onSwitch(true)}
          className={`relative z-10 w-fit min-h-11 flex-shrink-0 rounded-full sm:px-5 px-4 py-1 text-xs font-bold transition-colors cursor-pointer ${
            isYearly ? "text-zinc-950" : "text-koma-subtle hover:text-koma-foreground"
          }`}
        >
          {isYearly && (
            <motion.span
              layoutId="switch_koma"
              className="absolute inset-0 rounded-full bg-emerald-500 shadow-md shadow-emerald-950/50"
              transition={{ type: "spring", stiffness: 500, damping: 30 }}
            />
          )}
          <span className="relative flex items-center gap-1.5">
            Anual
            <span className={`rounded-full px-2 py-0.5 text-[9px] font-extrabold transition-colors ${
              isYearly ? "bg-zinc-950/20 text-zinc-950" : "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
            }`}>
              Economize {ANNUAL_DISCOUNT_RATE * 100}%
            </span>
          </span>
        </button>
      </div>
    </div>
  );
};

export const AssinaturaPixTab: React.FC<AssinaturaPixTabProps> = ({
  currentPlanId,
  hasPrinting,
  hasOnlineMenu,
  entitlements,
  activeSubTab,
  setActiveSubTab,
  onOpenFiscal,
  isTestPlan = false,
  bannerNotice
}) => {
  const [selectedPlanId, setSelectedPlanId] = useState<SubscriptionPlanId>(currentPlanId);
  const [isAccordionOpen, setIsAccordionOpen] = useState(false);
  const [isYearly, setIsYearly] = useState(false);

  const pricingRef = useRef<HTMLDivElement>(null);
  const currentPlan = getSubscriptionPlan(currentPlanId);
  const capabilityMatrix = resolveAccountCapabilityMatrix(currentPlanId, entitlements);
  const activeCapabilities = capabilityMatrix.filter((cap) => (cap.authoritative ? cap.active : cap.includedInPlan));
  const upgradeCapabilities = capabilityMatrix.filter((cap) => !(cap.authoritative ? cap.active : cap.includedInPlan));

  useEffect(() => {
    if (bannerNotice) {
      setActiveSubTab('planos_upgrade');
    }
  }, [bannerNotice, setActiveSubTab]);

  const groupedMatrix = PLAN_COMPARISON_MATRIX.reduce((acc, row) => {
    if (!acc[row.category]) acc[row.category] = [];
    acc[row.category].push(row);
    return acc;
  }, {} as Record<string, FeatureComparisonRow[]>);

  const getPlanContactUrl = (planName: string) => {
    const message = `Olá! Quero falar sobre o ${planName} para o meu restaurante.`;
    return `https://wa.me/${KOMA_LANDING_CONFIG.whatsappNumber}?text=${encodeURIComponent(message)}`;
  };

  return (
    <div className={`space-y-6 text-left pb-12 ${activeSubTab === 'meu_plano' ? '' : 'animate-fade-in'}`}>
      {/* BANNER FIXO PARA AVISO DE REDIRECIONAMENTO */}
      {bannerNotice && activeSubTab === 'planos_upgrade' && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/35 rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-950 dark:text-amber-200 text-xs shadow-sm">
          <div className="flex items-center gap-2.5">
            <Info size={20} className="shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <span>{bannerNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const el = document.getElementById('koma-plans-grid');
              if (el) el.scrollIntoView({ behavior: 'smooth' });
            }}
            className="min-h-11 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold rounded-xl text-[10px] uppercase tracking-wider transition-all shrink-0 cursor-pointer shadow-xs"
          >
            Ver Planos Disponíveis
          </button>
        </div>
      )}

      {/* 2. SUB-ABA 1: MEU PLANO & CONSUMO DO MÊS */}
      {activeSubTab === 'meu_plano' && (
        <div className="space-y-6">
          <SubscriptionControl />
          {/* RESUMO CONSOLIDADO DO PLANO E MÓDULOS DA CONTA */}
          <section
            aria-label="Recursos e módulos da conta"
            className="bg-koma-panel border border-koma-border p-5 rounded-3xl space-y-4 shadow-sm"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-koma-border pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-serif text-base font-bold text-koma-foreground">{currentPlan.name}</h4>
                  <span className="koma-badge-success px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1">
                    <CheckCircle2 size={12} aria-hidden="true" />
                    <span>Plano Ativo</span>
                  </span>
                </div>
                <p className="text-xs text-koma-muted mt-1">{currentPlan.tagline}</p>
              </div>

              <div className="text-left sm:max-w-[240px] sm:text-right">
                <span className="block text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  {entitlements ? 'Permissões autorizadas pelo servidor' : 'Catálogo do plano'}
                </span>
                <span className="mt-1 block text-xs leading-4 text-koma-muted">
                  Valores contratados ficam no comprovante. Comissão KÔMA: 0% nos pagamentos online.
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              {isTestPlan && (
                <span className="px-3 py-1 rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-800 dark:text-sky-300 font-bold">
                  Modo de teste Premium — assinatura não alterada
                </span>
              )}
              <span className={clsx(
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border font-bold',
                hasPrinting
                  ? 'koma-badge-success'
                  : 'bg-koma-raised border-koma-border text-koma-muted'
              )}>
                {hasPrinting ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
                <span>{hasPrinting ? 'Impressão Automática Incluída' : 'Sem Impressão Automática'}</span>
              </span>
              <span className={clsx(
                'px-3 py-1 rounded-xl border font-bold',
                hasOnlineMenu
                  ? 'koma-badge-success'
                  : 'koma-badge-warning'
              )}>
                {hasOnlineMenu ? 'Cardápio Digital Incluído' : 'Cardápio incluído — consulte a ativação'}
              </span>
            </div>

            <div className="grid gap-4 md:grid-cols-2 pt-1">
              <div className="rounded-2xl border border-koma-border bg-koma-page p-4 space-y-2.5">
                <h5 className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Módulos ativos na loja ({activeCapabilities.length})
                </h5>
                <ul className="space-y-2 text-xs">
                  {activeCapabilities.map((cap) => (
                    <li key={cap.id} className="flex items-start gap-2">
                      <Check size={14} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      <div>
                        <span className="font-semibold text-koma-foreground">{cap.name}</span>
                        <span className="block text-koma-muted">{cap.description}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-2xl border border-koma-border bg-koma-page p-4 space-y-2.5">
                <h5 className="text-xs font-bold uppercase tracking-wider text-koma-muted">
                  Disponíveis em outros planos ({upgradeCapabilities.length})
                </h5>
                {upgradeCapabilities.length === 0 ? (
                  <p className="text-xs text-koma-muted">Todos os módulos do catálogo atual estão ativos nesta conta.</p>
                ) : (
                  <ul className="space-y-2 text-xs">
                    {upgradeCapabilities.map((cap) => (
                      <li key={cap.id} className="flex items-start gap-2">
                        <X size={14} className="mt-0.5 shrink-0 text-koma-muted" aria-hidden="true" />
                        <div>
                          <span className="font-semibold text-koma-foreground">{cap.name}</span>
                          <span className="block text-koma-muted">{cap.description}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="pt-2 space-y-3">
              <p className="text-xs text-koma-muted">
                Este cartão resume as capacidades do restaurante. Consulte “Contrato e documentos” para ver os valores originais do aceite. Comissão KÔMA efetiva: 0% nos próximos pagamentos online.
              </p>
              <button
                type="button"
                onClick={() => setActiveSubTab('planos_upgrade')}
                className="w-full min-h-11 py-3 koma-btn-success rounded-2xl text-xs uppercase tracking-wider transition-all cursor-pointer shadow-sm flex items-center justify-center gap-2"
              >
                <span>Comparar planos</span>
                <ArrowUpRight size={16} />
              </button>
            </div>
          </section>

          <section
            aria-label="Separação entre faturamento KÔMA e fiscal do restaurante"
            className="rounded-2xl border border-koma-border bg-koma-panel p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <h4 className="text-xs font-bold uppercase tracking-wider text-koma-secondary">
                Faturamento SaaS do KÔMA ≠ Fiscal do restaurante
              </h4>
              <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                Esta área trata exclusivamente da mensalidade, faturas e contrato de licenciamento do KÔMA. A configuração de NFC-e, certificado A1, CSC e tributação dos pratos fica separada em Configurações → Fiscal.
              </p>
            </div>
            {onOpenFiscal && (
              <button
                type="button"
                onClick={onOpenFiscal}
                className="min-h-11 shrink-0 rounded-xl border border-koma-border bg-koma-raised px-4 py-2 text-xs font-bold text-koma-foreground hover:border-emerald-500/40 cursor-pointer"
              >
                Abrir Fiscal do restaurante
              </button>
            )}
          </section>
        </div>
      )}

      {(activeSubTab === 'meu_plano' || activeSubTab === 'planos_upgrade') && <CommercialModulesCatalog />}

      {activeSubTab === 'contrato_documentos' && <ContractDocumentsPanel />}

      {/* 3. SUB-ABA 2: PLANOS & UPGRADE */}
      {activeSubTab === 'planos_upgrade' && (
        <div className="space-y-6 animate-fade-in" ref={pricingRef}>
          {/* TOPO SEM BLUR OU ATRASO DE VISIBILIDADE */}
          <div id="koma-plans-grid" className="text-center max-w-2xl mx-auto space-y-2">
            <h3 className="text-2xl sm:text-3xl font-serif font-bold text-koma-foreground">
              Planos que escalam com o seu{" "}
              <span className="border border-dashed border-emerald-600 dark:border-emerald-500 px-2 py-0.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 inline-block">
                restaurante
              </span>
            </h3>

            <p className="text-xs text-koma-subtle">
              Implantação padrão gratuita. Adicionais avulsos em preparação. 0% de comissão KÔMA nos pedidos online dos três planos.
            </p>

            {/* CHAVEADOR DE PERÍODO (MENSAL / ANUAL) */}
            <div>
              <PricingSwitch isYearly={isYearly} onSwitch={setIsYearly} />
              <p className="min-h-4 text-[10px] text-koma-muted">
                {isYearly ? 'Pocket, Pro e Premium: 10% de desconto somente no componente fixo; a taxa KÔMA por pedido online não muda' : 'Oferta atual mensal para comparação'}
              </p>
            </div>
          </div>

          {/* GRID RESPONSIVO DE PLANOS */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-5 items-stretch max-w-7xl mx-auto pt-4 pb-2">
            {SUBSCRIPTION_PLANS.map((plan) => {
              const isCurrent = currentPlanId === plan.id;
              const isSelected = selectedPlanId === plan.id;
              const isPopular = plan.recommended;

              const pricing = getSubscriptionPricing(plan.price);
              const displayPrice = isYearly
                ? pricing.annualMonthlyEquivalent
                : pricing.monthly;

              return (
                <div
                  key={plan.id}
                  className={clsx('flex flex-col', isPopular && 'mt-3 md:mt-0')}
                >
                  <Card
                    onClick={() => setSelectedPlanId(plan.id)}
                    className={clsx(
                      'relative h-full flex flex-col justify-between transition-all duration-200 cursor-pointer rounded-2xl sm:rounded-3xl border text-left overflow-visible',
                      isPopular
                        ? 'bg-koma-card border-emerald-500 shadow-lg ring-2 ring-emerald-500/20 md:-translate-y-1 z-10'
                        : isSelected
                        ? 'bg-koma-raised border-emerald-500/60 shadow-md'
                        : 'bg-koma-panel border-koma-border hover:border-koma-border-strong'
                    )}
                  >
                    {/* Badge do plano recomendado */}
                    {isPopular && (
                      <div className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 sm:px-3.5 sm:py-1 rounded-full bg-emerald-600 text-white text-[8px] sm:text-[9px] font-extrabold uppercase tracking-widest shadow-md flex items-center gap-1 z-20">
                        <Sparkles size={11} />
                        <span>Mais recomendado</span>
                      </div>
                    )}

                    <CardHeader className="p-4 sm:p-5 pb-2 sm:pb-3">
                      <div className="flex justify-between items-start">
                        <h4 className="text-lg sm:text-xl font-bold text-koma-foreground mb-0.5 sm:mb-1 font-serif">
                          {plan.name}
                        </h4>
                      </div>
                      <p className="text-xs text-koma-subtle min-h-0 sm:min-h-[32px]">{plan.tagline}</p>

                      <div className="mt-3 sm:mt-4 pt-3 sm:pt-4 border-t border-koma-border min-w-0">
                        <div className="flex items-end gap-1 whitespace-nowrap">
                          <span className="text-2xl sm:text-3xl font-extrabold font-mono text-emerald-700 dark:text-emerald-400 tracking-tight">
                            {formatCurrency(displayPrice)}
                          </span>
                          <span className="text-koma-muted text-xs font-mono pb-0.5 sm:pb-1">/mês</span>
                        </div>
                        <p className="mt-0.5 sm:mt-1 min-h-4 text-[10px] leading-4 text-koma-muted font-medium">
                          {isYearly
                            ? `${formatCurrency(pricing.annualTotal)} cobrados anualmente`
                            : 'Cobrança mensal · implantação padrão gratuita'}
                        </p>
                        <p className="mt-1 text-[10px] leading-4 text-koma-muted">
                          Taxa KÔMA: <strong className="text-emerald-700 dark:text-emerald-400">{plan.splitFeeRate === 0 ? '0%' : formatPercentage(plan.splitFeeRate)}</strong> por pedido online pago
                        </p>
                        {isYearly && <p className="mt-2 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">Economize {formatCurrency(pricing.annualSavings)} por ano no componente fixo</p>}
                      </div>
                    </CardHeader>

                    <CardContent className="p-4 sm:p-5 pt-1 sm:pt-2 flex-grow flex flex-col justify-between space-y-3 sm:space-y-4">
                      {/* Botão de Ação do Card */}
                      <div className="pt-1">
                        {isCurrent ? (
                          <div className="w-full py-2.5 koma-badge-success font-bold rounded-xl text-[10px] uppercase tracking-wider text-center flex items-center justify-center gap-1.5 shadow-xs">
                            <ShieldCheck size={14} />
                            <span>Plano Atual</span>
                          </div>
                        ) : (
                          <a
                            href={getPlanContactUrl(plan.name)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Falar sobre o ${plan.name} no WhatsApp`}
                            className={clsx(
                              'w-full min-h-11 py-2.5 rounded-xl font-bold text-[10px] uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors shadow-xs',
                              isPopular
                                ? 'koma-btn-success'
                                : 'bg-koma-raised text-koma-foreground border border-koma-border hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-400'
                            )}
                          >
                            <MessageSquare size={13} />
                            <span>Falar sobre este plano</span>
                          </a>
                        )}
                      </div>

                      {/* Lista de Recursos com Ícone CheckCheck */}
                      <div className="space-y-2 sm:space-y-3 pt-1 sm:pt-2">
                        <span className="text-[9px] font-bold text-koma-muted uppercase tracking-wider block">
                          Recursos Inclusos:
                        </span>
                        <ul className="space-y-1.5 sm:space-y-2 font-medium text-xs">
                          {plan.features.map((feature, featureIndex) => (
                            <li key={featureIndex} className="flex items-start">
                              <span className="h-4 w-4 sm:h-5 sm:w-5 bg-emerald-500/15 border border-emerald-500/30 rounded-full grid place-content-center mt-0.5 mr-2 shrink-0">
                                <CheckCheck className="h-2.5 w-2.5 sm:h-3 sm:w-3 text-emerald-700 dark:text-emerald-400" />
                              </span>
                              <span className="text-xs text-koma-foreground leading-snug">{feature}</span>
                            </li>
                          ))}
                        </ul>
                        {plan.upcomingFeatures.length > 0 && (
                          <div className="space-y-1 border-t border-koma-border pt-2">
                            <span className="text-[10px] font-bold text-koma-muted">Em preparação — fora da oferta atual</span>
                            {plan.upcomingFeatures.map(feature => <p key={feature} className="text-xs text-koma-muted">{feature}</p>)}
                          </div>
                        )}
                      </div>

                      <div className="border-t border-koma-border pt-3" aria-label={`Pagamento online do ${plan.name}`}>
                        <span className="text-[9px] font-bold text-koma-muted uppercase tracking-wider">Pagamentos online</span>
                        <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs">
                          <span>Taxa KÔMA por pedido online pago</span>
                          <strong className="text-emerald-700 dark:text-emerald-400">{plan.splitFeeRate === 0 ? '0%' : formatPercentage(plan.splitFeeRate)}</strong>
                        </div>
                        <p className="mt-3 text-[10px] leading-4 text-koma-muted">
                          Implantação padrão gratuita. Adicionais avulsos em preparação. Custos do provedor de pagamento são separados.
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              );
            })}
          </div>

          {/* Regras comerciais simples e transparentes. */}
          <div className="p-5 bg-koma-panel border border-koma-border rounded-3xl text-left space-y-3 shadow-sm">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <strong className="text-koma-foreground font-serif text-sm block">Implantação padrão gratuita</strong>
                <p className="text-xs text-koma-muted mt-1">Implantação VIP opcional: {formatCurrency(ONBOARDING_OFFER.vip_price)}.</p>
              </div>
              <div>
                <strong className="text-koma-foreground font-serif text-sm block">Adicionais especializados</strong>
                <p className="text-xs text-koma-muted mt-1">Confira o catálogo de módulos em preparação; a contratação avulsa depende de homologação.</p>
              </div>
              <div>
                <strong className="text-koma-foreground font-serif text-sm block">0% de comissão KÔMA</strong>
                <p className="text-xs text-koma-muted mt-1">O KÔMA não cobra comissão por pedido online.</p>
              </div>
            </div>
            <p className="text-[10px] text-koma-muted leading-relaxed border-t border-koma-border pt-3">
              O desconto anual reduz somente a assinatura fixa; a taxa por pedido permanece a mesma. Tarifas de gateways, adquirentes e Mercado Pago são separadas e pagas diretamente ao provedor conectado.
            </p>
          </div>

          {/* ACCORDION PARA TABELA COMPARATIVA DETALHADA */}
          <div className="bg-koma-panel border border-koma-border rounded-3xl overflow-hidden transition-all shadow-sm">
            <button
              type="button"
              aria-expanded={isAccordionOpen}
              onClick={() => setIsAccordionOpen(!isAccordionOpen)}
              className="w-full min-h-11 p-5 border border-transparent hover:bg-koma-raised flex items-center justify-between transition-colors cursor-pointer text-left"
            >
              <div className="flex items-center gap-2.5">
                <Layers size={18} className="text-emerald-700 dark:text-emerald-400" />
                <div>
                  <h4 className="font-serif font-bold text-sm text-koma-foreground">Ver Comparativo Completo de Recursos (Tabela Detalhada)</h4>
                  <span className="text-[10px] text-koma-muted block mt-0.5">
                    {isAccordionOpen ? 'Clique para recolher o detalhamento linha a linha' : 'Clique para expandir a comparação completa de funcionalidades'}
                  </span>
                </div>
              </div>
              <div className="p-2 bg-koma-raised border border-koma-border rounded-xl text-koma-foreground">
                {isAccordionOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </div>
            </button>

            {isAccordionOpen && (
              <div className="p-5 border-t border-koma-border space-y-4 animate-fade-in">
                <div className="overflow-x-auto min-w-full border border-koma-border rounded-2xl">
                  <table className="w-full text-left text-xs font-mono">
                    <thead>
                      <tr className="bg-koma-raised border-b border-koma-border text-koma-foreground uppercase text-[9px] font-extrabold tracking-wider">
                        <th className="p-3.5 font-sans">Funcionalidade</th>
                        {SUBSCRIPTION_PLANS.map((plan) => (
                          <th
                            key={plan.id}
                            className={clsx(
                              'p-3.5 text-center font-mono whitespace-nowrap',
                              plan.recommended ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-extrabold' : 'text-koma-foreground'
                            )}
                          >
                            {plan.name} ({formatCurrency(plan.price)})
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-koma-border text-koma-foreground">
                      {Object.entries(groupedMatrix).map(([category, rows]) => (
                        <React.Fragment key={category}>
                          <tr className="bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 font-extrabold text-[10px] uppercase tracking-wider border-y border-koma-border">
                            <td colSpan={4} className="p-2.5 pl-3.5 font-sans">
                              {category}
                            </td>
                          </tr>

                          {rows.map((row, idx) => (
                            <tr key={idx} className="hover:bg-koma-raised/60 transition-colors text-[10px]">
                              <td className="p-3.5 font-sans font-semibold text-koma-foreground pl-6">
                                {row.feature}
                              </td>

                              <td className="p-3.5 text-center">
                                {typeof row.pocket === 'boolean' ? (
                                  row.pocket ? (
                                    <Check size={16} className="text-emerald-700 dark:text-emerald-400 mx-auto stroke-[2.5]" />
                                  ) : (
                                    <X size={15} className="text-koma-muted mx-auto opacity-40" />
                                  )
                                ) : (
                                  <span className="text-koma-foreground font-medium">{row.pocket}</span>
                                )}
                              </td>

                              <td className="p-3.5 text-center bg-emerald-500/5">
                                {typeof row.pro === 'boolean' ? (
                                  row.pro ? (
                                    <Check size={16} className="text-emerald-700 dark:text-emerald-400 mx-auto stroke-[2.5]" />
                                  ) : (
                                    <X size={15} className="text-koma-muted mx-auto opacity-40" />
                                  )
                                ) : (
                                  <span className="font-bold text-emerald-800 dark:text-emerald-300">{row.pro}</span>
                                )}
                              </td>

                              <td className="p-3.5 text-center">
                                {typeof row.premium === 'boolean' ? (
                                  row.premium ? (
                                    <Check size={16} className="text-emerald-700 dark:text-emerald-400 mx-auto stroke-[2.5]" />
                                  ) : (
                                    <X size={15} className="text-koma-muted mx-auto opacity-40" />
                                  )
                                ) : (
                                  <span className="font-bold text-emerald-800 dark:text-emerald-300">{row.premium}</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
