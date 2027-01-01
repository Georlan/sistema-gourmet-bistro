import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  Hash,
  Lock,
  Mail,
  Phone,
  Store,
  User,
} from 'lucide-react';
import { API_BASE_URL } from '../config/api';
import {
  buildIfoodOnboardingPublicPayload,
  canEditIfoodMerchantId,
  clearIfoodResumeToken,
  clearPendingIfoodSubmission,
  readPendingIfoodSubmission,
  ensureIfoodSubmissionKey,
  formatCnpj,
  IFOOD_ONBOARDING_JOURNEY,
  IFOOD_PARTNER_PORTAL_URL,
  IFOOD_ONBOARDING_NEXT_STEPS,
  IFOOD_ONBOARDING_STATUS_LABELS,
  ifoodOnboardingErrorMessage,
  ifoodOnboardingJourneyIndex,
  isIfoodOnboardingTerminal,
  isValidMerchantId,
  normalizeCnpjDigits,
  readIfoodResumeToken,
  saveIfoodResumeToken,
  validateIfoodOnboardingPublicForm,
  type IfoodOnboardingCreateResponse,
  type IfoodOnboardingPublicForm,
  type IfoodOnboardingPublicView,
} from '../domain/ifoodOnboarding';

const EMPTY_FORM: IfoodOnboardingPublicForm = {
  restaurantName: '',
  contactName: '',
  contactEmail: '',
  contactPhone: '',
  cnpj: '',
  merchantId: '',
  password: '',
};

const inputClassName =
  'min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input px-3 py-2 text-base text-koma-foreground focus:border-[var(--koma-focus-ring)] focus:outline-none';
const labelClassName = 'mb-1.5 flex items-center gap-1.5 font-semibold text-koma-secondary';

/**
 * Caminho "Já vendo no iFood" do /comecar.
 *
 * Só registra a solicitação de conexão (sem plano, catálogo ou caixa).
 * Nunca pede senha do iFood. Pede a senha do KÔMA (8–72), que a API
 * exige como `password` e usa para criar o admin ativo no
 * provisionamento, depois da verificação da autorização.
 * A aprovação acontece no Portal do Parceiro, pelo dono da loja, e o
 * recebimento de pedidos não liga sozinho.
 */
export function IfoodStartPath({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const statusRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<IfoodOnboardingPublicForm>(EMPTY_FORM);
  const [request, setRequest] = useState<IfoodOnboardingPublicView | null>(null);
  const [retrying, setRetrying] = useState(() => Boolean(readPendingIfoodSubmission()));
  const [stale, setStale] = useState(false);
  const [resuming, setResuming] = useState<boolean>(() => Boolean(readIfoodResumeToken()));
  const [merchantDraft, setMerchantDraft] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingMerchant, setIsSavingMerchant] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useEffect(() => { if (request?.id) statusRef.current?.focus(); }, [request?.id]);

  const loadCurrent = useCallback(async (signal?: AbortSignal) => {
    const token = readIfoodResumeToken();
    if (!token) {
      setResuming(false);
      return;
    }
    setResuming(true);
    setStale(false);
    setError(null);
    setFeedback(null);
    try {
      const response = await fetch(`${API_BASE_URL}/api/ifood-onboarding/requests/current`, {
        signal, cache: 'no-store',
        headers: { 'X-Resume-Token': token },
      });
      const payload = await response.json().catch(() => null);
      if (signal?.aborted) return;
      if (response.status === 404) {
        // Token inválido/expirado no servidor: volta ao formulário limpo.
        clearIfoodResumeToken();
        setRequest(null);
        setError('A retomada expirou. Confira se já tem acesso antes de enviar uma nova solicitação.');
        return;
      }
      if (!response.ok || !payload?.id || !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, payload.status)) {
        throw new Error(
          ifoodOnboardingErrorMessage(payload, 'Não foi possível retomar sua solicitação agora.'),
        );
      }
      const view = payload as IfoodOnboardingPublicView;
      setRequest(view);
      setMerchantDraft(view.merchant_id || '');
    } catch (failure) {
      if (signal?.aborted) return;
      setStale(true);
      const msg = failure instanceof Error ? failure.message : '';
      setError(
        !msg || /failed to fetch|networkerror|load failed/i.test(msg)
          ? 'Não foi possível conectar ao servidor para retomar sua solicitação. Verifique sua conexão e recarregue a página.'
          : msg,
      );
    } finally {
      if (!signal?.aborted) setResuming(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadCurrent(controller.signal);
    return () => controller.abort();
  }, [loadCurrent]);

  const updateForm = (patch: Partial<IfoodOnboardingPublicForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (isSubmitting) return;
    setError(null);
    setFeedback(null);
    const validationError = validateIfoodOnboardingPublicForm(form);
    if (validationError) {
      setError(validationError);
      return;
    }
    setIsSubmitting(true);
    onBusyChange(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/ifood-onboarding/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': ensureIfoodSubmissionKey() },
        body: JSON.stringify(buildIfoodOnboardingPublicPayload(form)),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          ifoodOnboardingErrorMessage(payload, 'Não foi possível enviar a solicitação agora.'),
        );
      }
      if (!payload?.id || typeof payload.resume_token !== 'string' || !payload.resume_token.trim()
        || payload.status === 'not_started' || !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, payload.status)) {
        throw new Error('Não foi possível confirmar o envio. Tente novamente com os mesmos dados.');
      }
      const created = payload as IfoodOnboardingCreateResponse;
      saveIfoodResumeToken(created.resume_token);
      clearPendingIfoodSubmission();
      setRetrying(false);
      setRequest({
        id: created.id,
        status: created.status,
        restaurant_name: form.restaurantName.trim(),
        contact_name: form.contactName.trim(),
        contact_email: form.contactEmail.trim().toLowerCase(),
        cnpj_masked: null,
        merchant_id: form.merchantId.trim() || null,
        expires_at: created.expires_at ?? null,
        next_step: created.next_step,
      });
      setMerchantDraft(form.merchantId.trim());
      // Não manter a senha do KÔMA em memória da tela após o envio.
      setForm((prev) => ({ ...prev, password: '' }));
      if (!readIfoodResumeToken()) {
        setError('O navegador não salvou a retomada. Guarde esta tela e fale com o suporte antes de reenviar.');
      }
    } catch (failure) {
      setRetrying(Boolean(readPendingIfoodSubmission()));
      const msg = failure instanceof Error ? failure.message : '';
      setError(
        !msg || /failed to fetch|networkerror|load failed/i.test(msg)
          ? 'Não foi possível conectar ao servidor no momento. Verifique sua conexão e tente novamente.'
          : msg,
      );
    } finally {
      setIsSubmitting(false);
      onBusyChange(false);
    }
  };

  const saveMerchantId = async (event: FormEvent) => {
    event.preventDefault();
    if (isSavingMerchant || !request || stale || resuming || !canEditIfoodMerchantId(request.status)) return;
    setError(null);
    setFeedback(null);
    const merchantId = merchantDraft.trim();
    if (!isValidMerchantId(merchantId)) {
      setError('ID da unidade inválido: use o formato UUID que aparece no Portal do Parceiro.');
      return;
    }
    const token = readIfoodResumeToken();
    if (!token) {
      setError('Sua sessão de retomada expirou neste aparelho. Envie uma nova solicitação.');
      return;
    }
    setIsSavingMerchant(true);
    onBusyChange(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/ifood-onboarding/requests/current`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Resume-Token': token },
        body: JSON.stringify({ merchant_id: merchantId }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          ifoodOnboardingErrorMessage(payload, 'Não foi possível salvar o ID da unidade agora.'),
        );
      }
      if (payload?.id !== request.id || !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, payload.status)
        || payload.status === 'not_started' || typeof payload.merchant_id !== 'string'
        || payload.merchant_id.toLowerCase() !== merchantId.toLowerCase()) {
        setStale(true);
        throw new Error('Não foi possível confirmar o ID da unidade. Atualize a situação antes de tentar novamente.');
      }
      setRequest(payload as IfoodOnboardingPublicView);
      setMerchantDraft(payload.merchant_id);
      setFeedback('ID da unidade salvo. Nossa equipe confere a autorização com esse ID.');
    } catch (failure) {
      const msg = failure instanceof Error ? failure.message : '';
      setError(
        !msg || /failed to fetch|networkerror|load failed/i.test(msg)
          ? 'Não foi possível conectar ao servidor no momento. Tente novamente.'
          : msg,
      );
    } finally {
      setIsSavingMerchant(false);
      onBusyChange(false);
    }
  };

  const startNewRequest = () => {
    clearIfoodResumeToken();
    clearPendingIfoodSubmission();
    setRetrying(false);
    setRequest(null);
    setForm(EMPTY_FORM);
    setMerchantDraft('');
    setError(null);
    setFeedback(null);
  };

  if (resuming && !request) {
    return (
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-secondary sm:p-7">
        Retomando sua solicitação de conexão com o iFood…
      </div>
    );
  }

  if (!request && error && readIfoodResumeToken()) {
    return <div className="space-y-3 rounded-xl border border-koma-border bg-koma-panel p-4">
      <div role="alert" ref={errorRef} tabIndex={-1} className="text-sm text-koma-danger-text">{error}</div>
      <button type="button" className="min-h-11 rounded-xl border border-koma-border px-4 text-sm font-semibold" onClick={() => void loadCurrent()}>Tentar novamente</button>
    </div>;
  }

  if (request) {
    const status = request.status;
    const journeyIndex = ifoodOnboardingJourneyIndex(status);
    const terminal = isIfoodOnboardingTerminal(status);
    return (
      <section
        aria-label="Status da conexão com o iFood" ref={statusRef} tabIndex={-1} aria-busy={resuming}
        className="space-y-4 [overflow-wrap:anywhere] rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-6"
      >
        {error && (
          <div role="alert" ref={errorRef} tabIndex={-1} className="rounded-xl border border-koma-danger-border bg-koma-danger-bg px-4 py-3 text-xs text-koma-danger-text">
            {error}
          </div>
        )}
        {feedback && (
          <div role="status" className="rounded-xl border border-[var(--koma-accent-border)] bg-[var(--koma-accent-soft)] px-4 py-3 text-xs text-[var(--koma-accent-text)]">
            {feedback}
          </div>
        )}

        <div>
          <span className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--koma-accent-text)]">
            {IFOOD_ONBOARDING_STATUS_LABELS[status]}
          </span>
          <h2 className="mt-1.5 text-xl font-bold text-koma-foreground">
            {request.restaurant_name || 'Sua loja'} no iFood
          </h2>
          {(request.cnpj_masked || request.merchant_id) && (
            <p className="mt-1 text-xs text-koma-secondary">
              {request.cnpj_masked ? `CNPJ ${request.cnpj_masked}` : ''}
              {request.cnpj_masked && request.merchant_id ? ' · ' : ''}
              {request.merchant_id ? `ID da unidade ${request.merchant_id}` : ''}
            </p>
          )}
        </div>

        {!terminal && status !== 'conflict' && status !== 'operational_released' && (
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Etapas da conexão">
            {IFOOD_ONBOARDING_JOURNEY.map((step, index) => {
              const done = journeyIndex > index;
              const current = journeyIndex === index;
              return (
                <li
                  key={step.status}
                  aria-current={current ? 'step' : undefined}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                    current
                      ? 'border-[var(--koma-focus-ring)] bg-[var(--koma-accent-soft)] text-koma-foreground'
                      : done
                        ? 'border-koma-border bg-koma-input text-[var(--koma-accent-text)]'
                        : 'border-koma-border bg-koma-input text-koma-secondary'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {done ? <Check size={13} className="shrink-0 text-[var(--koma-accent-text)]" /> : <span className="shrink-0 whitespace-nowrap">{index + 1}.</span>}
                    <span className="min-w-0">{step.label}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        <div className="rounded-xl border border-koma-border bg-koma-input p-4">
          <span className="text-xs font-bold uppercase tracking-[0.14em] text-koma-secondary">
            Próximo passo
          </span>
          <p className="mt-1.5 text-sm leading-relaxed text-koma-foreground">
            {IFOOD_ONBOARDING_NEXT_STEPS[status]}
          </p>
          {status !== 'operational_released' && (
            <p className="mt-2 text-sm text-koma-muted">Esta solicitação não ativa o recebimento de pedidos.</p>
          )}
        </div>

        {canEditIfoodMerchantId(status) && !stale && !resuming && Boolean(readIfoodResumeToken()) && (
          <form onSubmit={saveMerchantId} className="space-y-3">
            <label className="block min-w-0 text-sm">
              <span className={labelClassName}>
                <Hash size={14} /> ID da unidade no iFood {request.merchant_id ? '(corrigir se estiver errado)' : '(se já tiver)'}
              </span>
              <input
                disabled={isSavingMerchant}
                value={merchantDraft}
                onChange={(event) => setMerchantDraft(event.target.value)}
                placeholder="UUID da unidade no Portal do Parceiro"
                autoComplete="off"
                className={`${inputClassName} font-mono`}
              />
              <span className="mt-1 block text-xs text-koma-secondary">
                Opcional agora, mas ajuda a conferir a loja certa. Não é o CNPJ nem a sua senha.
              </span>
            </label>
            <button
              type="submit"
              disabled={isSavingMerchant || !merchantDraft.trim() || merchantDraft.trim() === request.merchant_id}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--koma-accent-border)] bg-[var(--koma-accent-soft)] px-4 py-2 text-xs font-bold text-[var(--koma-accent-text)] transition hover:bg-koma-raised disabled:opacity-50"
            >
              {isSavingMerchant ? 'Salvando…' : 'Salvar ID da unidade'}
            </button>
          </form>
        )}

        <div className="flex flex-wrap gap-2 border-t border-koma-border pt-4">
          {status === 'awaiting_store_approval' && !stale && !resuming && (
            <a href={IFOOD_PARTNER_PORTAL_URL} target="_blank" rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-xs font-bold text-[var(--koma-action-text)] transition hover:bg-[var(--koma-action-hover)]">
              Abrir Portal do Parceiro
            </a>
          )}
          {terminal && (
            <button
              type="button"
              onClick={startNewRequest}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-xs font-bold text-[var(--koma-action-text)] transition hover:bg-[var(--koma-action-hover)]"
            >
              Enviar nova solicitação
            </button>
          )}
          {!terminal && (
            <button
              type="button"
              disabled={resuming || isSavingMerchant || !readIfoodResumeToken()}
              onClick={() => void loadCurrent()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-koma-border bg-koma-input px-4 py-2 text-xs font-bold text-koma-secondary transition hover:text-koma-foreground"
            >
              Atualizar status
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <form
      onSubmit={submitRequest}
      aria-label="Solicitar conexão com o iFood"
      className="space-y-4 [overflow-wrap:anywhere] rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-6"
    >
      {error && (
        <div role="alert" ref={errorRef} tabIndex={-1} className="rounded-xl border border-koma-danger-border bg-koma-danger-bg px-4 py-3 text-xs text-koma-danger-text">
          {error}
        </div>
      )}

      {retrying && !isSubmitting && (
        <div className="space-y-1 rounded-xl border border-koma-border p-3 text-sm text-koma-secondary">
          <p>Para retomar o envio nesta aba, use os mesmos dados e a mesma senha. Se tiver dúvidas, consulte o suporte antes de iniciar outra solicitação.</p>
          <button type="button" className="min-h-11 font-semibold text-koma-foreground underline" onClick={startNewRequest}>
            Desistir da retomada e limpar formulário
          </button>
        </div>
      )}

      <fieldset disabled={isSubmitting} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Store size={14} /> Nome da loja no iFood
          </span>
          <input
            required
            minLength={2}
            maxLength={200}
            value={form.restaurantName}
            onChange={(event) => updateForm({ restaurantName: event.target.value })}
            placeholder="Ex: Pizzaria Don Romano"
            className={inputClassName}
          />
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <User size={14} /> Responsável pela loja
          </span>
          <input
            required
            minLength={2}
            maxLength={100}
            value={form.contactName}
            onChange={(event) => updateForm({ contactName: event.target.value })}
            placeholder="Quem aprova no Portal do Parceiro"
            className={inputClassName}
          />
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Mail size={14} /> E-mail do responsável
          </span>
          <input
            required
            type="email"
            maxLength={100}
            value={form.contactEmail}
            onChange={(event) => updateForm({ contactEmail: event.target.value })}
            placeholder="voce@seurestaurante.com.br"
            className={inputClassName}
          />
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Phone size={14} /> Telefone / WhatsApp
          </span>
          <input
            required
            type="tel"
            maxLength={32}
            value={form.contactPhone}
            onChange={(event) => updateForm({ contactPhone: event.target.value })}
            placeholder="(85) 99999-0000"
            className={inputClassName}
          />
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Building2 size={14} /> CNPJ da loja
          </span>
          <input
            required
            inputMode="numeric"
            maxLength={18}
            value={form.cnpj}
            onChange={(event) => updateForm({ cnpj: formatCnpj(normalizeCnpjDigits(event.target.value)) })}
            placeholder="00.000.000/0001-00"
            className={inputClassName}
          />
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Hash size={14} /> ID da unidade no iFood (opcional)
          </span>
          <input
            maxLength={128}
            value={form.merchantId}
            onChange={(event) => updateForm({ merchantId: event.target.value })}
            placeholder="UUID da unidade, se já tiver"
            autoComplete="off"
            className={`${inputClassName} font-mono`}
          />
          <span className="mt-1 block text-xs text-koma-secondary">
            Você pode informar o ID depois, antes do envio ao portal.
          </span>
        </label>

        <label className="block min-w-0 text-sm">
          <span className={labelClassName}>
            <Lock size={14} /> Senha para acessar o KÔMA depois
          </span>
          <input
            required
            type="password"
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            value={form.password}
            onChange={(event) => updateForm({ password: event.target.value })}
            placeholder="Crie uma senha só para o KÔMA"
            className={inputClassName}
          />
          <span className="mt-1 block text-xs text-koma-secondary">
            Use de 8 a 72 caracteres. Nunca pedimos sua senha do iFood.
          </span>
        </label>
      </fieldset>

      <p className="text-xs leading-relaxed text-koma-secondary">
        A conferência é manual. A importação automática do cardápio está indisponível. Este pedido de conexão não ativa vendas nem inicia o período de teste.
      </p>

      <button
        type="submit"
        disabled={isSubmitting}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--koma-action-bg)] px-5 py-3.5 text-sm font-bold text-[var(--koma-action-text)] transition hover:bg-[var(--koma-action-hover)] disabled:opacity-60"
      >
        {isSubmitting ? 'Enviando solicitação…' : 'Solicitar conexão com o iFood'}
        <ArrowRight size={18} />
      </button>
    </form>
  );
}
