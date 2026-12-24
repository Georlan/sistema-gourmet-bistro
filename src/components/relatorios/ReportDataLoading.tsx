/** Static placeholders keep geometry without presenting unconfirmed values as zero. */
export function ReportDataLoading({ label, variant = 'overview' }: { label: string; variant?: 'overview' | 'receipts' }) {
  return <section role="status" aria-label={label} aria-busy="true" className="space-y-3">
    <p className="sr-only">{label}…</p>
    <div aria-hidden="true" className="grid grid-cols-3 divide-x divide-koma-border rounded-lg border border-koma-border bg-koma-panel">
      {[0,1,2].map(key => <div key={key} className="min-w-0 space-y-2 p-3"><div className="h-2 w-2/3 rounded-sm bg-koma-raised"/><div className="h-5 w-full max-w-28 rounded-sm bg-koma-raised"/></div>)}
    </div>
    {variant === 'receipts' ? <div aria-hidden="true" className="divide-y divide-koma-border rounded-lg border border-koma-border bg-koma-panel">
      {[0,1,2,3].map(key => <div key={key} className="flex h-16 items-center gap-4 px-4"><div className="h-3 w-24 rounded-sm bg-koma-raised"/><div className="h-2 flex-1 rounded-sm bg-koma-raised"/><div className="h-4 w-16 rounded-sm bg-koma-raised"/></div>)}
    </div> : <div aria-hidden="true" className="grid gap-3 lg:grid-cols-2">{[0,1].map(key => <div key={key} className="h-72 rounded-lg border border-koma-border bg-koma-panel p-4"><div className="h-3 w-32 rounded-sm bg-koma-raised"/><div className="mt-5 h-48 rounded-sm bg-koma-raised"/></div>)}</div>}
  </section>;
}
