import { OperationalModelSelector } from '../components/onboarding/OperationalModelSelector';
import { sanitizeOperationalOrderTypes, type OperationalOrderType } from '../domain/operationalOrderTypes';
import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
} from "lucide-react";
import { SUBSCRIPTION_PLANS } from "../config/subscriptionPlans";
import { parseExpressOnboardingText } from "../domain/expressOnboardingParser";
import { getOperationalAppUrl, getTenantPublicMenuUrl } from "../domain/komaHost";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";

const OPERATION_PROFILES = [
  { id: "generic", label: "Outro / configurar depois" },
  { id: "pizzaria", label: "Pizzaria" },
  { id: "acai", label: "Açaí" },
  { id: "churrasco", label: "Churrasco" },
  { id: "marmitaria", label: "Marmitaria" },
] as const;

type OnboardingResponse = {
  id: string;
  name: string;
  subdomain: string;
  plan: string;
  operationProfile: string;
  status: string;
  onlinePaymentStatus: string;
  commercialTermsStatus: "not_contracted";
  trial: {
    status: string;
    startedAt: string;
    endsAt: string;
    daysRemaining: number;
    daysGranted: number;
  };
  admin: {
    id: string;
    name: string;
    email: string;
    status: string;
  };
  paths: {
    cashier: string;
    publicMenu: string;
  };
  message?: string;
};

interface SuperAdminNewTenantModalProps {
  onClose: () => void;
  onCreated: (createdId?: string) => void;
}

type IdEligibilitySummary = {
  suggestedId: number | null;
  eligibleIds: number[];
};

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

function generateStrongPassword(length = 12): string {
  const lowers = "abcdefghijkmnopqrstuvwxyz";
  const uppers = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const symbols = "!@#$%&*";
  const all = lowers + uppers + digits + symbols;
  const randomValues = new Uint32Array(length);

  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(randomValues);
  } else {
    for (let i = 0; i < length; i += 1) {
      randomValues[i] = Math.floor(Math.random() * all.length);
    }
  }

  const chars = [
    uppers[randomValues[0] % uppers.length],
    lowers[randomValues[1] % lowers.length],
    digits[randomValues[2] % digits.length],
    symbols[randomValues[3] % symbols.length],
  ];
  for (let i = 4; i < length; i += 1) {
    chars.push(all[randomValues[i] % all.length]);
  }
  return chars.join("");
}

function formatTrialEnd(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "data indisponível";
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

function operationProfileLabel(value: string) {
  return OPERATION_PROFILES.find(item => item.id === value)?.label || value;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="sa-btn-secondary min-h-10 px-2.5 py-1 text-xs"
      title={`Copiar ${label}`}
    >
      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{copied ? "Copiado" : "Copiar"}</span>
    </button>
  );
}

export function SuperAdminNewTenantModal({ onClose, onCreated }: SuperAdminNewTenantModalProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState("pocket");
  const [operationProfile, setOperationProfile] = useState("generic");
  const [orderTypes,setOrderTypes]=useState<OperationalOrderType[]>([]);
  const [customRestaurantId, setCustomRestaurantId] = useState("");
  const [idEligibility, setIdEligibility] = useState<IdEligibilitySummary | null>(null);
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [deferTrial, setDeferTrial] = useState(true);
  const [expressInput, setExpressInput] = useState("");
  const [expressExtra, setExpressExtra] = useState<{
    phone?: string | null;
    address?: string | null;
    segmentPreset?: string | null;
    orderTypes: string[];
    operatingHours: Array<{ days: string; hours: string }>;
    menuItems: Array<{ name: string; price: number; category: string; description: string }>;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<OnboardingResponse | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void superAdminFetch("/api/super-admin/restaurantes/id-eligibility", {
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) return;
        const data = (await response.json()) as IdEligibilitySummary;
        if (data && typeof data === "object") {
          setIdEligibility(data);
        }
      })
      .catch(() => {
        // Mantém criação funcional mesmo se o preview de ID falhar
      });
    return () => controller.abort();
  }, []);

  const selectedPlan = useMemo(
    () => SUBSCRIPTION_PLANS.find(item => item.id === plan),
    [plan],
  );

  const updateName = (value: string) => {
    setName(value);
    if (!slugEdited) setSlug(slugify(value));
  };

  const updateSlug = (value: string) => {
    setSlugEdited(true);
    setSlug(slugify(value));
  };

  const close = () => {
    setTemporaryPassword("");
    onClose();
  };

  const applyExpressText = () => {
    const parsed = parseExpressOnboardingText(expressInput, { requireAdminCredentials: false });
    if (parsed.fields.name) {
      setName(parsed.fields.name);
      if (!slugEdited) setSlug(parsed.fields.slug);
    }
    if (parsed.fields.slug && expressInput.toLowerCase().includes("slug:")) {
      setSlug(parsed.fields.slug);
      setSlugEdited(true);
    }
    setOperationProfile(parsed.fields.operationProfile);
    setPlan(parsed.fields.plan);
    if (parsed.fields.adminName) setAdminName(parsed.fields.adminName);
    if (parsed.fields.adminEmail) setAdminEmail(parsed.fields.adminEmail);
    if(parsed.fields.orderTypes.length) setOrderTypes(sanitizeOperationalOrderTypes(parsed.fields.orderTypes));
    setExpressExtra({
      phone: parsed.fields.phone,
      address: parsed.fields.address,
      segmentPreset: parsed.fields.segmentPreset,
      orderTypes: parsed.fields.orderTypes,
      operatingHours: parsed.fields.operatingHours,
      menuItems: parsed.menuItems.map(item => ({
        name: item.name,
        price: item.price,
        category: item.category,
        description: item.description,
      })),
    });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmitting) return;

    setIsSubmitting(true);
    setError(null);
    try {
      const parsedRestaurantId = customRestaurantId.trim()
        ? Number.parseInt(customRestaurantId.trim(), 10)
        : null;
      if (
        customRestaurantId.trim()
        && (!Number.isFinite(parsedRestaurantId) || (parsedRestaurantId ?? 0) < 1)
      ) {
        throw new Error(
          "Informe um ID de restaurante inteiro positivo (>= 1) ou deixe em branco para usar o automático.",
        );
      }

      const hasExpressExtras = Boolean(
        expressExtra
        && (
          expressExtra.orderTypes.length > 0
          || expressExtra.operatingHours.length > 0
          || expressExtra.menuItems.length > 0
          || expressExtra.phone
          || expressExtra.address
        ),
      );

      if(!orderTypes.length)throw new Error("Escolha o modelo de atendimento antes de criar o restaurante.");
      const effectiveSlug = slug.trim() || slugify(name);
      const requestBody: Record<string, unknown> = {
        name: name.trim(),
        subdomain: effectiveSlug,
        plan,
        operation_profile: operationProfile,
        order_types: orderTypes,
        admin_name: adminName.trim(),
        admin_email: adminEmail.trim(),
        ...(hasExpressExtras ? { admin_password: temporaryPassword } : { temporary_password: temporaryPassword }),
        defer_trial: deferTrial,
      };
      if (parsedRestaurantId !== null) {
        requestBody.restaurant_id = parsedRestaurantId;
      }
      if (hasExpressExtras && expressExtra) {
        if (expressExtra.phone) requestBody.phone = expressExtra.phone;
        if (expressExtra.address) requestBody.address = expressExtra.address;
        if (expressExtra.segmentPreset) requestBody.segment_preset = expressExtra.segmentPreset;

        if (expressExtra.operatingHours.length > 0) requestBody.operating_hours = expressExtra.operatingHours;
        if (expressExtra.menuItems.length > 0) requestBody.menu_items = expressExtra.menuItems;
        requestBody.apply_segment_preset = true;
      }

      const response = hasExpressExtras
        ? await superAdminFetch("/api/provisioning/express", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        })
        : await superAdminFetch("/api/super-admin/restaurantes/provisionar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.detail;
        if (Array.isArray(detail)) {
          throw new Error(detail.map(item => item?.msg).filter(Boolean).join(" · ") || "Dados inválidos.");
        }
        throw new Error(typeof detail === "string" ? detail : "Não foi possível criar o restaurante.");
      }

      const createdPayload = payload as OnboardingResponse;
      setCreated(createdPayload);
      onCreated(createdPayload.id);
    } catch (requestError) {
      setError(superAdminErrorMessage(requestError));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (created) {
    const operationalUrl = getOperationalAppUrl();
    const menuUrl = getTenantPublicMenuUrl(created.subdomain);
    const officialCreatedPlan = SUBSCRIPTION_PLANS.find(item => item.id === created.plan);
    const isPendingSetup = created.trial.status === "pending_setup" || !created.trial.endsAt;

    return (
      <SuperAdminDialog
        title={isPendingSetup ? "Restaurante criado em preparação" : "Restaurante criado"}
        subtitle={`ID #${created.id} · ${created.subdomain}.komafood.com.br`}
        onClose={close}
        size="md"
        testId="superadmin-new-tenant-created-dialog"
        footer={(
          <button type="button" onClick={close} className="sa-btn-primary text-xs">
            Concluir
          </button>
        )}
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-start gap-3 rounded-xl border border-koma-success-border bg-koma-success-bg p-3.5 text-koma-success-text">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-bold">
                {isPendingSetup
                  ? "Etapa de preparação ativa (7 dias grátis preservados)"
                  : `Janela administrativa de homologação (${created.trial.daysRemaining} dias, até ${formatTrialEnd(created.trial.endsAt)})`}
              </p>
              <p className="mt-1 opacity-90">
                {isPendingSetup
                  ? "O proprietário já pode entrar pelo celular e montar o cardápio sem consumir os dias grátis. Nenhum preço ou taxa comercial foi contratado."
                  : "Acesso administrativo liberado para testes. Nenhum preço ou taxa comercial foi contratado."}
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Restaurante</span>
              <p className="mt-1 font-bold text-koma-foreground">{created.name}</p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Plano inicial</span>
              <p className="mt-1 font-bold text-koma-foreground">{officialCreatedPlan?.name || created.plan}</p>
              <p className="mt-0.5 text-[10px] text-koma-subtle">Mercado Pago do cardápio: desconectado</p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Operação</span>
              <p className="mt-1 font-bold text-koma-foreground">{operationProfileLabel(created.operationProfile)}</p>
              <p className="mt-0.5 text-[10px] text-koma-subtle">Nenhum item ou complemento foi criado automaticamente.</p>
            </div>
          </div>

          <div className="rounded-xl border border-koma-warning-border bg-koma-warning-bg p-4">
            <p className="font-bold text-koma-warning-text">Credenciais iniciais — copie antes de fechar</p>
            <p className="mt-1 text-[11px] text-koma-warning-text">
              Por segurança, a senha temporária só aparece agora.
            </p>
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-page p-2.5">
                <div>
                  <span className="text-koma-muted">E-mail de acesso</span>
                  <p className="font-mono font-semibold text-koma-foreground">{created.admin.email}</p>
                </div>
                <CopyButton value={created.admin.email} label="e-mail" />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-page p-2.5">
                <div>
                  <span className="text-koma-muted">Senha temporária</span>
                  <p className="font-mono font-semibold text-koma-foreground">{temporaryPassword}</p>
                </div>
                <CopyButton value={temporaryPassword} label="senha" />
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-koma-border bg-koma-page p-4">
            <p className="font-bold text-koma-foreground">Acessos rápidos</p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-koma-muted">Painel da loja</span>
              <div className="flex items-center gap-2">
                <CopyButton value={operationalUrl} label="link de acesso da equipe" />
                <a href={operationalUrl} target="_blank" rel="noopener noreferrer" className="sa-btn-primary min-h-10 px-3 py-1 text-xs">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Abrir
                </a>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-koma-muted">Cardápio público</span>
              <div className="flex items-center gap-2">
                <CopyButton value={menuUrl} label="link do cardápio" />
                <a href={menuUrl} target="_blank" rel="noopener noreferrer" className="sa-btn-secondary min-h-10 px-3 py-1 text-xs">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Abrir
                </a>
              </div>
            </div>
          </div>
        </div>
      </SuperAdminDialog>
    );
  }

  return (
    <SuperAdminDialog
      title="Novo restaurante"
      subtitle="Provisionamento administrativo/QA. Não registra ContractAcceptance; plano, módulos e dias podem ser ajustados depois."
      onClose={close}
      busy={isSubmitting}
      size="lg"
      testId="superadmin-new-tenant-dialog"
      footer={(
        <>
          <button type="button" onClick={close} disabled={isSubmitting} className="sa-btn-secondary text-xs">
            Cancelar
          </button>
          <button type="submit" form="new-tenant-form" disabled={isSubmitting} className="sa-btn-primary text-xs">
            {isSubmitting ? "Criando restaurante..." : "Criar restaurante"}
          </button>
        </>
      )}
    >
      <form id="new-tenant-form" onSubmit={submit} className="space-y-4 text-xs">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block font-semibold text-koma-secondary">Nome do restaurante</span>
            <input
              value={name}
              onChange={event => updateName(event.target.value)}
              required
              minLength={2}
              maxLength={255}
              autoFocus
              className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
              placeholder="Ex: Pizzaria Central"
            />
            <span className="mt-1 block font-mono text-[11px] text-koma-subtle">
              {slug ? `${slug}.komafood.com.br` : "slug-gerado-automaticamente.komafood.com.br"}
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block font-semibold text-koma-secondary">Plano inicial</span>
            <select
              value={plan}
              onChange={event => setPlan(event.target.value)}
              className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground focus:border-koma-accent focus:outline-none"
            >
              {SUBSCRIPTION_PLANS.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {selectedPlan && (
              <span className="mt-1 block text-[11px] text-koma-subtle">
                Você pode alterar o plano ou liberar módulos extras a qualquer momento.
              </span>
            )}
          </label>
        </div>

        <OperationalModelSelector value={orderTypes} onChange={setOrderTypes} disabled={isSubmitting}/>
        <div className="rounded-xl border border-koma-border bg-koma-page p-4">
          <p className="mb-3 font-bold text-koma-foreground">Acesso inicial do responsável</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Nome do responsável</span>
              <input
                value={adminName}
                onChange={event => setAdminName(event.target.value)}
                required
                minLength={2}
                maxLength={100}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                placeholder="Nome do dono ou gerente"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">E-mail de acesso</span>
              <input
                type="email"
                value={adminEmail}
                onChange={event => setAdminEmail(event.target.value)}
                required
                maxLength={100}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                placeholder="dono@restaurante.com"
              />
            </label>
          </div>

          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="new-tenant-temp-password" className="font-semibold text-koma-secondary">
                Senha temporária
              </label>
              <button
                type="button"
                onClick={() => {
                  setTemporaryPassword(generateStrongPassword());
                  setShowPassword(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-semibold text-koma-foreground hover:border-koma-border-strong"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                Gerar senha
              </button>
            </div>
            <div className="flex gap-2">
              <input
                id="new-tenant-temp-password"
                type={showPassword ? "text" : "password"}
                value={temporaryPassword}
                onChange={event => setTemporaryPassword(event.target.value)}
                required
                minLength={8}
                maxLength={72}
                autoComplete="new-password"
                className="sa-focus-ring min-h-11 flex-1 rounded-xl border border-koma-border bg-koma-input px-3.5 py-2 font-mono text-sm text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                placeholder="Mínimo 8 caracteres ou clique em Gerar senha"
              />
              <button
                type="button"
                onClick={() => setShowPassword(prev => !prev)}
                aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                className="sa-btn-secondary min-w-11 px-3"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-koma-success-border bg-koma-success-bg p-3.5 text-xs text-koma-success-text">
          <input
            type="checkbox"
            checked={deferTrial}
            onChange={event => setDeferTrial(event.target.checked)}
            className="mt-0.5 h-4 w-4 rounded"
          />
          <span>
            <strong>Modo de preparação (recomendado)</strong>: libera acesso imediato no celular para montar o cardápio{" "}
            <strong>sem gastar os 7 dias grátis</strong> agora.
          </span>
        </label>

        <details className="rounded-xl border border-koma-border bg-koma-page p-3.5">
          <summary className="cursor-pointer font-semibold text-koma-secondary select-none">
            Opções avançadas (ID manual, slug, tipo de operação e colar texto)
          </summary>

          <div className="mt-4 space-y-4 border-t border-koma-border pt-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1.5 block font-semibold text-koma-secondary">Slug público</span>
                <input
                  value={slug}
                  onChange={event => updateSlug(event.target.value)}
                  minLength={2}
                  maxLength={100}
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground focus:border-koma-accent focus:outline-none"
                  placeholder="pizzaria-central"
                />
              </label>

              <label className="block">
                <span className="mb-1.5 block font-semibold text-koma-secondary">Tipo de operação</span>
                <select
                  value={operationProfile}
                  onChange={event => setOperationProfile(event.target.value)}
                  className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground focus:border-koma-accent focus:outline-none"
                >
                  {OPERATION_PROFILES.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-[10px] text-koma-subtle">
                  Isso só adapta sugestões e atalhos; o cardápio não é preenchido automaticamente.
                </span>
              </label>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="superadmin-tenant-id-input" className="font-semibold text-koma-secondary">
                  ID do restaurante (opcional)
                </label>
                {idEligibility?.suggestedId != null && (
                  <span className="sa-tabular rounded-full border border-koma-success-border bg-koma-success-bg px-2.5 py-0.5 font-mono text-[10px] font-bold text-koma-success-text">
                    Automático sugerido: #{idEligibility.suggestedId}
                  </span>
                )}
              </div>
              <input
                id="superadmin-tenant-id-input"
                type="number"
                min={1}
                step={1}
                value={customRestaurantId}
                onChange={event => setCustomRestaurantId(event.target.value)}
                className="sa-focus-ring mt-1.5 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground focus:border-koma-accent focus:outline-none"
                placeholder={
                  idEligibility?.suggestedId != null
                    ? `Automático: #${idEligibility.suggestedId}`
                    : "Deixe em branco para usar o próximo ID elegível"
                }
              />
              {idEligibility?.eligibleIds && idEligibility.eligibleIds.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-koma-muted">
                  <span>IDs livres:</span>
                  {idEligibility.eligibleIds.slice(0, 6).map(candidateId => (
                    <button
                      key={candidateId}
                      type="button"
                      onClick={() => setCustomRestaurantId(String(candidateId))}
                      className={`sa-tabular rounded-lg border px-2 py-1 font-mono text-[11px] ${
                        customRestaurantId === String(candidateId)
                          ? "border-koma-success-border bg-koma-success-bg font-bold text-koma-success-text"
                          : "border-koma-border bg-koma-raised text-koma-secondary hover:text-koma-foreground"
                      }`}
                    >
                      #{candidateId}
                    </button>
                  ))}
                  {customRestaurantId && (
                    <button
                      type="button"
                      onClick={() => setCustomRestaurantId("")}
                      className="ml-1 underline hover:text-koma-foreground"
                    >
                      Usar automático
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-koma-border pt-3">
              <div className="flex items-center gap-1.5 font-semibold text-koma-foreground">
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                Colar briefing / texto (Modo Expresso)
              </div>
              <textarea
                rows={4}
                value={expressInput}
                onChange={event => setExpressInput(event.target.value)}
                placeholder={"Nome: Pizzaria Central\nSegmento: Pizzaria\nResponsável: João\nEmail: joao@pizzaria.com\nAtendimento: Delivery, Retirada"}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-2.5 font-mono text-[11px] text-koma-foreground focus:border-koma-accent focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={applyExpressText} className="sa-btn-secondary min-h-10 text-xs">
                  Preencher campos
                </button>
                {expressExtra && (
                  <span className="text-[11px] text-koma-success-text">
                    Extra detectado: {expressExtra.orderTypes.length} modalidade(s),{" "}
                    {expressExtra.operatingHours.length} horário(s), {expressExtra.menuItems.length} item(ns)
                  </span>
                )}
              </div>
            </div>
          </div>
        </details>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs font-medium text-koma-danger-text"
          >
            {error}
          </div>
        )}
      </form>
    </SuperAdminDialog>
  );
}

export default SuperAdminNewTenantModal;
