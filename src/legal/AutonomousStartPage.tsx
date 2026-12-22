import React, { FormEvent, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ClipboardPaste,
  Clock,
  Layers,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  Sparkles,
  Store,
  User,
} from 'lucide-react';
import { handleTabNavigation } from '../components/shared/handleTabNavigation';
import { readKomaTheme } from '../config/theme';
import { KOMA_WORDMARK_ON_DARK_SRC, KOMA_WORDMARK_ON_LIGHT_SRC } from '../brand/komaBrand';
import { API_BASE_URL } from '../config/api';
import { SUBSCRIPTION_PLANS, type SubscriptionPlanId } from '../config/subscriptionPlans';
import {
  parseExpressOnboardingText,
  parseExpressOperatingHours,
  type ExpressOperationProfile,
  type ExpressOrderType,
} from '../domain/expressOnboardingParser';
import { KOMA_OPERATIONAL_APP_URL, resolveKomaHost } from '../domain/komaHost';
import { getOperatorSession, saveOperatorSession } from '../utils/authSession';
import { readIfoodResumeToken, readPendingIfoodSubmission } from '../domain/ifoodOnboarding';
import { IfoodStartPath } from './IfoodStartPath';
import './legal.css';


type StartMode = 'guided' | 'express';
type StartPath = 'zero' | 'ifood';

function readInitialPath(): StartPath {
  if (typeof window === 'undefined') return 'zero';
  const raw = new URLSearchParams(window.location.search).get('caminho')?.toLowerCase();
  if (raw === 'ifood') return 'ifood';
  if (raw === 'zero') return 'zero';
  // Retomada automática: quem já solicitou conexão volta direto ao status.
  return readIfoodResumeToken() || readPendingIfoodSubmission() ? 'ifood' : 'zero';
}

if (typeof window !== 'undefined' && resolveKomaHost().surface === 'landing') {
  const destination = new URL(KOMA_OPERATIONAL_APP_URL);
  destination.pathname = window.location.pathname;
  destination.search = window.location.search;
  window.location.replace(destination.toString());
}

const SEGMENT_CHOICES: ReadonlyArray<{
  id: string;
  label: string;
  profile: ExpressOperationProfile;
  preset: string;
}> = [
  { id: 'pizzaria', label: 'Pizzaria', profile: 'pizzaria', preset: 'pizzaria' },
  { id: 'hamburgueria', label: 'Hamburgueria', profile: 'generic', preset: 'hamburgueria' },
  { id: 'marmitaria', label: 'Marmitaria / PF', profile: 'marmitaria', preset: 'marmitaria' },
  { id: 'acaiteria', label: 'Açaiteria', profile: 'acai', preset: 'acaiteria' },
  { id: 'pastelaria', label: 'Pastelaria', profile: 'generic', preset: 'pastelaria' },
  { id: 'restaurante', label: 'Outro / Restaurante', profile: 'generic', preset: 'restaurante' },
];

const ORDER_TYPE_OPTIONS: ReadonlyArray<{ id: ExpressOrderType; label: string }> = [
  { id: 'delivery', label: 'Delivery' },
  { id: 'retirada', label: 'Retirada' },
  { id: 'consumo_local', label: 'Consumo no local' },
];

const EXPRESS_PLACEHOLDER = `Nome: Pizzaria Don Romano
Segmento: Pizzaria
Responsável: João Romano
Email: joao@donromano.com.br
WhatsApp: 85999990000
Atendimento: Delivery, Retirada
Horário: 18h às 23h
Cardápio:
Pizzas Tradicionais:
Calabresa - R$ 49,90
Marguerita - R$ 47,90
Portuguesa - R$ 52,90`;

function readInitialPlan(): SubscriptionPlanId {
  if (typeof window === 'undefined') return 'pro';
  const raw = new URLSearchParams(window.location.search).get('plano')?.toLowerCase();
  if (raw && SUBSCRIPTION_PLANS.some((plan) => plan.id === raw)) {
    return raw as SubscriptionPlanId;
  }
  return 'pro';
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pub-${crypto.randomUUID()}`;
  }
  return `pub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function AutonomousStartPage() {
  const [theme] = useState(() => {
    try { return readKomaTheme(); } catch { return 'dark'; }
  });
  const [path, setPath] = useState<StartPath>(readInitialPath);
  const [mode, setMode] = useState<StartMode>('guided');
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlanId>(readInitialPlan);
  const [segmentChoice, setSegmentChoice] = useState<string>('pizzaria');
  const [name, setName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [applyPreset, setApplyPreset] = useState(true);
  const [showOptionalSetup, setShowOptionalSetup] = useState(false);
  const [orderTypes, setOrderTypes] = useState<ExpressOrderType[]>(['delivery', 'retirada']);
  const [hoursText, setHoursText] = useState('18:00 - 23:00');
  const [menuText, setMenuText] = useState('');

  const [expressText, setExpressText] = useState('');
  const [expressPassword, setExpressPassword] = useState('');
  const [expressAnalyzed, setExpressAnalyzed] = useState(false);

  const [idempotencyKey] = useState<string>(generateIdempotencyKey);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeSegment = useMemo(
    () => SEGMENT_CHOICES.find((item) => item.id === segmentChoice) || SEGMENT_CHOICES[0],
    [segmentChoice],
  );

  const parsedExpress = useMemo(
    () => parseExpressOnboardingText(expressText, { requireAdminCredentials: true }),
    [expressText],
  );

  const toggleOrderType = (target: ExpressOrderType) => {
    setOrderTypes((prev) =>
      prev.includes(target) ? prev.filter((item) => item !== target) : [...prev, target],
    );
  };

  const handleAnalyzeExpress = () => {
    setError(null);
    setExpressAnalyzed(true);
    if (parsedExpress.fields.name && !name) setName(parsedExpress.fields.name);
    if (parsedExpress.fields.adminName && !adminName) setAdminName(parsedExpress.fields.adminName);
    if (parsedExpress.fields.adminEmail && !adminEmail) setAdminEmail(parsedExpress.fields.adminEmail);
    if (parsedExpress.fields.phone && !phone) setPhone(parsedExpress.fields.phone);
  };

  const submitStart = async (event: FormEvent) => {
    event.preventDefault();
    if (isSubmitting) return;
    setError(null);

    let body: Record<string, unknown>;
    if (mode === 'express') {
      const effectiveAdminName = (adminName || parsedExpress.fields.adminName).trim();
      const effectiveAdminEmail = (adminEmail || parsedExpress.fields.adminEmail).trim().toLowerCase();
      if (!parsedExpress.fields.name || parsedExpress.fields.name.length < 2) {
        setError('Informe o nome do restaurante no texto estruturado (ex.: Nome: Pizzaria Don Romano).');
        return;
      }
      if (effectiveAdminName.length < 2 || !effectiveAdminEmail.includes('@')) {
        setError('Informe o nome do responsável e um e-mail válido antes de continuar.');
        return;
      }
      if (expressPassword.length < 8) {
        setError('Defina uma senha com pelo menos 8 caracteres para acessar o painel agora.');
        return;
      }
      body = {
        structured_text: expressText,
        admin_name: effectiveAdminName,
        admin_email: effectiveAdminEmail,
        admin_password: expressPassword,
        phone: (phone || parsedExpress.fields.phone || '').trim() || undefined,
        plan: parsedExpress.fields.plan || selectedPlan,
        apply_segment_preset: applyPreset,
        idempotency_key: idempotencyKey,
      };
    } else {
      if (name.trim().length < 2 || adminName.trim().length < 2 || !adminEmail.includes('@')) {
        setError('Preencha nome do restaurante, seu nome e um e-mail válido.');
        return;
      }
      if (adminPassword.length < 8) {
        setError('A senha precisa ter pelo menos 8 caracteres.');
        return;
      }
      const parsedHours = showOptionalSetup && hoursText.trim()
        ? parseExpressOperatingHours(hoursText)
        : [];
      body = {
        name: name.trim(),
        plan: selectedPlan,
        operation_profile: activeSegment.profile,
        segment_preset: activeSegment.preset,
        admin_name: adminName.trim(),
        admin_email: adminEmail.trim().toLowerCase(),
        admin_password: adminPassword,
        phone: phone.trim() || undefined,
        order_types: showOptionalSetup ? orderTypes : [],
        operating_hours: parsedHours,
        apply_segment_preset: applyPreset,
        menu_text: showOptionalSetup && menuText.trim() ? menuText.trim() : undefined,
        idempotency_key: idempotencyKey,
      };
    }

    setIsSubmitting(true);
    try {
      const session = getOperatorSession('caixa');
      const isOwner = (session?.user.cargo || session?.user.role) === 'admin';
      const response = await fetch(`${API_BASE_URL}/api/provisioning/public/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
          ...(session && isOwner ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.detail;
        if (Array.isArray(detail)) {
          throw new Error(detail.map((item) => item?.msg).filter(Boolean).join(' · ') || 'Dados inválidos.');
        }
        throw new Error(typeof detail === 'string' ? detail : 'Não foi possível criar seu restaurante agora.');
      }

      if (!payload?.access_token || !payload?.user) {
        throw new Error('O cadastro não retornou o acesso. Tente novamente para entrar no Caixa.');
      }
      saveOperatorSession(payload.access_token, payload.user, 'caixa');
      window.location.replace('/?view=caixa');
    } catch (failure) {
      const msg = failure instanceof Error ? failure.message : '';
      if (!msg || /failed to fetch|networkerror|load failed/i.test(msg)) {
        setError('Não foi possível conectar ao servidor no momento. Verifique sua conexão e tente novamente.');
      } else {
        setError(msg);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-koma-page font-sans text-koma-foreground [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--koma-focus-ring)]">
      <header className="border-b border-koma-border bg-koma-shell">
        <div className="mx-auto flex min-h-14 max-w-5xl items-center justify-between gap-3 px-4 sm:min-h-16">
          <a href="/" aria-label="Voltar para o KÔMA" className="flex min-h-11 items-center">
            <img width="100" src={theme === 'light' ? KOMA_WORDMARK_ON_LIGHT_SRC : KOMA_WORDMARK_ON_DARK_SRC} alt="KÔMA" />
          </a>
          <span className="flex items-center gap-1.5 text-sm font-medium text-koma-secondary">
            <ShieldCheck size={16} aria-hidden="true" /> Sem cobrança
          </span>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-5xl items-start gap-4 px-4 py-5 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-10 lg:py-10">
        <div>
          <h1 className="font-display text-2xl font-bold leading-tight sm:text-3xl">
            {path === 'ifood' ? 'Solicite a conexão com o iFood' : 'Prepare seu restaurante'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-koma-secondary">
            {path === 'ifood'
              ? 'Faça o pré-cadastro sem escolher plano. A loja só será criada após a aprovação no Portal do Parceiro e a conferência da unidade.'
              : 'Crie a loja e configure o cardápio. Você pode vincular o iFood depois em Configurações › Integrações.'}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-1" role="tablist" aria-label="Caminho de entrada" onKeyDown={handleTabNavigation}>
            {(['zero', 'ifood'] as const).map((entry) => (
              <button key={entry} type="button" role="tab" aria-selected={path === entry}
                id={`start-tab-${entry}`} aria-controls="start-panel" tabIndex={path === entry ? 0 : -1}
                disabled={isSubmitting}
                onClick={() => { setPath(entry); setError(null); }}
                className="flex min-h-12 items-center justify-center gap-1 rounded-xl border border-koma-border bg-koma-panel px-2 py-2 text-sm font-semibold text-koma-secondary hover:bg-koma-raised aria-selected:border-[var(--koma-accent-border)] aria-selected:bg-[var(--koma-accent-soft)] aria-selected:text-[var(--koma-accent-text)] lg:justify-between lg:px-4">
                {entry === 'zero' ? 'Começando do zero' : 'Já vendo no iFood'}
                {path === entry && <Check size={18} aria-hidden="true" className="hidden lg:block" />}
              </button>
            ))}
          </div>
        </div>

        <div id="start-panel" className="min-w-0" role="tabpanel" aria-labelledby={`start-tab-${path}`}>
        {path === 'ifood' ? (
          <IfoodStartPath onBusyChange={setIsSubmitting} />
        ) : (
        <>
        <div className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-koma-border bg-koma-panel p-1.5" role="tablist" aria-label="Modo de criação" onKeyDown={handleTabNavigation}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'guided'} tabIndex={mode === 'guided' ? 0 : -1}
            onClick={() => { setMode('guided'); setError(null); }}
            className={`inline-flex items-center justify-center gap-2 min-h-11 rounded-lg px-3 py-2.5 text-xs font-bold transition ${
              mode === 'guided'
                ? 'bg-[var(--koma-action-bg)] text-[var(--koma-action-text)]'
                : 'text-koma-secondary hover:text-koma-foreground'
            }`}
          >
            <Sparkles size={15} /> Cadastro rápido
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'express'} tabIndex={mode === 'express' ? 0 : -1}
            onClick={() => { setMode('express'); setError(null); }}
            className={`inline-flex items-center justify-center gap-2 min-h-11 rounded-lg px-3 py-2.5 text-xs font-bold transition ${
              mode === 'express'
                ? 'bg-[var(--koma-action-bg)] text-[var(--koma-action-text)]'
                : 'text-koma-secondary hover:text-koma-foreground'
            }`}
          >
            <ClipboardPaste size={15} /> Colar texto
          </button>
        </div>

        <form onSubmit={submitStart} className="space-y-5 rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-6">
          {error && (
            <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg px-4 py-3 text-xs text-koma-danger-text">
              {error}
            </div>
          )}

          {mode === 'guided' ? (
            <>
              <div>
                <span className="mb-2 block text-xs font-semibold text-koma-secondary">Segmento do negócio</span>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {SEGMENT_CHOICES.map((seg) => {
                    const active = seg.id === segmentChoice;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSegmentChoice(seg.id)}
                        className={`flex min-h-11 items-center justify-between rounded-xl border px-2 py-2.5 text-left text-xs font-semibold transition ${
                          active
                            ? 'border-[var(--koma-focus-ring)] bg-[var(--koma-accent-soft)] text-koma-foreground'
                            : 'border-koma-border bg-koma-input text-koma-secondary hover:border-koma-border-strong'
                        }`}
                      >
                        <span>{seg.label}</span>
                        {active && <Check size={14} className="text-[var(--koma-accent-text)]" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <Store size={14} /> Nome do restaurante
                  </span>
                  <input
                    required
                    minLength={2}
                    maxLength={255}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Ex: Pizzaria Don Romano"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>

                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <User size={14} /> Seu nome
                  </span>
                  <input
                    required
                    minLength={2}
                    maxLength={100}
                    value={adminName}
                    onChange={(event) => setAdminName(event.target.value)}
                    placeholder="Responsável pela loja"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>

                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <Mail size={14} /> E-mail de acesso
                  </span>
                  <input
                    required
                    type="email"
                    maxLength={100}
                    value={adminEmail}
                    onChange={(event) => setAdminEmail(event.target.value)}
                    placeholder="voce@seurestaurante.com.br"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>

                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <Lock size={14} /> Crie sua senha (mín. 8 caracteres)
                  </span>
                  <input
                    required
                    type="password"
                    minLength={8}
                    maxLength={72}
                    autoComplete="new-password"
                    value={adminPassword}
                    onChange={(event) => setAdminPassword(event.target.value)}
                    placeholder="Para entrar direto no painel"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <Phone size={14} /> WhatsApp (opcional)
                  </span>
                  <input
                    type="tel"
                    maxLength={30}
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    placeholder="(85) 99999-0000"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>

                <label className="block text-xs">
                  <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                    <Layers size={14} /> Plano desejado para preparação
                  </span>
                  <select
                    value={selectedPlan}
                    onChange={(event) => setSelectedPlan(event.target.value as SubscriptionPlanId)}
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3.5 py-2.5 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  >
                    {SUBSCRIPTION_PLANS.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-koma-border bg-koma-input p-3 text-xs text-koma-secondary">
                <input
                  type="checkbox"
                  checked={applyPreset}
                  onChange={(event) => setApplyPreset(event.target.checked)}
                  className="mt-0.5 rounded border-koma-border-strong"
                />
                <span>
                  Criar automaticamente as categorias iniciais sugeridas para <strong className="text-koma-foreground">{activeSegment.label}</strong> (você pode editar ou excluir depois).
                </span>
              </label>

              <div className="rounded-xl border border-koma-border bg-koma-input p-3.5">
                <button
                  type="button"
                  onClick={() => setShowOptionalSetup((prev) => !prev)}
                  className="flex w-full items-center justify-between text-left text-xs font-bold text-[var(--koma-accent-text)]"
                >
                  <span>{showOptionalSetup ? 'Ocultar configuração adiantada' : 'Já tem horários, atendimento ou lista de itens? Adiantar agora (opcional)'}</span>
                  <span>{showOptionalSetup ? '−' : '+'}</span>
                </button>

                {showOptionalSetup && (
                  <div className="mt-4 space-y-4 border-t border-koma-border pt-4 text-xs">
                    <div>
                      <span className="mb-2 block font-semibold text-koma-secondary">Modalidades de atendimento</span>
                      <div className="flex flex-wrap gap-2">
                        {ORDER_TYPE_OPTIONS.map((option) => {
                          const selected = orderTypes.includes(option.id);
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => toggleOrderType(option.id)}
                              className={`rounded-lg border px-3 py-1.5 font-semibold ${
                                selected
                                  ? 'border-[var(--koma-focus-ring)] bg-[var(--koma-accent-soft)] text-koma-foreground'
                                  : 'border-koma-border bg-koma-panel text-koma-secondary'
                              }`}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <label className="block">
                      <span className="mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary">
                        <Clock size={14} /> Horário de funcionamento
                      </span>
                      <input
                        value={hoursText}
                        onChange={(event) => setHoursText(event.target.value)}
                        placeholder="Ex: 18h às 23h"
                        className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-panel px-3.5 py-2 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                      />
                    </label>

                    <label className="block">
                      <span className="mb-1.5 block font-semibold text-koma-secondary">
                        Colar itens iniciais do cardápio (um por linha, com preço)
                      </span>
                      <textarea
                        rows={4}
                        value={menuText}
                        onChange={(event) => setMenuText(event.target.value)}
                        placeholder={'Pizzas Tradicionais:\nCalabresa - R$ 49,90\nMarguerita - R$ 47,90'}
                        className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-panel p-3 font-mono text-xs text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                      />
                    </label>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-koma-secondary">
                  Cole dados do restaurante e itens de cardápio
                </span>
                <button
                  type="button"
                  onClick={() => { setExpressText(EXPRESS_PLACEHOLDER); setExpressAnalyzed(true); }}
                  className="rounded-lg border border-koma-border bg-koma-input px-2.5 py-1 text-[11px] font-semibold text-[var(--koma-accent-text)] hover:border-[var(--koma-focus-ring)]"
                >
                  Inserir exemplo preenchido
                </button>
              </div>

              <textarea
                rows={8}
                value={expressText}
                onChange={(event) => setExpressText(event.target.value)}
                placeholder={EXPRESS_PLACEHOLDER}
                aria-label="Texto estruturado do restaurante"
                className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input p-3.5 font-mono text-xs leading-relaxed text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
              />

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleAnalyzeExpress}
                  className="rounded-xl border border-[var(--koma-accent-border)] bg-[var(--koma-accent-soft)] px-4 py-2 text-xs font-bold text-[var(--koma-accent-text)] hover:bg-koma-raised"
                >
                  Analisar texto antes de criar
                </button>
                <span className="text-[11px] text-koma-secondary">
                  Campos ausentes são apontados sem invenção.
                </span>
              </div>

              {(expressAnalyzed || expressText.trim().length > 0) && (
                <div className="rounded-xl border border-koma-border bg-koma-input p-4 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-koma-foreground">
                      Prévia interpretada: {parsedExpress.fields.name || 'Nome não identificado'}
                    </strong>
                    <span className="font-mono text-[11px] text-[var(--koma-accent-text)]">
                      {parsedExpress.fields.operationProfile} · {parsedExpress.menuItems.length} item(ns)
                    </span>
                  </div>
                  {parsedExpress.fields.orderTypes.length > 0 && (
                    <p className="text-koma-secondary">
                      Atendimento: <span className="text-koma-foreground">{parsedExpress.fields.orderTypes.join(', ')}</span>
                    </p>
                  )}
                  {parsedExpress.fields.operatingHours.length > 0 && (
                    <p className="text-koma-secondary">
                      Horário:{' '}
                      <span className="text-koma-foreground">
                        {parsedExpress.fields.operatingHours.map((row) => `${row.days}: ${row.hours}`).join(' · ')}
                      </span>
                    </p>
                  )}
                  {parsedExpress.missingRequiredFields.length > 0 && (
                    <p className="text-koma-warning-text">
                      Faltam para criar a conta: {parsedExpress.missingRequiredFields.join(', ')} (preencha abaixo ou no texto).
                    </p>
                  )}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3 text-xs">
                <label className="block">
                  <span className="mb-1 block font-semibold text-koma-secondary">Responsável</span>
                  <input
                    value={adminName || parsedExpress.fields.adminName}
                    onChange={(event) => setAdminName(event.target.value)}
                    placeholder="Nome do responsável"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3 py-2 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block font-semibold text-koma-secondary">E-mail</span>
                  <input
                    type="email"
                    value={adminEmail || parsedExpress.fields.adminEmail}
                    onChange={(event) => setAdminEmail(event.target.value)}
                    placeholder="admin@restaurante.com"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3 py-2 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block font-semibold text-koma-secondary">Senha (mín. 8)</span>
                  <input
                    required
                    type="password"
                    minLength={8}
                    maxLength={72}
                    autoComplete="new-password"
                    value={expressPassword}
                    onChange={(event) => setExpressPassword(event.target.value)}
                    placeholder="Senha de acesso"
                    className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3 py-2 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none"
                  />
                </label>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--koma-action-bg)] px-5 py-3.5 text-sm font-bold text-[var(--koma-action-text)] transition hover:bg-[var(--koma-action-hover)] disabled:opacity-60"
          >
            {isSubmitting ? 'Preparando restaurante...' : 'Criar restaurante em preparação'}
            <ArrowRight size={18} />
          </button>
        </form>
        </>
        )}
        </div>
      </main>
    </div>
  );
}

export default AutonomousStartPage;
