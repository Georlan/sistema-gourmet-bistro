import { ChevronDown } from 'lucide-react';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { StoreSwitchDialog, useMultiStoreAccess } from '../../auth/StoreSwitchButton';
import { useAvailabilityContext } from '../online-menu/OnlineOrderEmergencyControl';
import './cashierChannelsCentral.css';

const LazyChannelsCentralPanel = React.lazy(() => import('./ChannelsCentralPanel'));

export interface ChannelsCentralProps {
  restaurantName: string;
  restaurantId: number | null;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  hasOnlineMenu: boolean;
  setupMode?: boolean;
  subscriptionBlocked?: boolean;
  onNavigate: (tabId: string) => void;
}

export function ChannelsCentral({
  restaurantName,
  restaurantId,
  apiBaseUrl,
  authHeaders,
  hasOnlineMenu,
  setupMode = false,
  subscriptionBlocked = false,
  onNavigate,
}: ChannelsCentralProps) {
  const model = useAvailabilityContext();
  const { token: storeSwitchToken, isMultiUnit } = useMultiStoreAccess();
  const [open, setOpen] = useState(false);
  const [storeSwitchOpen, setStoreSwitchOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() => (
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  ));
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number }>({ top: 56, left: 16 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const panelWidth = Math.min(384, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - panelWidth - 12));
    const top = Math.min(rect.bottom + 8, window.innerHeight - 160);
    setPopoverCoords({ top: Math.max(12, top), left });
  }, []);

  useLayoutEffect(() => {
    if (!open || !isDesktop) return;
    updatePopoverPosition();
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('scroll', updatePopoverPosition, true);
    return () => {
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('scroll', updatePopoverPosition, true);
    };
  }, [open, isDesktop, updatePopoverPosition]);

  const closePanel = useCallback((returnFocus = true) => {
    setOpen(false);
    if (returnFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus({ preventScroll: true });
      });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        closePanel(true);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!isDesktop) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closePanel(false);
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, isDesktop, closePanel]);

  useEffect(() => {
    if (!open || isDesktop) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(focusTimer);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, isDesktop]);

  const displayName = restaurantName.trim() || 'Minha loja';
  const statusData = model?.authorized ? model.statusData : null;
  const availability = model?.availability ?? null;
  const statusLoading = Boolean(model?.statusLoading && !statusData);

  const triggerLabel = hasOnlineMenu && !setupMode && availability && statusData
    ? `${displayName}: ${availability.label}. Abrir central de canais`
    : `${displayName}. Abrir central da loja`;

  const badgeText = hasOnlineMenu && !setupMode
    ? statusData && availability
      ? availability.label
      : statusLoading
        ? 'Sincronizando'
        : 'Indisponível'
    : null;

  const badgeStyle = statusData && availability
    ? {
      background: availability.tokens.background,
      borderColor: availability.tokens.border,
      color: availability.tokens.text,
    }
    : undefined;

  const dotStyle = statusData && availability
    ? { backgroundColor: availability.tokens.dot }
    : undefined;

  const panelNode = (
    <React.Suspense fallback={null}>
      <LazyChannelsCentralPanel
        panelRef={panelRef}
        panelId={panelId}
        titleId={titleId}
        isDesktop={isDesktop}
        popoverCoords={popoverCoords}
        displayName={displayName}
        restaurantId={restaurantId}
        apiBaseUrl={apiBaseUrl}
        authHeaders={authHeaders}
        hasOnlineMenu={hasOnlineMenu}
        setupMode={setupMode}
        subscriptionBlocked={subscriptionBlocked}
        isMultiUnit={isMultiUnit}
        hasStoreSwitchToken={Boolean(storeSwitchToken)}
        onClose={closePanel}
        onNavigate={onNavigate}
        onOpenStoreSwitch={() => {
          closePanel(false);
          setStoreSwitchOpen(true);
        }}
      />
    </React.Suspense>
  );

  return (
    <div className="cashier-channels-anchor">
      <button
        ref={triggerRef}
        id="btn-channels-central-trigger"
        type="button"
        className="cashier-channels-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        data-availability-status={hasOnlineMenu && !setupMode && statusData && availability ? availability.status : undefined}
        data-paused={hasOnlineMenu && !setupMode && statusData ? String(Boolean(statusData.paused)) : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        {hasOnlineMenu && !setupMode && (
          <span
            className="cashier-channels-trigger__dot"
            style={dotStyle}
            aria-hidden="true"
          />
        )}
        <span className="cashier-channels-trigger__name">{displayName}</span>
        {badgeText && (
          <span className="cashier-channels-trigger__badge" style={badgeStyle}>
            {badgeText}
          </span>
        )}
        <ChevronDown size={15} className="cashier-channels-trigger__chevron" aria-hidden="true" />
      </button>

      {open && createPortal(
        isDesktop ? panelNode : (
          <div
            className="cashier-channels-backdrop"
            onClick={() => closePanel(true)}
          >
            {panelNode}
          </div>
        ),
        document.body,
      )}

      {storeSwitchOpen && storeSwitchToken && createPortal(
        <StoreSwitchDialog sourceToken={storeSwitchToken} onClose={() => setStoreSwitchOpen(false)} />,
        document.body,
      )}
    </div>
  );
}
