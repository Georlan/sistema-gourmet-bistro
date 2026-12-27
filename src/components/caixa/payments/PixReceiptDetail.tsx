import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Copy, X } from 'lucide-react';
import {
  confirmationDuration, fetchReceiptDetail, money, providers, receiptEvents,
  type Receipt, type ReceiptDetail,
} from './pixReceiptsClient';
import { ProviderBadge, ReceiptStatusBadge } from './PixVisualMarks';

export type ReceiptTarget = { id: string; item?: Receipt; origin: number };
type Props = ReceiptTarget & {
  apiBaseUrl: string; authHeaders: Record<string, string>; date: (at: string) => string;
  hidden: boolean; onDismiss: () => void; onRefund: (paymentId: string) => void;
  onOpenOrder: (comandaId: string) => void; canOpenOrder: (comandaId: string) => boolean;
};

function OrderSnapshot({ detail }: { detail: ReceiptDetail }) {
  return <div className="pix-detail-card">
    <p className="pix-detail-meta">{detail.channel || 'Canal não registrado'} · {detail.shift_id == null ? 'Sem turno vinculado' : `Turno #${detail.shift_id}`}</p>
    {detail.customer && <p className="pix-detail-meta">Cliente · {detail.customer}</p>}
    <h4>Itens do pedido</h4>
    {detail.items.length ? <ul>
      {detail.items.map((line, index) => <li key={index}><b>{line.quantity} × {line.name}</b></li>)}
    </ul> : <p className="pix-detail-meta">Não há itens disponíveis para consulta.</p>}
  </div>;
}

function ProviderEvidence({ item, date, hidden }: { item: Receipt; date: Props['date']; hidden: boolean }) {
  if (!item.confirmed_at || item.provider === 'direct_pix') return null;
  return <div className="pix-evidence">
    <h4>Dados do provedor</h4>
    <dl>
      <div><dt>Taxa</dt><dd>{item.fee_amount == null ? 'Não informada pelo provedor' : money(item.fee_amount, hidden)}</dd></div>
      <div><dt>Líquido</dt><dd>{item.net_amount == null ? 'Não informado pelo provedor' : money(item.net_amount, hidden)}</dd></div>
      <div><dt>Liberação</dt><dd>{item.released_at ? date(item.released_at) : 'Não informada pelo provedor'}</dd></div>
    </dl>
  </div>;
}

function Reference({ id }: { id: string }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setFeedback('Referência copiada.');
    } catch {
      setFeedback('O navegador não autorizou a cópia.');
    }
  }
  return <div className="pix-detail-ref-action">
    <button type="button" onClick={copy}><Copy size={15} aria-hidden /> Copiar referência</button>
    {feedback && <p role="status">{feedback}</p>}
  </div>;
}

export function PixReceiptDetail({
  id, item: row, origin, date, hidden, onOpenOrder, canOpenOrder, onRefund, onDismiss, apiBaseUrl, authHeaders,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<ReceiptDetail | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [showOrder, setShowOrder] = useState(false);
  const orderButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const originButton = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (originButton instanceof HTMLElement) originButton.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(() => {
      if (signal.aborted) return;
      void fetchReceiptDetail(apiBaseUrl, authHeaders, id, signal)
        .then(result => { if (!signal.aborted) setDetail(result); })
        .catch(() => { if (!signal.aborted) setError(true); });
    });
    return () => controller.abort();
  }, [apiBaseUrl, authHeaders, id, retry]);

  const item = detail || row;
  const duration = item && confirmationDuration(item);
  const active = item?.comanda_id && !hidden && canOpenOrder(item.comanda_id);
  const toggleOrder = (show: boolean) => {
    setShowOrder(show);
    requestAnimationFrame(() => (show ? backButton : orderButton).current?.focus());
  };

  return <dialog ref={dialog} className="pix-detail" aria-labelledby="pix-detail-title"
    style={{ transformOrigin: `right ${origin}px` }}
    onCancel={event => {
      if (showOrder) { event.preventDefault(); toggleOrder(false); }
      else onDismiss();
    }}
    onClick={event => {
      if (event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) onDismiss();
    }}>
    <header className="pix-toolbar pix-detail-head">
      <h3 id="pix-detail-title">{item ? `Pedido ${item.order_number == null ? 'sem número' : '#' + item.order_number}` : 'Recebimento Pix'}</h3>
      <button type="button" className="pix-icon-btn" aria-label="Fechar detalhes" onClick={onDismiss}><X size={18} aria-hidden /></button>
    </header>
    {error ? <div role="alert" className="pix-detail-alert">
      <p>Não foi possível consultar os detalhes do pedido.</p>
      <button type="button" onClick={() => { setError(false); setRetry(value => value + 1); }}>Tentar novamente</button>
    </div> : !detail && <p role="status" className="pix-detail-status">Consultando detalhes do pedido…</p>}
    {showOrder && detail ? <>
      <button type="button" ref={backButton} className="pix-detail-back" onClick={() => toggleOrder(false)}>
        <ArrowLeft size={15} aria-hidden /> Voltar ao recebimento
      </button>
      <h4>Pedido · somente leitura</h4>
      <OrderSnapshot detail={detail} />
    </> : item && <>
      <div className="pix-detail-hero">
        <div className="pix-detail-hero-top">
          <strong>{money(item.amount, hidden)}</strong>
          <ReceiptStatusBadge item={item} />
        </div>
        <div className="pix-detail-provider">
          <ProviderBadge provider={item.provider} size="sm" />
          <span>{providers[item.provider]}</span>
          <span className="pix-dot-sep" aria-hidden="true">·</span>
          <span>{item.channel || 'Canal não registrado'}</span>
          <span className="pix-dot-sep" aria-hidden="true">·</span>
          <span>{item.shift_id == null ? 'Sem turno vinculado' : `Turno #${item.shift_id}`}</span>
        </div>
        {detail?.customer && <p className="pix-detail-meta">Cliente · {detail.customer}</p>}
        {item.external_ref && <p className="pix-detail-meta">Referência externa · <code>{item.external_ref}</code></p>}
      </div>
      <div className="pix-detail-actions">
        {detail?.external_id && !hidden && <Reference id={detail.external_id} />}
        {(active || detail) && <button className="pix-primary" type="button" ref={orderButton} onClick={() => {
          if (active) { dialog.current?.close(); onDismiss(); onOpenOrder(item.comanda_id); }
          else toggleOrder(true);
        }}>Ver pedido</button>}
      </div>
      {detail?.reason && <p className="pix-reason">Motivo · {detail.reason}</p>}
      {detail && !detail.reason && ['cancelled', 'rejected', 'expired'].includes(item.status)
        && <p className="pix-reason">Motivo não registrado.</p>}
      {['cancelled', 'expired', 'rejected'].includes(item.status) && <p className="pix-reason">
        Esta tentativa terminou sem confirmação aplicada. Confira as outras tentativas do pedido antes de cobrar de novo.
      </p>}
      <div className="pix-detail-section-head">
        <h4>Movimentações</h4>
        {duration && <span className="pix-meta-pill">Confirmação em {duration}</span>}
      </div>
      <ol>
        {receiptEvents(item, detail).map((event, i) => <li key={i}>
          <b>{event.title}</b>{event.amount != null && <span>{money(event.amount, hidden)}</span>}
          <time dateTime={event.at}>{date(event.at)}{event.actor && ` · ${event.actor}`}</time>
        </li>)}
      </ol>
      <ProviderEvidence item={item} date={date} hidden={hidden} />
      {item.provider === 'mercado_pago' && item.refund_payment_id && !hidden && <button type="button"
        onClick={() => { dialog.current?.close(); onDismiss(); onRefund(item.refund_payment_id); }}>Abrir estorno</button>}
    </>}
  </dialog>;
}
