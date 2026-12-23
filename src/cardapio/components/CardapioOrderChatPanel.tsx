import { DeliveryReceiptCode } from "./DeliveryReceiptCode";
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Clock3,
  QrCode,
  RefreshCw,
  Send,
  X,
  XCircle,
} from "lucide-react";
import clsx from "clsx";
import { API_BASE_URL } from "../../config/api";
import {
  OrderStateContract,
  StoredOrder,
  fallbackOrderState,
  isOrderStateContract,
  customerOrderLabel,
  orderFulfillmentLabel,
  orderProgress,
} from "../orderTracking";
import "../cardapioChatPolish.css";
import CardapioPushNotifications from "./CardapioPushNotifications";
import { KomaOrderChatIcon } from "./KomaPublicIcons";

interface TrackingPayload {
  delivery_receipt_code?: string | null;
  status: string;
  state?: OrderStateContract;
  tipo: string;
  closed_at?: string | null;
  conversa?: {
    closed_at?: string | null;
    unread_count?: number;
    can_chat?: boolean;
  } | null;
}

interface TrackingMessage {
  id: string;
  kind?: "message" | "order_event";
  sender_type: "system" | "customer" | "staff";
  body: string;
  created_at?: string | null;
  seq?: number;
}

interface TrackingFeedPage {
  items: TrackingMessage[];
  has_more: boolean;
  oldest_seq: number | null;
  latest_seq: number | null;
  purged_at: string | null;
}

interface CardapioOrderChatPanelProps {
  order: StoredOrder;
  onBack: () => void;
  onClose: () => void;
  onPayPix?: () => void;
}

function resolveTrackingToken(order: StoredOrder): string | null {
  if (order.tracking_token?.trim()) return order.tracking_token.trim();
  if (!order.tracking_url?.trim()) return null;

  try {
    const parsed = new URL(order.tracking_url, window.location.origin);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("acompanhar");
    return idx >= 0 && parts[idx + 1] ? decodeURIComponent(parts[idx + 1]) : null;
  } catch {
    return null;
  }
}

function formatTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export default function CardapioOrderChatPanel({
  order,
  onBack,
  onClose,
  onPayPix,
}: CardapioOrderChatPanelProps) {
  const token = useMemo(() => resolveTrackingToken(order), [order]);
  const draftKey = token ? `koma:order-chat-draft:v1:${order.id}` : null;
  const [tracking, setTracking] = useState<TrackingPayload | null>(null);
  const [messages, setMessages] = useState<TrackingMessage[]>([]);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [input, setInput] = useState(() => {
    if (!draftKey || typeof sessionStorage === "undefined") return "";
    try {
      return sessionStorage.getItem(draftKey) || "";
    } catch {
      return "";
    }
  });
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingMessageIdRef = useRef<string | null>(null);
  const readInFlightRef = useRef(false);
  const readQueuedRef = useRef(false);
  const observedStaffUnreadRef = useRef(false);
  const latestSeqRef = useRef(0);

  const apiRoot = token
    ? `${API_BASE_URL}/api/cardapio/pedidos/acompanhar/${encodeURIComponent(token)}`
    : null;

  const refresh = useCallback(async () => {
    if (!apiRoot) {
      setLoading(false);
      setError("Este pedido não possui um link de acompanhamento válido.");
      return;
    }

    try {
      const [orderRes, page] = await Promise.all([
        fetch(`${apiRoot}/summary`, { cache: "no-store" }),
        (async (): Promise<TrackingFeedPage | null> => {
          const response = await fetch(`${apiRoot}/feed${latestSeqRef.current ? `?after_seq=${latestSeqRef.current}` : ""}`, { cache: "no-store" });
          if (response.ok) {
            const parsed = await response.json() as Partial<TrackingFeedPage>;
            if (Array.isArray(parsed.items)) return parsed as TrackingFeedPage;
          }
          if (!response.ok && response.status !== 404 && response.status !== 405) {
            throw new Error("Não foi possível atualizar as mensagens.");
          }
          const legacy = await fetch(`${apiRoot}/messages`, { cache: "no-store" });
          if (!legacy.ok) return null;
          const items = await legacy.json() as TrackingMessage[];
          return { items, has_more: false, oldest_seq: null, latest_seq: null, purged_at: null };
        })(),
      ]);
      if (!orderRes.ok) {
        if ([401, 403, 404].includes(orderRes.status)) {
          setTracking(current => ({ status: order.status || 'pendente', tipo: order.tipo || 'Delivery', ...current, delivery_receipt_code: null }));
        }
        throw new Error("Não foi possível atualizar o pedido.");
      }
      const orderData = await orderRes.json() as TrackingPayload;
      setTracking(orderData);
      if (page && Array.isArray(page.items)) {
          const wasInitialPage = latestSeqRef.current === 0;
          latestSeqRef.current = Math.max(latestSeqRef.current, page.latest_seq || 0);
          setMessages((current) => {
            const byId = new Map(current.map((item) => [item.id, item]));
            page.items.forEach((item) => byId.set(item.id, item));
            return [...byId.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
          });
          if (wasInitialPage) setHasOlderMessages(page.has_more);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar a conversa.");
    } finally {
      setLoading(false);
    }
  }, [apiRoot]);

  const loadOlder = useCallback(async () => {
    const oldest = messages[0]?.seq;
    if (!apiRoot || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const response = await fetch(`${apiRoot}/feed?before_seq=${oldest}&limit=50`, { cache: "no-store" });
      if (!response.ok) return;
      const page = await response.json() as TrackingFeedPage;
      setMessages((current) => [...page.items, ...current]);
      setHasOlderMessages(page.has_more);
    } finally { setLoadingOlder(false); }
  }, [apiRoot, loadingOlder, messages]);

  const markRead = useCallback(async () => {
    if (
      !apiRoot
      || document.visibilityState !== "visible"
      || !observedStaffUnreadRef.current
    ) return;

    if (readInFlightRef.current) {
      readQueuedRef.current = true;
      return;
    }

    readInFlightRef.current = true;
    try {
      do {
        readQueuedRef.current = false;
        if (!observedStaffUnreadRef.current || document.visibilityState !== "visible") break;
        observedStaffUnreadRef.current = false;

        const response = await fetch(`${apiRoot}/read`, { method: "POST" });
        if (!response.ok) {
          observedStaffUnreadRef.current = true;
          break;
        }
        setTracking((current) => current
          ? {
              ...current,
              conversa: current.conversa
                ? { ...current.conversa, unread_count: 0 }
                : current.conversa,
            }
          : current);
      } while (readQueuedRef.current || observedStaffUnreadRef.current);
    } catch {
      observedStaffUnreadRef.current = true;
    } finally {
      readInFlightRef.current = false;
    }
  }, [apiRoot]);

  useEffect(() => {
    void refresh();
    if (!apiRoot) return;

    let source: EventSource | null = null;
    let fallbackInterval: number | null = null;
    let hasOpenedOnce = false;

    const stopFallback = () => {
      if (fallbackInterval !== null) {
        window.clearInterval(fallbackInterval);
        fallbackInterval = null;
      }
    };
    const fallbackTick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const startFallback = () => {
      if (fallbackInterval !== null) return;
      fallbackInterval = window.setInterval(fallbackTick, 15000);
    };
    const handleFallbackVisibility = () => {
      if (document.visibilityState === "visible" && fallbackInterval !== null) {
        void refresh();
      }
    };

    document.addEventListener("visibilitychange", handleFallbackVisibility);

    try {
      source = new EventSource(`${apiRoot}/events`);
      let sawInitialConnected = false;
      source.onopen = () => {
        const isReconnect = hasOpenedOnce;
        hasOpenedOnce = true;
        stopFallback();
        if (isReconnect) void refresh();
      };
      source.onerror = startFallback;
      source.addEventListener("connected", () => {
        if (!sawInitialConnected) {
          sawInitialConnected = true;
          return;
        }
        void refresh();
      });
      source.addEventListener("refresh", () => { void refresh(); });
      source.addEventListener("message", (event: MessageEvent) => {
        try {
          const incoming = JSON.parse(event.data) as TrackingMessage;
          latestSeqRef.current = Math.max(latestSeqRef.current, incoming.seq || 0);
          setMessages((current) => current.some((item) => item.id === incoming.id)
            ? current
            : [...current, incoming].sort((a, b) => (a.seq || 0) - (b.seq || 0)));
          if (incoming.sender_type === "staff") {
            observedStaffUnreadRef.current = true;
            if (document.visibilityState === "visible") void markRead();
          }
        } catch {
          startFallback();
        }
      });
      source.addEventListener("status", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as {
            status?: unknown;
            closed_at?: unknown;
            feed_event?: TrackingMessage;
          };
          if (data.feed_event?.id) {
            const incoming = data.feed_event;
            latestSeqRef.current = Math.max(latestSeqRef.current, incoming.seq || 0);
            setMessages((current) => current.some((item) => item.id === incoming.id)
              ? current
              : [...current, incoming].sort((a, b) => (a.seq || 0) - (b.seq || 0)));
          }
          if (typeof data.status !== "string" || !data.status) return;
          // The event contains only operational status; the summary also owns
          // payment and conversation state. Keep the last confirmed view until
          // the authoritative snapshot has been read.
          void refresh();
        } catch {
          startFallback();
        }
      });
    } catch {
      source = null;
      startFallback();
    }

    return () => {
      document.removeEventListener("visibilitychange", handleFallbackVisibility);
      stopFallback();
      source?.close();
    };
  }, [apiRoot, markRead, order.tipo, refresh]);

  const customerUnread = Math.max(0, Number(tracking?.conversa?.unread_count || 0));

  useEffect(() => {
    if (customerUnread > 0) {
      observedStaffUnreadRef.current = true;
      if (document.visibilityState === "visible") void markRead();
    }
  }, [customerUnread, markRead]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void markRead();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [markRead]);

  useEffect(() => {
    if (!scrollRef.current) return;
    scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length]);

  const rawStatus = tracking?.status || order.status || "pendente";
  const rawType = tracking?.tipo || order.tipo || "Retirada";
  const state = isOrderStateContract(tracking?.state)
    ? tracking.state
    : isOrderStateContract(order.state)
      ? order.state
      : fallbackOrderState(rawStatus, rawType);
  const rejected = state.rejected;
  const progress = orderProgress(state);
  const isClosed = !state.can_chat || tracking?.conversa?.can_chat === false;

  useEffect(() => {
    if (!draftKey || typeof sessionStorage === "undefined") return;
    if (isClosed || !input.trim()) {
      try { sessionStorage.removeItem(draftKey); } catch {}
      return;
    }
    const timer = window.setTimeout(() => {
      try { sessionStorage.setItem(draftKey, input); } catch {}
    }, 350);
    return () => window.clearTimeout(timer);
  }, [draftKey, input, isClosed]);

  const sendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = input.trim();
    if (!apiRoot || !body || sending || isClosed) return;

    const clientMessageId = pendingMessageIdRef.current || crypto.randomUUID();
    pendingMessageIdRef.current = clientMessageId;
    setSending(true);
    setError(null);
    try {
      const response = await fetch(`${apiRoot}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, client_message_id: clientMessageId }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.detail || "Não foi possível enviar a mensagem.");
      const sent = payload as TrackingMessage;
      setMessages((current) => current.some((item) => item.id === sent.id)
        ? current
        : [...current, sent].sort((a, b) => (a.seq || 0) - (b.seq || 0)));
      pendingMessageIdRef.current = null;
      setInput("");
      if (draftKey) {
        try { sessionStorage.removeItem(draftKey); } catch {}
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível enviar a mensagem.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-koma-card text-koma-foreground" id="inline-order-chat-panel">
      <div className="koma-chat-header flex items-center justify-between border-b border-koma-border p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-panel text-koma-secondary transition hover:text-white"
            aria-label="Voltar para meus pedidos"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <KomaOrderChatIcon size={16} className="shrink-0" aria-hidden="true" />
              <h2 className="truncate text-sm font-black">Pedido #{order.numero_pedido}</h2>
            </div>
            <p className="mt-0.5 text-[10px] text-koma-muted">Conversa com o restaurante</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refresh()}
            className="grid h-9 w-9 place-items-center rounded-xl border border-koma-border bg-koma-panel text-koma-secondary transition hover:text-white"
            aria-label="Atualizar conversa"
          >
            <RefreshCw className={clsx("h-4 w-4", loading && "animate-spin")} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-xl border border-koma-border bg-koma-panel text-koma-secondary transition hover:text-white"
            aria-label="Fechar conversa"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="koma-chat-status border-b border-koma-border bg-koma-panel/50 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className={clsx(
              "grid h-8 w-8 place-items-center rounded-xl",
              rejected ? "bg-rose-500/15 text-rose-400" : state.phase === "payment_pending" ? "bg-amber-500/15 text-amber-400" : "bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]",
            )}>
              {rejected ? <XCircle className="h-4 w-4" /> : state.phase === "payment_pending" ? <QrCode className="h-4 w-4" /> : state.phase === "completed" ? <CheckCircle2 className="h-4 w-4" /> : <Clock3 className="h-4 w-4" />}
            </div>
            <div>
              <span className="text-[9px] font-black uppercase tracking-wider text-koma-muted">
                {state.phase === "payment_pending" ? "Status do pagamento" : "Status atual"}
              </span>
              <p className={clsx("text-xs font-black", rejected ? "text-rose-400" : state.phase === "payment_pending" ? "text-amber-300" : "text-[var(--km-accent-text)]")}>{customerOrderLabel(state)}</p>
            </div>
          </div>
          <span className="text-[10px] font-bold text-koma-muted">{orderFulfillmentLabel(state.fulfillment)}</span>
        </div>

        {state.phase === "payment_pending" ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-3">
            <p className="min-w-0 text-[10px] leading-relaxed text-amber-200/80">
              {order.pagamento?.confirmacao_manual && order.pagamento?.cliente_informou_pagamento
                ? "Pagamento informado. Aguardando confirmação do restaurante."
                : order.pagamento?.confirmacao_manual
                  ? "O restaurante vê o pedido e conferirá o Pix no extrato, mesmo sem aviso."
                  : "Confirme o Pix para liberar o pedido para o restaurante."}
            </p>
            {order.pagamento?.qr_code && onPayPix && (
              <button
                type="button"
                onClick={onPayPix}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[var(--km-accent)] px-3 text-[10px] font-black text-[var(--km-on-accent)] shadow transition hover:bg-[var(--km-accent-hover)]"
              >
                <QrCode className="h-3.5 w-3.5" />
                Pagar Pix
              </button>
            )}
          </div>
        ) : !rejected && progress ? (
          <div className={clsx("mt-3 grid gap-1", progress.labels.length === 4 ? "grid-cols-4" : "grid-cols-3")}>
            {progress.labels.map((label, index) => {
              const passed = progress.current >= index + 1;
              return (
                <div key={label} className="text-center">
                  <div className={clsx("h-1.5 rounded-full", passed ? "bg-[var(--km-accent)]" : "bg-koma-raised")} />
                  <span className={clsx("mt-1 block text-[10px] font-bold", passed ? "text-[var(--km-accent-text)]" : "text-koma-subtle")}>{label}</span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {!state.terminal && <DeliveryReceiptCode compact code={tracking?.delivery_receipt_code !== undefined ? tracking.delivery_receipt_code : order.delivery_receipt_code} />}
      <CardapioPushNotifications order={order} />

      <div ref={scrollRef} className="koma-chat-messages flex-1 space-y-2.5 overflow-y-auto p-4 sm:p-5" aria-live="polite">
        {hasOlderMessages && (
          <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder}
            className="mx-auto block rounded-lg border border-koma-border px-3 py-1.5 text-[10px] font-bold text-koma-secondary disabled:opacity-50">
            {loadingOlder ? "Carregando…" : "Carregar mensagens anteriores"}
          </button>
        )}
        {loading && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-koma-muted">Carregando conversa…</div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-koma-muted">
            <KomaOrderChatIcon size={32} className="opacity-30" aria-hidden="true" />
            <p className="mt-2 text-xs">Nenhuma mensagem ainda.</p>
          </div>
        ) : messages.map((message) => (
          <div
            key={message.id}
            className={clsx(
              "flex",
              message.sender_type === "customer"
                ? "justify-end"
                : message.sender_type === "system"
                  ? "justify-center"
                  : "justify-start",
            )}
          >
            <div className={clsx(
              "max-w-[86%] rounded-2xl px-3 py-2 text-[11px] leading-relaxed",
              message.sender_type === "customer"
                ? "rounded-br-md bg-[var(--km-accent)] text-[var(--km-on-accent)]"
                : message.sender_type === "staff"
                  ? "rounded-bl-md border border-koma-border bg-koma-panel text-koma-foreground"
                  : "border border-koma-border/70 bg-koma-raised/70 text-center text-koma-muted",
            )}>
              <p className="whitespace-pre-wrap break-words">{message.body}</p>
              {message.created_at && (
                <span className={clsx(
                  "mt-1 block text-[8px]",
                  message.sender_type === "customer" ? "text-[var(--km-on-accent)] opacity-75" : "text-koma-subtle",
                )}>{formatTime(message.created_at)}</span>
              )}
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={sendMessage} className="koma-chat-composer border-t border-koma-border p-3 sm:p-4">
        {error && <p className="mb-2 text-[10px] font-bold text-rose-400">{error}</p>}
        {isClosed ? (
          <div className="rounded-xl border border-koma-border bg-koma-panel px-3 py-3 text-center text-[10px] text-koma-muted">
            O atendimento deste pedido foi encerrado.
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(event) => {
                setInput(event.target.value);
                pendingMessageIdRef.current = null;
              }}
                rows={1}
                maxLength={1000}
                placeholder="Escreva para o restaurante…"
                className="min-h-[44px] max-h-28 flex-1 resize-none rounded-xl border border-koma-border bg-koma-panel px-3 py-3 text-xs text-koma-foreground outline-none transition focus:border-[var(--km-accent-border)]"
              />
              <button
                type="submit"
                disabled={!input.trim() || sending}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--km-accent)] text-[var(--km-on-accent)] transition hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:border disabled:border-[var(--km-line-strong)] disabled:bg-[var(--km-raised)] disabled:text-[var(--km-muted)]"
                aria-label="Enviar mensagem"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
