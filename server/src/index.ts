import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PoolForensicsReport, UniverseLens } from '../../shared/types.js';
import { CoinGeckoClient } from './clients/coingecko.js';
import { SolanaRpcClient } from './clients/solana.js';
import { JupiterQuoteClient, USDC_MINT } from './clients/jupiter.js';
import { SwrCache } from './clients/cache.js';
import { analyzeWashTrade } from './quant/washTrade.js';
import { analyzeLpCarry } from './quant/lpCarry.js';
import { analyzeExecutionDepth } from './quant/execution.js';
import { runBacktestSuite } from './quant/backtest.js';
import { computeTailScore } from './quant/tailScore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());

const cg = new CoinGeckoClient();
const solanaRpc = new SolanaRpcClient();
const jupiter = new JupiterQuoteClient();
const reportCache = new SwrCache();

const VALID_LENSES = new Set<UniverseLens>(['trending', 'new', 'volume', 'rwa']);

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'tailscope-solana',
    apiTier: cg.tier,
    solanaRpc: solanaRpc.endpointLabel,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/macro', async (_req, res) => {
  try {
    const macro = await cg.getMacroSnapshot();
    res.json(macro);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to fetch CoinGecko macro snapshot',
    });
  }
});

app.get('/api/universe', async (req, res) => {
  const rawLens = String(req.query.lens ?? 'trending').toLowerCase() as UniverseLens;
  const lens: UniverseLens = VALID_LENSES.has(rawLens) ? rawLens : 'trending';
  try {
    const pools = await cg.getUniverse(lens);
    res.json({
      lens,
      count: pools.length,
      apiTier: cg.tier,
      updatedAt: new Date().toISOString(),
      pools,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to fetch Solana pool universe',
    });
  }
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json({ query: '', pools: [] });
    return;
  }
  try {
    const pools = await cg.searchPools(q);
    res.json({
      query: q,
      count: pools.length,
      pools,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Pool search failed',
    });
  }
});

app.get('/api/pool/:poolAddress/forensics', async (req, res) => {
  const poolAddress = String(req.params.poolAddress ?? '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(poolAddress)) {
    res.status(400).json({ error: 'Invalid Solana pool address format' });
    return;
  }

  const feeTierBps = Math.max(
    1,
    Math.min(500, Number(req.query.feeTierBps ?? 30) || 30)
  );

  try {
    const report = await reportCache.getOrFetch<PoolForensicsReport>(
      `forensics:${poolAddress}:${feeTierBps}`,
      async () => {
        // 1. Fetch pool summary from CoinGecko / GeckoTerminal
        const pool = await cg.getPoolByAddress(poolAddress);

        // 2. Run Solana RPC mint inspection + Pro top holders in parallel with CoinGecko OHLCV & trades
        //    (CoinGecko client internally rate-limits sequential requests cleanly)
        const proHoldersPromise = pool.baseMint
          ? cg.getProTopHoldersPct(pool.baseMint)
          : Promise.resolve(null);

        const ohlcvPromise = cg.getPoolOhlcv(poolAddress, 72).catch(() => []);
        const tradesPromise = cg.getPoolTrades(poolAddress).catch(() => []);

        const proTop10 = await proHoldersPromise;
        const splAuditPromise = pool.baseMint
          ? solanaRpc.inspectMint(pool.baseMint, proTop10)
          : Promise.resolve({
              mint: '',
              tokenProgram: 'Unknown' as const,
              decimals: null,
              supplyUi: null,
              mintAuthorityActive: null,
              mintAuthority: null,
              freezeAuthorityActive: null,
              freezeAuthority: null,
              permanentDelegateActive: false,
              transferFeeBps: null,
              nonTransferable: false,
              extensions: [],
              rpcSlot: null,
              topHoldersTop10Pct: null,
              source: 'unavailable' as const,
              flags: ['Missing base token mint'],
            });

        const [ohlcv, recentTrades, splAudit] = await Promise.all([
          ohlcvPromise,
          tradesPromise,
          splAuditPromise,
        ]);

        // 3. Live Jupiter multi-clip execution depth curve
        const execution = await analyzeExecutionDepth({
          baseMint: pool.baseMint,
          baseDecimals: splAudit.decimals,
          spotPriceUsd: pool.priceUsd,
          reserveUsd: pool.reserveUsd,
          jupiter,
        });

        // 4. Quantitative forensics
        const washTrade = analyzeWashTrade(recentTrades);
        const lpCarry = analyzeLpCarry(ohlcv, pool.volume24hUsd, pool.reserveUsd, feeTierBps);
        const clip1k = execution.clips.find((c) => c.sizeUsd === 1000);
        const measuredSlipBps =
          clip1k?.executable && clip1k.buyImpactBps !== null
            ? Math.min(300, Math.max(5, Math.round(clip1k.buyImpactBps)))
            : 25;
        const backtests = runBacktestSuite(ohlcv, feeTierBps, measuredSlipBps);

        const tailScore = computeTailScore({
          pool,
          execution,
          washTrade,
          splAudit,
          lpCarry,
        });

        return {
          pool,
          ohlcv,
          recentTrades: recentTrades.slice(0, 60),
          washTrade,
          execution,
          lpCarry,
          splAudit,
          backtests,
          tailScore,
          apiTier: cg.tier,
          generatedAt: new Date().toISOString(),
          dataSources: {
            marketData:
              cg.tier === 'analyst-pro'
                ? 'CoinGecko Analyst Pro API'
                : 'CoinGecko API',
            onchainData:
              cg.tier === 'analyst-pro'
                ? 'CoinGecko Onchain API (Solana)'
                : 'GeckoTerminal Onchain API (Solana)',
            solanaRpc: solanaRpc.endpointLabel,
            executionQuotes: 'Jupiter Swap Quote API v1',
          },
        };
      },
      { staleTtlMs: 90_000, maxTtlMs: 600_000 }
    );

    res.json(report);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to build pool forensics report',
    });
  }
});

app.get('/api/quote/custom', async (req, res) => {
  const mint = String(req.query.mint ?? '').trim();
  const sizeUsd = Math.max(10, Math.min(500_000, Number(req.query.sizeUsd ?? 1000) || 1000));
  const decimals = req.query.decimals !== undefined ? Number(req.query.decimals) : null;

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(mint)) {
    res.status(400).json({ error: 'Invalid Solana mint address' });
    return;
  }

  try {
    const usdcAtomic = String(Math.round(sizeUsd * 1_000_000));
    const buy = await jupiter.getQuote(USDC_MINT, mint, usdcAtomic, 300);
    if (!buy) {
      res.json({
        sizeUsd,
        executable: false,
        buyImpactBps: null,
        roundTripCostBps: null,
        effectiveBuyPriceUsd: null,
        routeLabels: [],
      });
      return;
    }

    const buyImpactBps = Number((Math.abs(Number(buy.priceImpactPct || 0)) * 10_000).toFixed(1));
    const sell = await jupiter.getQuote(mint, USDC_MINT, buy.outAmount, 300);
    const usdcBack = sell ? Number(sell.outAmount) / 1_000_000 : null;
    const roundTripCostBps =
      usdcBack !== null ? Number((Math.max(0, (sizeUsd - usdcBack) / sizeUsd) * 10_000).toFixed(1)) : null;

    let effectiveBuyPriceUsd: number | null = null;
    if (decimals !== null && Number.isFinite(decimals) && Number(buy.outAmount) > 0) {
      const tokensOut = Number(buy.outAmount) / Math.pow(10, decimals);
      if (tokensOut > 0) effectiveBuyPriceUsd = sizeUsd / tokensOut;
    }

    const routeLabels = [
      ...new Set(
        (buy.routePlan ?? [])
          .map((r) => r.swapInfo?.label)
          .filter((l): l is string => Boolean(l))
      ),
    ];

    res.json({
      sizeUsd,
      executable: true,
      buyImpactBps,
      roundTripCostBps,
      effectiveBuyPriceUsd,
      routeHops: (buy.routePlan ?? []).length,
      routeLabels,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Custom Jupiter quote failed',
    });
  }
});

// Solana Actions / Blinks discovery manifest
app.get('/actions.json', (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({
    rules: [
      {
        pathPattern: '/api/actions/inspect/*',
        apiPath: '/api/actions/inspect/*',
      },
    ],
  });
});

// Solana Actions v2 pre-trade risk inspection card for any Solana mint
app.get('/api/actions/inspect/:mint', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Action-Version', '2.1.3');
  res.setHeader('X-Blockchain-Ids', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');

  const mint = String(req.params.mint ?? '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(mint)) {
    res.status(400).json({ message: 'Invalid Solana mint address' });
    return;
  }

  try {
    const poolAddrHint = String(req.query.poolAddress ?? '').trim();
    const poolPromise =
      /^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(poolAddrHint)
        ? cg.getPoolByAddress(poolAddrHint).then((p) => [p]).catch(() => [])
        : cg.searchPools(mint).catch(() => []);

    const [matches, splAudit, jup1k] = await Promise.all([
      poolPromise,
      solanaRpc.inspectMint(mint),
      jupiter.getQuote(USDC_MINT, mint, String(1000 * 1_000_000), 300),
    ]);
    const topPool = matches[0];
    const impact1kBps = jup1k
      ? `${(Math.abs(Number(jup1k.priceImpactPct || 0)) * 10_000).toFixed(1)} bps`
      : 'No route';
    const mintAuth =
      splAudit.mintAuthorityActive === false
        ? 'Revoked'
        : splAudit.mintAuthorityActive === true
          ? 'ACTIVE'
          : 'Unknown';
    const freezeAuth =
      splAudit.freezeAuthorityActive === false
        ? 'Revoked'
        : splAudit.freezeAuthorityActive === true
          ? 'ACTIVE'
          : 'Unknown';

    res.json({
      type: 'action',
      icon: topPool?.baseImageUrl ?? 'https://www.coingecko.com/favicon.ico',
      title: `TailScope Pre-Trade Audit: ${topPool?.baseSymbol ?? mint.slice(0, 6)}`,
      description: [
        topPool
          ? `Pool: ${topPool.name} (${topPool.dexName}) | Reserve: $${Math.round(topPool.reserveUsd).toLocaleString()} | 24h Vol: $${Math.round(topPool.volume24hUsd).toLocaleString()}`
          : `Mint: ${mint}`,
        `SPL Program: ${splAudit.tokenProgram} | Mint Auth: ${mintAuth} | Freeze Auth: ${freezeAuth}`,
        `Jupiter $1k Impact: ${impact1kBps}`,
        'Data provided by CoinGecko & GeckoTerminal | Solana Mainnet RPC | Jupiter',
      ].join(' — '),
      label: 'Inspect in TailScope',
      links: {
        actions: [
          {
            label: 'Quote $500 Swap via Jupiter',
            href: `https://jup.ag/swap/USDC-${mint}`,
            type: 'external-link',
          },
        ],
      },
    });
  } catch (err) {
    res.status(502).json({
      message: err instanceof Error ? err.message : 'Failed to inspect mint',
    });
  }
});

// Serve built client assets in production
const candidateClientDirs = [
  path.resolve(__dirname, '../../../client'),
  path.resolve(__dirname, '../../../../dist/client'),
  path.resolve(process.cwd(), 'dist/client'),
];
const clientDistDir = candidateClientDirs.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
if (clientDistDir) {
  app.use(express.static(clientDistDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

const PORT = Number(process.env.PORT ?? 8787);
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(
      `[TailScope API] Listening on http://127.0.0.1:${PORT} | tier=${cg.tier} | rpc=${solanaRpc.endpointLabel}`
    );
  });
}

export { app };
