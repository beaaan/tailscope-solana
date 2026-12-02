import type {
  ApiTier,
  MacroSnapshot,
  OhlcvCandle,
  PoolSummary,
  PoolTrade,
  UniverseLens,
} from '../../../shared/types.js';
import { RateLimiter, SwrCache } from './cache.js';

const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const PUBLIC_CG_BASE = 'https://api.coingecko.com/api/v3';
const PUBLIC_GT_BASE = 'https://api.geckoterminal.com/api/v2';

const RWA_SOLANA_QUERIES = ['NVDAx', 'TSLAx', 'SPYx', 'AAPLx', 'QQQx'];

interface JsonApiResource {
  id: string;
  type: string;
  attributes: Record<string, any>;
  relationships?: Record<string, { data?: { id: string; type: string } | Array<{ id: string; type: string }> }>;
}

interface JsonApiResponse {
  data: JsonApiResource | JsonApiResource[];
  included?: JsonApiResource[];
}

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const TRUSTED_IMAGE_HOSTS = new Set([
  'coin-images.coingecko.com',
  'assets.coingecko.com',
  'assets.geckoterminal.com',
  'raw.githubusercontent.com',
  'arweave.net',
]);

function sanitizeImageUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return TRUSTED_IMAGE_HOSTS.has(host) ? url : null;
  } catch {
    return null;
  }
}

function stripSolanaPrefix(id: string | undefined): string {
  if (!id) return '';
  return id.startsWith('solana_') ? id.slice('solana_'.length) : id;
}

function computeQuickScore(p: Omit<PoolSummary, 'quickScore'>): number {
  let score = 50;
  // Reserve liquidity health
  if (p.reserveUsd >= 500_000) score += 20;
  else if (p.reserveUsd >= 100_000) score += 14;
  else if (p.reserveUsd >= 25_000) score += 6;
  else if (p.reserveUsd < 5_000) score -= 22;
  else score -= 10;

  // Turnover sanity (extreme Vol/TVL > 40x often signals wash trading or unstable launchpad churn)
  if (p.volToTvl >= 0.25 && p.volToTvl <= 12) score += 10;
  else if (p.volToTvl > 40) score -= 14;
  else if (p.volToTvl < 0.05) score -= 8;

  // Age stability
  if (p.ageHours !== null) {
    if (p.ageHours >= 720) score += 12;
    else if (p.ageHours >= 72) score += 6;
    else if (p.ageHours < 6) score -= 12;
  }

  // Participation breadth
  const totalTx = p.txBuys24h + p.txSells24h;
  if (totalTx >= 200) score += 8;
  else if (totalTx < 20) score -= 10;

  // Extreme skew penalty
  if (Math.abs(p.orderflowSkew24h) > 0.7) score -= 6;

  return Math.max(5, Math.min(98, Math.round(score)));
}

export function hydratePoolResource(
  res: JsonApiResource,
  included: JsonApiResource[] = [],
  lensTag: UniverseLens | 'search' = 'trending'
): PoolSummary {
  const incMap = new Map<string, JsonApiResource>();
  for (const item of included) {
    incMap.set(`${item.type}:${item.id}`, item);
  }

  const attrs = res.attributes ?? {};
  const baseRel = res.relationships?.base_token?.data as { id: string; type: string } | undefined;
  const quoteRel = res.relationships?.quote_token?.data as { id: string; type: string } | undefined;
  const dexRel = res.relationships?.dex?.data as { id: string; type: string } | undefined;

  const baseToken = baseRel ? incMap.get(`token:${baseRel.id}`) : undefined;
  const quoteToken = quoteRel ? incMap.get(`token:${quoteRel.id}`) : undefined;
  const dexObj = dexRel ? incMap.get(`dex:${dexRel.id}`) : undefined;

  const name = String(attrs.name ?? 'UNKNOWN / SOL');
  const [fallbackBase = 'UNKNOWN', fallbackQuote = 'SOL'] = name.split('/').map((s) => s.trim());

  const baseMint =
    baseToken?.attributes?.address ||
    stripSolanaPrefix(baseRel?.id) ||
    '';
  const quoteMint =
    quoteToken?.attributes?.address ||
    stripSolanaPrefix(quoteRel?.id) ||
    'So11111111111111111111111111111111111111112';

  const priceChanges = attrs.price_change_percentage ?? {};
  const volumes = attrs.volume_usd ?? {};
  const txs = attrs.transactions?.h24 ?? {};

  const reserveUsd = toNum(attrs.reserve_in_usd, 0);
  const volume24hUsd = toNum(volumes.h24, 0);
  const volToTvl = reserveUsd > 0 ? volume24hUsd / reserveUsd : 0;

  const txBuys24h = toNum(txs.buys, 0);
  const txSells24h = toNum(txs.sells, 0);
  const totalTx = txBuys24h + txSells24h;
  const orderflowSkew24h = totalTx > 0 ? (txBuys24h - txSells24h) / totalTx : 0;

  const poolCreatedAt: string | null = attrs.pool_created_at ?? null;
  let ageHours: number | null = null;
  if (poolCreatedAt) {
    const createdMs = Date.parse(poolCreatedAt);
    if (Number.isFinite(createdMs)) {
      ageHours = Math.max(0, (Date.now() - createdMs) / 3_600_000);
    }
  }

  const partial: Omit<PoolSummary, 'quickScore'> = {
    poolAddress: String(attrs.address ?? stripSolanaPrefix(res.id)),
    name,
    dexId: dexRel?.id ?? 'unknown',
    dexName: String(dexObj?.attributes?.name ?? dexRel?.id ?? 'Solana DEX'),
    baseSymbol: String(baseToken?.attributes?.symbol ?? fallbackBase),
    baseName: String(baseToken?.attributes?.name ?? fallbackBase),
    baseMint,
    baseImageUrl: sanitizeImageUrl(baseToken?.attributes?.image_url),
    quoteSymbol: String(quoteToken?.attributes?.symbol ?? fallbackQuote),
    quoteMint,
    priceUsd: toNum(attrs.base_token_price_usd, 0),
    priceChange5m: toNum(priceChanges.m5, 0),
    priceChange1h: toNum(priceChanges.h1, 0),
    priceChange6h: toNum(priceChanges.h6, 0),
    priceChange24h: toNum(priceChanges.h24, 0),
    volume24hUsd,
    volume1hUsd: toNum(volumes.h1, 0),
    reserveUsd,
    fdvUsd: toNullableNum(attrs.fdv_usd),
    marketCapUsd: toNullableNum(attrs.market_cap_usd),
    volToTvl,
    txBuys24h,
    txSells24h,
    buyers24h: toNum(txs.buyers, 0),
    sellers24h: toNum(txs.sellers, 0),
    orderflowSkew24h,
    poolCreatedAt,
    ageHours,
    lensTag,
  };

  return {
    ...partial,
    quickScore: computeQuickScore(partial),
  };
}

export class CoinGeckoClient {
  private readonly proKey: string | null;
  private readonly demoKey: string | null;
  private readonly cache = new SwrCache();
  private readonly onchainLimiter: RateLimiter;
  private readonly marketLimiter: RateLimiter;

  constructor() {
    this.proKey = process.env.COINGECKO_API_KEY?.trim() || null;
    this.demoKey = process.env.COINGECKO_DEMO_API_KEY?.trim() || null;
    // Pro/Analyst: 500 RPM (~130ms spacing). Public keyless GT: ~28 RPM safe spacing (~2.1s).
    this.onchainLimiter = new RateLimiter(this.proKey ? 130 : 2100);
    this.marketLimiter = new RateLimiter(this.proKey ? 130 : 1200);
  }

  get tier(): ApiTier {
    if (this.proKey) return 'analyst-pro';
    if (this.demoKey) return 'demo-key';
    return 'public-live';
  }

  private async fetchJson<T>(
    url: string,
    limiter: RateLimiter,
    headers: Record<string, string> = {}
  ): Promise<T> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      await limiter.acquire();
      try {
        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'TailScope-Solana/1.0 (+https://github.com/beaaan/tailscope-solana)',
            ...headers,
          },
          signal: AbortSignal.timeout(12_000),
        });
        if (res.status === 429) {
          const waitMs = (attempt + 1) * 3200;
          await new Promise((r) => setTimeout(r, waitMs));
          lastError = new Error(`Upstream rate-limited (429) on ${url}`);
          continue;
        }
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          const err = new Error(`HTTP ${res.status} from ${url}: ${txt.slice(0, 160)}`);
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            throw Object.assign(err, { noRetry: true });
          }
          throw err;
        }
        return (await res.json()) as T;
      } catch (err) {
        if (err && typeof err === 'object' && 'noRetry' in err) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        }
      }
    }
    throw lastError ?? new Error(`Failed to fetch ${url}`);
  }

  private onchainRequest<T>(path: string): Promise<T> {
    if (this.proKey) {
      return this.fetchJson<T>(`${PRO_BASE}/onchain${path}`, this.onchainLimiter, {
        'x-cg-pro-api-key': this.proKey,
      });
    }
    return this.fetchJson<T>(`${PUBLIC_GT_BASE}${path}`, this.onchainLimiter);
  }

  private marketRequest<T>(path: string): Promise<T> {
    if (this.proKey) {
      return this.fetchJson<T>(`${PRO_BASE}${path}`, this.marketLimiter, {
        'x-cg-pro-api-key': this.proKey,
      });
    }
    const headers: Record<string, string> = {};
    if (this.demoKey) headers['x-cg-demo-api-key'] = this.demoKey;
    return this.fetchJson<T>(`${PUBLIC_CG_BASE}${path}`, this.marketLimiter, headers);
  }

  async getMacroSnapshot(): Promise<MacroSnapshot> {
    return this.cache.getOrFetch(
      'macro:snapshot',
      async () => {
        const prices = await this.marketRequest<Record<string, any>>(
          '/simple/price?ids=solana,bitcoin,usd-coin&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true'
        );

        let solPerpFundingPct: number | null = null;
        let solPerpBasisPct: number | null = null;
        let solOpenInterestUsd: number | null = null;

        try {
          const derivs = await this.marketRequest<Array<Record<string, any>>>(
            '/derivatives?include_tickers=unexpired'
          );
          const solPerps = derivs.filter(
            (d) =>
              d.contract_type === 'perpetual' &&
              (String(d.index_id).toUpperCase() === 'SOL' ||
                String(d.symbol).toUpperCase().startsWith('SOLUSDT')) &&
              Number.isFinite(Number(d.funding_rate))
          );
          if (solPerps.length > 0) {
            const top = solPerps.sort(
              (a, b) => toNum(b.open_interest) - toNum(a.open_interest)
            )[0];
            solPerpFundingPct = toNum(top.funding_rate, 0);
            solPerpBasisPct = toNullableNum(top.basis);
            solOpenInterestUsd = solPerps.reduce((sum, x) => sum + toNum(x.open_interest, 0), 0);
          }
        } catch {
          // Optional derivatives enrichment; keep macro prices working cleanly
        }

        return {
          solUsd: toNum(prices.solana?.usd, 0),
          solChange24h: toNum(prices.solana?.usd_24h_change, 0),
          btcUsd: toNum(prices.bitcoin?.usd, 0),
          btcChange24h: toNum(prices.bitcoin?.usd_24h_change, 0),
          solPerpFundingPct,
          solPerpBasisPct,
          solOpenInterestUsd,
          updatedAt: new Date().toISOString(),
          tier: this.tier,
        };
      },
      { staleTtlMs: 60_000, maxTtlMs: 600_000 }
    );
  }

  async getUniverse(lens: UniverseLens): Promise<PoolSummary[]> {
    return this.cache.getOrFetch(
      `universe:${lens}`,
      async () => {
        if (lens === 'rwa') {
          return this.fetchRwaSolanaPools();
        }
        let path = '/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1';
        if (lens === 'new') {
          path = '/networks/solana/new_pools?include=base_token,quote_token,dex&page=1';
        } else if (lens === 'volume') {
          path =
            '/networks/solana/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=1';
        }
        const json = await this.onchainRequest<JsonApiResponse>(path);
        const list = Array.isArray(json.data) ? json.data : [json.data];
        return list.map((item) => hydratePoolResource(item, json.included ?? [], lens));
      },
      { staleTtlMs: lens === 'rwa' ? 180_000 : 60_000, maxTtlMs: 900_000 }
    );
  }

  private async fetchRwaSolanaPools(): Promise<PoolSummary[]> {
    const seen = new Map<string, PoolSummary>();
    const queries = this.proKey ? RWA_SOLANA_QUERIES : ['NVDAx'];
    for (const q of queries) {
      try {
        const json = await this.onchainRequest<JsonApiResponse>(
          `/search/pools?query=${encodeURIComponent(q)}&network=solana&include=base_token,quote_token,dex&page=1`
        );
        const list = Array.isArray(json.data) ? json.data : json.data ? [json.data] : [];
        for (const item of list.slice(0, 12)) {
          const p = hydratePoolResource(item, json.included ?? [], 'rwa');
          if (p.reserveUsd >= 1000 && !seen.has(p.poolAddress)) {
            seen.set(p.poolAddress, p);
          }
        }
      } catch {
        // Continue with remaining RWA queries
      }
    }
    return [...seen.values()].sort((a, b) => b.reserveUsd - a.reserveUsd);
  }

  async searchPools(query: string): Promise<PoolSummary[]> {
    const clean = query.trim();
    if (!clean) return [];
    return this.cache.getOrFetch(
      `search:${clean.toLowerCase()}`,
      async () => {
        // Check if query looks like a Solana base58 address (32-44 chars)
        if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
          // Try direct pool lookup first
          try {
            const direct = await this.onchainRequest<JsonApiResponse>(
              `/networks/solana/pools/${clean}?include=base_token,quote_token,dex`
            );
            if (direct.data && !Array.isArray(direct.data)) {
              return [hydratePoolResource(direct.data, direct.included ?? [], 'search')];
            }
          } catch {
            // Might be a token mint instead of a pool address
          }
          try {
            const byMint = await this.onchainRequest<JsonApiResponse>(
              `/networks/solana/tokens/${clean}/pools?include=base_token,quote_token,dex&page=1`
            );
            const list = Array.isArray(byMint.data) ? byMint.data : [];
            if (list.length > 0) {
              return list.map((item) => hydratePoolResource(item, byMint.included ?? [], 'search'));
            }
          } catch {
            // Fall through to text search
          }
        }

        const json = await this.onchainRequest<JsonApiResponse>(
          `/search/pools?query=${encodeURIComponent(clean)}&network=solana&include=base_token,quote_token,dex&page=1`
        );
        const list = Array.isArray(json.data) ? json.data : json.data ? [json.data] : [];
        return list.slice(0, 15).map((item) => hydratePoolResource(item, json.included ?? [], 'search'));
      },
      { staleTtlMs: 90_000, maxTtlMs: 600_000 }
    );
  }

  async getPoolByAddress(poolAddress: string): Promise<PoolSummary> {
    return this.cache.getOrFetch(
      `pool:${poolAddress}`,
      async () => {
        const json = await this.onchainRequest<JsonApiResponse>(
          `/networks/solana/pools/${poolAddress}?include=base_token,quote_token,dex`
        );
        const item = Array.isArray(json.data) ? json.data[0] : json.data;
        return hydratePoolResource(item, json.included ?? [], 'trending');
      },
      { staleTtlMs: 60_000, maxTtlMs: 600_000 }
    );
  }

  async getPoolOhlcv(poolAddress: string, limit = 72): Promise<OhlcvCandle[]> {
    return this.cache.getOrFetch(
      `ohlcv:${poolAddress}:${limit}`,
      async () => {
        const json = await this.onchainRequest<{
          data?: { attributes?: { ohlcv_list?: number[][] } };
        }>(`/networks/solana/pools/${poolAddress}/ohlcv/hour?aggregate=1&limit=${limit}`);

        const raw = json.data?.attributes?.ohlcv_list ?? [];
        const candles: OhlcvCandle[] = raw
          .map((row) => ({
            timestamp: toNum(row[0]),
            open: toNum(row[1]),
            high: toNum(row[2]),
            low: toNum(row[3]),
            close: toNum(row[4]),
            volumeUsd: toNum(row[5]),
          }))
          .filter((c) => c.timestamp > 0 && c.close > 0)
          .sort((a, b) => a.timestamp - b.timestamp);

        return candles;
      },
      { staleTtlMs: 180_000, maxTtlMs: 1_200_000 }
    );
  }

  async getPoolTrades(poolAddress: string): Promise<PoolTrade[]> {
    return this.cache.getOrFetch(
      `trades:${poolAddress}`,
      async () => {
        const json = await this.onchainRequest<{ data?: JsonApiResource[] }>(
          `/networks/solana/pools/${poolAddress}/trades?trade_volume_in_usd_greater_than=0`
        );
        const rows = Array.isArray(json.data) ? json.data : [];
        return rows
          .map((row) => {
            const a = row.attributes ?? {};
            const side: 'buy' | 'sell' = a.kind === 'sell' ? 'sell' : 'buy';
            const ts = a.block_timestamp
              ? Math.floor(Date.parse(String(a.block_timestamp)) / 1000)
              : 0;
            return {
              txHash: String(a.tx_hash ?? row.id),
              timestamp: Number.isFinite(ts) ? ts : 0,
              side,
              volumeUsd: toNum(a.volume_in_usd, 0),
              priceUsd:
                side === 'buy'
                  ? toNum(a.price_to_in_usd, toNum(a.price_from_in_usd, 0))
                  : toNum(a.price_from_in_usd, toNum(a.price_to_in_usd, 0)),
              wallet: String(a.tx_from_address ?? 'unknown'),
            };
          })
          .filter((t) => t.volumeUsd > 0 && t.timestamp > 0)
          .sort((a, b) => b.timestamp - a.timestamp);
      },
      { staleTtlMs: 120_000, maxTtlMs: 900_000 }
    );
  }

  /**
   * Optional Analyst Pro endpoint: top holders concentration for a Solana mint.
   * Returns null cleanly in public-live mode.
   */
  async getProTopHoldersPct(mint: string): Promise<number | null> {
    if (!this.proKey) return null;
    return this.cache.getOrFetch(
      `pro:holders:${mint}`,
      async () => {
        try {
          const json = await this.onchainRequest<{
            data?: { attributes?: { holders?: Array<{ percentage?: string | number }> } };
          }>(`/networks/solana/tokens/${mint}/top_holders?holders=10`);
          const holders = json.data?.attributes?.holders ?? [];
          if (holders.length === 0) return null;
          return holders.slice(0, 10).reduce((s, h) => s + toNum(h.percentage, 0), 0);
        } catch {
          return null;
        }
      },
      { staleTtlMs: 300_000, maxTtlMs: 1_800_000 }
    );
  }
}
