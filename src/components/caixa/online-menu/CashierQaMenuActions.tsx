import { useState } from 'react';
import { Clipboard, ExternalLink } from 'lucide-react';
import { KOMA_OPERATIONAL_APP_URL } from '../../../domain/komaHost';
import { getOperationalAccessToken } from '../../../utils/authSession';
import type { CashierNotice } from '../cashierContracts';

type Props = {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  showToast: CashierNotice;
};

export function CashierQaMenuActions({ apiBaseUrl, authHeaders, showToast }: Props) {
  const [busy, setBusy] = useState(false);

  const openOrCopy = async (action: 'open' | 'copy') => {
    const popup = action === 'open' ? window.open('', '_blank') : null;
    if (popup) popup.opener = null;
    setBusy(true);
    try {
      const response = await fetch(`${apiBaseUrl}/api/onboarding/qa-menu`, {
        method: 'POST',
        headers: authHeaders,
        cache: 'no-store',
        redirect: 'error',
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : 'Não foi possível obter o link de teste.');
      }
      if (authHeaders.Authorization !== `Bearer ${getOperationalAccessToken('caixa')}`) {
        popup?.close();
        return;
      }
      if (typeof data.path !== 'string' || !/^\/c\/[a-z0-9-]+#qa_token=\d+\.[a-f0-9]{64}$/.test(data.path)) {
        throw new Error('O endereço do cardápio de teste está inválido.');
      }
      const url = new URL(data.path, KOMA_OPERATIONAL_APP_URL).href;
      if (action === 'copy') {
        await navigator.clipboard.writeText(url);
        showToast('Link de teste copiado.', 'success');
      } else if (popup && !popup.closed) {
        popup.location.replace(url);
      } else {
        window.location.assign(url);
      }
    } catch (error) {
      popup?.close();
      showToast(error instanceof Error ? error.message : 'Não foi possível acessar o cardápio de teste.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-koma-border px-4 py-1">
      <button type="button" disabled={busy} onClick={() => void openOrCopy('open')}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-koma-accent hover:bg-koma-raised disabled:opacity-50">
        <ExternalLink size={16} aria-hidden="true" /> Cardápio de teste
      </button>
      <button type="button" disabled={busy} onClick={() => void openOrCopy('copy')}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-koma-foreground hover:bg-koma-raised disabled:opacity-50"
        aria-label="Copiar link privado de teste">
        <Clipboard size={16} aria-hidden="true" /> Copiar link
      </button>
    </div>
  );
}
