import { describe, expect, it } from 'vitest';
import type { OhlcvCandle, PoolSummary, PoolTrade, SplMintAudit } from '../../../shared/types.js';
import { analyzeWashTrade } from './washTrade.js';
import { analyzeLpCarry, constantProductIlPct } from './lpCarry.js';
import { interpolateMaxClipUsd } from './execution.js';
import { runBacktestSuite } from './backtest.js';
import { computeTailScore } from './tailScore.js';
import { hydratePoolResource } from '../clients/coingecko.js';

describe('TailScope Quantitative Forensics Engine', () => {
  it('computes exact Constant-Product Impermanent Loss for standard price ratios', () => {
    // At r = 1 (unchanged), IL = 0%
    expect(constantProductIlPct(1)).toBeCloseTo(0, 6);
    // At r = 2 (2x price), exact IL = 2*sqrt(2)/3 - 1 = -5.7190958%
    expect(constantProductIlPct(2)).toBeCloseTo(5.7191, 3);
    // At r = 4 (4x price), exact IL = 2*2/5 - 1 = -20.0%
    expect(constantProductIlPct(4)).toBeCloseTo(20.0, 4);
    // Symmetry: r = 0.5 has identical IL to r = 2
    expect(constantProductIlPct(0.5)).toBeCloseTo(constantProductIlPct(2), 6);
  });

  it('analyzes LP carry scenarios and identifies IL-dominated vs positive carry regimes', () => {
    const baseTs = 1796000000;
    // Steady sideways pool with high fee volume -> Positive Carry
    const calmCandles: OhlcvCandle[] = Array.from({ length: 48 }, (_, i) => ({
      timestamp: baseTs + i * 3600,
      open: 1.0,
      high: 1.03,
      low: 0.97,
      close: 1.0 + Math.sin(i / 4) * 0.02,
      volumeUsd: 15_000,
    }));
    const calm = analyzeLpCarry(calmCandles, 500_000, 100_000, 30);
    const calmFull = calm.scenarios.find((s) => s.rangePct === null);
    expect(calmFull).toBeDefined();
    expect(calmFull!.estFeeAprPct).toBeGreaterThan(500);
    expect(calmFull!.verdict).toBe('Positive Carry');

    // Extreme 3.5x trending pool with tiny volume -> IL-Dominated
    const wildCandles: OhlcvCandle[] = Array.from({ length: 48 }, (_, i) => {
      const p = 1.0 * Math.pow(3.5, i / 47);
      return {
        timestamp: baseTs + i * 3600,
        open: p,
        high: p * 1.02,
        low: p * 0.98,
        close: p,
        volumeUsd: 50,
      };
    });
    const wild = analyzeLpCarry(wildCandles, 500, 100_000, 30);
    const wildFull = wild.scenarios.find((s) => s.rangePct === null);
    expect(wildFull!.realizedIlPct).toBeGreaterThan(15);
    expect(wildFull!.verdict).toBe('IL-Dominated');
  });

  it('detects round-trip wash trading and wallet concentration accurately', () => {
    const t0 = 1796100000;
    const washTrades: PoolTrade[] = [
      // Wash wallet A ping-ponging $10k buys and sells within 60s
      { txHash: '1', timestamp: t0, side: 'buy', volumeUsd: 10_000, priceUsd: 1, wallet: 'WashBotA' },
      { txHash: '2', timestamp: t0 + 30, side: 'sell', volumeUsd: 9_800, priceUsd: 1, wallet: 'WashBotA' },
      { txHash: '3', timestamp: t0 + 60, side: 'buy', volumeUsd: 10_200, priceUsd: 1, wallet: 'WashBotA' },
      { txHash: '4', timestamp: t0 + 90, side: 'sell', volumeUsd: 10_000, priceUsd: 1, wallet: 'WashBotA' },
      // Organic traders
      { txHash: '5', timestamp: t0 + 120, side: 'buy', volumeUsd: 400, priceUsd: 1, wallet: 'Organic1' },
      { txHash: '6', timestamp: t0 + 240, side: 'sell', volumeUsd: 350, priceUsd: 1, wallet: 'Organic2' },
    ];

    const res = analyzeWashTrade(washTrades);
    expect(res.washWalletCount).toBe(1);
    expect(res.washVolumePct).toBeGreaterThan(90);
    expect(res.verdict).toBe('Wash-Elevated');
    expect(res.topWallets[0].wallet).toBe('WashBotA');
    expect(res.topWallets[0].isWashSuspect).toBe(true);
  });

  it('classifies broad one-sided organic orderflow without false wash flags', () => {
    const t0 = 1796100000;
    const organic: PoolTrade[] = Array.from({ length: 24 }, (_, i) => ({
      txHash: `tx_${i}`,
      timestamp: t0 + i * 45,
      side: i % 3 === 0 ? 'sell' : 'buy',
      volumeUsd: 250 + i * 20,
      priceUsd: 2.5,
      wallet: `UserWallet_${i}`,
    }));
    const res = analyzeWashTrade(organic);
    expect(res.uniqueWallets).toBe(24);
    expect(res.washWalletCount).toBe(0);
    expect(res.washVolumePct).toBe(0);
    expect(res.verdict).toBe('Organic');
    expect(res.ofi).toBeGreaterThan(0);
  });

  it('interpolates executable max clip size across Jupiter slippage curve', () => {
    const clips = [
      {
        sizeUsd: 100,
        buyImpactBps: 5,
        sellImpactBps: 5,
        roundTripCostBps: 20,
        effectiveBuyPriceUsd: 1,
        routeHops: 1,
        routeLabels: ['Raydium'],
        theoreticalCpImpactBps: 2,
        phantomRatio: 2.5,
        executable: true,
      },
      {
        sizeUsd: 1000,
        buyImpactBps: 40,
        sellImpactBps: 42,
        roundTripCostBps: 90,
        effectiveBuyPriceUsd: 1.004,
        routeHops: 1,
        routeLabels: ['Raydium'],
        theoreticalCpImpactBps: 20,
        phantomRatio: 2.0,
        executable: true,
      },
      {
        sizeUsd: 5000,
        buyImpactBps: 240,
        sellImpactBps: null,
        roundTripCostBps: null,
        effectiveBuyPriceUsd: 1.024,
        routeHops: 2,
        routeLabels: ['Raydium', 'Orca'],
        theoreticalCpImpactBps: 100,
        phantomRatio: 2.4,
        executable: true,
      },
    ];
    // At 140 bps (halfway between 40 and 240), size should be 1000 + 0.5*(4000) = 3000
    expect(interpolateMaxClipUsd(clips, 140)).toBe(3000);
    expect(interpolateMaxClipUsd(clips, 200)).toBe(4200);
  });

  it('runs fee- and slippage-aware strategy backtests without NaN outputs', () => {
    const t0 = 1796000000;
    const candles: OhlcvCandle[] = Array.from({ length: 60 }, (_, i) => {
      const price = 10 * (1 + 0.12 * Math.sin(i / 5) + i * 0.002);
      return {
        timestamp: t0 + i * 3600,
        open: price * 0.995,
        high: price * 1.02,
        low: price * 0.98,
        close: price,
        volumeUsd: 5000 + (i % 7) * 1500,
      };
    });
    const suite = runBacktestSuite(candles, 30, 25);
    for (const key of ['vwap-reversion', 'ema-crossover', 'vol-breakout'] as const) {
      const r = suite[key];
      expect(Number.isFinite(r.netReturnPct)).toBe(true);
      expect(Number.isFinite(r.maxDrawdownPct)).toBe(true);
      expect(Number.isFinite(r.sharpeRatio)).toBe(true);
      expect(r.equityCurve.length).toBe(60);
    }
  });

  it('penalizes active SPL mint/freeze/permanent-delegate authorities in TailScore', () => {
    const basePool: PoolSummary = {
      poolAddress: 'PoolAddr1111111111111111111111111111111111',
      name: 'TEST / SOL',
      dexId: 'raydium',
      dexName: 'Raydium',
      baseSymbol: 'TEST',
      baseName: 'Test Token',
      baseMint: 'MintAddr1111111111111111111111111111111111',
      baseImageUrl: null,
      quoteSymbol: 'SOL',
      quoteMint: 'So11111111111111111111111111111111111111112',
      priceUsd: 1.5,
      priceChange5m: 0.5,
      priceChange1h: 1.2,
      priceChange6h: 3.1,
      priceChange24h: 8.0,
      volume24hUsd: 400_000,
      volume1hUsd: 25_000,
      reserveUsd: 250_000,
      fdvUsd: 2_500_000,
      marketCapUsd: 2_500_000,
      volToTvl: 1.6,
      txBuys24h: 300,
      txSells24h: 280,
      buyers24h: 180,
      sellers24h: 170,
      orderflowSkew24h: 0.03,
      poolCreatedAt: new Date(Date.now() - 45 * 86400 * 1000).toISOString(),
      ageHours: 45 * 24,
      quickScore: 80,
      lensTag: 'trending',
    };

    const cleanAudit: SplMintAudit = {
      mint: basePool.baseMint,
      tokenProgram: 'SPL Token',
      decimals: 6,
      supplyUi: 1_000_000,
      mintAuthorityActive: false,
      mintAuthority: null,
      freezeAuthorityActive: false,
      freezeAuthority: null,
      permanentDelegateActive: false,
      transferFeeBps: null,
      nonTransferable: false,
      extensions: [],
      rpcSlot: 476000000,
      topHoldersTop10Pct: 22,
      source: 'solana-rpc',
      flags: [],
    };

    const riskyAudit: SplMintAudit = {
      ...cleanAudit,
      tokenProgram: 'Token-2022',
      mintAuthorityActive: true,
      mintAuthority: 'Admin111',
      freezeAuthorityActive: true,
      freezeAuthority: 'Admin111',
      permanentDelegateActive: true,
      transferFeeBps: 500,
      flags: ['Mint authority active', 'Permanent Delegate active'],
    };

    const dummyExec = {
      spotPriceUsd: 1.5,
      jupiterMidPriceUsd: 1.5,
      spotVsJupiterBps: 2,
      reserveUsd: 250_000,
      clips: [
        {
          sizeUsd: 1000,
          buyImpactBps: 15,
          sellImpactBps: 15,
          roundTripCostBps: 35,
          effectiveBuyPriceUsd: 1.502,
          routeHops: 1,
          routeLabels: ['Raydium'],
          theoreticalCpImpactBps: 20,
          phantomRatio: 0.75,
          executable: true,
        },
        {
          sizeUsd: 5000,
          buyImpactBps: 45,
          sellImpactBps: null,
          roundTripCostBps: null,
          effectiveBuyPriceUsd: 1.507,
          routeHops: 1,
          routeLabels: ['Raydium'],
          theoreticalCpImpactBps: 100,
          phantomRatio: 0.45,
          executable: true,
        },
      ],
      maxClipAt100BpsUsd: 11_000,
      maxClipAt200BpsUsd: 22_000,
      maxClipAt500BpsUsd: 40_000,
      effectiveDepthRatio: 0.088,
      verdict: 'Deep Executable' as const,
    };

    const dummyWash = analyzeWashTrade(
      Array.from({ length: 45 }, (_, i) => ({
        txHash: `h${i}`,
        timestamp: 1796100000 + i * 30,
        side: i % 2 === 0 ? 'buy' : 'sell',
        volumeUsd: 500,
        priceUsd: 1.5,
        wallet: `W${i}`,
      }))
    );

    const dummyLp = analyzeLpCarry(
      Array.from({ length: 24 }, (_, i) => ({
        timestamp: 1796000000 + i * 3600,
        open: 1.5,
        high: 1.53,
        low: 1.48,
        close: 1.5 + (i % 3) * 0.01,
        volumeUsd: 12_000,
      })),
      400_000,
      250_000,
      30
    );

    const safeScore = computeTailScore({
      pool: basePool,
      execution: dummyExec,
      washTrade: dummyWash,
      splAudit: cleanAudit,
      lpCarry: dummyLp,
    });
    const riskyScore = computeTailScore({
      pool: basePool,
      execution: dummyExec,
      washTrade: dummyWash,
      splAudit: riskyAudit,
      lpCarry: dummyLp,
    });

    expect(safeScore.pillars.onchainSafety).toBe(25);
    expect(riskyScore.pillars.onchainSafety).toBeLessThanOrEqual(5);
    expect(safeScore.total).toBeGreaterThan(riskyScore.total + 15);
    expect(riskyScore.redFlags.some((f) => f.includes('Permanent Delegate'))).toBe(true);
  });

  it('hydrates GeckoTerminal / CoinGecko JSON:API pool resources cleanly', () => {
    const hydrated = hydratePoolResource(
      {
        id: 'solana_PoolXYZ',
        type: 'pool',
        attributes: {
          address: 'PoolXYZ',
          name: 'NVDAx / USDC',
          base_token_price_usd: '138.42',
          reserve_in_usd: '850000',
          volume_usd: { h24: '420000', h1: '31000' },
          price_change_percentage: { m5: '0.1', h1: '0.4', h6: '1.2', h24: '2.5' },
          transactions: { h24: { buys: 140, sells: 110, buyers: 85, sellers: 70 } },
          pool_created_at: '2026-08-01T00:00:00Z',
        },
        relationships: {
          base_token: { data: { id: 'solana_MintNVDAx', type: 'token' } },
          quote_token: { data: { id: 'solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', type: 'token' } },
          dex: { data: { id: 'raydium-clmm', type: 'dex' } },
        },
      },
      [
        {
          id: 'solana_MintNVDAx',
          type: 'token',
          attributes: { address: 'MintNVDAx', symbol: 'NVDAx', name: 'NVIDIA xStock', image_url: null },
        },
        {
          id: 'raydium-clmm',
          type: 'dex',
          attributes: { name: 'Raydium (CLMM)' },
        },
      ],
      'rwa'
    );

    expect(hydrated.baseSymbol).toBe('NVDAx');
    expect(hydrated.baseMint).toBe('MintNVDAx');
    expect(hydrated.dexName).toBe('Raydium (CLMM)');
    expect(hydrated.reserveUsd).toBe(850_000);
    expect(hydrated.volToTvl).toBeCloseTo(420_000 / 850_000, 4);
    expect(hydrated.lensTag).toBe('rwa');
  });
});
