/**
 * Contratos e regras puras do onboarding iFood (dois caminhos).
 *
 * Shapes conferidos em backend/app/routes/ifood_onboarding.py e
 * backend/app/services/ifood_onboarding.py:
 * - Público: POST /api/ifood-onboarding/requests com contact_name,
 *   contact_email, contact_phone, restaurant_name, cnpj, merchant_id?,
 *   password (SecretStr, 8–72: senha do KÔMA definida pelo dono,
 *   NUNCA a senha do iFood; só o hash é persistido e o admin nasce ativo
 *   com ela no provisionamento).
 * - Retomada: GET/PATCH /api/ifood-onboarding/requests/current com
 *   header X-Resume-Token.
 * - Tenant: GET/POST /api/integracoes/canais/ifood/onboarding.
 * - Operador: GET /api/super-admin/ifood-onboarding e
 *   POST /api/super-admin/ifood-onboarding/{id}/transitions.
 */

export const IFOOD_PARTNER_PORTAL_URL = 'https://portal.ifood.com.br/';

export const IFOOD_ONBOARDING_RESUME_TOKEN_KEY = 'koma_ifood_onboarding_resume_token';

export type IfoodOnboardingStatus =
  | 'not_started'
  | 'received'
  | 'awaiting_store_approval'
  | 'verifying'
  | 'verified_ready_for_test'
  | 'operational_released'
  | 'rejected'
  | 'expired'
  | 'conflict'
  | 'cancelled';

export interface IfoodOnboardingPublicView {
  id: string;
  status: IfoodOnboardingStatus;
  source?: string;
  restaurant_name?: string;
  contact_name?: string;
  contact_email?: string;
  contact_phone?: string;
  cnpj_masked?: string | null;
  merchant_id?: string | null;
  merchant_name?: string | null;
  restaurante_id?: number | null;
  expires_at?: string | null;
  next_step?: string;
}

export interface IfoodOnboardingCreateResponse {
  id: string;
  status: IfoodOnboardingStatus;
  resume_token: string;
  expires_at?: string | null;
  next_step?: string;
}

export interface IfoodOnboardingTenantView {
  id: string | null;
  status: IfoodOnboardingStatus;
  source?: string;
  restaurant_name?: string;
  cnpj?: string | null;
  merchant_id?: string | null;
  merchant_name?: string | null;
  restaurante_id?: number | null;
  expires_at?: string | null;
  binding?: {
    id: string;
    merchant_id: string;
    merchant_name?: string | null;
    active: boolean;
    auto_accept: boolean;
    authorization_status: string;
    authorized_modules?: Record<string, boolean>;
    environment?: string;
  } | null;
  next_step?: string;
}

export interface IfoodOnboardingOperatorItem {
  id: string;
  status: IfoodOnboardingStatus;
  source?: string;
  restaurante_id?: number | null;
  provisioned_restaurante_id?: number | null;
  binding_id?: string | null;
  contact_name?: string;
  contact_email?: string;
  contact_phone?: string;
  restaurant_name?: string;
  cnpj?: string | null;
  merchant_id?: string | null;
  merchant_name?: string | null;
  operator_actor?: string | null;
  requested_at?: string | null;
  verified_at?: string | null;
  expires_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  next_step?: string;
}

export type IfoodOnboardingOperatorAction =
  | 'mark_requested'
  | 'verify'
  | 'reject'
  | 'conflict'
  | 'record_approval'
  | 'revoke';

export const IFOOD_ONBOARDING_STATUS_LABELS: Record<IfoodOnboardingStatus, string> = {
  not_started: 'Não iniciado',
  received: 'Solicitação recebida',
  awaiting_store_approval: 'Aguardando aprovação no iFood',
  verifying: 'Aprovação registrada',
  verified_ready_for_test: 'Vínculo verificado e inativo',
  operational_released: 'Liberação registrada',
  rejected: 'Solicitação recusada',
  expired: 'Solicitação expirada',
  conflict: 'Divergência em revisão',
  cancelled: 'Solicitação cancelada',
};

/** Um próximo passo por vez, na linguagem do dono da loja. */
export const IFOOD_ONBOARDING_NEXT_STEPS: Record<IfoodOnboardingStatus, string> = {
  not_started: 'Informe o CNPJ e, se tiver, o ID da unidade no iFood para começar.',
  received: 'Nossa equipe vai solicitar a autorização no iFood. Aguarde o envio para o Portal do Parceiro.',
  awaiting_store_approval: 'Aprove a autorização no Portal do Parceiro do iFood com a conta do responsável pela loja.',
  verifying: 'Falta nossa equipe conferir a unidade autorizada. Aguarde a verificação manual.',
  verified_ready_for_test: 'O recebimento de pedidos continua desligado. Aguarde a liberação operacional antes de receber pedidos.',
  operational_released: 'Confira a situação atual da unidade em Configurações › Integrações antes de operar.',
  rejected: 'Esta solicitação foi recusada. Fale com o suporte do KÔMA antes de tentar novamente.',
  expired: 'Esta solicitação expirou. Envie uma nova solicitação para continuar.',
  conflict: 'Encontramos uma divergência. Fale com o suporte do KÔMA para conferir os dados antes de prosseguir.',
  cancelled: 'Esta solicitação foi cancelada. Envie uma nova solicitação para continuar.',
};

/** Etapas visíveis da jornada (para a trilha de progresso). */
export const IFOOD_ONBOARDING_JOURNEY: ReadonlyArray<{
  status: IfoodOnboardingStatus;
  label: string;
}> = [
  { status: 'received', label: 'Solicitação recebida' },
  { status: 'awaiting_store_approval', label: 'Aprove no iFood' },
  { status: 'verifying', label: 'Aprovação registrada' },
  { status: 'verified_ready_for_test', label: 'Vínculo verificado e inativo' },
];

export function ifoodOnboardingJourneyIndex(status: IfoodOnboardingStatus): number {
  if (status === 'operational_released') return IFOOD_ONBOARDING_JOURNEY.length - 1;
  const index = IFOOD_ONBOARDING_JOURNEY.findIndex((step) => step.status === status);
  return index;
}

export function isIfoodOnboardingTerminal(status: IfoodOnboardingStatus): boolean {
  return status === 'rejected' || status === 'expired' || status === 'cancelled';
}

/** O ID é fixado quando a solicitação segue para o Portal do Parceiro. */
export function canEditIfoodMerchantId(status: IfoodOnboardingStatus): boolean {
  return status === 'received';
}

export function normalizeCnpjDigits(value: string): string {
  return String(value || '').replace(/\D/g, '').slice(0, 14);
}

/** Backend aceita só CNPJ numérico de 14 dígitos com dígito verificador. */
export function isValidNumericCnpj(value: string): boolean {
  const digits = normalizeCnpjDigits(value);
  if (!/^\d{14}$/.test(digits) || new Set(digits.split('')).size === 1) return false;
  const numbers = digits.split('').map(Number);
  const calculate = (base: number[], weights: number[]) => {
    const total = base.reduce((acc, item, index) => acc + item * weights[index], 0);
    const remainder = total % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = calculate(numbers.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = calculate(
    [...numbers.slice(0, 12), first],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  );
  return numbers[12] === first && numbers[13] === second;
}

export function formatCnpj(value: string | null | undefined): string {
  const digits = normalizeCnpjDigits(value || '');
  if (digits.length !== 14) return digits;
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

/** CNPJ mascarado/parcial para a fila do operador (mesmo padrão do backend). */
export function maskCnpj(value: string | null | undefined): string {
  const digits = normalizeCnpjDigits(value || '');
  if (digits.length !== 14) return '—';
  return `${digits.slice(0, 2)}.***.***/${digits.slice(8, 12)}-${digits.slice(12)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidMerchantId(value: string): boolean {
  return UUID_RE.test(String(value || '').trim());
}

export interface IfoodOnboardingPublicForm {
  restaurantName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  cnpj: string;
  merchantId: string;
  /** Senha do KÔMA (nunca a do iFood), obrigatória na UI e na API. */
  password: string;
}

export function validateIfoodOnboardingPublicForm(
  form: IfoodOnboardingPublicForm,
): string | null {
  if (form.restaurantName.trim().length < 2) return 'Informe o nome da loja.';
  if (form.contactName.trim().length < 2 || form.contactName.trim().length > 100) return 'Informe o nome do responsável pela loja.';
  if (form.contactEmail.trim().length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail.trim())) {
    return 'Informe um e-mail válido do responsável.';
  }
  const phoneDigits = form.contactPhone.replace(/\D/g, '');
  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    return 'Informe um telefone válido com DDD.';
  }
  if (!isValidNumericCnpj(form.cnpj)) return 'CNPJ inválido: confira os 14 dígitos do CNPJ da loja.';
  if (form.merchantId.trim() && !isValidMerchantId(form.merchantId)) {
    return 'ID da unidade inválido: use o formato UUID do Portal do Parceiro ou deixe em branco.';
  }
  // Backend: 8–72 caracteres e no máximo 72 bytes em UTF-8 (limite do bcrypt).
  if (
    form.password.length < 8
    || form.password.length > 72
    || new TextEncoder().encode(form.password).length > 72
  ) {
    return 'Defina uma senha do KÔMA com 8 a 72 caracteres para acessar depois. Não use sua senha do iFood.';
  }
  return null;
}

/**
 * Payload público exato da API. Sem plano e sem catálogo: só a solicitação
 * de conexão e a senha do KÔMA (nunca a do iFood).
 */
export function buildIfoodOnboardingPublicPayload(form: IfoodOnboardingPublicForm) {
  return {
    contact_name: form.contactName.trim(),
    contact_email: form.contactEmail.trim().toLowerCase(),
    contact_phone: form.contactPhone.replace(/\D/g, ''),
    restaurant_name: form.restaurantName.trim(),
    cnpj: normalizeCnpjDigits(form.cnpj),
    ...(form.merchantId.trim() ? { merchant_id: form.merchantId.trim() } : {}),
    password: form.password,
  };
}

export function buildIfoodOnboardingTenantPayload(input: {
  cnpj: string;
  merchantId: string;
  merchantName?: string;
}) {
  return {
    cnpj: normalizeCnpjDigits(input.cnpj),
    ...(input.merchantId.trim() ? { merchant_id: input.merchantId.trim() } : {}),
    ...(input.merchantName?.trim() ? { merchant_name: input.merchantName.trim() } : {}),
  };
}

/** Ações do operador permitidas por status (espelho das transições do backend). */
export function operatorActionsForStatus(
  status: IfoodOnboardingStatus,
): IfoodOnboardingOperatorAction[] {
  switch (status) {
    case 'received':
      return ['mark_requested', 'conflict', 'reject', 'revoke'];
    case 'awaiting_store_approval':
      return ['record_approval', 'conflict', 'reject', 'revoke'];
    case 'verifying':
      return ['verify', 'conflict', 'reject', 'revoke'];
    case 'conflict':
      return ['mark_requested', 'reject', 'revoke'];
    case 'verified_ready_for_test':
      return ['revoke'];
    default:
      return [];
  }
}

export const IFOOD_OPERATOR_ACTION_LABELS: Record<IfoodOnboardingOperatorAction, string> = {
  mark_requested: 'Registrar solicitação no portal',
  verify: 'Verificar unidade',
  reject: 'Recusar',
  conflict: 'Marcar conflito',
  record_approval: 'Registrar aprovação',
  revoke: 'Revogar',
};

/** Idade legível da solicitação na fila (a partir de created_at). */
export function formatRequestAge(
  createdAt: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!createdAt) return '—';
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return '—';
  const diffMs = Math.max(0, now.getTime() - created.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'há 1 dia' : `há ${days} dias`;
}

// Uma chave por tentativa nesta aba. O formulário e a senha nunca são persistidos.
const SUBMISSION_KEY = 'koma_ifood_pending_submission';
let pendingSubmission: string | null = null;

export function readPendingIfoodSubmission(): string | null {
  if (pendingSubmission) return pendingSubmission;
  try {
    const stored = window.sessionStorage.getItem(SUBMISSION_KEY);
    if (stored && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(stored)) {
      pendingSubmission = stored;
    }
  } catch {
    // Mesmo com o armazenamento bloqueado, a aba pode repetir o POST em memória.
  }
  return pendingSubmission;
}

export function ensureIfoodSubmissionKey(): string {
  const key = readPendingIfoodSubmission() || crypto.randomUUID();
  pendingSubmission = key;
  try {
    window.sessionStorage.setItem(SUBMISSION_KEY, key);
  } catch {
    // O fallback em memória dura até o recarregamento da página.
  }
  return key;
}

export function clearPendingIfoodSubmission(): void {
  pendingSubmission = null;
  try {
    window.sessionStorage.removeItem(SUBMISSION_KEY);
  } catch {
    // O armazenamento pode estar bloqueado.
  }
}

export function readIfoodResumeToken(): string | null {
  try {
    const value = window.localStorage.getItem(IFOOD_ONBOARDING_RESUME_TOKEN_KEY)?.trim();
    return value || null;
  } catch {
    return null;
  }
}

export function saveIfoodResumeToken(token: string): void {
  try {
    window.localStorage.setItem(IFOOD_ONBOARDING_RESUME_TOKEN_KEY, token);
  } catch {
    // Retomada é conveniência; a solicitação já existe no servidor.
  }
}

export function clearIfoodResumeToken(): void {
  try {
    window.localStorage.removeItem(IFOOD_ONBOARDING_RESUME_TOKEN_KEY);
  } catch {
    // Sem storage, nada a limpar.
  }
}

/** Extrai mensagem legível de um erro da API (detail string ou lista pydantic). */
export function ifoodOnboardingErrorMessage(payload: unknown, fallback: string): string {
  const detail = (payload as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (item as { msg?: unknown })?.msg)
      .filter((msg): msg is string => typeof msg === 'string' && msg.trim().length > 0);
    if (messages.length > 0) return messages.join(' · ');
  }
  return fallback;
}

/** Preparação assistida, distinta do cadastro público e da ativação do canal. */
export interface IfoodAssistedExistingForm {
  restaurantId: string;
  cnpj: string;
  merchantId: string;
  merchantName: string;
  evidence: string;
  ownerAuthorized: boolean;
}

export function validateIfoodAssistedExistingForm(form: IfoodAssistedExistingForm): string | null {
  const id = Number(form.restaurantId);
  if (!/^\d+$/.test(form.restaurantId) || !Number.isSafeInteger(id) || id <= 0 || [1, 6].includes(id)) {
    return 'Selecione um restaurante elegível.';
  }
  if (!isValidNumericCnpj(form.cnpj)) return 'CNPJ inválido.';
  if (!isValidMerchantId(form.merchantId.trim())) return 'Confira o ID da unidade.';
  if (form.merchantName.trim().length > 160) return 'Nome da unidade muito longo.';
  if (form.evidence.trim().length < 10 || form.evidence.trim().length > 2000) return 'Registre a autorização do responsável.';
  if (!form.ownerAuthorized) return 'Confirme a autorização do responsável.';
  return null;
}

export function buildIfoodAssistedExistingPayload(form: IfoodAssistedExistingForm) {
  const error = validateIfoodAssistedExistingForm(form);
  if (error) throw new Error(error);
  return {
    restaurante_id: Number(form.restaurantId),
    cnpj: normalizeCnpjDigits(form.cnpj),
    merchant_id: form.merchantId.trim().toLowerCase(),
    ...(form.merchantName.trim() ? { merchant_name: form.merchantName.trim() } : {}),
    evidence: form.evidence.trim(),
    owner_authorized: true as const,
  };
}
