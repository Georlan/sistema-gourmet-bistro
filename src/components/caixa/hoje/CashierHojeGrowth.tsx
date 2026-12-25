import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Megaphone,
  MessageCircle,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';

export interface ProductUpdateEntry {
  number: number;
  title: string;
  summary: string;
  publishedAt: string; // YYYY-MM-DD
  category: 'operacao' | 'marketing' | 'canais';
}

export const PRODUCT_UPDATES: readonly ProductUpdateEntry[] = [
  {
    number: 15,
    title: 'Controle de canais direto no Início',
    summary: 'Ligue ou desligue Entrega, Retirada e Consumo no local sem sair da tela inicial.',
    publishedAt: '2026-12-25',
    category: 'canais',
  },
  {
    number: 14,
    title: 'Tela Início unificada',
    summary: 'Operação, canais, números do dia e gráfico limpo em uma única tela.',
    publishedAt: '2026-12-25',
    category: 'operacao',
  },
  {
    number: 13,
    title: 'Cardápio digital pronto para anúncios',
    summary: 'Compartilhe o link direto no WhatsApp e redes sociais com 1 clique.',
    publishedAt: '2026-12-18',
    category: 'marketing',
  },
];

const PUBLIC_SUGGESTIONS: ReadonlyArray<{
  id: string;
  title: string;
  status: 'Em produção' | 'Planejado' | 'Em análise';
}> = [
  { id: 'sug-1', title: 'Controle individual de Entrega e Retirada no Início', status: 'Em produção' },
  { id: 'sug-2', title: 'Integração nativa 99Food e Keeta', status: 'Planejado' },
  { id: 'sug-3', title: 'Limiares configuráveis de atraso por restaurante', status: 'Em análise' },
];

const READ_STORAGE_KEY = 'koma_product_updates_read_v1';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function loadReadNumbers(): Set<number> {
  try {
    const raw = window.localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((n): n is number => typeof n === 'number'));
  } catch {
    return new Set();
  }
}

function saveReadNumbers(nums: Set<number>) {
  try {
    window.localStorage.setItem(READ_STORAGE_KEY, JSON.stringify([...nums]));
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
  restaurantSlug?: string | null;
  restaurantName?: string | null;
  onNavigate: (navigationId: string) => void;
  canNavigate: (navigationId: string) => boolean;
}

/** Restaurant marketing & ads helpers + anti-nagging Novidades/Sugestões. */
export function CashierHojeGrowth({
  restaurantSlug,
  restaurantName,
  onNavigate,
  canNavigate,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [readNumbers, setReadNumbers] = useState<Set<number>>(() => loadReadNumbers());
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [changelogTab, setChangelogTab] = useState<'novidades' | 'sugestoes'>('novidades');
  const [onlyUnread, setOnlyUnread] = useState(false);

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
  const latestUnread = unreadUpdates[0] ?? null;
  const showNewBadge = latestUnread ? isUpdateBadgeFresh(latestUnread.publishedAt, false) : false;

  const markAsRead = (num: number) => {
    setReadNumbers((prev) => {
      const next = new Set(prev);
      next.add(num);
      saveReadNumbers(next);
      return next;
    });
  };

  const markAllRead = () => {
    const all = new Set(PRODUCT_UPDATES.map((u) => u.number));
    saveReadNumbers(all);
    setReadNumbers(all);
  };

  const showPromos = canNavigate('cardapio_promocoes');
  const showCampaigns = canNavigate('clientes_oportunidades');
  const hasMarketing = Boolean(menuUrl || showPromos || showCampaigns);

  const visibleUpdates = onlyUnread ? unreadUpdates : PRODUCT_UPDATES;

  return (
    <div className="koma-hoje__col">
      {hasMarketing && (
        <section
          aria-label="Marketing e divulgação"
          className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--4"
        >
          <div className="koma-hoje__section-head">
            <span className="koma-hoje__section-title">Marketing e anúncios</span>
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
                <span className="koma-hoje__row-label">Promoções e ofertas</span>
                <span className="koma-hoje__row-meta">Crie descontos e combos para campanhas</span>
              </div>
              <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
            </button>
          )}

          {showCampaigns && (
            <button
              type="button"
              className="koma-hoje__row koma-hoje__row--compact"
              onClick={() => onNavigate('clientes_oportunidades')}
            >
              <Megaphone size={16} className="koma-hoje__row-icon" aria-hidden="true" />
              <div className="koma-hoje__row-body">
                <span className="koma-hoje__row-label">Campanhas e clientes</span>
                <span className="koma-hoje__row-meta">Reative clientes e acompanhe fidelidade</span>
              </div>
              <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
            </button>
          )}
        </section>
      )}

      {/* Slot subordinado de Novidades (máx. 1 linha, sem nagging, some ao ler) */}
      <div className="koma-hoje__updates-bar">
        <button
          type="button"
          className="koma-hoje__updates-trigger"
          onClick={() => setChangelogOpen((open) => !open)}
          aria-expanded={changelogOpen}
        >
          <Sparkles size={14} aria-hidden="true" />
          <span className="koma-hoje__updates-text">
            {latestUnread
              ? `#${latestUnread.number} · ${latestUnread.title}`
              : 'Novidades e sugestões'}
          </span>
          {showNewBadge && <span className="koma-hoje__pill koma-hoje__pill--warning">Novo</span>}
          {unreadUpdates.length > 0 && (
            <span className="koma-hoje__updates-count">{unreadUpdates.length}</span>
          )}
        </button>
      </div>

      {changelogOpen && (
        <section className="koma-hoje__surface koma-hoje__changelog" aria-label="Novidades e sugestões">
          <div className="koma-hoje__section-head">
            <div className="koma-hoje__inline-actions">
              <button
                type="button"
                className={`koma-hoje__tab-pill${changelogTab === 'novidades' ? ' is-active' : ''}`}
                onClick={() => setChangelogTab('novidades')}
              >
                Novidades ({PRODUCT_UPDATES.length})
              </button>
              <button
                type="button"
                className={`koma-hoje__tab-pill${changelogTab === 'sugestoes' ? ' is-active' : ''}`}
                onClick={() => setChangelogTab('sugestoes')}
              >
                Sugestões ({PUBLIC_SUGGESTIONS.length})
              </button>
            </div>
            <button
              type="button"
              className="koma-hoje__advisory-dismiss"
              aria-label="Fechar novidades"
              onClick={() => setChangelogOpen(false)}
            >
              <X size={16} aria-hidden="true" />
            </button>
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
                {unreadUpdates.length > 0 && (
                  <button type="button" className="koma-hoje__mark-read" onClick={markAllRead}>
                    Marcar todas como lidas
                  </button>
                )}
              </div>
              {visibleUpdates.length === 0 ? (
                <p className="koma-hoje__changelog-empty">Nenhuma novidade pendente.</p>
              ) : (
                visibleUpdates.map((item) => {
                  const isRead = readNumbers.has(item.number);
                  return (
                    <div key={item.number} className="koma-hoje__row koma-hoje__row--compact">
                      <div className="koma-hoje__row-body">
                        <div className="koma-hoje__row-head">
                          <span className="koma-hoje__row-label">
                            #{item.number} · {item.title}
                          </span>
                          {isRead ? (
                            <span className="koma-hoje__status-text koma-hoje__status-text--neutral">Lida</span>
                          ) : isUpdateBadgeFresh(item.publishedAt, false) ? (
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
            </>
          ) : (
            PUBLIC_SUGGESTIONS.map((sug) => (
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
            ))
          )}
        </section>
      )}
    </div>
  );
}
