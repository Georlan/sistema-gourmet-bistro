/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import '../../shared/komaOperationalOverlays.css';
import { trapOverlayTab } from '../../shared/trapOverlayTab';
import { API_BASE_URL } from '../../../config/api';
import { getCashierDeliveryStatusLabel } from '../../../domain/cashierOrderProjection';
import type { CashierChatStreamSnapshot } from './cashierChatRealtime';
import type { CashierChatHealth } from './useCashierChat';

export interface CaixaConversationItem {
  id: string;
  pedido_id: string;
  numero_pedido: number | null;
  cliente_nome: string;
  tipo_pedido: string;
  status_pedido: string;
  total_pedido: number;
  unread_count: number;
  closed_at: string | null;
  updated_at: string | null;
  last_message: {
    id: string;
    sender_type: 'system' | 'customer' | 'staff';
    body: string;
    created_at: string | null;
  } | null;
}

export interface CaixaChatMessage {
  id: string;
  conversation_id: string;
  pedido_id: string;
  sender_type: 'system' | 'customer' | 'staff';
  sender_user_id?: number | null;
  body: string;
  event_key?: string | null;
  created_at?: string | null;
  seq?: number;
}

interface CashierConversationsDrawerProps {
  isOpen: boolean;
  authorization: string;
  onClose: () => void;
  onInspectOrder?: (pedidoId: string) => void;
  totalUnread: number;
  onRefreshUnread: () => Promise<void>;
  realtimeEvent?: CashierChatStreamSnapshot | null;
  realtimeHealth?: CashierChatHealth;
  draftScope?: string;
}

interface MessageState {
  conversationId: string | null;
  items: CaixaChatMessage[];
  hasMore?: boolean;
}

interface CaixaFeedPage {
  items: CaixaChatMessage[];
  has_more: boolean;
  oldest_seq: number | null;
  latest_seq: number | null;
}

interface FetchConversationsOptions {
  background?: boolean;
  archived?: boolean;
}

interface LoadMessagesOptions {
  background?: boolean;
}

const QUICK_REPLIES = [
  'Certo, vamos verificar.',
  'Obrigado pela informação.',
  'Já repassamos sua observação para a equipe.',
  'Um instante, por favor.',
] as const;

const QUICK_REPLY_LABELS = ['Vou verificar', 'Agradecer', 'Avisar equipe', 'Um instante'] as const;

const fulfillmentLabel = (type: string) => ({ delivery: 'Entrega', entrega: 'Entrega', pickup: 'Retirada', retirada: 'Retirada', dine_in: 'Consumo local' }[type.toLowerCase()] || type);

const CASHIER_CHAT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const cashierDraftKey = (scope: string, conversationId: string) =>
  `koma:cashier-chat-draft:v1:${scope}:${conversationId}`;

function loadCashierDraft(scope: string, conversationId: string): string {
  try {
    const raw = localStorage.getItem(cashierDraftKey(scope, conversationId));
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { body?: unknown; expiresAt?: unknown };
    if (
      typeof parsed.body !== 'string'
      || typeof parsed.expiresAt !== 'number'
      || parsed.expiresAt <= Date.now()
    ) {
      localStorage.removeItem(cashierDraftKey(scope, conversationId));
      return '';
    }
    return parsed.body;
  } catch {
    return '';
  }
}

function removeCashierDraft(scope: string, conversationId: string): void {
  try { localStorage.removeItem(cashierDraftKey(scope, conversationId)); } catch {}
}

function pruneCashierDrafts(activeScope: string): void {
  try {
    const prefix = 'koma:cashier-chat-draft:v1:';
    const activePrefix = `${prefix}${activeScope}:`;
    const activeTenant = activeScope.split(':', 1)[0] || '';
    const tenantPrefix = activeTenant ? `${prefix}${activeTenant}:` : '';
    const now = Date.now();

    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;

      const raw = localStorage.getItem(key);
      let expiredOrInvalid = false;
      try {
        const parsed = raw ? JSON.parse(raw) as { expiresAt?: unknown } : null;
        expiredOrInvalid = !parsed
          || typeof parsed.expiresAt !== 'number'
          || parsed.expiresAt <= now;
      } catch {
        expiredOrInvalid = true;
      }

      const belongsToPreviousShift = Boolean(
        tenantPrefix
        && key.startsWith(tenantPrefix)
        && !key.startsWith(activePrefix),
      );
      if (expiredOrInvalid || belongsToPreviousShift) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage restrito não pode bloquear o chat.
  }
}

const TERMINAL_CHAT_STATUSES = new Set([
  'finalizado',
  'finalizada',
  'concluido',
  'concluida',
  'completed',
  'recusado',
  'recusada',
  'rejected',
  'cancelado',
  'cancelada',
  'cancelled',
  'canceled',
]);

const normalizeStatus = (value: string) => value
  .trim()
  .toLocaleLowerCase('pt-BR')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const conversationStatusLabel = (conversation: CaixaConversationItem) => {
  const normalizedStatus = normalizeStatus(conversation.status_pedido || '');
  const rawFulfillment = normalizeStatus(conversation.tipo_pedido || '');
  const fulfillment = ['delivery', 'entrega'].includes(rawFulfillment) ? 'delivery' : rawFulfillment;

  if (['finalizado', 'finalizada', 'concluido', 'concluida', 'completed'].includes(normalizedStatus)) {
    return 'Concluído';
  }
  if (['recusado', 'recusada', 'rejected'].includes(normalizedStatus)) return 'Recusado';
  if (['cancelado', 'cancelada', 'cancelled', 'canceled'].includes(normalizedStatus)) return 'Cancelado';

  const projectionStatus = normalizedStatus === 'saiu_para_entrega' ? 'transito' : normalizedStatus;
  const projected = getCashierDeliveryStatusLabel(projectionStatus, fulfillment);
  if (projected !== 'Em atendimento') return projected;

  const rawLabel = String(conversation.status_pedido || '').replace(/[_-]+/g, ' ').trim();
  return rawLabel
    ? rawLabel.charAt(0).toLocaleUpperCase('pt-BR') + rawLabel.slice(1)
    : 'Em atendimento';
};

const conversationTimestamp = (conversation: CaixaConversationItem) => {
  const source = conversation.last_message?.created_at || conversation.updated_at;
  const parsed = source ? Date.parse(source) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const isWaitingForStaff = (conversation: CaixaConversationItem) =>
  !isTerminalConversation(conversation) && conversation.last_message?.sender_type === 'customer';

export const isTerminalConversation = (conversation: CaixaConversationItem) =>
  Boolean(conversation.closed_at) || TERMINAL_CHAT_STATUSES.has(normalizeStatus(conversation.status_pedido || ''));

/**
 * Defesa visual para snapshots atrasados: pedido terminal nunca volta para a
 * fila operacional e a escrita continua bloqueada pelo backend.
 */
export const isArchivedConversation = isTerminalConversation;

const matchesConversationSearch = (conversation: CaixaConversationItem, rawQuery: string) => {
  const query = rawQuery.trim().toLocaleLowerCase('pt-BR');
  if (!query) return true;
  return [
    conversation.numero_pedido ? String(conversation.numero_pedido) : '',
    conversation.cliente_nome,
    conversation.tipo_pedido,
    fulfillmentLabel(conversation.tipo_pedido),
    conversation.status_pedido,
    conversationStatusLabel(conversation),
    conversation.last_message?.body || '',
  ].some((value) => String(value || '').toLocaleLowerCase('pt-BR').includes(query));
};

export function CashierConversationsDrawer({
  isOpen,
  authorization,
  onClose,
  onInspectOrder,
  totalUnread,
  onRefreshUnread,
  realtimeEvent = null,
  realtimeHealth = 'idle',
  draftScope = 'default',
}: CashierConversationsDrawerProps) {
  const [queue, setQueue] = useState<CaixaConversationItem[]>([]);
  const [archive, setArchive] = useState<CaixaConversationItem[] | null>(null);
  const [loadingArchive, setLoadingArchive] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  const [messagesError, setMessagesError] = useState('');
  const archiveGenerationRef = useRef(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messageState, setMessageState] = useState<MessageState>({ conversationId: null, items: [] });
  const [loadingList, setLoadingList] = useState(true);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [readError, setReadError] = useState('');
  const listGenerationRef = useRef(0);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [listError, setListError] = useState('');
  const replyInputRef = useRef<HTMLTextAreaElement>(null);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  const messageStateRef = useRef<MessageState>(messageState);
  const messageGenerationRef = useRef(0);
  const messageAbortRef = useRef<AbortController | null>(null);
  const visibleMessageLoadRef = useRef(false);
  const markReadInFlightRef = useRef<Set<string>>(new Set());
  const pendingSendRef = useRef<{ conversationId: string; body: string; id: string } | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => { messageStateRef.current = messageState; }, [messageState]);

  useEffect(() => {
    pruneCashierDrafts(draftScope);
  }, [draftScope]);

  // Fila e histórico são recortes independentes. Pedidos terminais legados sem
  // closed_at continuam na resposta da fila até a confirmação explícita de leitura.
  const conversations = useMemo(() => {
    if (!archive?.length) return queue;
    const closedIds = new Set(archive.map(item => item.id));
    return [...queue.filter(item => !closedIds.has(item.id)), ...archive];
  }, [queue, archive]);
  const activeCount = conversations.filter((conversation) => !isArchivedConversation(conversation)).length;
  const archivedCount = conversations.length - activeCount;
  const queueUnknown = (loadingList || listError) && !queue.length;
  const archivePartial = archive === null || archive.length >= 150 || queue.length >= 150 || Boolean(listError || archiveError);
  const listBusy = loadingList || (showArchive && loadingArchive);
  const visibleError = listError || (showArchive && archiveError);

  const sortedConversations = useMemo(() => conversations
    .filter(conversation => isArchivedConversation(conversation) === showArchive)
    .filter((conversation) => matchesConversationSearch(conversation, searchQuery))
    .sort((a, b) => {
      const unreadPriority = Number(b.unread_count > 0) - Number(a.unread_count > 0);
      if (unreadPriority !== 0) return unreadPriority;
      const waitingPriority = Number(isWaitingForStaff(b)) - Number(isWaitingForStaff(a));
      if (waitingPriority !== 0) return waitingPriority;
      return conversationTimestamp(b) - conversationTimestamp(a);
    }), [conversations, searchQuery, showArchive]);

  const selectedConv = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedId) || null,
    [conversations, selectedId],
  );
  const selectedArchived = selectedConv ? isArchivedConversation(selectedConv) : false;

  const messages = messageState.conversationId === selectedId ? messageState.items : [];

  // O resumo é global. A lista de conversas é limitada e nunca substitui o badge.
  const archivedUnread = conversations.reduce((total, conversation) =>
    total + (isArchivedConversation(conversation) && !conversation.closed_at ? conversation.unread_count : 0), 0);
  const latestCustomer = messages.filter(message => message.sender_type === 'customer').at(-1);

  const waitingForStaffCount = useMemo(
    () => conversations.filter((conversation) => !isArchivedConversation(conversation) && isWaitingForStaff(conversation)).length,
    [conversations],
  );

  const clearSelection = useCallback(() => {
    selectedIdRef.current = null;
    messageGenerationRef.current += 1;
    messageAbortRef.current?.abort();
    visibleMessageLoadRef.current = false;
    setLoadingMessages(false);
    setMessagesError('');
    setSelectedId(null);
    setMessageState({ conversationId: null, items: [] });
    setReplyText('');
    setErrorText(null);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('#cashier-chat-panel [aria-label="Fechar conversas"]')?.focus());
    return () => { cancelAnimationFrame(frame); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!selectedId) return;
    if (!sortedConversations.some((conversation) => conversation.id === selectedId)) {
      clearSelection();
    }
  }, [clearSelection, selectedId, sortedConversations]);

  const scrollToBottom = useCallback((smooth = true) => {
    if (!chatScrollRef.current) return;
    chatScrollRef.current.scrollTo({
      top: chatScrollRef.current.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  const fetchConversations = useCallback(async ({ background = false, archived = false }: FetchConversationsOptions = {}) => {
    if (!authorization) return;
    const request = archived ? archiveGenerationRef : listGenerationRef;
    const generation = ++request.current;
    const setLoading = archived ? setLoadingArchive : setLoadingList;
    const setError = archived ? setArchiveError : setListError;
    try {
      if (!background) setLoading(true);
      const response = await fetch(`${API_BASE_URL}/api/caixa/conversas${archived ? '?archived=true' : ''}`, {
        headers: { Authorization: authorization },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Falha ao listar conversas (${response.status}).`);
      const data: CaixaConversationItem[] = await response.json();
      if (generation !== request.current) return;
      if (!Array.isArray(data) || (archived && data.some(item => !item.closed_at))) throw new Error('Resposta inválida.');
      if (archived) setArchive(data);
      else setQueue(data);
      setError('');
    } catch (error) {
      if (generation !== request.current) return;
      setError(archived ? 'Não foi possível atualizar as arquivadas. Tente atualizar novamente.' : 'Não foi possível atualizar as conversas. Tente atualizar novamente.');
      console.warn('Erro ao listar conversas do Caixa:', error);
    } finally {
      if (generation === request.current) setLoading(false);
    }
  }, [authorization]);

  const markConversationRead = async () => {
    if (!authorization || !selectedConv || selectedConv.closed_at || selectedConv.unread_count <= 0 || !latestCustomer) return;
    const conversationId = selectedConv.id;
    if (markReadInFlightRef.current.has(conversationId)) return;
    markReadInFlightRef.current.add(conversationId);
    setMarkingId(conversationId);
    setReadError('');
    try {
      const suffix = latestCustomer.seq ? `?through_seq=${latestCustomer.seq}` : '';
      const response = await fetch(`${API_BASE_URL}/api/caixa/conversas/${conversationId}/read${suffix}`, {
        method: 'POST',
        headers: { Authorization: authorization },
      });
      if (!response.ok) throw new Error();
      await Promise.all([fetchConversations({ background: true }), onRefreshUnread()]);
    } catch {
      if (selectedIdRef.current === conversationId) setReadError('Não foi possível confirmar a leitura. Tente de novo.');
    } finally {
      markReadInFlightRef.current.delete(conversationId);
      setMarkingId(current => current === conversationId ? null : current);
    }
  };

  const loadMessages = useCallback(async (
    conversationId: string,
    { background = false }: LoadMessagesOptions = {},
  ) => {
    if (!authorization) return;
    if (background && visibleMessageLoadRef.current) return;

    const generation = ++messageGenerationRef.current;
    messageAbortRef.current?.abort();
    const controller = new AbortController();
    messageAbortRef.current = controller;

    if (!background && selectedIdRef.current === conversationId) {
      visibleMessageLoadRef.current = true;
      setMessagesError('');
      setLoadingMessages(true);
      setMessageState((current) => current.conversationId === conversationId
        ? current
        : { conversationId, items: [] });
    }

    try {
      const snapshot = messageStateRef.current;
      const currentItems = snapshot.conversationId === conversationId ? snapshot.items : [];
      const latestSeq = background ? currentItems.at(-1)?.seq : undefined;
      const suffix = latestSeq ? `?after_seq=${latestSeq}` : '';
      let response = await fetch(`${API_BASE_URL}/api/caixa/conversas/${conversationId}/feed${suffix}`, {
        headers: { Authorization: authorization },
        cache: 'no-store',
        signal: controller.signal,
      });
      let page: CaixaFeedPage | null = null;
      if (response.ok) {
        const parsed = await response.json() as Partial<CaixaFeedPage>;
        if (Array.isArray(parsed.items)) page = parsed as CaixaFeedPage;
      }
      if (!response.ok && response.status !== 404 && response.status !== 405) throw new Error('Falha ao carregar conversa.');
      if (!response.ok || !page) {
        response = await fetch(`${API_BASE_URL}/api/caixa/conversas/${conversationId}/messages`, {
          headers: { Authorization: authorization }, cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Falha ao carregar conversa (${response.status}).`);
        const items: CaixaChatMessage[] = await response.json();
        page = { items, has_more: false, oldest_seq: null, latest_seq: null };
      }
      if (
        controller.signal.aborted
        || generation !== messageGenerationRef.current
        || selectedIdRef.current !== conversationId
      ) return;

      setMessagesError('');
      setMessageState((current) => {
        const existing = background && current.conversationId === conversationId ? current.items : [];
        const byId = new Map(existing.map((item) => [item.id, item]));
        page.items.forEach((item) => byId.set(item.id, item));
        return {
          conversationId,
          items: [...byId.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0)),
          hasMore: background ? current.hasMore : page.has_more,
        };
      });
      if (!background) window.setTimeout(() => scrollToBottom(false), 50);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        if (generation === messageGenerationRef.current && selectedIdRef.current === conversationId) {
          setMessagesError('Não foi possível atualizar as mensagens.');
        }
        console.warn('Erro ao carregar mensagens da conversa:', error);
      }
    } finally {
      if (!background && generation === messageGenerationRef.current) {
        visibleMessageLoadRef.current = false;
        setLoadingMessages(false);
      }
    }
  }, [authorization, scrollToBottom]);

  const loadOlderMessages = useCallback(async () => {
    if (!authorization || !selectedId || !messages[0]?.seq) return;
    const response = await fetch(
      `${API_BASE_URL}/api/caixa/conversas/${selectedId}/feed?before_seq=${messages[0].seq}&limit=50`,
      { headers: { Authorization: authorization }, cache: 'no-store' },
    );
    if (!response.ok) return;
    const page: CaixaFeedPage = await response.json();
    setMessageState((current) => current.conversationId === selectedId
      ? { ...current, items: [...page.items, ...current.items], hasMore: page.has_more }
      : current);
  }, [authorization, messages, selectedId]);

  const openConversation = useCallback((conversationId: string) => {
    selectedIdRef.current = conversationId;
    setSelectedId(conversationId);
    setReadError('');
    setErrorText(null);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      clearSelection();
      setSearchQuery('');
      setShowArchive(false);
      return;
    }
    void fetchConversations();
    return () => { listGenerationRef.current++; };
  }, [isOpen, fetchConversations, clearSelection]);

  useEffect(() => {
    if (!isOpen || !showArchive) return;
    void fetchConversations({ archived: true });
    return () => { archiveGenerationRef.current++; };
  }, [isOpen, showArchive, fetchConversations]);

  useEffect(() => {
    if (!isOpen || !selectedId) return;
    setReplyText(loadCashierDraft(draftScope, selectedId));
    void loadMessages(selectedId);
  }, [draftScope, isOpen, selectedId, loadMessages]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setTimeout(() => {
      const body = replyText;
      if (!body.trim()) {
        removeCashierDraft(draftScope, selectedId);
        return;
      }
      try {
        localStorage.setItem(
          cashierDraftKey(draftScope, selectedId),
          JSON.stringify({
            body,
            expiresAt: Date.now() + CASHIER_CHAT_DRAFT_TTL_MS,
          }),
        );
      } catch {}
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draftScope, replyText, selectedId]);

  const appendRealtimeMessage = useCallback((data: Record<string, unknown> | null) => {
    const eventConversationId = typeof data?.conversation_id === 'string' ? data.conversation_id : null;
    const messageId = typeof data?.id === 'string' ? data.id : null;
    const pedidoId = typeof data?.pedido_id === 'string' ? data.pedido_id : null;
    const senderType = data?.sender_type;
    const body = typeof data?.body === 'string' ? data.body : null;
    if (
      !eventConversationId
      || !messageId
      || !pedidoId
      || !body
      || (senderType !== 'system' && senderType !== 'customer' && senderType !== 'staff')
    ) return;

    const message: CaixaChatMessage = {
      id: messageId,
      conversation_id: eventConversationId,
      pedido_id: pedidoId,
      sender_type: senderType,
      sender_user_id: typeof data?.sender_user_id === 'number' ? data.sender_user_id : null,
      body,
      event_key: typeof data?.event_key === 'string' ? data.event_key : null,
      created_at: typeof data?.created_at === 'string' ? data.created_at : null,
      seq: typeof data?.seq === 'number' ? data.seq : undefined,
    };

    if (selectedIdRef.current === eventConversationId) {
      setMessageState((current) => {
        const items = current.conversationId === eventConversationId ? current.items : [];
        if (items.some((item) => item.id === message.id)) return current;
        return { ...current, conversationId: eventConversationId,
          items: [...items, message].sort((a, b) => (a.seq || 0) - (b.seq || 0)) };
      });
      window.setTimeout(() => scrollToBottom(true), 50);
    }
  }, [scrollToBottom]);

  useEffect(() => {
    if (!isOpen || !realtimeEvent) return;
    const { event, data } = realtimeEvent;
    const eventConversationId = typeof data?.conversation_id === 'string' ? data.conversation_id : null;
    switch (event) {
      case 'reconnected': {
        void fetchConversations({ background: true });
        const current = selectedIdRef.current;
        if (current) void loadMessages(current, { background: true });
        return;
      }
      case 'new_message':
        appendRealtimeMessage(data);
        void fetchConversations({ background: true });
        return;
      case 'status_changed':
        if (data?.feed_event && typeof data.feed_event === 'object') {
          appendRealtimeMessage(data.feed_event as Record<string, unknown>);
        }
        void fetchConversations({ background: true });
        return;
      case 'read_update':
        if (eventConversationId && data?.reader === 'staff') void fetchConversations({ background: true });
        return;
      default:
        return;
    }
  }, [appendRealtimeMessage, fetchConversations, isOpen, loadMessages, realtimeEvent]);

  useEffect(() => {
    if (!isOpen || realtimeHealth !== 'degraded') return;
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void fetchConversations({ background: true });
      const current = selectedIdRef.current;
      if (current) void loadMessages(current, { background: true });
    }, 15000);
    return () => window.clearInterval(interval);
  }, [fetchConversations, isOpen, loadMessages, realtimeHealth]);

  useEffect(() => () => {
    messageGenerationRef.current += 1;
    messageAbortRef.current?.abort();
  }, []);

  const sendReply = useCallback(async () => {
    if (!selectedId || !replyText.trim() || sending || selectedArchived) return;
    const targetConversationId = selectedId;
    const bodyToSend = replyText.trim();
    const pending = pendingSendRef.current;
    const clientMessageId = (
      pending
      && pending.conversationId === targetConversationId
      && pending.body === bodyToSend
    )
      ? pending.id
      : crypto.randomUUID();
    pendingSendRef.current = {
      conversationId: targetConversationId,
      body: bodyToSend,
      id: clientMessageId,
    };
    setSending(true);
    setErrorText(null);
    try {
      const response = await fetch(`${API_BASE_URL}/api/caixa/conversas/${targetConversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify({ body: bodyToSend, client_message_id: clientMessageId }),
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Erro ao enviar resposta.');
      }
      const sentMessage: CaixaChatMessage = await response.json();
      if (selectedIdRef.current === targetConversationId) {
        setMessageState((current) => {
          const items = current.conversationId === targetConversationId ? current.items : [];
          if (items.some((message) => message.id === sentMessage.id)) return current;
          return { ...current, conversationId: targetConversationId,
            items: [...items, sentMessage].sort((a, b) => (a.seq || 0) - (b.seq || 0)) };
        });
        pendingSendRef.current = null;
        removeCashierDraft(draftScope, targetConversationId)
        setReplyText('');
        window.setTimeout(() => scrollToBottom(true), 50);
      }
      setQueue((current) => current.map((conversation) => (
        conversation.id === targetConversationId
          ? {
              ...conversation,
              last_message: {
                id: sentMessage.id,
                sender_type: sentMessage.sender_type,
                body: sentMessage.body,
                created_at: sentMessage.created_at || null,
              },
            }
          : conversation
      )));
      void fetchConversations({ background: true });
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : 'Falha ao enviar resposta.');
    } finally {
      setSending(false);
    }
  }, [authorization, draftScope, fetchConversations, replyText, selectedArchived, selectedId, sending, scrollToBottom]);

  const handleSendReply = (event: React.FormEvent) => {
    event.preventDefault();
    void sendReply();
  };
  const handleReplyKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendReply();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm animate-fade-in"
      id="cashier-chat-overlay"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        className="ko-chat flex h-full w-full max-w-5xl flex-col bg-koma-canvas text-koma-foreground border-l border-koma-border shadow-2xl animate-scale-up"
        role="dialog"
        aria-modal="true"
        aria-label="Central de Mensagens dos Pedidos"
        id="cashier-chat-panel"
        onKeyDown={trapOverlayTab}
      >
        <div className="ko-chat__header flex items-center justify-between border-b border-koma-border px-4 sm:px-5 py-3.5 bg-koma-panel">
          <div className="flex min-w-0 items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
              <img src="/brand/cashier/chat-pair-v1.svg" width="48" height="48" alt="" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-koma-foreground">Central de Conversas</h2>
                {totalUnread > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-400 text-emerald-950 text-[10px] font-black" aria-live="polite">
                    {totalUnread} {totalUnread === 1 ? 'mensagem não lida' : 'mensagens não lidas'} {realtimeHealth === 'degraded' && '· desatualizado'}
                  </span>
                )}
                {waitingForStaffCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full border border-amber-400/30 bg-amber-400/10 text-amber-300 text-[10px] font-bold">
                    {waitingForStaffCount} {waitingForStaffCount === 1 ? 'pedido ativo' : 'pedidos ativos'} aguardando resposta
                  </span>
                )}
              </div>
              <p className="truncate text-xs text-koma-muted">Converse com os clientes dos pedidos ativos.</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void fetchConversations();
                if (showArchive) void fetchConversations({ archived: true });
                void onRefreshUnread();
              }}
              disabled={listBusy}
              className="p-2 rounded-xl border border-koma-border bg-koma-panel text-koma-muted hover:text-koma-foreground transition disabled:opacity-50"
              title="Atualizar conversas"
              aria-label="Atualizar conversas"
            >
              <RefreshCw size={16} className={clsx(listBusy && 'animate-spin text-emerald-400')} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-koma-border bg-koma-panel text-koma-muted hover:text-koma-foreground transition"
              title="Fechar conversas"
              aria-label="Fechar conversas"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {visibleError && <p className="ko-chat__error" role="alert">{visibleError}</p>}
        <div className="flex-1 flex overflow-hidden">
          <div
            className={clsx(
              'w-full sm:w-96 border-r border-koma-border flex flex-col bg-koma-panel overflow-hidden',
              selectedId ? 'hidden sm:flex' : 'flex',
            )}
          >
            <div className="shrink-0 border-b border-koma-border bg-koma-panel px-3 py-2 backdrop-blur space-y-2">
              <div className="flex items-center justify-between rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-[10px] font-bold text-koma-secondary">
                <button type="button" aria-pressed={!showArchive} onClick={() => setShowArchive(false)} className="cashier-pdv-payment-option">Pedidos ativos · {queueUnknown ? '—' : activeCount}{queue.length >= 150 && '+'}</button>
                <button type="button" aria-pressed={showArchive} onClick={() => setShowArchive(true)} className="cashier-pdv-payment-option">Arquivadas{(!archivePartial || archivedCount > 0) && ` · ${archivedCount}${archivePartial ? '+' : ''}`}
                  {archivedUnread > 0 && <span className="block text-koma-secondary">{archivedUnread} {archivedUnread === 1 ? 'não lida' : 'não lidas'}</span>}
                </button>
              </div>
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Buscar pedido, cliente ou mensagem"
                className="w-full rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs text-koma-foreground placeholder-zinc-600 outline-none transition focus:border-emerald-500"
                aria-label="Buscar conversas"
              />
            </div>

            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch]"
              aria-label="Lista de conversas"
            >
              {sortedConversations.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center p-6 text-center text-koma-muted text-xs">
                  <img src="/brand/cashier/chat-pair-v1.svg" alt="" width="80" height="60" className="mb-3" />
                  <p>{listBusy ? 'Carregando conversas…' : visibleError ? 'A lista não pôde ser atualizada.' : searchQuery ? 'Nenhuma conversa encontrada.' : showArchive ? 'Nenhuma conversa arquivada.' : 'Nenhuma conversa ativa no momento.'}</p>
                </div>
              ) : (
                <div className="divide-y divide-zinc-800/70">
                  {sortedConversations.map((conversation) => {
                    const isSelected = conversation.id === selectedId;
                    const awaitingReply = isWaitingForStaff(conversation);
                    const archived = isArchivedConversation(conversation);
                    return (
                      <button
                        key={conversation.id}
                        aria-pressed={isSelected}
                        data-unread={conversation.unread_count > 0}
                        type="button"
                        onClick={() => openConversation(conversation.id)}
                        className={clsx(
                          'ko-chat__conversation relative w-full text-left p-3.5 transition flex flex-col gap-1.5 border-l-4',
                          isSelected
                            ? 'bg-emerald-500/10 border-emerald-400'
                            : conversation.unread_count > 0
                              ? 'bg-emerald-500/[0.06] border-emerald-500/50 hover:bg-emerald-500/10'
                              : 'border-transparent hover:bg-koma-raised/50',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="text-xs font-bold text-koma-foreground">Pedido #{conversation.numero_pedido || '—'}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-koma-raised text-koma-muted font-medium capitalize">
                              {fulfillmentLabel(conversation.tipo_pedido)}
                            </span>
                            {archived && <span className="text-[9px] font-bold text-koma-muted">Arquivada</span>}
                          </div>
                          {!conversation.closed_at && conversation.unread_count > 0 && (
                            <span className="min-w-5 h-5 px-1 rounded-full bg-emerald-400 text-emerald-950 text-[10px] font-black flex items-center justify-center">
                              {conversation.unread_count}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-koma-foreground font-semibold truncate">{conversation.cliente_nome}</span>
                          <span className="text-[10px] text-koma-muted shrink-0">{conversationStatusLabel(conversation)}</span>
                        </div>
                        {awaitingReply && (
                          <span className="w-fit rounded-full bg-amber-400/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-300">
                            Cliente aguardando resposta
                          </span>
                        )}
                        {conversation.last_message && (
                          <p className={clsx(
                            'text-[11px] line-clamp-2 break-words leading-relaxed',
                            awaitingReply ? 'text-koma-foreground' : 'text-koma-muted',
                          )}>
                            {conversation.last_message.sender_type === 'staff' ? (
                              <span className="text-koma-muted">Você: </span>
                            ) : conversation.last_message.sender_type === 'customer' ? (
                              <span className="text-emerald-400 font-semibold">Cliente: </span>
                            ) : null}
                            {conversation.last_message.body}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className={clsx('flex-1 flex flex-col bg-koma-canvas min-w-0', !selectedId ? 'hidden sm:flex items-center justify-center' : 'flex')}>
            {selectedConv ? (
              <>
                <div className="px-4 sm:px-5 py-3 border-b border-koma-border flex items-center justify-between gap-3 bg-koma-panel">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={clearSelection}
                      className="sm:hidden flex size-11 shrink-0 items-center justify-center rounded-xl border border-koma-border bg-koma-panel text-koma-muted transition hover:text-koma-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                      aria-label="Voltar para conversas"
                      title="Voltar para conversas"
                    >
                      <ArrowLeft size={18} />
                    </button>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-koma-foreground">Pedido #{selectedConv.numero_pedido || '—'}</h3>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-koma-raised text-koma-secondary">{conversationStatusLabel(selectedConv)}</span>
                        {selectedArchived && <span className="text-[10px] font-bold text-koma-muted">arquivada</span>}
                        {isWaitingForStaff(selectedConv) && <span className="text-[10px] font-bold text-amber-300">aguardando sua resposta</span>}
                      </div>
                      <span className="block truncate text-xs text-koma-muted">
                        {selectedConv.cliente_nome} · {fulfillmentLabel(selectedConv.tipo_pedido)} · R$ {selectedConv.total_pedido.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  {onInspectOrder && (
                    <button
                      type="button"
                      onClick={() => { onInspectOrder(selectedConv.pedido_id); onClose(); }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-koma-border bg-koma-raised hover:bg-zinc-700 text-xs font-semibold text-koma-foreground transition shrink-0"
                    >
                      <span className="hidden sm:inline">Ver pedido</span>
                      <ExternalLink size={13} />
                    </button>
                  )}
                </div>

                {!selectedConv.closed_at && selectedConv.unread_count > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-koma-border px-4 text-xs text-koma-secondary">
                    <span>{selectedConv.unread_count} {selectedConv.unread_count === 1 ? 'não lida' : 'não lidas'}</span>
                    <button type="button" className="min-h-11 font-semibold text-koma-foreground underline disabled:opacity-50"
                      disabled={loadingMessages || !latestCustomer || markingId === selectedId}
                      onClick={() => void markConversationRead()}>
                      {markingId === selectedId ? 'Confirmando…' : 'Marcar como lida'}
                    </button>
                    {readError && <p role="alert" className="w-full pb-2 text-koma-danger-text">{readError}</p>}
                  </div>
                )}
                <div ref={chatScrollRef} className="ko-chat__messages flex-1 p-4 overflow-y-auto space-y-3 scroll-smooth">
                  {messagesError && <div role="alert" className="text-xs text-koma-danger-text">
                    {messagesError}{' '}
                    <button type="button" className="min-h-11 underline" onClick={() => void loadMessages(selectedConv.id)}>Tentar novamente</button>
                  </div>}
                  {messageState.conversationId === selectedId && messageState.hasMore && (
                    <button type="button" onClick={() => void loadOlderMessages()}
                      className="mx-auto block rounded-lg border border-koma-border px-3 py-1.5 text-[10px] font-semibold text-koma-secondary hover:border-emerald-500/60">
                      Carregar mensagens anteriores
                    </button>
                  )}
                  {loadingMessages ? (
                    <div className="h-full flex items-center justify-center"><div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" /></div>
                  ) : messages.length === 0 && !messagesError ? (
                    <div className="h-full flex flex-col items-center justify-center text-koma-muted text-xs text-center p-4">
                      <MessageSquare size={24} className="opacity-30 mb-2" />
                      <p>Nenhuma mensagem registrada para este pedido.</p>
                    </div>
                  ) : messages.map((message) => {
                    if (message.sender_type === 'system') {
                      return (
                        <div key={message.id} className="flex justify-center my-2">
                          <span className="max-w-[90%] px-3 py-1 rounded-full bg-koma-panel border border-koma-border text-[10px] text-koma-muted font-medium whitespace-pre-wrap break-words text-center">{message.body}</span>
                        </div>
                      );
                    }
                    const isStaff = message.sender_type === 'staff';
                    return (
                      <div key={message.id} className={clsx('flex flex-col max-w-[86%] sm:max-w-[76%]', isStaff ? 'ml-auto items-end' : 'mr-auto items-start')}>
                        <span className="text-[10px] text-koma-muted mb-0.5 px-1">{isStaff ? 'Equipe Caixa' : selectedConv.cliente_nome}</span>
                        <div className={clsx(
                          'ko-chat__bubble rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed break-words whitespace-pre-wrap shadow-sm',
                          isStaff ? 'bg-emerald-600 text-koma-foreground rounded-tr-sm' : 'bg-koma-raised border border-koma-border text-koma-foreground rounded-tl-sm',
                        )}>{message.body}</div>
                        {message.created_at && (
                          <span className="text-[9px] text-koma-muted mt-0.5 px-1 font-mono">
                            {new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="ko-chat__composer border-t border-koma-border bg-koma-panel p-3">
                  {selectedArchived ? (
                    <div className="rounded-xl border border-koma-border bg-koma-canvas px-3.5 py-3 text-xs text-koma-muted">
                      Pedido encerrado. O histórico permanece somente para leitura e não volta para a fila operacional.
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1 pr-7 sm:pr-0" aria-label="Respostas rápidas">
                          {QUICK_REPLIES.map((reply, index) => (
                            <button
                              key={reply}
                              type="button"
                              onClick={() => { setReplyText(reply); replyInputRef.current?.focus(); }}
                              disabled={sending}
                              className="shrink-0 rounded-full border border-koma-border bg-koma-panel px-3 py-1.5 text-[10px] font-semibold text-koma-secondary transition hover:border-emerald-500/60 hover:bg-emerald-500/10 hover:text-emerald-300 disabled:opacity-50"
                              title={`Usar resposta: ${reply}`}
                            >
                              {QUICK_REPLY_LABELS[index]}
                            </button>
                          ))}
                        </div>
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-zinc-900 via-zinc-900/80 to-transparent sm:hidden"
                        />
                      </div>
                      {errorText && (
                        <div className="text-[11px] text-rose-400 mb-1.5 px-1 flex items-center gap-1">
                          <AlertCircle size={12} /><span>{errorText}</span>
                        </div>
                      )}
                      <form onSubmit={handleSendReply} className="flex items-end gap-2">
                        <div className="min-w-0 flex-1">
                          <textarea
                            ref={replyInputRef}
                            aria-label="Responder ao cliente"
                            value={replyText}
                            onChange={(event) => setReplyText(event.target.value)}
                            onKeyDown={handleReplyKeyDown}
                            placeholder="Responder ao cliente..."
                            maxLength={1000}
                            rows={2}
                            disabled={sending}
                            className="min-h-[46px] max-h-32 w-full resize-y bg-koma-canvas border border-koma-border rounded-xl px-3.5 py-2.5 text-xs text-koma-foreground placeholder-zinc-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 disabled:opacity-50 transition"
                          />
                          <div className="mt-1 flex items-center justify-between px-1 text-[9px] text-koma-muted">
                            <span className="hidden sm:inline">Enter envia · Shift+Enter quebra linha</span>
                            <span className="ml-auto">{replyText.length}/1000</span>
                          </div>
                        </div>
                        <button
                          type="submit"
                          disabled={sending || !replyText.trim()}
                          className="mb-4 w-10 h-10 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-emerald-950 flex items-center justify-center disabled:opacity-40 disabled:hover:bg-emerald-500 transition shrink-0"
                          title="Enviar resposta"
                          aria-label="Enviar resposta"
                        >
                          <Send size={16} />
                        </button>
                      </form>
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="text-koma-muted text-xs flex flex-col items-center text-center px-6">
                <MessageSquare size={32} className="opacity-20 mb-2" />
                <p className="font-semibold text-koma-muted">Selecione uma conversa</p>
                <p className="mt-1 text-[10px]">A fila mostra apenas pedidos em andamento.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default CashierConversationsDrawer;
