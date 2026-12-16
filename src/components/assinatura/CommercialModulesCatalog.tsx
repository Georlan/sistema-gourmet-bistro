import React, { Suspense } from 'react';
import { Cpu, Layers3 } from 'lucide-react';
import {
  commercialModuleStatus,
  formatCurrency,
  splitCommercialModules,
  SUBSCRIPTION_PLANS,
  type CommercialModuleEntry,
} from '../../config/subscriptionPlans';
import { isQaPreviewsEnabled } from '../../config/qaPreviews';

const QaFeaturePreviews = React.lazy(() =>
  import('./QaFeaturePreviews').then((module) => ({ default: module.QaFeaturePreviews })),
);

function ModuleGroupList({
  title,
  description,
  icon: Icon,
  entries,
}: {
  title: string;
  description: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  entries: CommercialModuleEntry[];
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Icon size={15} className="text-koma-accent shrink-0" aria-hidden="true" />
        <h4 className="text-xs font-bold uppercase tracking-wider text-koma-secondary">{title}</h4>
      </div>
      <p className="text-xs text-koma-muted">{description}</p>
      <div className="divide-y divide-koma-border rounded-xl border border-koma-border bg-koma-page px-4">
        {entries.map((module) => (
          <article key={module.id} className="py-3 space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h5 className="text-sm font-semibold text-koma-foreground">{module.name}</h5>
              <span className="text-xs font-mono font-bold tabular-nums text-koma-foreground">
                {module.standalone_price === null
                  ? 'Preço a definir'
                  : `${formatCurrency(module.standalone_price)} / ${module.billing_unit}/mês`}
              </span>
            </div>
            <p className="text-xs text-koma-muted">{module.summary}</p>
            <p className="text-xs font-medium text-koma-secondary">{commercialModuleStatus(module)}</p>
            {module.included_in_plans.length > 0 && (
              <p className="text-xs text-koma-muted">
                {module.available ? 'Incluso no catálogo: ' : 'Inclusão prevista após homologação: '}
                {SUBSCRIPTION_PLANS.filter((plan) => (module.included_in_plans as string[]).includes(plan.id))
                  .map((plan) => plan.name)
                  .join(', ')}
              </p>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}

export function CommercialModulesCatalog() {
  const { modules, devices } = splitCommercialModules();
  const qaPreviewsEnabled = isQaPreviewsEnabled();

  return (
    <div className="space-y-4">
      <details className="bg-koma-panel border border-koma-border rounded-2xl p-4 sm:p-5">
        <summary className="cursor-pointer min-h-11 flex items-center justify-between gap-2 text-sm font-bold text-koma-foreground">
          <span>Adicionais especializados · módulos e dispositivos</span>
          <span className="text-xs font-semibold text-koma-muted">
            {modules.length} módulos · {devices.length} dispositivos
          </span>
        </summary>
        <p className="mt-2 text-xs text-koma-muted">
          Leitura direta do contrato oficial do produto. Preços de referência sem compra avulsa nesta etapa; não altera seu contrato atual, suas permissões autorizadas nem benefícios Founders.
        </p>

        <div className="mt-4 space-y-5">
          <ModuleGroupList
            title="Módulos adicionais do sistema"
            description="Capacidades operacionais, financeiras, fiscais e de canais externos vinculadas ao plano ou sob homologação."
            icon={Layers3}
            entries={modules}
          />
          <ModuleGroupList
            title="Dispositivos e terminais"
            description="Licenças por equipamento (hardware não incluso). Nenhuma cobrança automática é feita nesta tela."
            icon={Cpu}
            entries={devices}
          />
        </div>
      </details>

      {qaPreviewsEnabled && (
        <Suspense fallback={null}>
          <QaFeaturePreviews contextLabel="Conta & assinatura" />
        </Suspense>
      )}
    </div>
  );
}
