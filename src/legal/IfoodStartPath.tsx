import React, { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  Hash,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  Store,
  User,
} from 'lucide-react';
import { API_BASE_URL } from '../config/api';
import {
  buildIfoodOnboardingPublicPayload,
  canEditIfoodMerchantId,
  clearIfoodResumeToken,
  formatCnpj,
  IFOOD_ONBOARDING_JOURNEY,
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
  'w-full rounded-xl border border-white/12 bg-[#070908] px-3.5 py-2.5 text-sm text-white focus:border-[#0bd6ad] focus:outline-none';
const labelClassName = 'mb-1.5 flex items-center gap-1.5 font-semibold text-[#9aa7a1]';

/**
 * Caminho "Já vendo no iFood" do /comecar.
 *
 * Só registra a solicitação de conexão (sem plano, catálogo ou caixa).
 * Nunca pede senha do iFood. Pede a senha do KÔMA (8–72), que a API
 * aceita como `password` opcional e usa para criar o admin ativo no
 * provisionamento, depois da verificação da autorização.
 * A aprovação acontece no Portal do Parceiro, pelo dono da loja, e o
 * recebimento de pedidos não liga sozinho.
 */
export function IfoodStartPath({ onStartFromScratch }: { onStartFromScratch: () => void }) {
  const [form, setForm] = useState<IfoodOnboardingPublicForm>(EMPTY_FORM);
  const [request, setRequest] = useState<IfoodOnboardingPublicView | null>(null);
  const [resuming, setResuming] = useState<boolean>(() => Boolean(readIfoodResumeToken()));
  const [merchantDraft, setMerchantDraft] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingMerchant, setIsSavingMerchant] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadCurrent = useCallback(async () => {
    const token = readIfoodResumeToken();
    if (!token) {
      setResuming(false);
      return;
    }
    try {
      const response = await fetch(`${API_BASE_URL}/api/ifood-onboarding/requests/current`, {
        headers: { 'X-Resume-Token': token },
      });
      const payload = await response.json().catch(() => null);
      if (response.status === 404) {
        // Token inválido/expirado no servidor: volta ao formulário limpo.
        clearIfoodResumeToken();
        setRequest(null);
        return;
      }
      if (!response.ok) {
        throw new Error(
          ifoodOnboardingErrorMessage(payload, 'Não foi possível retomar sua solicitação agora.'),
        );
      }
      const view = payload as IfoodOnboardingPublicView;
      setRequest(view);
      setMerchantDraft(view.merchant_id || '');
    } catch (failure) {
      const msg = failure instanceof Error ? failure.message : '';
      setError(
        !msg || /failed to fetch|networkerror|load failed/i.test(msg)
          ? 'Não foi possível conectar ao servidor para retomar sua solicitação. Verifique sua conexão e recarregue a página.'
          : msg,
      );
    } finally {
      setResuming(false);
    }
  }, []);

  useEffect(() => {
    void loadCurrent();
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
    try {
      const response = await fetch(`${API_BASE_URL}/api/ifood-onboarding/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildIfoodOnboardingPublicPayload(form)),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          ifoodOnboardingErrorMessage(payload, 'Não foi possível enviar a solicitação agora.'),
        );
      }
      const created = payload as IfoodOnboardingCreateResponse;
      if (created.resume_token) saveIfoodResumeToken(created.resume_token);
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
      // Busca a visão completa (CNPJ mascarado etc.) sem bloquear a tela.
      void loadCurrent();
    } catch (failure) {
      const msg = failure instanceof Error ? failure.message : '';
      setError(
        !msg || /failed to fetch|networkerror|load failed/i.test(msg)
          ? 'Não foi possível conectar ao servidor no momento. Verifique sua conexão e tente novamente.'
          : msg,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const saveMerchantId = async (event: FormEvent) => {
    event.preventDefault();
    if (isSavingMerchant || !request) return;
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
      setRequest(payload as IfoodOnboardingPublicView);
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
    }
  };

  const startNewRequest = () => {
    clearIfoodResumeToken();
    setRequest(null);
    setForm(EMPTY_FORM);
    setMerchantDraft('');
    setError(null);
    setFeedback(null);
  };

  if (resuming && !request) {
    return (
      <div className="rounded-2xl border border-white/10 bg-[#0b0f0d] p-5 text-sm text-[#9aa7a1] sm:p-7">
        Retomando sua solicitação de conexão com o iFood…
      </div>
    );
  }

  if (request) {
    const status = request.status;
    const journeyIndex = ifoodOnboardingJourneyIndex(status);
    const terminal = isIfoodOnboardingTerminal(status);
    return (
      <section
        aria-label="Status da conexão com o iFood"
        className="space-y-5 rounded-2xl border border-white/10 bg-[#0b0f0d] p-5 sm:p-7"
      >
        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}
        {feedback && (
          <div role="status" className="rounded-xl border border-[#0bd6ad]/40 bg-[#0bd6ad]/10 px-4 py-3 text-xs text-[#b7f4e4]">
            {feedback}
          </div>
        )}

        <div>
          <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#0bd6ad]">
            {IFOOD_ONBOARDING_STATUS_LABELS[status]}
          </span>
          <h2 className="mt-1.5 text-xl font-bold text-white">
            {request.restaurant_name || 'Sua loja'} no iFood
          </h2>
          {(request.cnpj_masked || request.merchant_id) && (
            <p className="mt-1 text-xs text-[#9aa7a1]">
              {request.cnpj_masked ? `CNPJ ${request.cnpj_masked}` : ''}
              {request.cnpj_masked && request.merchant_id ? ' · ' : ''}
              {request.merchant_id ? `ID da unidade ${request.merchant_id}` : ''}
            </p>
          )}
        </div>

        {!terminal && status !== 'conflict' && (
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
                      ? 'border-[#0bd6ad] bg-[#0bd6ad]/10 text-white'
                      : done
                        ? 'border-white/15 bg-[#070908] text-[#b7f4e4]'
                        : 'border-white/10 bg-[#070908] text-[#9aa7a1]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {done ? <Check size={13} className="text-[#0bd6ad]" /> : <span>{index + 1}.</span>}
                    {step.label}
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        <div className="rounded-xl border border-white/10 bg-[#070908] p-4">
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#9aa7a1]">
            Próximo passo
          </span>
          <p className="mt-1.5 text-sm leading-relaxed text-white">
            {IFOOD_ONBOARDING_NEXT_STEPS[status]}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-[#9aa7a1]">
            A aprovação é feita por você no Portal do Parceiro do iFood. Nunca pedimos sua senha
            do iFood, não importamos seu cardápio automaticamente e o recebimento de pedidos não
            liga sozinho.
          </p>
        </div>

        {canEditIfoodMerchantId(status) && (
          <form onSubmit={saveMerchantId} className="space-y-3">
            <label className="block text-xs">
              <span className={labelClassName}>
                <Hash size={14} /> ID da unidade no iFood {request.merchant_id ? '(corrigir se estiver errado)' : '(se já tiver)'}
              </span>
              <input
                value={merchantDraft}
                onChange={(event) => setMerchantDraft(event.target.value)}
                placeholder="UUID da unidade no Portal do Parceiro"
                autoComplete="off"
                className={`${inputClassName} font-mono text-xs`}
              />
              <span className="mt-1 block text-[11px] text-[#9aa7a1]">
                Opcional agora, mas ajuda a conferir a loja certa. Não é o CNPJ nem a sua senha.
              </span>
            </label>
            <button
              type="submit"
              disabled={isSavingMerchant || !merchantDraft.trim()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[#0bd6ad]/50 bg-[#0bd6ad]/10 px-4 py-2 text-xs font-bold text-[#0bd6ad] transition hover:bg-[#0bd6ad]/20 disabled:opacity-50"
            >
              {isSavingMerchant ? 'Salvando…' : 'Salvar ID da unidade'}
            </button>
          </form>
        )}

        <div className="flex flex-wrap gap-2 border-t border-white/10 pt-4">
          {(terminal || status === 'conflict') && (
            <button
              type="button"
              onClick={startNewRequest}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#0bd6ad] px-4 py-2 text-xs font-bold text-[#041410] transition hover:bg-[#17e8bd]"
            >
              Enviar nova solicitação
            </button>
          )}
          <button
            type="button"
            onClick={onStartFromScratch}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-[#070908] px-4 py-2 text-xs font-bold text-white transition hover:border-[#0bd6ad]"
          >
            Começar do zero, sem iFood
          </button>
          {!terminal && (
            <button
              type="button"
              onClick={() => void loadCurrent()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-[#070908] px-4 py-2 text-xs font-bold text-[#9aa7a1] transition hover:text-white"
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
      className="space-y-5 rounded-2xl border border-white/10 bg-[#0b0f0d] p-5 sm:p-7"
    >
      {error && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-white/10 bg-[#070908] p-4 text-xs leading-relaxed text-[#9aa7a1]">
        <p className="flex items-start gap-2">
          <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[#0bd6ad]" />
          <span>
            Você só registra a solicitação aqui. A aprovação acontece no{' '}
            <strong className="text-white">Portal do Parceiro do iFood</strong>, feita pelo dono
            da loja. <strong className="text-white">Nunca pedimos sua senha do iFood</strong> — a
            senha abaixo é só para acessar o KÔMA depois, e não importamos seu cardápio
            automaticamente. O recebimento de pedidos não liga
            sozinho: ele só começa depois da conferência e da liberação operacional.
          </span>
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-xs">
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

        <label className="block text-xs">
          <span className={labelClassName}>
            <User size={14} /> Responsável pela loja
          </span>
          <input
            required
            minLength={2}
            maxLength={160}
            value={form.contactName}
            onChange={(event) => updateForm({ contactName: event.target.value })}
            placeholder="Quem aprova no Portal do Parceiro"
            className={inputClassName}
          />
        </label>

        <label className="block text-xs">
          <span className={labelClassName}>
            <Mail size={14} /> E-mail do responsável
          </span>
          <input
            required
            type="email"
            maxLength={160}
            value={form.contactEmail}
            onChange={(event) => updateForm({ contactEmail: event.target.value })}
            placeholder="voce@seurestaurante.com.br"
            className={inputClassName}
          />
        </label>

        <label className="block text-xs">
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

        <label className="block text-xs">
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

        <label className="block text-xs">
          <span className={labelClassName}>
            <Hash size={14} /> ID da unidade no iFood (opcional)
          </span>
          <input
            maxLength={128}
            value={form.merchantId}
            onChange={(event) => updateForm({ merchantId: event.target.value })}
            placeholder="UUID da unidade, se já tiver"
            autoComplete="off"
            className={`${inputClassName} font-mono text-xs`}
          />
          <span className="mt-1 block text-[11px] text-[#9aa7a1]">
            Se não souber, deixe em branco: dá para informar depois. Não é a sua senha.
          </span>
        </label>

        <label className="block text-xs">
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
          <span className="mt-1 block text-[11px] text-[#9aa7a1]">
            8 a 72 caracteres. É a senha do KÔMA — nunca use nem informe sua senha do iFood.
          </span>
        </label>
      </div>

      <p className="text-[11px] leading-relaxed text-[#9aa7a1]">
        Sem escolha de plano agora. Seu acesso de administrador ao KÔMA é criado com a senha
        definida acima no provisionamento, depois que a autorização da loja for conferida.
      </p>

      <button
        type="submit"
        disabled={isSubmitting}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0bd6ad] px-5 py-3.5 text-sm font-bold text-[#041410] transition hover:bg-[#17e8bd] disabled:opacity-60"
      >
        {isSubmitting ? 'Enviando solicitação…' : 'Solicitar conexão com o iFood'}
        <ArrowRight size={18} />
      </button>

      <button
        type="button"
        onClick={onStartFromScratch}
        className="w-full text-center text-xs font-semibold text-[#9aa7a1] underline-offset-4 transition hover:text-white hover:underline"
      >
        Prefiro começar do zero, sem iFood
      </button>
    </form>
  );
}
