import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Megaphone,
  MessageCircle,
  Sparkles,
  Tag,
} from 'lucide-react';
import { buildTenantScopedStorageKey, resolveActiveTenantId } from '../../../utils/tenantStorageScope';

export interface ProductUpdateEntry {
  number: number;
  title: string;
  summary: string;
  publishedAt: string; // YYYY-MM-DD
  category: 'operacao' | 'marketing' | 'canais';
}

export const PRODUCT_UPDATES: readonly ProductUpdateEntry[] = [
  {
    number: 16,
    title: 'Início como panorama do turno',
    summary: 'Pendências com idade, controle de canais, atalhos operacionais e novidades no mesmo lugar.',
    publishedAt: '2026-12-26',
    category: 'operacao',
  },
  {
    number: 15,
    title: 'Controle de canais direto no Início',
    summary: 'Ligue ou desligue Entrega, Retirada e Atendimento presencial sem sair da tela inicial.',
    publishedAt: '2026-12-25',
    category: 'canais',
  },
  {
    number: 14,
    title: 'Cardápio digital pronto para anúncios',
    summary: 'Copie o link ou compartilhe no WhatsApp com 1 clique para divulgar promoções.',
    publishedAt: '2026-12-18',
    category: 'marketing',
  },
];

const PUBLIC_SUGGESTIONS: ReadonlyArray<{
  id: string;
  title: string;
  status: 'Em produção' | 'Planejado' | 'Em análise';
}> = [
  { id: 'sug-1', title: 'Controle individual de Entrega, Retirada e Salão no Início', status: 'Em produção' },
  { id: 'sug-2', title: 'Integração nativa 99Food e Keeta', status: 'Planejado' },
  { id: 'sug-3', title: 'Limiares configuráveis de atraso por restaurante', status: 'Em análise' },
];

const READ_STORAGE_KEY = 'koma_product_updates_read_v1';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SIMULTANEOUS_NEW_BADGES = 2;

export function productUpdatesReadStorageKey(tenantId?: number | null): string | null {
  return buildTenantScopedStorageKey(READ_STORAGE_KEY, tenantId);
}

export function loadReadProductUpdates(tenantId?: number | null): Set<number> {
  const scopedKey = productUpdatesReadStorageKey(tenantId);
  if (!scopedKey || typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(scopedKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((n): n is number => typeof n === 'number'));
  } catch {
    return new Set();
  }
}

export function saveReadProductUpdates(nums: Set<number>, tenantId?: number | null) {
  const scopedKey = productUpdatesReadStorageKey(tenantId);
  if (!scopedKey || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(scopedKey, JSON.stringify([...nums]));
  } catch {
    // ignore
  }
}

export function isUpdateBadgeFresh(publishedAt: string, isRead: boolean, nowMs = Date.now()): boolean {
  if (isRead) return false;
  const ts = Date.parse(`${publishedAt}T12:00:00Z`);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts <= THIRTY_DAYS_MS;
}

interface Props {
  restaurantId?: number | null;
  restaurantSlug?: string | null;
  restaurantName?: string | null;
  onNavigate: (navigationId: string) => void;
  canNavigate: (navigationId: string) => boolean;
}

/** Noble right-column panel: Novidades/Sugestões (bounded height, never pushes Ver relatórios) + Marketing helpers. */
export function CashierHojeGrowth({
  restaurantId,
  restaurantSlug,
  restaurantName,
  onNavigate,
  canNavigate,
}: Props) {
  const effectiveTenantId = resolveActiveTenantId(restaurantId);
  const [copied, setCopied] = useState(false);
  const [readNumbers, setReadNumbers] = useState<Set<number>>(() => loadReadProductUpdates(effectiveTenantId));
  const [changelogTab, setChangelogTab] = useState<'novidades' | 'sugestoes'>('novidades');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [forceExpanded, setForceExpanded] = useState(false);

  useEffect(() => {
    setReadNumbers(loadReadProductUpdates(effectiveTenantId));
    setForceExpanded(false);
  }, [effectiveTenantId]);

  const menuUrl = useMemo(() => {
    if (!restaurantSlug || typeof window === 'undefined') return null;
    const clean = restaurantSlug.trim();
    if (!clean) return null;
    return `${window.location.origin}/c/${encodeURIComponent(clean)}`;
  }, [restaurantSlug]);

  const copyMenuLink = async () => {
    if (!menuUrl) return;
    try {
      await navigator.clipboard.writeText(menuUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const shareWhatsapp = () => {
    if (!menuUrl) return;
    const label = restaurantName?.trim()
      ? `Peça direto no cardápio digital de ${restaurantName.trim()}: ${menuUrl}`
      : `Peça direto no nosso cardápio digital: ${menuUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(label)}`, '_blank', 'noopener,noreferrer');
  };

  const unreadUpdates = useMemo(
    () => PRODUCT_UPDATES.filter((u) => !readNumbers.has(u.number)),
    [readNumbers],
  );

  const markAsRead = (num: number) => {
    setReadNumbers((prev) => {
      const next = new Set(prev);
      next.add(num);
      saveReadProductUpdates(next, effectiveTenantId);
      return next;
    });
  };

  const markAllRead = () => {
    const all = new Set(PRODUCT_UPDATES.map((u) => u.number));
    saveReadProductUpdates(all, effectiveTenantId);
    setReadNumbers(all);
  };

  const showPromos = canNavigate('cardapio_promocoes');
  const showCampaigns = canNavigate('clientes_campanhas');
  const hasMarketing = Boolean(menuUrl || showPromos || showCampaigns);

  const allRead = unreadUpdates.length === 0;
  const isCollapsed = allRead && !forceExpanded;

  const visibleUpdates = onlyUnread ? unreadUpdates : PRODUCT_UPDATES;
  let newBadgesShown = 0;

  return (
    <div className="koma-hoje__col">
      {/* Faixa secundária de Novidades e Sugestões: encolhe quando todas estiverem lidas */}
      <section className="koma-hoje__surface koma-hoje__changelog koma-hoje__stagger koma-hoje__stagger--2" aria-label="Novidades e sugestões">
        {isCollapsed ? (
          <div className="koma-hoje__section-head">
            <div className="koma-hoje__inline-actions">
              <Sparkles size={14} className="koma-hoje__row-icon" aria-hidden="true" />
              <span className="koma-hoje__section-title">Novidades em dia</span>
            </div>
            <button
              type="button"
              className="koma-hoje__channel-btn"
              onClick={() => setForceExpanded(true)}
            >
              Ver histórico
            </button>
          </div>
        ) : (
        <>
        <div className="koma-hoje__section-head">
          <div className="koma-hoje__inline-actions">
            <Sparkles size={14} className="koma-hoje__row-icon" aria-hidden="true" />
            <button
              type="button"
              className={`koma-hoje__tab-pill${changelogTab === 'novidades' ? ' is-active' : ''}`}
              aria-pressed={changelogTab === 'novidades'}
              onClick={() => setChangelogTab('novidades')}
            >
              Novidades{unreadUpdates.length > 0 ? ` (${unreadUpdates.length})` : ''}
            </button>
            <button
              type="button"
              className={`koma-hoje__tab-pill${changelogTab === 'sugestoes' ? ' is-active' : ''}`}
              aria-pressed={changelogTab === 'sugestoes'}
              onClick={() => setChangelogTab('sugestoes')}
            >
              Sugestões ({PUBLIC_SUGGESTIONS.length})
            </button>
          </div>
          {changelogTab === 'novidades' && unreadUpdates.length > 0 && (
            <button type="button" className="koma-hoje__mark-read" onClick={markAllRead}>
              Marcar lidas
            </button>
          )}
        </div>

        {changelogTab === 'novidades' ? (
          <>
            <div className="koma-hoje__changelog-filters">
              <button
                type="button"
                className={`koma-hoje__filter-chip${!onlyUnread ? ' is-active' : ''}`}
                onClick={() => setOnlyUnread(false)}
              >
                Todas
              </button>
              <button
                type="button"
                className={`koma-hoje__filter-chip${onlyUnread ? ' is-active' : ''}`}
                onClick={() => setOnlyUnread(true)}
              >
                Não lidas ({unreadUpdates.length})
              </button>
            </div>
            <div className="koma-hoje__changelog-body">
              {visibleUpdates.length === 0 ? (
                <p className="koma-hoje__changelog-empty">Nenhuma novidade pendente.</p>
              ) : (
                visibleUpdates.map((item) => {
                  const isRead = readNumbers.has(item.number);
                  const fresh = isUpdateBadgeFresh(item.publishedAt, isRead);
                  const showBadge = fresh && newBadgesShown < MAX_SIMULTANEOUS_NEW_BADGES;
                  if (showBadge) newBadgesShown += 1;
                  return (
                    <div key={item.number} className="koma-hoje__row koma-hoje__row--compact">
                      <div className="koma-hoje__row-body">
                        <div className="koma-hoje__row-head">
                          <span className="koma-hoje__row-label">{item.title}</span>
                          {isRead ? (
                            <span className="koma-hoje__status-text koma-hoje__status-text--neutral">Lida</span>
                          ) : showBadge ? (
                            <span className="koma-hoje__pill koma-hoje__pill--warning">Novo</span>
                          ) : null}
                        </div>
                        <span className="koma-hoje__row-meta">{item.summary}</span>
                      </div>
                      {!isRead && (
                        <button
                          type="button"
                          className="koma-hoje__channel-btn"
                          onClick={() => markAsRead(item.number)}
                        >
                          Lida
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="koma-hoje__changelog-body">
            {PUBLIC_SUGGESTIONS.map((sug) => (
              <div key={sug.id} className="koma-hoje__row koma-hoje__row--compact">
                <div className="koma-hoje__row-body">
                  <span className="koma-hoje__row-label">{sug.title}</span>
                </div>
                <span
                  className={
                    sug.status === 'Em produção'
                      ? 'koma-hoje__status-text koma-hoje__status-text--open'
                      : 'koma-hoje__status-text koma-hoje__status-text--neutral'
                  }
                >
                  {sug.status}
                </span>
              </div>
            ))}
          </div>
        )}
        </>
        )}
      </section>

      {hasMarketing && (
        <section
          aria-label="Marketing e divulgação"
          className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--3"
        >
          <div className="koma-hoje__section-head">
            <span className="koma-hoje__section-title">Marketing e divulgação</span>
          </div>

          {menuUrl && (
            <div className="koma-hoje__row koma-hoje__row--compact">
              <div className="koma-hoje__row-body">
                <span className="koma-hoje__row-label">Link para anúncios</span>
                <span className="koma-hoje__row-meta">{menuUrl.replace(/^https?:\/\//, '')}</span>
              </div>
              <div className="koma-hoje__inline-actions">
                <button
                  type="button"
                  className="koma-hoje__channel-btn koma-hoje__copy-btn"
                  onClick={() => void copyMenuLink()}
                >
                  {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  <span>{copied ? 'Copiado' : 'Copiar'}</span>
                </button>
                <button
                  type="button"
                  className="koma-hoje__channel-btn"
                  onClick={shareWhatsapp}
                  title="Compartilhar no WhatsApp"
                >
                  <MessageCircle size={13} aria-hidden="true" />
                  <span>WhatsApp</span>
                </button>
              </div>
            </div>
          )}

          {showPromos && (
            <button
              type="button"
              className="koma-hoje__row koma-hoje__row--compact"
              onClick={() => onNavigate('cardapio_promocoes')}
            >
              <Tag size={16} className="koma-hoje__row-icon" aria-hidden="true" />
              <div className="koma-hoje__row-body">
                <span className="koma-hoje__row-label">Promoções</span>
              </div>
              <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
            </button>
          )}

          {showCampaigns && (
            <button
              type="button"
              className="koma-hoje__row koma-hoje__row--compact"
              onClick={() => onNavigate('clientes_campanhas')}
            >
              <Megaphone size={16} className="koma-hoje__row-icon" aria-hidden="true" />
              <div className="koma-hoje__row-body">
                <span className="koma-hoje__row-label">Campanhas</span>
              </div>
              <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
            </button>
          )}
        </section>
      )}
    </div>
  );
}
