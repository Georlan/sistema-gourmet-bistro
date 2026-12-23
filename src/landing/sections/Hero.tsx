import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { KomaLogo } from '../../components/KomaLogo';
import { TabletFrame } from '../product/TabletFrame';
import { useLeadCapture } from '../components/LeadCaptureProvider';
import { SUBSCRIPTION_PLANS, formatCurrency } from '../../config/subscriptionPlans';

const ENTRY_PRICE = Math.min(...SUBSCRIPTION_PLANS.map(plan => plan.price));

const HERO_STRIP_ITEMS = [
  {
    num: '01',
    name: 'PEDIDO ENTRA UMA VEZ',
    detail: 'Retirada, delivery, garçom e cardápio no mesmo fluxo.',
    href: '#como-funciona',
  },
  {
    num: '02',
    name: 'MESAS ATUALIZADAS AO VIVO',
    detail: 'Status e consumo visíveis para todo o salão.',
    href: '#pedidos',
  },
  {
    num: '03',
    name: 'COZINHA RECEBE NA HORA',
    detail: 'Itens e observações chegam sem novo repasse.',
    href: '#salao',
  },
  {
    num: '04',
    name: 'CLIENTE PEDE PELO CELULAR',
    detail: 'Cardápio digital conectado à operação.',
    href: '#cardapio',
  },
  {
    num: '05',
    name: 'PEDIDO SEGUE PARA O PREPARO',
    detail: 'Fila na tela em todos os planos. KDS e impressão automática no Pro e Premium.',
    href: '#salao',
  },
];

const HERO_LIVE_STEPS = [
  { view: 'pdv' as const, label: 'PEDIDOS ORGANIZADOS', detail: 'Cada etapa fica visível' },
  { view: 'kds' as const, label: 'PREPARO ORGANIZADO', detail: 'Fila na tela; KDS no Pro e Premium' },
  { view: 'mesas' as const, label: 'MESA SINCRONIZADA', detail: 'Salão acompanha o status' },
  { view: 'cardapio' as const, label: 'CARDÁPIO CONECTADO', detail: 'Disponibilidade em um só lugar' },
];

const HERO_BENEFITS = [
  'PEDIDO ENTRA UMA VEZ',
  'OPERAÇÃO ATUALIZADA AO VIVO',
  'CARDÁPIO DIGITAL DESDE O POCKET',
  'PREPARE NO CELULAR ANTES DOS 7 DIAS',
];

export function Hero() {
  const openDemo = useLeadCapture();
  const [liveStep, setLiveStep] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce), (max-width: 768px)').matches) return;
    const timer = window.setInterval(() => {
      setLiveStep((current) => current + 1);
    }, 3200);
    return () => window.clearInterval(timer);
  }, []);

  const activeStep = HERO_LIVE_STEPS[liveStep % HERO_LIVE_STEPS.length];

  return (
    <section className="koma-hero" aria-label="Apresentação do Kôma">
      <div className="koma-hero-color-plane" aria-hidden="true" />

      <div className="koma-hero-grid">
        <div className="koma-hero-content">
          <h1 className="koma-hero-eyebrow">
            SISTEMA PARA RESTAURANTES
          </h1>

          <p className="koma-hero-headline" aria-label="Venda mais. Controle a operação do restaurante.">
            <span className="koma-hero-line koma-hero-line--sm">VENDA</span>
            <span className="koma-hero-title-axis">
              <span className="koma-hero-line koma-hero-line--xl">MAIS.</span>
              <span className="koma-hero-bar-wrap" aria-hidden="true">
                <span className="koma-hero-bar" />
              </span>
            </span>
            <span className="koma-hero-line koma-hero-line--lg koma-hero-line--accent koma-hero-line--benefit">CONTROLE A OPERAÇÃO.</span>
          </p>

          <p className="koma-hero-sub">
            Caixa, mesas, garçom e cozinha com cardápio digital integrado. Salão, balcão, retirada e delivery no mesmo fluxo — com 0% de comissão KÔMA por pedido online. Tarifas de pagamento de terceiros são cobradas à parte.
          </p>

          <ul className="koma-hero-benefits">
            {HERO_BENEFITS.map((benefit) => (
              <li key={benefit}><i aria-hidden="true" />{benefit}</li>
            ))}
          </ul>

          <div className="koma-hero-cta-group">
            <button type="button" className="koma-btn koma-btn--primary" onClick={() => openDemo()}>
              Solicitar demonstração
            </button>
            <div className="koma-hero-entry-price" aria-label={`Planos a partir de ${formatCurrency(ENTRY_PRICE)} por mês`}>
              <span>PLANOS A PARTIR DE</span>
              <strong><small>R$</small> {ENTRY_PRICE.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <em>/mês</em></strong>
            </div>
          </div>

          <p className="koma-hero-cta-note">
            R$ 0 hoje. Os 7 dias grátis começam somente após a configuração inicial pelo celular.
          </p>

          <div className="koma-hero-brand-signature">
            <KomaLogo size="md" variant="dark" />
            <span>Se você está com fome, <strong>Kôma</strong></span>
          </div>
        </div>

        <div className="koma-hero-device-container">
          <TabletFrame view={activeStep.view} className="koma-hero-device-frame" priority />
          <motion.div
            key={activeStep.label}
            className="koma-hero-live-status"
            initial={liveStep > 0 && { opacity: 0, x: 12, rotate: 7 }}
            animate={{ opacity: 1, x: 0, rotate: 7 }}
            transition={{ duration: 0.42 }}
          >
            <span><i aria-hidden="true" /> OPERAÇÃO AO VIVO</span>
            <strong>{activeStep.label}</strong>
            <small>{activeStep.detail}</small>
          </motion.div>
        </div>
      </div>

      <div className="koma-hero-strip" role="list">
        {HERO_STRIP_ITEMS.map((item) => (
          <a
            key={item.num}
            className="koma-hero-strip-item"
            href={item.href}
            role="listitem"
            aria-label={`${item.name}. ${item.detail}`}
          >
            <span className="koma-hero-strip-num">{item.num}</span>
            <span className="koma-hero-strip-copy">
              <strong className="koma-hero-strip-name">{item.name}</strong>
              <small className="koma-hero-strip-detail">{item.detail}</small>
            </span>
          </a>
        ))}
      </div>

    </section>
  );
}
