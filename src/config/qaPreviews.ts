export type QaPreviewId = 'totem_tablet' | 'balanca_peso' | 'rodizio';

export interface QaPreviewSpec {
  id: QaPreviewId;
  title: string;
  subtitle: string;
  statusBadge: 'Prévia QA · depende de homologação';
  contractScope: string;
}

export const QA_PREVIEWS_STATUS_LABEL = 'Prévia QA · depende de homologação' as const;

export const QA_FEATURE_PREVIEWS: readonly QaPreviewSpec[] = [
  {
    id: 'totem_tablet',
    title: 'Totem & Tablet de autoatendimento',
    subtitle: 'Navegação de autoatendimento na mesa ou totem, fora do caixa de pico.',
    statusBadge: QA_PREVIEWS_STATUS_LABEL,
    contractScope: 'Licença adicional por terminal/aparelho após homologação.',
  },
  {
    id: 'balanca_peso',
    title: 'Balança & Prato por peso',
    subtitle: 'Simulação visual de leitura por quilograma com desconto de tara.',
    statusBadge: QA_PREVIEWS_STATUS_LABEL,
    contractScope: 'Integração com balança serial/USB e preço por kg em homologação.',
  },
  {
    id: 'rodizio',
    title: 'Rodízio & Buffet por pessoa',
    subtitle: 'Visualização de cobrança por pessoa separada de bebidas à parte.',
    statusBadge: QA_PREVIEWS_STATUS_LABEL,
    contractScope: 'Regra comercial dedicada por pessoa em homologação.',
  },
] as const;

function isLocalLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

/**
 * Prévias navegáveis permanecem desligadas em produção.
 * Só ativam em build explícito de QA (`VITE_KOMA_QA_PREVIEWS=1`) ou em host local de QA com opt-in explícito.
 */
export function isQaPreviewsEnabled(options?: {
  envFlag?: string;
  hostname?: string;
  search?: string;
  sessionFlag?: string | null;
}): boolean {
  const envFlag = options?.envFlag ?? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_KOMA_QA_PREVIEWS;
  if (envFlag === '0') return false;
  if (envFlag === '1') return true;

  if (typeof window === 'undefined' && !options?.hostname) {
    return false;
  }

  const hostname = options?.hostname ?? window.location.hostname;
  if (!isLocalLoopbackHost(hostname)) {
    return false;
  }

  const search = options?.search ?? window.location.search;
  const params = new URLSearchParams(search);
  const queryOptIn = params.get('qa_previews');
  if (queryOptIn === '0') return false;
  if (queryOptIn === '1') return true;

  try {
    const stored = options?.sessionFlag !== undefined
      ? options.sessionFlag
      : window.sessionStorage.getItem('koma_qa_previews');
    return stored === '1';
  } catch {
    return false;
  }
}
