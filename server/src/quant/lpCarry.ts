import type { LpCarryAnalysis, LpRangeScenario, OhlcvCandle } from '../../../shared/types.js';

/**
 * Exact Constant-Product Impermanent Loss magnitude (% loss vs HODL)
 * IL(r) = 2 * sqrt(r) / (1 + r) - 1, where r = P_end / P_start
 */
export function constantProductIlPct(priceRatio: number): number {
  if (!Number.isFinite(priceRatio) || priceRatio <= 0) return 0;
  const il = (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
  return Math.abs(il) * 100;
}

export function analyzeLpCarry(
  candles: OhlcvCandle[],
  volume24hUsd: number,
  reserveUsd: number,
  feeTierBps = 30
): LpCarryAnalysis {
  if (candles.length < 2) {
    const fallbackPrice = candles[0]?.close ?? 0;
    return {
      feeTierBps,
      windowHours: Math.max(1, candles.length),
      startPrice: fallbackPrice,
      endPrice: fallbackPrice,
      minPrice: fallbackPrice,
      maxPrice: fallbackPrice,
      priceReturnPct: 0,
      realizedHourlyVolPct: 0,
      annualizedVolPct: 0,
      fullRangeIlPct: 0,
      estFullRangeFeeAprPct: 0,
      scenarios: [],
    };
  }

  const startPrice = candles[0].close;
  const endPrice = candles[candles.length - 1].close;
  let minPrice = Infinity;
  let maxPrice = -Infinity;

  const logReturns: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    minPrice = Math.min(minPrice, candles[i].low > 0 ? candles[i].low : candles[i].close);
    maxPrice = Math.max(maxPrice, candles[i].high > 0 ? candles[i].high : candles[i].close);
    if (i > 0 && candles[i - 1].close > 0 && candles[i].close > 0) {
      logReturns.push(Math.log(candles[i].close / candles[i - 1].close));
    }
  }

  const meanR =
    logReturns.length > 0 ? logReturns.reduce((s, r) => s + r, 0) / logReturns.length : 0;
  const variance =
    logReturns.length > 1
      ? logReturns.reduce((s, r) => s + (r - meanR) ** 2, 0) / (logReturns.length - 1)
      : 0;
  const hourlyVol = Math.sqrt(Math.max(0, variance));
  const realizedHourlyVolPct = hourlyVol * 100;
  const annualizedVolPct = hourlyVol * Math.sqrt(24 * 365) * 100;

  const priceRatio = startPrice > 0 ? endPrice / startPrice : 1;
  const priceReturnPct = (priceRatio - 1) * 100;
  const fullRangeIlPct = constantProductIlPct(priceRatio);

  const windowHours = Math.max(
    1,
    Math.round((candles[candles.length - 1].timestamp - candles[0].timestamp) / 3600) ||
      candles.length - 1
  );

  // Estimated annualized fee APR for full-range constant-product LP
  const dailyFees = volume24hUsd * (feeTierBps / 10_000);
  const estFullRangeFeeAprPct = reserveUsd > 0 ? (dailyFees / reserveUsd) * 365 * 100 : 0;

  const rangeConfigs: Array<{ label: string; rangePct: number | null }> = [
    { label: 'Tight CLMM (±10%)', rangePct: 10 },
    { label: 'Active CLMM (±25%)', rangePct: 25 },
    { label: 'Wide CLMM (±50%)', rangePct: 50 },
    { label: 'Full Range (xy=k)', rangePct: null },
  ];

  const scenarios: LpRangeScenario[] = rangeConfigs.map((cfg) => {
    if (cfg.rangePct === null) {
      const annualizedIlPct = Math.min(300, fullRangeIlPct * (8760 / windowHours));
      const netCarryAprPct = estFullRangeFeeAprPct - annualizedIlPct;
      return {
        label: cfg.label,
        rangePct: null,
        capitalMultiplier: 1,
        inRangePct: 100,
        estFeeAprPct: estFullRangeFeeAprPct,
        realizedIlPct: fullRangeIlPct,
        annualizedIlPct,
        netCarryAprPct,
        verdict:
          netCarryAprPct >= 15
            ? 'Positive Carry'
            : netCarryAprPct >= -5
              ? 'Marginal'
              : 'IL-Dominated',
      };
    }

    const k = cfg.rangePct / 100;
    const lower = startPrice / (1 + k);
    const upper = startPrice * (1 + k);
    const inRangeCount = candles.filter((c) => c.close >= lower && c.close <= upper).length;
    const inRangePct = (inRangeCount / candles.length) * 100;

    // Exact symmetric CLMM capital concentration factor: 1 / (1 - 1/sqrt(1+k))
    const rawMultiplier = 1 / (1 - 1 / Math.sqrt(1 + k));
    // Cap effective multiplier conservatively at 8x to reflect realistic active-bin competition
    const capitalMultiplier = Math.min(8, Number(rawMultiplier.toFixed(2)));

    const estFeeAprPct = estFullRangeFeeAprPct * capitalMultiplier * (inRangePct / 100);
    // Concentrated IL scales proportionally to concentration factor (bounded by full exit loss)
    const realizedIlPct = Math.min(100, fullRangeIlPct * capitalMultiplier);
    const annualizedIlPct = Math.min(500, realizedIlPct * (8760 / windowHours));
    const netCarryAprPct = estFeeAprPct - annualizedIlPct;

    return {
      label: cfg.label,
      rangePct: cfg.rangePct,
      capitalMultiplier,
      inRangePct,
      estFeeAprPct,
      realizedIlPct,
      annualizedIlPct,
      netCarryAprPct,
      verdict:
        netCarryAprPct >= 15
          ? 'Positive Carry'
          : netCarryAprPct >= -5
            ? 'Marginal'
            : 'IL-Dominated',
    };
  });

  return {
    feeTierBps,
    windowHours,
    startPrice,
    endPrice,
    minPrice: Number.isFinite(minPrice) ? minPrice : startPrice,
    maxPrice: Number.isFinite(maxPrice) ? maxPrice : startPrice,
    priceReturnPct,
    realizedHourlyVolPct,
    annualizedVolPct,
    fullRangeIlPct,
    estFullRangeFeeAprPct,
    scenarios,
  };
}
