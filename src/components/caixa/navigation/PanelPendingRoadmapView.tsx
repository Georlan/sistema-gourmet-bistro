import { ArrowUpRight, Lock } from 'lucide-react';
import {
  getPanelFeatureMeta,
  getPendingFeatureMeta,
  getPendingFeaturesByTier,
  getPendingFeaturesGroupedByParent,
  isFeatureLockedForCapabilities,
} from '../../../config/panelFeatureStatus';
import type { SubscriptionEntitlements } from '../../../config/subscriptionPlans';
import { PendingFeaturePlaceholder } from '../../shared/PendingFeaturePlaceholder';

interface PanelPendingRoadmapViewProps {
  section: 'resumo' | 'mapa' | 'treinamento' | 'pix_online';
  entitlements?: SubscriptionEntitlements;
  onOpenActiveDestination?: (tab: string, subTab: string) => void;
}

export function PanelPendingRoadmapView({
  section,
  entitlements,
  onOpenActiveDestination,
}: PanelPendingRoadmapViewProps) {
  const capabilityMap = entitlements as Readonly<Record<string, boolean | undefined>> | undefined;

  if (section === 'pix_online') {
    const feature = getPanelFeatureMeta('pix_online');
    if (!feature) return null;
    return (
      <PendingFeaturePlaceholder
        feature={feature}
        locked={isFeatureLockedForCapabilities('pix_online', capabilityMap)}
      />
    );
  }

  if (section === 'treinamento') {
    const feature = getPanelFeatureMeta('treinamento');
    if (!feature) return null;
    return (
      <PendingFeaturePlaceholder
        feature={feature}
        locked={isFeatureLockedForCapabilities('treinamento', capabilityMap)}
      />
    );
  }

  if (section === 'resumo') {
    const feature = getPanelFeatureMeta('inicio');
    if (!feature) return null;
    return (
      <div className="min-w-0 max-w-full space-y-4">
        <PendingFeaturePlaceholder
          feature={feature}
          locked={isFeatureLockedForCapabilities('inicio', capabilityMap)}
        />
      </div>
    );
  }

  const p1Pending = getPendingFeaturesByTier('P1');
  const p2Groups = getPendingFeaturesGroupedByParent('P2');
  const candidatos = getPendingFeatureMeta('candidatos_p3');
  const integrationsMeta = getPanelFeatureMeta('integracoes_status');

  return (
    <div className="min-w-0 max-w-full space-y-6 overflow-x-hidden" data-testid="panel-pending-roadmap">
      <section className="space-y-3 rounded-xl border border-koma-border bg-koma-panel p-4 sm:p-6">
        <header className="space-y-1">
          <h3 className="text-lg font-bold text-koma-foreground">Mapa de construção</h3>
          <p className="max-w-3xl text-sm text-koma-secondary">
            Visão centralizada do que ainda está pendente no painel. Nenhum dado fictício é exibido e itens ativos continuam nas áreas oficiais.
          </p>
        </header>

        {integrationsMeta?.activeDestination && (
          <div className="flex flex-col gap-2 rounded-lg border border-koma-border bg-koma-card p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-koma-muted">Ativo agora</p>
              <p className="text-sm font-semibold text-koma-foreground">
                Integrações reais (Pagamentos, Canais iFood e WhatsApp)
              </p>
              <p className="text-xs text-koma-muted">{integrationsMeta.summary}</p>
            </div>
            {onOpenActiveDestination && (
              <button
                type="button"
                onClick={() => onOpenActiveDestination(integrationsMeta.activeDestination!.tab, integrationsMeta.activeDestination!.subTab)}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-koma-border-strong bg-koma-raised px-3 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-card"
              >
                <span>Abrir em Configurações</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="roadmap-p1-heading">
        <h4 id="roadmap-p1-heading" className="text-xs font-bold uppercase tracking-wider text-koma-muted">
          P1 — Telas principais pendentes
        </h4>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {p1Pending.map((item) => {
            const locked = isFeatureLockedForCapabilities(item.id, capabilityMap);
            return (
              <article
                key={item.id}
                className="min-w-0 space-y-2 rounded-xl border border-koma-border bg-koma-panel p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-koma-foreground">{item.label}</span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[11px] font-medium text-koma-muted">
                    {locked && <Lock size={11} aria-hidden="true" />}
                    <span>{locked ? 'Plano' : 'Pendente'}</span>
                  </span>
                </div>
                <p className="text-xs text-koma-muted">{item.parent}</p>
                <p className="text-xs leading-relaxed text-koma-secondary">{item.summary}</p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="roadmap-p2-heading">
        <h4 id="roadmap-p2-heading" className="text-xs font-bold uppercase tracking-wider text-koma-muted">
          P2 — Evoluções agrupadas por área
        </h4>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {p2Groups.map((group) => (
            <article
              key={group.parent}
              className="min-w-0 space-y-2.5 rounded-xl border border-koma-border bg-koma-panel p-4"
            >
              <h5 className="border-b border-koma-border pb-2 text-sm font-bold text-koma-foreground">
                {group.parent}
              </h5>
              <ul className="space-y-2.5">
                {group.items.map((item) => {
                  const locked = isFeatureLockedForCapabilities(item.id, capabilityMap);
                  return (
                    <li key={item.id} className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-koma-foreground">{item.label}</span>
                        <span className="inline-flex items-center gap-1 rounded border border-koma-border bg-koma-raised px-1.5 py-0.5 text-[10px] font-medium text-koma-muted">
                          {locked && <Lock size={10} aria-hidden="true" />}
                          <span>{locked ? 'Plano' : 'Pendente'}</span>
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-koma-muted">{item.summary}</p>
                    </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </div>
      </section>

      {candidatos && (
        <section className="space-y-3" aria-labelledby="roadmap-p3-heading">
          <h4 id="roadmap-p3-heading" className="text-xs font-bold uppercase tracking-wider text-koma-muted">
            P3 — Candidatos futuros
          </h4>
          <PendingFeaturePlaceholder feature={candidatos} />
        </section>
      )}
    </div>
  );
}
