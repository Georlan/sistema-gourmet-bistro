import { CheckCircle2, Copy, Download, ExternalLink, Link2, MessageCircle, QrCode, Share2 } from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';

interface Props {
  publicMenuUrl: string | null;
  publicMenuUrlPending?: boolean;
  restaurantName?: string | null;
}

function absolutePublicUrl(publicMenuUrl: string | null): string | null {
  if (!publicMenuUrl) return null;
  try {
    return new URL(publicMenuUrl, window.location.origin).toString();
  } catch {
    return null;
  }
}

export function buildMenuShareMessage(publicUrl: string, restaurantName?: string | null): string {
  const cleanName = restaurantName?.trim();
  const intro = cleanName
    ? `Confira o cardápio digital de ${cleanName} e faça seu pedido sem fila:`
    : 'Confira nosso cardápio digital e faça seu pedido sem fila:';
  return `${intro} ${publicUrl}`;
}

export function OnlineMenuQrLinks({ publicMenuUrl, publicMenuUrlPending = false, restaurantName }: Props) {
  const qrRef = useRef<HTMLDivElement>(null);
  const [copiedTarget, setCopiedTarget] = useState<'link' | 'message' | null>(null);
  const [shareFeedback, setShareFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const publicUrl = useMemo(() => absolutePublicUrl(publicMenuUrl), [publicMenuUrl]);
  const shareMessage = useMemo(
    () => (publicUrl ? buildMenuShareMessage(publicUrl, restaurantName) : ''),
    [publicUrl, restaurantName],
  );
  const whatsappShareUrl = useMemo(
    () => (shareMessage ? `https://wa.me/?text=${encodeURIComponent(shareMessage)}` : ''),
    [shareMessage],
  );

  const copyText = async (text: string, target: 'link' | 'message', successText: string) => {
    setShareFeedback(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', 'true');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (!ok) throw new Error('copy_failed');
      }
      setCopiedTarget(target);
      setShareFeedback({ kind: 'success', text: successText });
      window.setTimeout(() => setCopiedTarget((current) => (current === target ? null : current)), 2000);
    } catch {
      setShareFeedback({
        kind: 'error',
        text: 'Não foi possível copiar automaticamente. Selecione a URL acima e copie manualmente.',
      });
    }
  };

  const copyLink = async () => {
    if (!publicUrl) return;
    await copyText(publicUrl, 'link', 'Link copiado para a área de transferência.');
  };

  const copyInviteMessage = async () => {
    if (!shareMessage) return;
    await copyText(shareMessage, 'message', 'Mensagem com link copiada para colar no WhatsApp ou Instagram.');
  };

  const shareLink = async () => {
    if (!publicUrl) return;
    setShareFeedback(null);
    if (navigator.share) {
      try {
        await navigator.share({
          title: restaurantName?.trim() ? `Cardápio ${restaurantName.trim()}` : 'Cardápio Kôma',
          text: 'Acesse nosso cardápio online:',
          url: publicUrl,
        });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    await copyLink();
  };

  const downloadQrSvg = () => {
    const svg = qrRef.current?.querySelector('svg');
    if (!svg || !publicUrl) return;
    const serialized = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = 'koma-cardapio-qr.svg';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
  };

  const downloadQrPng = () => {
    const svg = qrRef.current?.querySelector('svg');
    if (!svg || !publicUrl) return;
    setShareFeedback(null);
    const serialized = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const size = 768;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(svgUrl);
        downloadQrSvg();
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      URL.revokeObjectURL(svgUrl);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) {
          setShareFeedback({ kind: 'error', text: 'Falha ao gerar PNG. Tente baixar em SVG.' });
          return;
        }
        const pngUrl = URL.createObjectURL(pngBlob);
        const anchor = document.createElement('a');
        anchor.href = pngUrl;
        anchor.download = 'koma-cardapio-qr.png';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(pngUrl);
        setShareFeedback({ kind: 'success', text: 'QR Code salvo em PNG para celular, WhatsApp e impressão.' });
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      setShareFeedback({ kind: 'error', text: 'Não foi possível gerar o PNG neste navegador. Use Baixar QR em SVG.' });
    };
    img.src = svgUrl;
  };

  return (
    <div className="space-y-4">
      <div className="px-0.5">
        <h2
          className="text-base font-bold text-koma-foreground"
          style={{ fontFamily: 'var(--koma-font-display)' }}
        >
          Link e QR Code
        </h2>
        <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
          Endereço oficial único para mesa, balcão, WhatsApp e Instagram. Todo pedido chega direto no PDV, com 0% de comissão KÔMA.
        </p>
      </div>

      {publicMenuUrlPending ? (
        <p role="status" className="min-h-20 rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-muted">
          Buscando o link do cardápio…
        </p>
      ) : !publicUrl ? (
        <section
          className="min-h-20 rounded-2xl border p-5 text-xs leading-relaxed"
          style={{
            background: 'var(--koma-warning-bg)',
            borderColor: 'var(--koma-warning-border)',
            color: 'var(--koma-warning-text)',
          }}
        >
          <h3 className="mb-1 text-sm font-semibold">Sem link para compartilhar</h3>
          <p>Sem o endereço público, não podemos gerar o QR Code. Recarregue esta página. Se continuar assim, fale com o suporte.</p>
        </section>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
          <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
                style={{
                  background: 'var(--koma-success-bg)',
                  borderColor: 'var(--koma-success-border)',
                  color: 'var(--koma-success-text)',
                }}
              >
                <Link2 size={18} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3
                  className="text-sm font-bold text-koma-foreground"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  Link oficial do cardápio
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                  Todos os canais apontam para o mesmo cardápio público do restaurante, sem precisar atualizar links separados.
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-koma-border bg-koma-input px-3.5 py-3">
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-koma-muted">
                URL pública
              </span>
              <code
                className="mt-1 block truncate text-xs leading-relaxed text-koma-foreground"
                style={{ fontFamily: 'var(--font-mono)' }}
                title={publicUrl}
              >
                {publicUrl.replace(/^https?:\/\//, '')}
              </code>
            </div>

            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => void copyLink()}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                style={{
                  background: 'var(--koma-action-bg)',
                  color: 'var(--koma-action-text)',
                }}
              >
                {copiedTarget === 'link' ? <CheckCircle2 size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                <span>{copiedTarget === 'link' ? 'Copiado' : 'Copiar link'}</span>
              </button>
              <button
                type="button"
                onClick={() => void shareLink()}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              >
                <Share2 size={14} aria-hidden="true" />
                <span>Compartilhar</span>
              </button>
              <a
                href={publicUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>Abrir cardápio</span>
              </a>
            </div>

            <div className="mt-5 border-t border-koma-border pt-4">
              <strong className="block text-xs font-semibold text-koma-foreground">
                Convite pronto para WhatsApp e redes
              </strong>
              <p className="mt-1.5 text-xs leading-relaxed text-koma-muted">
                {shareMessage}
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <a
                  href={whatsappShareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                >
                  <MessageCircle size={14} aria-hidden="true" />
                  <span>Enviar no WhatsApp</span>
                </a>
                <button
                  type="button"
                  onClick={() => void copyInviteMessage()}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                >
                  {copiedTarget === 'message' ? <CheckCircle2 size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  <span>{copiedTarget === 'message' ? 'Convite copiado' : 'Copiar convite'}</span>
                </button>
              </div>
            </div>

            {shareFeedback && (
              <p
                role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
                className="mt-4 rounded-xl border px-3 py-2.5 text-xs font-semibold"
                style={
                  shareFeedback.kind === 'error'
                    ? {
                        background: 'var(--koma-danger-bg)',
                        borderColor: 'var(--koma-danger-border)',
                        color: 'var(--koma-danger-text)',
                      }
                    : {
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }
                }
              >
                {shareFeedback.text}
              </p>
            )}

            <dl className="mt-5 grid gap-4 border-t border-koma-border pt-4 text-xs leading-relaxed text-koma-muted sm:grid-cols-2">
              <div>
                <dt className="font-semibold text-koma-foreground">Onde usar</dt>
                <dd className="mt-1">
                  Bio do Instagram, Google Meu Negócio, resposta automática no WhatsApp, balcão, mesas e embalagens.
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-koma-foreground">Antes de divulgar</dt>
                <dd className="mt-1">
                  Confira se há ao menos 1 produto ativo e se o caixa está aberto para receber novos pedidos online.
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
                style={{
                  background: 'var(--koma-success-bg)',
                  borderColor: 'var(--koma-success-border)',
                  color: 'var(--koma-success-text)',
                }}
              >
                <QrCode size={18} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3
                  className="text-sm font-bold text-koma-foreground"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  QR do cardápio
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                  Pronto para balcão, mesa, embalagem ou material impresso.
                </p>
              </div>
            </div>

            <div
              ref={qrRef}
              className="mx-auto mt-4 grid w-fit place-items-center overflow-hidden rounded-2xl border border-koma-border bg-koma-card p-3"
            >
              <QRCodeSVG
                value={publicUrl}
                size={196}
                level="M"
                marginSize={2}
                bgColor="#ffffff"
                fgColor="#090a0f"
                title="QR Code do cardápio Kôma"
              />
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              <button
                type="button"
                onClick={downloadQrPng}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                style={{
                  background: 'var(--koma-action-bg)',
                  color: 'var(--koma-action-text)',
                }}
              >
                <Download size={14} aria-hidden="true" />
                <span>Baixar QR em PNG</span>
              </button>
              <button
                type="button"
                onClick={downloadQrSvg}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-4 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              >
                <Download size={14} aria-hidden="true" />
                <span>Baixar QR em SVG</span>
              </button>
            </div>
            <p className="mt-2.5 text-center text-xs leading-relaxed text-koma-muted">
              PNG para celular, WhatsApp e redes; SVG para gráfica e artes vetoriais.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
