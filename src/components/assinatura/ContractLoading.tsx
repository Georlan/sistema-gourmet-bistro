import React from 'react';

export function contractReviewRequested() {
  try {
    return window.sessionStorage.getItem('koma_open_contract_offer') === '1';
  } catch {
    return false;
  }
}

// Same geometry as the collapsed document summaries and party fields.
// No legal content, status, prices or live actions before the offer arrives.
export function ContractFormLoading() {
  return (
    <div role="status" aria-busy="true" className="min-h-[41rem] sm:min-h-[31rem] space-y-3 border-t border-koma-border pt-3">
      <span className="sr-only">Carregando documentos e formulário contratual…</span>
      <div aria-hidden="true" className="space-y-1.5">
        {[0, 1, 2, 3].map(index => (
          <div key={index} className="flex h-[3.125rem] items-center rounded-lg border border-koma-border bg-koma-page px-3">
            <span className="h-3 w-2/3 rounded bg-koma-border" />
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="grid gap-2.5 sm:grid-cols-2">
        {[0, 1, 2, 3].map(index => (
          <div key={index} className="space-y-2">
            <div className="h-3 w-1/3 rounded bg-koma-border" />
            <div className="h-10 rounded-lg border border-koma-border bg-koma-page" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SubscriptionLoading({ review = contractReviewRequested() }: { review?: boolean }) {
  return (
    <section data-testid="subscription-control-loading" aria-busy="true"
      className="my-4 rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm">
      <div data-testid={review ? 'contract-review-placeholder' : undefined}
        className={review ? 'space-y-3 rounded-xl border border-koma-border p-4' : 'min-h-32'}>
        <div role="status" className="min-h-32 space-y-3">
          <p className="font-semibold text-koma-foreground">{review ? 'Consultando contrato…' : 'Carregando dados da assinatura…'}</p>
          <div aria-hidden="true" className="space-y-2">
            <div className="h-3 rounded bg-koma-border" />
            <div className="h-3 w-3/4 rounded bg-koma-border" />
          </div>
        </div>
        {review && <ContractFormLoading />}
      </div>
      {review && <div aria-hidden="true" className="mt-4 min-h-11" />}
    </section>
  );
}
