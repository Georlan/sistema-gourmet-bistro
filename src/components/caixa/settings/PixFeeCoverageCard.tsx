import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Info, Loader2, Percent, ShieldCheck } from 'lucide-react';
import { calculatePixFeeCoverage } from '../../../cardapio/pixFeeCoverage';
import { formatCurrency } from '../cashierPresentation';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
}

interface PixFeePolicyResponse {
  feature_enabled: boolean;
  active_provider: string | null;
  is_integrated_pix: boolean;
  koma_commission_percent: number;
  policy: {
    payment_method: string;
    enabled: boolean;
    policy_mode: 'absorb' | 'cover';
    percent_fee: number;
    fixed_fee: number;
    estimated: boolean;
    updated_at: string | null;
  };
}

export function PixFeeCoverageCard({ apiBaseUrl, authHeaders }: Props) {
  const [data, setData] = useState<PixFeePolicyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [policyMode, setPolicyMode] = useState<'absorb' | 'cover'>('absorb');
  const [percentFee, setPercentFee] = useState('1.89');
  const [fixedFee, setFixedFee] = useState('0.00');
  const [sampleAmount, setSampleAmount] = useState('14.00');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const authorization = authHeaders.Authorization || authHeaders.authorization || '';

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!authorization) return;
    setLoading(true);
    try {
      const res = await fetch(`${apiBaseUrl}/payments/pix-fee-policy?sample_amount=14`, {
        headers: authHeaders,
        signal,
      });
      if (!res.ok) return;
      const body = (await res.json()) as PixFeePolicyResponse;
      if (signal?.aborted) return;
      setData(body);
      setPolicyMode(body.policy.enabled && body.policy.policy_mode === 'cover' ? 'cover' : 'absorb');
      setPercentFee(body.policy.percent_fee > 0 ? String(body.policy.percent_fee) : '1.89');
      setFixedFee(body.policy.fixed_fee > 0 ? body.policy.fixed_fee.toFixed(2) : '0.00');
    } catch {
      // Non-fatal: keep card hidden if unavailable.
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [apiBaseUrl, authorization]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const preview = useMemo(() => {
    const sample = Math.max(0, Number(sampleAmount.replace(',', '.')) || 0);
    const pct = Math.max(0, Math.min(Number(percentFee.replace(',', '.')) || 0, 10));
    const fix = Math.max(0, Math.min(Number(fixedFee.replace(',', '.')) || 0, 20));
    return calculatePixFeeCoverage(sample, {
      enabled: policyMode === 'cover',
      policy_mode: policyMode,
      percent_fee: pct,
      fixed_fee: fix,
      estimated: true,
    });
  }, [fixedFee, percentFee, policyMode, sampleAmount]);

  const save = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const pct = Number(percentFee.replace(',', '.')) || 0;
      const fix = Number(fixedFee.replace(',', '.')) || 0;
      const res = await fetch(`${apiBaseUrl}/payments/pix-fee-policy`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_method: 'pix',
          policy_mode: policyMode,
          enabled: policyMode === 'cover',
          percent_fee: pct,
          fixed_fee: fix,
          sample_amount: Number(sampleAmount.replace(',', '.')) || 14,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof body?.detail === 'string' ? body.detail : 'Não foi possível salvar a política de tarifa.');
      }
      setData(body as PixFeePolicyResponse);
      setFeedback({ type: 'success', text: 'Política de tarifa do Pix online salva.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao salvar política.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading || !data?.feature_enabled) {
    return null;
  }

  return (
    <section
      aria-labelledby="pix-fee-coverage-heading"
      className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 id="pix-fee-coverage-heading" className="flex items-center gap-2 text-base font-bold text-koma-foreground">
            <Percent className="h-4 w-4 text-koma-accent" aria-hidden="true" />
            Tarifa do Pix integrado no checkout
          </h4>
          <p className="mt-1 text-xs leading-relaxed text-koma-muted">
            O KÔMA cobra 0% de comissão sobre pedidos online. Defina se o restaurante absorve a tarifa do provedor ou ajusta o preço no Pix integrado com transparência prévia ao consumidor.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-koma-border bg-koma-card px-3 py-1 text-[11px] font-semibold text-koma-secondary">
          <ShieldCheck className="h-3.5 w-3.5 text-koma-accent" aria-hidden="true" />
          Comissão KÔMA: 0%
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Política de tarifa do Pix integrado">
        <button
          type="button"
          role="radio"
          aria-checked={policyMode === 'absorb'}
          onClick={() => setPolicyMode('absorb')}
          className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition cursor-pointer ${
            policyMode === 'absorb'
              ? 'border-koma-accent bg-koma-raised ring-1 ring-koma-accent'
              : 'border-koma-border bg-koma-card hover:bg-koma-raised'
          }`}
        >
          <span className="text-sm font-bold text-koma-foreground">Absorver a tarifa (padrão)</span>
          <span className="mt-1 text-xs text-koma-muted">
            Mantém o preço original do cardápio. O provedor desconta sua tarifa do valor recebido.
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={policyMode === 'cover'}
          onClick={() => setPolicyMode('cover')}
          className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition cursor-pointer ${
            policyMode === 'cover'
              ? 'border-koma-accent bg-koma-raised ring-1 ring-koma-accent'
              : 'border-koma-border bg-koma-card hover:bg-koma-raised'
          }`}
        >
          <span className="text-sm font-bold text-koma-foreground">Cobrir a tarifa pelo preço</span>
          <span className="mt-1 text-xs text-koma-muted">
            Ajusta o valor informado no Pix integrado para preservar o recebimento líquido pretendido.
          </span>
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-koma-secondary">Tarifa percentual estimada (%)</span>
          <input
            type="number"
            min="0"
            max="10"
            step="0.01"
            value={percentFee}
            onChange={(e) => setPercentFee(e.target.value)}
            className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-card px-3 text-sm font-semibold tabular-nums text-koma-foreground"
          />
          <span className="block text-[11px] text-koma-muted">
            Referência PagBank: 1,89%. Informe sua taxa contratada.
          </span>
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-semibold text-koma-secondary">Tarifa fixa estimada (R$)</span>
          <input
            type="number"
            min="0"
            max="20"
            step="0.01"
            value={fixedFee}
            onChange={(e) => setFixedFee(e.target.value)}
            className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-card px-3 text-sm font-semibold tabular-nums text-koma-foreground"
          />
          <span className="block text-[11px] text-koma-muted">Opcional (R$ 0,00 se não houver).</span>
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-semibold text-koma-secondary">Simular pedido de (R$)</span>
          <input
            type="number"
            min="1"
            max="10000"
            step="0.01"
            value={sampleAmount}
            onChange={(e) => setSampleAmount(e.target.value)}
            className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-card px-3 text-sm font-semibold tabular-nums text-koma-foreground"
          />
          <span className="block text-[11px] text-koma-muted">Prévia estimada em centavos.</span>
        </label>
      </div>

      <div className="rounded-xl border border-koma-border bg-koma-card p-3.5 text-xs space-y-1.5">
        <div className="flex justify-between text-koma-muted">
          <span>Valor original do pedido</span>
          <span className="font-semibold tabular-nums text-koma-foreground">{formatCurrency(preview.netAmount)}</span>
        </div>
        <div className="flex justify-between text-koma-muted">
          <span>Valor pago pelo consumidor no Pix</span>
          <span className="font-bold tabular-nums text-koma-foreground">{formatCurrency(preview.grossAmount)}</span>
        </div>
        <div className="flex justify-between text-koma-muted">
          <span>Tarifa estimada do provedor</span>
          <span className="tabular-nums text-koma-secondary">- {formatCurrency(preview.estimatedProviderFee)}</span>
        </div>
        <div className="flex justify-between border-t border-koma-border pt-1.5 font-bold text-koma-foreground">
          <span>Recebimento líquido estimado</span>
          <span className="tabular-nums text-koma-accent">{formatCurrency(preview.estimatedNetReceived)}</span>
        </div>
      </div>

      <p className="flex items-start gap-2 text-[11px] leading-relaxed text-koma-muted">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-koma-secondary" aria-hidden="true" />
        Aplica-se apenas ao Pix integrado (não afeta Pix com chave própria, dinheiro, cartão presencial nem pedidos já criados). Valor estimado conforme tarifa informada pelo estabelecimento; confira seu extrato no provedor.
      </p>

      {feedback && (
        <p
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${
            feedback.type === 'success'
              ? 'border-koma-accent bg-koma-raised text-koma-foreground'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-400'
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {feedback.text}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-koma-accent px-4 text-sm font-bold text-koma-on-accent hover:opacity-95 disabled:opacity-60 cursor-pointer"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Salvar política do Pix
        </button>
      </div>
    </section>
  );
}
