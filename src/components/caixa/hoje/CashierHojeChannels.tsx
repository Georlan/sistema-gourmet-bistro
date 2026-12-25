import React, { useEffect, useState } from 'react';
import { ChevronRight, Globe, Pause, Play, Store } from 'lucide-react';
import type { StoreInfo } from './CashierHojeAgora';

export interface IfoodChannelStatus {
  state: string;
  activity_state?: string;
  merchant_name?: string | null;
  last_error?: string | null;
}

interface Props {
  onlineMenu: boolean;
  store: StoreInfo;
  apiBaseUrl: string;
  authorization: string;
  canToggleStore: boolean;
  storeBusy: boolean;
  onToggleStore: (nextPaused: boolean) => void;
  onNavigate: (navigationId: string) => void;
  canNavigate: (navigationId: string) => boolean;
}

const IFOOD_LABEL_MAP: Record<string, { label: string; tone: 'open' | 'warning' | 'wine' | 'neutral' }> = {
  conectado: { label: 'Conectado', tone: 'open' },
  ativo: { label: 'Ativo', tone: 'open' },
  aguardando_autorizacao: { label: 'Pendente', tone: 'warning' },
  pendente: { label: 'Pendente', tone: 'warning' },
  acao_necessaria: { label: 'Ação necessária', tone: 'wine' },
  erro: { label: 'Erro', tone: 'wine' },
};

/** Sales channels backed strictly by real server state. Never fabricates toggles. */
export function CashierHojeChannels({
  onlineMenu,
  store,
  apiBaseUrl,
  authorization,
  canToggleStore,
  storeBusy,
  onToggleStore,
  onNavigate,
  canNavigate,
}: Props) {
  const [ifood, setIfood] = useState<IfoodChannelStatus | null>(null);

  useEffect(() => {
    if (!apiBaseUrl || !authorization) return;
    const controller = new AbortController();
    fetch(`${apiBaseUrl}/api/integracoes/canais/ifood`, {
      headers: { Authorization: authorization },
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.connection) return;
        const conn = data.connection as IfoodChannelStatus;
        if (conn.state && conn.state !== 'nao_conectado' && conn.state !== 'not_connected') {
          setIfood(conn);
        } else {
          setIfood(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setIfood(null);
      });
    return () => controller.abort();
  }, [apiBaseUrl, authorization]);

  const paused = store?.status === 'pausada';
  const showOnline = onlineMenu;
  const showIfood = Boolean(ifood && canNavigate('config_integracoes'));

  if (!showOnline && !showIfood) return null;

  const ifoodMeta = ifood ? IFOOD_LABEL_MAP[ifood.state] ?? { label: 'Configurado', tone: 'neutral' as const } : null;

  return (
    <section
      aria-label="Canais de venda"
      className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--4"
    >
      <div className="koma-hoje__section-head">
        <span className="koma-hoje__section-title">Canais de venda</span>
      </div>

      {showOnline && (
        <div className="koma-hoje__row koma-hoje__row--compact">
          <Globe size={16} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">Cardápio online</span>
              {paused ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">Pausado</span>
              ) : store?.status === 'aberta' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">Ativo</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">
                  {store?.label ?? 'A confirmar'}
                </span>
              )}
            </div>
            {paused && store?.pauseReason && (
              <span className="koma-hoje__row-meta">{store.pauseReason}</span>
            )}
          </div>
          {canToggleStore ? (
            <button
              type="button"
              className="koma-hoje__channel-btn"
              disabled={storeBusy}
              onClick={() => onToggleStore(!paused)}
            >
              {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
              <span>{paused ? 'Ligar' : 'Pausar'}</span>
            </button>
          ) : canNavigate('online_pedidos') ? (
            <button
              type="button"
              className="koma-hoje__channel-btn"
              onClick={() => onNavigate('online_pedidos')}
            >
              <span>Abrir</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      )}

      {showIfood && ifood && ifoodMeta && (
        <button
          type="button"
          className="koma-hoje__row koma-hoje__row--compact"
          onClick={() => onNavigate('config_integracoes')}
        >
          <Store size={16} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">iFood</span>
              {ifoodMeta.tone === 'open' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">{ifoodMeta.label}</span>
              ) : ifoodMeta.tone === 'warning' ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">{ifoodMeta.label}</span>
              ) : ifoodMeta.tone === 'wine' ? (
                <span className="koma-hoje__pill koma-hoje__pill--wine">{ifoodMeta.label}</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">{ifoodMeta.label}</span>
              )}
            </div>
            {(ifood.last_error || ifood.merchant_name) && (
              <span className="koma-hoje__row-meta">{ifood.last_error ?? ifood.merchant_name}</span>
            )}
          </div>
          <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
