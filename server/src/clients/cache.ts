/**
 * Single-flight SWR cache + adaptive token-bucket rate limiter
 * Prevents 429 bursts on public keyless CoinGecko/GeckoTerminal APIs
 * while scaling seamlessly to 500 RPM when COINGECKO_API_KEY is supplied.
 */

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  staleAt: number;
  expiresAt: number;
}

export class SwrCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();

  async getOrFetch<T>(
    key: string,
    fetcher: () => Promise<T>,
    opts: { staleTtlMs: number; maxTtlMs?: number }
  ): Promise<T> {
    const now = Date.now();
    const existing = this.store.get(key) as CacheEntry<T> | undefined;

    if (existing && now < existing.staleAt) {
      return existing.value;
    }

    if (existing && now < existing.expiresAt) {
      // Stale-while-revalidate: serve cached value immediately and refresh in background
      if (!this.inflight.has(key)) {
        const bg = this.runSingleFlight(key, fetcher, opts).catch(() => existing.value);
        void bg;
      }
      return existing.value;
    }

    try {
      return await this.runSingleFlight(key, fetcher, opts);
    } catch (err) {
      // If upstream temporarily rate-limits and we have any prior cached value, return it
      if (existing) {
        return existing.value;
      }
      throw err;
    }
  }

  private async runSingleFlight<T>(
    key: string,
    fetcher: () => Promise<T>,
    opts: { staleTtlMs: number; maxTtlMs?: number }
  ): Promise<T> {
    const active = this.inflight.get(key) as Promise<T> | undefined;
    if (active) return active;

    const promise = (async () => {
      const val = await fetcher();
      const now = Date.now();
      this.store.set(key, {
        value: val,
        fetchedAt: now,
        staleAt: now + opts.staleTtlMs,
        expiresAt: now + (opts.maxTtlMs ?? opts.staleTtlMs * 5),
      });
      return val;
    })().finally(() => {
      this.inflight.delete(key);
    });

    this.inflight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }
}

export class RateLimiter {
  private nextSlotMs = 0;

  constructor(private readonly minIntervalMs: number) {}

  async acquire(): Promise<void> {
    const now = Date.now();
    const waitMs = Math.max(0, this.nextSlotMs - now);
    this.nextSlotMs = Math.max(now, this.nextSlotMs) + this.minIntervalMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
