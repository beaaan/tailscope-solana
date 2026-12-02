import type { ExecutionAnalysis, SlippageQuotePoint } from '../../../shared/types.js';
import type { JupiterQuoteClient } from '../clients/jupiter.js';
import { USDC_MINT } from '../clients/jupiter.js';

export const DEFAULT_CLIP_SIZES_USD = [100, 1000, 5000, 25000];

export function interpolateMaxClipUsd(
  clips: SlippageQuotePoint[],
  thresholdBps: number
): number {
  const valid = clips
    .filter((c) => c.executable && c.buyImpactBps !== null)
    .sort((a, b) => a.sizeUsd - b.sizeUsd);

  if (valid.length === 0) return 0;
  if ((valid[0].buyImpactBps as number) > thresholdBps) {
    // Scale down linearly below smallest clip
    const impact = valid[0].buyImpactBps as number;
    return impact > 0 ? Math.round((valid[0].sizeUsd * thresholdBps) / impact) : 0;
  }

  let lastBelow = valid[0];
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    const curImp = cur.buyImpactBps as number;
    const prevImp = lastBelow.buyImpactBps as number;
    if (curImp > thresholdBps) {
      const span = curImp - prevImp;
      if (span <= 0) return lastBelow.sizeUsd;
      const frac = (thresholdBps - prevImp) / span;
      return Math.round(lastBelow.sizeUsd + frac * (cur.sizeUsd - lastBelow.sizeUsd));
    }
    lastBelow = cur;
  }

  // Even largest clip stayed below threshold; extrapolate conservatively capped at 4x largest clip
  const top = valid[valid.length - 1];
  const topImp = top.buyImpactBps as number;
  if (topImp <= 1) return top.sizeUsd * 4;
  return Math.min(top.sizeUsd * 4, Math.round((top.sizeUsd * thresholdBps) / topImp));
}

export async function analyzeExecutionDepth(params: {
  baseMint: string;
  baseDecimals: number | null;
  spotPriceUsd: number;
  reserveUsd: number;
  jupiter: JupiterQuoteClient;
  clipSizesUsd?: number[];
}): Promise<ExecutionAnalysis> {
  const {
    baseMint,
    baseDecimals,
    spotPriceUsd,
    reserveUsd,
    jupiter,
    clipSizesUsd = DEFAULT_CLIP_SIZES_USD,
  } = params;

  const clips: SlippageQuotePoint[] = [];
  let jupiterMidPriceUsd: number | null = null;

  // If the base token itself is USDC, short-circuit cleanly
  if (baseMint === USDC_MINT) {
    for (const sizeUsd of clipSizesUsd) {
      clips.push({
        sizeUsd,
        buyImpactBps: 0,
        sellImpactBps: 0,
        roundTripCostBps: 0,
        effectiveBuyPriceUsd: 1,
        routeHops: 0,
        routeLabels: ['Native USDC'],
        theoreticalCpImpactBps: 0,
        phantomRatio: 1,
        executable: true,
      });
    }
    return {
      spotPriceUsd: 1,
      jupiterMidPriceUsd: 1,
      spotVsJupiterBps: 0,
      reserveUsd,
      clips,
      maxClipAt100BpsUsd: 100_000,
      maxClipAt200BpsUsd: 100_000,
      maxClipAt500BpsUsd: 100_000,
      effectiveDepthRatio: 1,
      verdict: 'Deep Executable',
    };
  }

  for (const sizeUsd of clipSizesUsd) {
    const usdcAtomic = String(Math.round(sizeUsd * 1_000_000)); // USDC has 6 decimals
    const theoreticalCpImpactBps =
      reserveUsd > 0 ? Math.min(10_000, (sizeUsd / (2 * reserveUsd)) * 10_000) : 10_000;

    const buyQuote = await jupiter.getQuote(USDC_MINT, baseMint, usdcAtomic, 300);

    if (!buyQuote) {
      clips.push({
        sizeUsd,
        buyImpactBps: null,
        sellImpactBps: null,
        roundTripCostBps: null,
        effectiveBuyPriceUsd: null,
        routeHops: 0,
        routeLabels: [],
        theoreticalCpImpactBps,
        phantomRatio: null,
        executable: false,
        error: 'No Jupiter route at this size',
      });
      continue;
    }

    const buyImpactBps = Math.max(0, Math.abs(Number(buyQuote.priceImpactPct || 0)) * 10_000);
    const routeLabels = [
      ...new Set(
        (buyQuote.routePlan ?? [])
          .map((r) => r.swapInfo?.label)
          .filter((l): l is string => Boolean(l))
      ),
    ];

    let effectiveBuyPriceUsd: number | null = null;
    if (baseDecimals !== null && Number(buyQuote.outAmount) > 0) {
      const tokensOut = Number(buyQuote.outAmount) / Math.pow(10, baseDecimals);
      if (tokensOut > 0) {
        effectiveBuyPriceUsd = sizeUsd / tokensOut;
        if (sizeUsd === clipSizesUsd[0]) {
          jupiterMidPriceUsd = effectiveBuyPriceUsd;
        }
      }
    }

    // Measure round-trip sell quote on $100 and $1,000 clips to detect honeypots / transfer fees / asymmetric spread
    let sellImpactBps: number | null = null;
    let roundTripCostBps: number | null = null;
    if (sizeUsd <= 1000 && Number(buyQuote.outAmount) > 0) {
      const sellQuote = await jupiter.getQuote(baseMint, USDC_MINT, buyQuote.outAmount, 300);
      if (sellQuote && Number(sellQuote.outAmount) > 0) {
        sellImpactBps = Math.max(0, Math.abs(Number(sellQuote.priceImpactPct || 0)) * 10_000);
        const usdcBack = Number(sellQuote.outAmount) / 1_000_000;
        roundTripCostBps = Math.max(0, ((sizeUsd - usdcBack) / sizeUsd) * 10_000);
      }
    }

    const phantomRatio =
      theoreticalCpImpactBps > 0.5
        ? Number((buyImpactBps / theoreticalCpImpactBps).toFixed(2))
        : null;

    clips.push({
      sizeUsd,
      buyImpactBps: Number(buyImpactBps.toFixed(1)),
      sellImpactBps: sellImpactBps !== null ? Number(sellImpactBps.toFixed(1)) : null,
      roundTripCostBps: roundTripCostBps !== null ? Number(roundTripCostBps.toFixed(1)) : null,
      effectiveBuyPriceUsd,
      routeHops: (buyQuote.routePlan ?? []).length,
      routeLabels,
      theoreticalCpImpactBps: Number(theoreticalCpImpactBps.toFixed(1)),
      phantomRatio,
      executable: true,
    });
  }

  const maxClipAt100BpsUsd = interpolateMaxClipUsd(clips, 100);
  const maxClipAt200BpsUsd = interpolateMaxClipUsd(clips, 200);
  const maxClipAt500BpsUsd = interpolateMaxClipUsd(clips, 500);
  const effectiveDepthRatio =
    reserveUsd > 0 ? Math.min(1, maxClipAt200BpsUsd / reserveUsd) : 0;

  const spotVsJupiterBps =
    spotPriceUsd > 0 && jupiterMidPriceUsd !== null
      ? Number((((jupiterMidPriceUsd - spotPriceUsd) / spotPriceUsd) * 10_000).toFixed(1))
      : null;

  const clip5k = clips.find((c) => c.sizeUsd === 5000);
  let verdict: ExecutionAnalysis['verdict'] = 'Thin Depth';
  if (clip5k?.executable && (clip5k.buyImpactBps ?? 9999) <= 150) {
    verdict = 'Deep Executable';
  } else if (
    !clips.some((c) => c.executable) ||
    (clip5k?.buyImpactBps ?? 9999) > 600 ||
    effectiveDepthRatio < 0.015
  ) {
    verdict = 'Phantom / Illiquid';
  }

  return {
    spotPriceUsd,
    jupiterMidPriceUsd,
    spotVsJupiterBps,
    reserveUsd,
    clips,
    maxClipAt100BpsUsd,
    maxClipAt200BpsUsd,
    maxClipAt500BpsUsd,
    effectiveDepthRatio,
    verdict,
  };
}
