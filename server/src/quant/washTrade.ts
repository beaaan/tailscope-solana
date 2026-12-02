import type { PoolTrade, WalletConcentrationRow, WashTradeMetrics } from '../../../shared/types.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export function analyzeWashTrade(trades: PoolTrade[]): WashTradeMetrics {
  if (trades.length === 0) {
    return {
      tradeCount: 0,
      uniqueWallets: 0,
      totalVolumeUsd: 0,
      buyVolumeUsd: 0,
      sellVolumeUsd: 0,
      ofi: 0,
      walletHhi: 0,
      top3SharePct: 0,
      washWalletCount: 0,
      washVolumePct: 0,
      burstTradePct: 0,
      medianTradeUsd: 0,
      p90TradeUsd: 0,
      verdict: 'Organic',
      topWallets: [],
    };
  }

  let totalVolumeUsd = 0;
  let buyVolumeUsd = 0;
  let sellVolumeUsd = 0;

  const byWallet = new Map<
    string,
    {
      trades: PoolTrade[];
      buyUsd: number;
      sellUsd: number;
      totalUsd: number;
    }
  >();

  for (const t of trades) {
    totalVolumeUsd += t.volumeUsd;
    if (t.side === 'buy') buyVolumeUsd += t.volumeUsd;
    else sellVolumeUsd += t.volumeUsd;

    const entry = byWallet.get(t.wallet) ?? {
      trades: [],
      buyUsd: 0,
      sellUsd: 0,
      totalUsd: 0,
    };
    entry.trades.push(t);
    if (t.side === 'buy') entry.buyUsd += t.volumeUsd;
    else entry.sellUsd += t.volumeUsd;
    entry.totalUsd += t.volumeUsd;
    byWallet.set(t.wallet, entry);
  }

  const ofi = totalVolumeUsd > 0 ? (buyVolumeUsd - sellVolumeUsd) / totalVolumeUsd : 0;

  // Compute HHI & wash-trade suspects
  let walletHhi = 0;
  let washWalletCount = 0;
  let washVolumeUsd = 0;

  const walletRows: WalletConcentrationRow[] = [];

  for (const [wallet, info] of byWallet.entries()) {
    const share = totalVolumeUsd > 0 ? info.totalUsd / totalVolumeUsd : 0;
    walletHhi += share * share;

    // Detect round-trip wash behavior: same wallet both buys and sells within 15 min
    // with matched notional ratio >= 0.70
    let isWashSuspect = false;
    if (info.buyUsd > 0 && info.sellUsd > 0 && info.trades.length >= 2) {
      const sortedW = [...info.trades].sort((a, b) => a.timestamp - b.timestamp);
      let hasCloseOpposite = false;
      for (let i = 1; i < sortedW.length; i++) {
        if (
          sortedW[i].side !== sortedW[i - 1].side &&
          sortedW[i].timestamp - sortedW[i - 1].timestamp <= 900
        ) {
          hasCloseOpposite = true;
          break;
        }
      }
      const balanceRatio = Math.min(info.buyUsd, info.sellUsd) / Math.max(info.buyUsd, info.sellUsd);
      if (hasCloseOpposite && balanceRatio >= 0.7) {
        isWashSuspect = true;
        washWalletCount += 1;
        washVolumeUsd += Math.min(info.totalUsd, 2 * Math.min(info.buyUsd, info.sellUsd));
      }
    }

    walletRows.push({
      wallet,
      trades: info.trades.length,
      buyUsd: info.buyUsd,
      sellUsd: info.sellUsd,
      totalUsd: info.totalUsd,
      sharePct: share * 100,
      isWashSuspect,
    });
  }

  walletRows.sort((a, b) => b.totalUsd - a.totalUsd);
  const top3SharePct = walletRows.slice(0, 3).reduce((s, r) => s + r.sharePct, 0);
  const washVolumePct = totalVolumeUsd > 0 ? Math.min(100, (washVolumeUsd / totalVolumeUsd) * 100) : 0;

  // Burstiness: consecutive trades <= 2s apart involving repeat wallets (>=3 trades)
  const chrono = [...trades].sort((a, b) => a.timestamp - b.timestamp);
  let burstCount = 0;
  for (let i = 1; i < chrono.length; i++) {
    const dt = chrono[i].timestamp - chrono[i - 1].timestamp;
    const repeatWallet = (byWallet.get(chrono[i].wallet)?.trades.length ?? 0) >= 3;
    if (dt <= 2 && repeatWallet) {
      burstCount += 1;
    }
  }
  const burstTradePct = chrono.length > 1 ? (burstCount / (chrono.length - 1)) * 100 : 0;

  const sizes = trades.map((t) => t.volumeUsd).sort((a, b) => a - b);
  const medianTradeUsd = percentile(sizes, 0.5);
  const p90TradeUsd = percentile(sizes, 0.9);

  let verdict: WashTradeMetrics['verdict'] = 'Organic';
  if (washVolumePct >= 28 || (walletHhi >= 0.25 && washVolumePct >= 15)) {
    verdict = 'Wash-Elevated';
  } else if (top3SharePct >= 55 || walletHhi >= 0.16) {
    verdict = 'Concentrated';
  }

  return {
    tradeCount: trades.length,
    uniqueWallets: byWallet.size,
    totalVolumeUsd,
    buyVolumeUsd,
    sellVolumeUsd,
    ofi,
    walletHhi,
    top3SharePct,
    washWalletCount,
    washVolumePct,
    burstTradePct,
    medianTradeUsd,
    p90TradeUsd,
    verdict,
    topWallets: walletRows.slice(0, 8),
  };
}
