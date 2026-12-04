export interface PixFeeCoverageConfig {
  enabled: boolean;
  policy_mode: 'absorb' | 'cover';
  percent_fee: number;
  fixed_fee: number;
  estimated?: boolean;
}

export interface PixFeeCoverageQuote {
  netAmount: number;
  surchargeAmount: number;
  grossAmount: number;
  estimatedProviderFee: number;
  estimatedNetReceived: number;
  applied: boolean;
}

export function calculatePixFeeCoverage(
  netOrderAmount: number,
  config: PixFeeCoverageConfig | null | undefined,
): PixFeeCoverageQuote {
  const netCents = Math.max(0, Math.round((Number(netOrderAmount) || 0) * 100));
  const netAmount = netCents / 100;
  const pct = Math.max(0, Math.min(Number(config?.percent_fee) || 0, 10));
  const rate = pct / 100;
  const fixedCents = Math.max(0, Math.min(Math.round((Number(config?.fixed_fee) || 0) * 100), 2000));

  if (!config?.enabled || config.policy_mode !== 'cover' || netCents <= 0 || (rate <= 0 && fixedCents <= 0)) {
    const estFeeCents = netCents > 0 ? Math.round(netCents * rate + fixedCents) : 0;
    return {
      netAmount,
      surchargeAmount: 0,
      grossAmount: netAmount,
      estimatedProviderFee: estFeeCents / 100,
      estimatedNetReceived: Math.max(0, netCents - estFeeCents) / 100,
      applied: false,
    };
  }

  const grossCents = Math.round((netCents + fixedCents) / (1 - rate));
  const surchargeCents = Math.max(0, grossCents - netCents);
  const estFeeCents = Math.round(grossCents * rate + fixedCents);
  return {
    netAmount,
    surchargeAmount: surchargeCents / 100,
    grossAmount: grossCents / 100,
    estimatedProviderFee: estFeeCents / 100,
    estimatedNetReceived: Math.max(0, grossCents - estFeeCents) / 100,
    applied: surchargeCents > 0,
  };
}
