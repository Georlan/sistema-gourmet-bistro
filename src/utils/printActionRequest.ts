import { createSecureIdempotencyKey } from './secureIdempotency';

export const PRINT_ACTION_UNCONFIRMED =
  'A resposta do servidor de impressão não chegou. Confira a fila e o papel. Se tentar de novo no mesmo botão, será a mesma solicitação.';

type PrintAttempt = { key: string; pending: boolean };

export function createPrintActionRequests(
  createKey = () => createSecureIdempotencyKey('print'),
) {
  // Uma perda de rede não cria outra via na próxima tentativa desta tela.
  // Chaves resolvidas saem do mapa, então outra ação intencional é imediata.
  const attempts = new Map<string, PrintAttempt>();
  return {
    isUnconfirmed(target: string) {
      return attempts.has(target) && attempts.get(target)?.pending === false;
    },
    begin(target: string) {
      const previous = attempts.get(target);
      if (previous?.pending) return null;
      const attempt = previous ?? { key: createKey(), pending: false };
      attempt.pending = true;
      attempts.set(target, attempt);
      return {
        key: attempt.key,
        finish(definitive: boolean) {
          if (definitive) attempts.delete(target);
          else attempt.pending = false;
        },
      };
    },
  };
}

export async function postOrderReprint(
  requests: ReturnType<typeof createPrintActionRequests>,
  scope: string,
  url: string,
  headers: Record<string, string>,
): Promise<Response | null> {
  const attempt = requests.begin(JSON.stringify([scope, url]));
  if (!attempt) return null;
  let definitive = false;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': attempt.key },
    });
    definitive = response.ok || (response.status >= 400 && response.status < 500);
    if (definitive) return response;
  } catch {
    // A requisição pode ter sido concluída mesmo sem a resposta.
  } finally {
    attempt.finish(definitive);
  }
  throw new Error(PRINT_ACTION_UNCONFIRMED);
}
