import type {
  ExecutionAnalysis,
  LpCarryAnalysis,
  PoolSummary,
  SplMintAudit,
  TailScoreBreakdown,
  WashTradeMetrics,
} from '../../../shared/types.js';

export function computeTailScore(params: {
  pool: PoolSummary;
  execution: ExecutionAnalysis;
  washTrade: WashTradeMetrics;
  splAudit: SplMintAudit;
  lpCarry: LpCarryAnalysis;
}): TailScoreBreakdown {
  const { pool, execution, washTrade, splAudit, lpCarry } = params;
  const redFlags: string[] = [];
  const greenChecks: string[] = [];

  // 1. Liquidity & Executable Depth (0-25)
  let liquidityDepth = 0;
  if (pool.reserveUsd >= 500_000) liquidityDepth += 10;
  else if (pool.reserveUsd >= 100_000) liquidityDepth += 8;
  else if (pool.reserveUsd >= 25_000) liquidityDepth += 5;
  else if (pool.reserveUsd >= 10_000) liquidityDepth += 2;
  else redFlags.push(`Thin pool reserve ($${Math.round(pool.reserveUsd).toLocaleString()})`);

  const clip5k = execution.clips.find((c) => c.sizeUsd === 5000);
  if (clip5k?.executable && clip5k.buyImpactBps !== null) {
    if (clip5k.buyImpactBps <= 50) {
      liquidityDepth += 15;
      greenChecks.push(`$5k Jupiter impact is tight (${clip5k.buyImpactBps} bps)`);
    } else if (clip5k.buyImpactBps <= 150) {
      liquidityDepth += 12;
      greenChecks.push(`$5k executable impact within 1.5% (${clip5k.buyImpactBps} bps)`);
    } else if (clip5k.buyImpactBps <= 400) {
      liquidityDepth += 7;
    } else {
      liquidityDepth += 2;
      redFlags.push(`Severe $5k execution impact (${clip5k.buyImpactBps} bps)`);
    }
  } else {
    redFlags.push('No executable Jupiter route at $5,000 clip size');
  }

  const clip1k = execution.clips.find((c) => c.sizeUsd === 1000);
  if (clip1k?.roundTripCostBps !== null && clip1k && clip1k.roundTripCostBps > 500) {
    liquidityDepth = Math.max(0, liquidityDepth - 5);
    redFlags.push(`High $1k round-trip spread/tax (${clip1k.roundTripCostBps} bps)`);
  }

  // 2. Orderflow & Wash-Trade Hygiene (0-25)
  let orderflowHygiene = 25;
  if (washTrade.tradeCount < 10) {
    orderflowHygiene -= 8;
    redFlags.push(`Low recent trade sample (${washTrade.tradeCount} swaps)`);
  } else if (washTrade.uniqueWallets >= 40) {
    greenChecks.push(`Broad trader base (${washTrade.uniqueWallets} unique wallets in recent tape)`);
  }

  if (washTrade.washVolumePct >= 35) {
    orderflowHygiene -= 12;
    redFlags.push(`Elevated round-trip wash volume (${washTrade.washVolumePct.toFixed(1)}%)`);
  } else if (washTrade.washVolumePct >= 18) {
    orderflowHygiene -= 6;
  } else if (washTrade.tradeCount >= 15) {
    greenChecks.push(`Low round-trip wash ratio (${washTrade.washVolumePct.toFixed(1)}%)`);
  }

  if (washTrade.top3SharePct >= 65) {
    orderflowHygiene -= 7;
    redFlags.push(`Top 3 wallets account for ${washTrade.top3SharePct.toFixed(0)}% of recent volume`);
  } else if (washTrade.top3SharePct >= 45) {
    orderflowHygiene -= 3;
  }

  if (pool.volToTvl > 45) {
    orderflowHygiene -= 4;
    redFlags.push(`Extreme Vol/TVL turnover (${pool.volToTvl.toFixed(1)}x)`);
  }
  orderflowHygiene = Math.max(0, Math.min(25, orderflowHygiene));

  // 3. Onchain SPL / Token-2022 Safety (0-25)
  let onchainSafety = 25;
  if (splAudit.source === 'unavailable') {
    onchainSafety = 14;
  } else {
    if (splAudit.mintAuthorityActive === true) {
      onchainSafety -= 8;
      redFlags.push('SPL Mint Authority is active');
    } else if (splAudit.mintAuthorityActive === false) {
      greenChecks.push('Mint Authority revoked onchain');
    }

    if (splAudit.freezeAuthorityActive === true) {
      onchainSafety -= 7;
      redFlags.push('SPL Freeze Authority is active');
    } else if (splAudit.freezeAuthorityActive === false) {
      greenChecks.push('Freeze Authority revoked onchain');
    }

    if (splAudit.permanentDelegateActive) {
      onchainSafety -= 10;
      redFlags.push('Token-2022 Permanent Delegate active');
    }
    if (splAudit.transferFeeBps !== null && splAudit.transferFeeBps > 200) {
      onchainSafety -= 6;
      redFlags.push(`High Token-2022 Transfer Fee (${(splAudit.transferFeeBps / 100).toFixed(2)}%)`);
    }
    if (splAudit.nonTransferable) {
      onchainSafety -= 10;
      redFlags.push('Mint marked Non-Transferable');
    }
  }

  if (pool.ageHours !== null && pool.ageHours < 6) {
    onchainSafety = Math.max(0, onchainSafety - 5);
    redFlags.push(`Very young pool (${pool.ageHours.toFixed(1)}h old)`);
  } else if (pool.ageHours !== null && pool.ageHours >= 720) {
    greenChecks.push(`Seasoned pool (${Math.floor(pool.ageHours / 24)}d live)`);
  }
  onchainSafety = Math.max(0, Math.min(25, onchainSafety));

  // 4. LP Carry & Volatility Stability (0-25)
  let lpCarryStability = 18;
  if (lpCarry.annualizedVolPct > 280) {
    lpCarryStability -= 9;
    redFlags.push(`Extreme realized vol (${lpCarry.annualizedVolPct.toFixed(0)}% ann.)`);
  } else if (lpCarry.annualizedVolPct > 160) {
    lpCarryStability -= 4;
  } else if (lpCarry.annualizedVolPct > 0 && lpCarry.annualizedVolPct <= 110) {
    lpCarryStability += 4;
    greenChecks.push(`Controlled realized vol (${lpCarry.annualizedVolPct.toFixed(0)}% ann.)`);
  }

  const fullScenario = lpCarry.scenarios.find((s) => s.rangePct === null);
  if (fullScenario) {
    if (fullScenario.netCarryAprPct >= 20) {
      lpCarryStability += 5;
      greenChecks.push(`Positive full-range LP carry (+${fullScenario.netCarryAprPct.toFixed(0)}% APR)`);
    } else if (fullScenario.netCarryAprPct < -25) {
      lpCarryStability -= 5;
      redFlags.push(`LP carry is IL-dominated (${fullScenario.netCarryAprPct.toFixed(0)}% net APR)`);
    }
  }
  lpCarryStability = Math.max(0, Math.min(25, lpCarryStability));

  const total = Math.max(
    0,
    Math.min(100, liquidityDepth + orderflowHygiene + onchainSafety + lpCarryStability)
  );

  const grade: TailScoreBreakdown['grade'] =
    total >= 80 ? 'A' : total >= 65 ? 'B' : total >= 50 ? 'C' : total >= 35 ? 'D' : 'F';

  return {
    total,
    grade,
    pillars: {
      liquidityDepth,
      orderflowHygiene,
      onchainSafety,
      lpCarryStability,
    },
    redFlags: redFlags.slice(0, 6),
    greenChecks: greenChecks.slice(0, 6),
  };
}
