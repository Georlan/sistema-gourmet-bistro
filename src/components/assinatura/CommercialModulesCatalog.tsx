import { COMMERCIAL_MODULES, commercialModuleStatus, formatCurrency, SUBSCRIPTION_PLANS } from '../../config/subscriptionPlans';

export function CommercialModulesCatalog() {
  return (
    <details className="bg-koma-panel border border-koma-border rounded-2xl p-4 sm:p-5">
      <summary className="cursor-pointer text-sm font-bold text-koma-foreground">Adicionais especializados</summary>
      <p className="mt-2 text-xs text-koma-muted">
        Catálogo futuro para novas contratações. Preços de referência, sem compra avulsa nesta etapa.
        Não altera seu contrato, suas permissões atuais nem os benefícios Founders.
      </p>
      <div className="mt-4 divide-y divide-koma-border">
        {COMMERCIAL_MODULES.map(module => (
          <article key={module.id} className="py-3 space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h4 className="text-sm font-semibold text-koma-foreground">{module.name}</h4>
              <span className="text-sm font-mono text-koma-foreground">
                {module.standalone_price === null ? 'Preço a definir' : formatCurrency(module.standalone_price) + ' / ' + module.billing_unit + '/mês'}
              </span>
            </div>
            <p className="text-xs text-koma-muted">{module.summary}</p>
            <p className="text-xs text-koma-secondary">{commercialModuleStatus(module)}</p>
            {module.included_in_plans.length > 0 && (
              <p className="text-xs text-koma-muted">
                {module.available ? 'Incluso no catálogo: ' : 'Inclusão prevista após homologação: '}
                {SUBSCRIPTION_PLANS.filter(plan => (module.included_in_plans as string[]).includes(plan.id)).map(plan => plan.name).join(', ')}
              </p>
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
