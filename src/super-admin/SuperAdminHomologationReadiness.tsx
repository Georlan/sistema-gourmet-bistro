import React, { useCallback, useEffect, useState } from 'react';
import { publicApiFetch, superAdminFetch } from './superAdminApi';

type ReadinessScope = 'payment' | 'delivery';
type ReadinessCheck = {
  id: string;
  label: string;
  ready: boolean;
  detail: string;
  scope: ReadinessScope;
};

type HomologationReadiness = {
  environment: string;
  activeProvider?: string;
  readyForPayments: boolean;
  readyForEndToEnd: boolean;
  paymentBlockers: string[];
  deliveryBlockers: string[];
  publicApiUrl?: string;
  webhookUrl: string;
  webhookPath?: string;
  requiredWebhookEvents?: string[];
  publicAppUrl: string;
  checks: ReadinessCheck[];
};

type BillingCapabilities = {
  pix: boolean;
  credit_card: boolean;
  environment: string;
  isTestMode: boolean;
  trialDays: number;
  upfrontPaymentAllowed: boolean;
};

function ReadinessGroup({ title, checks }: { title: string; checks: ReadinessCheck[] }) {
  const blockers = checks.filter(c => !c.ready);
  const readyChecks = checks.filter(c => c.ready);

  return (
    <div className="rounded-xl border border-koma-border bg-koma-page p-3 sm:p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-koma-foreground">{title}</h4>
        <span
          className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
            blockers.length === 0
              ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text'
              : 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'
          }`}
        >
          {blockers.length === 0 ? 'Tudo pronto' : `${blockers.length} pendência(s)`}
        </span>
      </div>

      {blockers.length > 0 && (
        <div className="mb-3 space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-koma-warning-text">
            Ações necessárias (bloqueadores)
          </p>
          {blockers.map(check => (
            <div
              key={check.id}
              className="rounded-lg border border-koma-warning-border bg-koma-warning-bg p-2.5 text-sm"
            >
              <div className="flex items-start gap-2">
                <span className="shrink-0 font-bold text-koma-warning-text" aria-hidden="true">
                  !
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-koma-foreground">{check.label}</p>
                  <p className="mt-0.5 break-words font-mono text-xs text-koma-secondary">
                    {check.detail}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {readyChecks.length > 0 && (
        <div className="space-y-1.5">
          {blockers.length > 0 && (
            <p className="pt-1 text-[11px] font-bold uppercase tracking-wider text-koma-success-text">
              Prontos
            </p>
          )}
          {readyChecks.map(check => (
            <div key={check.id} className="flex items-start gap-2 py-1 text-sm">
              <span className="shrink-0 font-bold text-koma-success-text" aria-hidden="true">
                ✓
              </span>
              <div className="min-w-0">
                <p className="font-medium text-koma-foreground">{check.label}</p>
                <p className="break-words text-xs text-koma-muted">{check.detail}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CapabilityBadge({ label, ready }: { label: string; ready: boolean }) {
  return (
    <span
      className={`rounded-full border px-2.5 py-1 text-xs font-bold ${
        ready
          ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text'
          : 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'
      }`}
    >
      {label}: {ready ? 'disponível' : 'bloqueado'}
    </span>
  );
}

export function SuperAdminHomologationReadiness() {
  const [data, setData] = useState<HomologationReadiness | null>(null);
  const [capabilities, setCapabilities] = useState<BillingCapabilities | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await superAdminFetch('/api/super-admin/homologation/readiness', { signal });
      if (!response.ok) throw new Error('Não foi possível verificar a prontidão SaaS.');
      setData(await response.json());
      setError('');

      try {
        const capabilitiesResponse = await publicApiFetch('/api/contracts/payment-methods-v2', { signal });
        if (!capabilitiesResponse.ok) throw new Error('Política do checkout indisponível.');
        setCapabilities(await capabilitiesResponse.json());
      } catch {
        if (!signal?.aborted) setCapabilities(null);
      }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'Falha ao verificar a prontidão SaaS.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const activeProvider = (
    data?.activeProvider
    || (data?.webhookUrl?.includes('/mercado-pago/') ? 'mercado_pago' : 'asaas')
  ).toLowerCase();
  const isAsaasProvider = activeProvider === 'asaas';

  const copyWebhook = async () => {
    if (!data?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(data.webhookUrl);
      setCopyNotice('Webhook copiado.');
      window.setTimeout(() => setCopyNotice(''), 2500);
    } catch {
      setCopyNotice('Copie a URL do webhook manualmente.');
      window.setTimeout(() => setCopyNotice(''), 4000);
    }
  };

  const copyConfig = async () => {
    if (!data?.webhookUrl) return;
    const eventsText = isAsaasProvider
      ? (data.requiredWebhookEvents?.length ? data.requiredWebhookEvents.join('\n') : 'PAYMENT_CONFIRMED\nPAYMENT_RECEIVED\nPAYMENT_OVERDUE\nSUBSCRIPTION_CREATED')
      : 'pagamentos\nassinaturas\nsubscription_authorized_payment';
    const configText = `Webhook:\n${data.webhookUrl}\n\nEventos:\n${eventsText}`;
    try {
      await navigator.clipboard.writeText(configText);
      setCopyNotice('Configuração copiada.');
      window.setTimeout(() => setCopyNotice(''), 2500);
    } catch {
      setCopyNotice('Copie a configuração manualmente.');
      window.setTimeout(() => setCopyNotice(''), 4000);
    }
  };

  const paymentChecks = data?.checks.filter(check => check.scope === 'payment') ?? [];
  const deliveryChecks = data?.checks.filter(check => check.scope === 'delivery') ?? [];
  const checkoutDisabledBlocker = Boolean(
    data?.paymentBlockers?.some(b => b.includes('KOMA_SAAS_CHECKOUT_ENABLED=false')),
  );

  return (
    <section
      className="my-4 rounded-2xl border border-koma-border bg-koma-card p-5"
      aria-label="Diagnóstico operacional SaaS"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <h3 className="font-display text-lg font-bold text-koma-foreground">Diagnóstico SaaS</h3>
          <p className="text-xs text-koma-muted">
            Infraestrutura real de cobrança ({isAsaasProvider ? 'provedor ativo: Asaas' : 'provedor ativo: Mercado Pago'}), liberação e notificações do ambiente atual.
          </p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <a
            href="/contratar/pro?cobranca=anual"
            target="_blank"
            rel="noreferrer"
            className="sa-btn-primary text-xs"
          >
            Abrir checkout Pro anual
          </a>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="sa-btn-secondary text-xs"
          >
            {loading ? 'Verificando…' : 'Verificar novamente'}
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-koma-danger-text">{error}</p>}
      {data && (
        <>
          <div className="my-3 flex flex-wrap gap-2 text-xs font-bold">
            <span
              className={`rounded-full border px-2.5 py-1 ${
                data.readyForPayments
                  ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text'
                  : 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'
              }`}
            >
              {data.readyForPayments
                ? 'Pagamentos prontos'
                : `${data.paymentBlockers.length} bloqueio(s) em pagamentos`}
            </span>
            <span
              className={`rounded-full border px-2.5 py-1 ${
                data.readyForEndToEnd
                  ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text'
                  : 'border-koma-border bg-koma-raised text-koma-secondary'
              }`}
            >
              {data.readyForEndToEnd
                ? 'Ponta a ponta pronto'
                : `${data.deliveryBlockers.length} bloqueio(s) em e-mail/alertas`}
            </span>
            <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-koma-secondary">
              Provedor SaaS: {isAsaasProvider ? 'Asaas' : activeProvider}
            </span>
            <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-koma-secondary">
              Ambiente: {data.environment}
            </span>
          </div>

          {!data.readyForPayments && (
            <div className="mb-3 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-xs text-koma-warning-text">
              {checkoutDisabledBlocker ? (
                <>
                  <strong>Aviso operacional:</strong> O checkout está pausado neste ambiente (<code className="font-mono">KOMA_SAAS_CHECKOUT_ENABLED=false</code>). Revise a configuração antes de iniciar uma contratação real.
                </>
              ) : (
                <>
                  <strong>Aviso operacional:</strong> Há bloqueios de pagamento pendentes neste ambiente ({data.paymentBlockers.join(' · ') || 'verifique as variáveis do provedor ativo'}).
                </>
              )}
            </div>
          )}

          <div className="mb-3 rounded-xl border border-koma-border bg-koma-page p-3 sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-koma-foreground">Política ativa do checkout</p>
                <p className="mt-1 text-xs text-koma-muted">
                  A cobrança depende do meio escolhido no contrato. Pix mensal ou anual exige pagamento por QR Code após implantação e 7 dias grátis, sem débito automático; cartão segue a autorização recorrente do gateway.
                </p>
              </div>
              {capabilities && (
                <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-xs font-medium text-koma-secondary">
                  {capabilities.isTestMode ? 'Gateway TEST' : 'Gateway produção'}
                </span>
              )}
            </div>

            {capabilities ? (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap gap-2">
                  <CapabilityBadge label="Cartão" ready={capabilities.credit_card} />
                  <CapabilityBadge label="Pix mensal/anual" ready={capabilities.pix === true} />
                </div>
                <p className="text-xs text-koma-muted">
                  Trial informado pela API: <strong className="text-koma-foreground">{capabilities.trialDays} dias</strong> · cobrança antecipada: <strong className="text-koma-foreground">{capabilities.upfrontPaymentAllowed ? 'permitida' : 'proibida'}</strong>.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-xs text-koma-warning-text">
                Não foi possível consultar a política ativa do checkout. A prontidão acima continua válida, mas a política pública do checkout precisa ser conferida antes do teste.
              </p>
            )}
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <ReadinessGroup title="1. Cobrança e liberação" checks={paymentChecks} />
            <ReadinessGroup title="2. E-mail e alertas administrativos" checks={deliveryChecks} />
          </div>

          <div className="mt-3 space-y-3 rounded-xl border border-koma-border bg-koma-page p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-koma-muted">
                    {data.environment === 'production' ? 'Backend de produção' : 'Backend de homologação'}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-koma-foreground">
                    <span className="text-koma-muted">KOMA_PUBLIC_API_URL: </span>
                    {data.publicApiUrl ? (
                      <span className="font-semibold text-koma-success-text">{data.publicApiUrl}</span>
                    ) : (
                      <span className="font-semibold text-koma-warning-text">Não configurada (defina KOMA_PUBLIC_API_URL)</span>
                    )}
                  </p>
                </div>

                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-koma-muted">Webhook SaaS</p>
                  <code className="mt-0.5 block break-all font-mono text-xs font-semibold text-koma-success-text">
                    {data.webhookUrl}
                  </code>
                </div>

                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-koma-muted">
                    {isAsaasProvider ? 'Eventos necessários no Asaas' : 'Eventos necessários no Mercado Pago'}
                  </p>
                  {isAsaasProvider ? (
                    <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs text-koma-secondary">
                      {(data.requiredWebhookEvents?.length
                        ? data.requiredWebhookEvents
                        : ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_OVERDUE', 'SUBSCRIPTION_CREATED']
                      ).map(evt => (
                        <li key={evt}><code className="font-mono">{evt}</code></li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs text-koma-secondary">
                      <li>pagamentos (<code className="font-mono">payment</code>)</li>
                      <li>assinaturas (<code className="font-mono">subscription_preapproval</code>)</li>
                      <li>faturas autorizadas / <code className="font-mono">subscription_authorized_payment</code></li>
                    </ul>
                  )}
                </div>

                <p className="rounded-lg border border-koma-warning-border bg-koma-warning-bg p-2.5 text-xs text-koma-warning-text">
                  <strong>Atenção:</strong> Não use o webhook de pagamentos dos restaurantes. Este endpoint é exclusivo da cobrança da assinatura KÔMA.
                </p>
              </div>

              <div className="flex w-full flex-col gap-2 sm:w-auto">
                <button
                  type="button"
                  onClick={() => void copyWebhook()}
                  className="sa-btn-secondary min-h-11 text-xs"
                >
                  Copiar webhook
                </button>
                <button
                  type="button"
                  onClick={() => void copyConfig()}
                  className="sa-btn-secondary min-h-11 text-xs"
                >
                  Copiar configuração
                </button>
              </div>
            </div>
            {copyNotice && <p role="status" className="mt-1 text-xs font-medium text-koma-success-text">{copyNotice}</p>}
          </div>

          <div className="mt-3 rounded-xl border border-koma-border p-3 text-sm">
            <p className="font-bold text-koma-foreground">Roteiro manual</p>
            <p className="mt-1 text-koma-muted">
              1. Conclua a contratação → 2. confirme o meio escolhido e R$ 0 hoje → 3. libere o acesso no SuperAdmin → 4. ative o primeiro acesso → 5. conclua os 4 itens essenciais → 6. libere a operação e inicie o trial → 7. valide a cobrança prevista para o meio escolhido → 8. confira os recibos de e-mail. Em homologação, use credenciais de teste; em produção, não simule cobranças em clientes reais.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
