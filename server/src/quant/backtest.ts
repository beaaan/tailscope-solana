import type {
  BacktestEquityPoint,
  BacktestResult,
  BacktestStrategyId,
  OhlcvCandle,
} from '../../../shared/types.js';

function computeEma(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i === 0) out.push(values[0]);
    else out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function runSingleBacktest(
  candles: OhlcvCandle[],
  strategyId: BacktestStrategyId,
  strategyName: string,
  feeBps: number,
  slippageBps: number
): BacktestResult {
  if (candles.length < 10) {
    return {
      strategyId,
      strategyName,
      feeBps,
      slippageBps,
      trades: 0,
      winRatePct: 0,
      netReturnPct: 0,
      buyHoldReturnPct: 0,
      excessReturnPct: 0,
      maxDrawdownPct: 0,
      sharpeRatio: 0,
      equityCurve: candles.map((c) => ({
        timestamp: c.timestamp,
        strategyEquity: 100,
        buyHoldEquity: 100,
        price: c.close,
      })),
    };
  }

  const closes = candles.map((c) => c.close);
  const emaFast = computeEma(closes, 6);
  const emaSlow = computeEma(closes, 18);
  const totalCostFrac = (feeBps + slippageBps) / 10_000;

  let equity = 100;
  let inPosition = false;
  let entryPrice = 0;
  let trades = 0;
  let wins = 0;

  const basePrice = candles[0].close;
  const equityCurve: BacktestEquityPoint[] = [];
  const stepReturns: number[] = [];
  let peakEquity = 100;
  let maxDrawdownPct = 0;
  let prevEquity = 100;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];

    // Rolling 12h VWAP
    let vwap = c.close;
    let avgVol = c.volumeUsd;
    let rollHigh = c.high;
    let rollLow = c.low;
    if (i >= 1) {
      const start = Math.max(0, i - 12);
      let pvSum = 0;
      let vSum = 0;
      rollHigh = -Infinity;
      rollLow = Infinity;
      for (let j = start; j < i; j++) {
        const typ = (candles[j].high + candles[j].low + candles[j].close) / 3;
        const w = Math.max(1, candles[j].volumeUsd);
        pvSum += typ * w;
        vSum += w;
        rollHigh = Math.max(rollHigh, candles[j].high);
        rollLow = Math.min(rollLow, candles[j].low);
      }
      if (vSum > 0) vwap = pvSum / vSum;
      avgVol = vSum / Math.max(1, i - start);
    }

    // Mark-to-market update if in position
    if (inPosition && i > 0 && candles[i - 1].close > 0) {
      const stepRet = c.close / candles[i - 1].close - 1;
      equity *= 1 + stepRet;
    }

    // Evaluate entry / exit signals after warmup
    if (i >= 12) {
      let wantLong = inPosition;
      if (strategyId === 'vwap-reversion') {
        if (!inPosition && c.close <= vwap * 0.985) wantLong = true;
        else if (inPosition && (c.close >= vwap * 1.005 || c.close <= entryPrice * 0.94)) {
          wantLong = false;
        }
      } else if (strategyId === 'ema-crossover') {
        wantLong = emaFast[i] > emaSlow[i];
      } else if (strategyId === 'vol-breakout') {
        if (!inPosition && c.close > rollHigh && c.volumeUsd >= avgVol * 1.15) wantLong = true;
        else if (inPosition && c.close < rollLow) wantLong = false;
      }

      if (wantLong && !inPosition) {
        inPosition = true;
        entryPrice = c.close;
        equity *= 1 - totalCostFrac;
      } else if (!wantLong && inPosition) {
        inPosition = false;
        equity *= 1 - totalCostFrac;
        trades += 1;
        const tradeRet = entryPrice > 0 ? (c.close / entryPrice) * (1 - 2 * totalCostFrac) - 1 : 0;
        if (tradeRet > 0) wins += 1;
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;

    if (i > 0 && prevEquity > 0) {
      stepReturns.push(equity / prevEquity - 1);
    }
    prevEquity = equity;

    equityCurve.push({
      timestamp: c.timestamp,
      strategyEquity: Number(equity.toFixed(2)),
      buyHoldEquity: Number((basePrice > 0 ? (c.close / basePrice) * 100 : 100).toFixed(2)),
      price: c.close,
    });
  }

  // Close open position at end for win-rate accounting
  if (inPosition) {
    const lastClose = candles[candles.length - 1].close;
    trades += 1;
    const tradeRet = entryPrice > 0 ? (lastClose / entryPrice) * (1 - 2 * totalCostFrac) - 1 : 0;
    if (tradeRet > 0) wins += 1;
  }

  const buyHoldReturnPct =
    basePrice > 0 ? ((candles[candles.length - 1].close - basePrice) / basePrice) * 100 : 0;
  const netReturnPct = equity - 100;

  const meanStep =
    stepReturns.length > 0 ? stepReturns.reduce((s, r) => s + r, 0) / stepReturns.length : 0;
  const stdStep =
    stepReturns.length > 1
      ? Math.sqrt(
          stepReturns.reduce((s, r) => s + (r - meanStep) ** 2, 0) / (stepReturns.length - 1)
        )
      : 0;
  const sharpeRatio = stdStep > 1e-8 ? (meanStep / stdStep) * Math.sqrt(24 * 365) : 0;

  return {
    strategyId,
    strategyName,
    feeBps,
    slippageBps,
    trades,
    winRatePct: trades > 0 ? Number(((wins / trades) * 100).toFixed(1)) : 0,
    netReturnPct: Number(netReturnPct.toFixed(2)),
    buyHoldReturnPct: Number(buyHoldReturnPct.toFixed(2)),
    excessReturnPct: Number((netReturnPct - buyHoldReturnPct).toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio: Number(Math.max(-15, Math.min(15, sharpeRatio)).toFixed(2)),
    equityCurve,
  };
}

export function runBacktestSuite(
  candles: OhlcvCandle[],
  feeBps = 30,
  slippageBps = 25
): Record<BacktestStrategyId, BacktestResult> {
  return {
    'vwap-reversion': runSingleBacktest(
      candles,
      'vwap-reversion',
      'VWAP Mean-Reversion',
      feeBps,
      slippageBps
    ),
    'ema-crossover': runSingleBacktest(
      candles,
      'ema-crossover',
      'EMA (6/18) Trend',
      feeBps,
      slippageBps
    ),
    'vol-breakout': runSingleBacktest(
      candles,
      'vol-breakout',
      'Volume Breakout',
      feeBps,
      slippageBps
    ),
  };
}
