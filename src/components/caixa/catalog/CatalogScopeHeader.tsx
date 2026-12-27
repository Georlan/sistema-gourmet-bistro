import { Globe } from 'lucide-react';

interface CatalogScopeHeaderProps {
  id?: string;
  variant: 'products' | 'global';
  menuName?: string | null;
  totalInMenu?: number;
  totalInStore?: number;
  sellingCount?: number;
  pausedCount?: number;
  liveMenuNames?: string[];
  hasMultipleMenus?: boolean;
  catalogReady?: boolean;

}

export function CatalogScopeHeader({
  id,
  variant,
  menuName,
  totalInMenu = 0,
  totalInStore,
  sellingCount = 0,
  pausedCount = 0,
  liveMenuNames = [],
  hasMultipleMenus = false,
  catalogReady = true,
}: CatalogScopeHeaderProps) {
  const liveSummary = liveMenuNames.length > 0 ? liveMenuNames.join(', ') : null;
  const showStoreTotal = hasMultipleMenus && totalInStore != null && totalInStore !== totalInMenu;

  if (variant === 'global') {
    return (
      <header
        id={id}
        tabIndex={id ? -1 : undefined}
        className="koma-catalog-scope-bar koma-catalog-scope-bar--global"
        aria-label="Escopo do cardápio"
      >
        <div className="koma-catalog-scope-bar__main">
          <span className="koma-catalog-scope-global-badge">
            <Globe size={14} aria-hidden="true" className="shrink-0" />
            <span>Vale para todos os cardápios</span>
          </span>
          {liveSummary && (
            <span className="koma-catalog-scope-live" title={`No ar: ${liveSummary}`}>
              No ar: <strong>{liveSummary}</strong>
            </span>
          )}
        </div>
      </header>
    );
  }

  const scopeTitle = menuName ? `Editando ${menuName}` : 'Editando Cardápio';

  return (
    <header
      className="koma-catalog-scope-bar"
      aria-label="Resumo do cardápio em edição"
    >
      <div className="koma-catalog-scope-bar__main">
        <div className="koma-catalog-scope-bar__headline">
          <h2
            id={id}
            tabIndex={id ? -1 : undefined}
            className="koma-catalog-scope-bar__title"
          >
            {scopeTitle}
          </h2>
          {catalogReady ? (
          <div className="koma-catalog-scope-bar__metrics" aria-label="Totais do cardápio em edição">
            <span className="koma-catalog-scope-metric tabular-nums">
              <strong>{totalInMenu}</strong> {totalInMenu === 1 ? 'produto' : 'produtos'}
              {showStoreTotal && (
                <span
                  className="koma-catalog-scope-store-total"
                  title={`${totalInStore} produtos cadastrados na loja inteira`}
                >
                  {' '}({totalInStore} na loja)
                </span>
              )}
            </span>
            <span className="koma-catalog-scope-sep" aria-hidden="true">·</span>
            <span className="koma-catalog-scope-metric koma-catalog-scope-metric--selling tabular-nums">
              <span className="koma-catalog-scope-dot koma-catalog-scope-dot--live" aria-hidden="true" />
              <strong>{sellingCount}</strong> {sellingCount === 1 ? 'ativo' : 'ativos'}
            </span>
            <span className="koma-catalog-scope-sep" aria-hidden="true">·</span>
            <span className="koma-catalog-scope-metric koma-catalog-scope-metric--paused tabular-nums">
              <strong>{pausedCount}</strong> {pausedCount === 1 ? 'pausado' : 'pausados'}
            </span>
          </div>
          ) : (
            <span role="status" className="koma-catalog-scope-bar__metrics">Carregando produtos…</span>
          )}
        </div>
        {liveSummary && (
          <p className="koma-catalog-scope-live" title={`No ar: ${liveSummary}`}>
            No ar: <strong>{liveSummary}</strong>
          </p>
        )}
      </div>
    </header>
  );
}
