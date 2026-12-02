import { RateLimiter, SwrCache } from './cache.js';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

const JUPITER_ENDPOINTS = [
  'https://lite-api.jup.ag/swap/v1/quote',
  'https://api.jup.ag/swap/v1/quote',
];

export interface JupiterQuoteRaw {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  priceImpactPct: string;
  routePlan?: Array<{
    swapInfo?: {
      label?: string;
    };
  }>;
}

export class JupiterQuoteClient {
  private readonly cache = new SwrCache();
  private readonly limiter = new RateLimiter(220);

  async getQuote(
    inputMint: string,
    outputMint: string,
    amountAtomic: string,
    slippageBps = 100
  ): Promise<JupiterQuoteRaw | null> {
    if (!inputMint || !outputMint || inputMint === outputMint) return null;
    const key = `jup:${inputMint}:${outputMint}:${amountAtomic}`;
    return this.cache.getOrFetch(
      key,
      async () => {
        for (const base of JUPITER_ENDPOINTS) {
          await this.limiter.acquire();
          try {
            const url = `${base}?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(amountAtomic)}&slippageBps=${slippageBps}`;
            const res = await fetch(url, {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(8_000),
            });
            if (!res.ok) continue;
            const data = (await res.json()) as JupiterQuoteRaw;
            if (data && data.outAmount) {
              return data;
            }
          } catch {
            // Try fallback endpoint
          }
        }
        return null;
      },
      { staleTtlMs: 90_000, maxTtlMs: 600_000 }
    );
  }
}
