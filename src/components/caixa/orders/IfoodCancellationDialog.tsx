import React, { useEffect, useRef, useState } from 'react';

type Reason = { code: string; description: string };

export function IfoodCancellationDialog({ endpoint, authorization, close }: {
  endpoint: string;
  authorization: string;
  close: () => void;
}) {
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('Consultando motivos no iFood…');
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, { headers: { Authorization: authorization }, signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || 'Falha ao consultar o iFood.');
        setReasons(data.reasons);
        setMessage(data.message || (data.reasons.length ? '' : 'O iFood não oferece cancelamento nesta etapa.'));
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : 'Falha ao consultar o iFood.');
      }
    }
    void load();
    return () => controller.abort();
  }, [endpoint, authorization]);

  async function submit() {
    if (submitting.current || !reasons.some(reason => reason.code === code)) return;
    submitting.current = true;
    setSending(true);
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: {
        Authorization: authorization, 'Content-Type': 'application/json',
      }, body: JSON.stringify({ code }) });
      if (!response.ok) throw new Error('Atualize o pedido e confira o cancelamento.');
      setReasons([]);
      setMessage('Solicitação registrada. Aguardando confirmação do iFood.');
    } catch {
      setReasons([]);
      setMessage('Feche e consulte novamente a situação do pedido antes de reenviar.');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="ifood-cancel-title" className="w-full max-w-md space-y-4 rounded-3xl bg-koma-card p-5">
      <h3 id="ifood-cancel-title" className="text-lg font-bold">Solicitar cancelamento ao iFood</h3>
      {message && <p role="status">{message}</p>}
      {reasons.length > 0 && <label className="block">Motivo do cancelamento
        <select autoFocus value={code} onChange={event => setCode(event.target.value)} className="mt-2 min-h-11 w-full rounded-lg bg-koma-panel p-2">
          <option value="">Selecione o motivo</option>
          {reasons.map(reason => <option key={reason.code} value={reason.code}>{reason.description}</option>)}
        </select>
      </label>}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={sending} className="min-h-11 px-3" onClick={close}>Fechar</button>
        {reasons.length > 0 && <button type="button" className="min-h-11 rounded-lg bg-rose-600 px-3 text-white disabled:opacity-40" disabled={!code || sending} onClick={() => void submit()}>Solicitar cancelamento</button>}
      </div>
    </section>
  </div>;
}
