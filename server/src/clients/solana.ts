import type { SplMintAudit } from '../../../shared/types.js';
import { RateLimiter, SwrCache } from './cache.js';

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export class SolanaRpcClient {
  private readonly rpcUrl: string;
  private readonly cache = new SwrCache();
  private readonly limiter = new RateLimiter(350);

  constructor() {
    this.rpcUrl = process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com';
  }

  get endpointLabel(): string {
    try {
      return new URL(this.rpcUrl).host;
    } catch {
      return 'api.mainnet-beta.solana.com';
    }
  }

  private async rpcCall<T>(method: string, params: unknown[]): Promise<T> {
    await this.limiter.acquire();
    const res = await fetch(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Solana RPC HTTP ${res.status}`);
    }
    const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error) {
      throw new Error(`Solana RPC ${body.error.code}: ${body.error.message}`);
    }
    return body.result as T;
  }

  async inspectMint(mint: string, proTop10Pct: number | null = null): Promise<SplMintAudit> {
    return this.cache.getOrFetch(
      `rpc:mint:${mint}:${proTop10Pct ?? 'none'}`,
      async () => {
        const flags: string[] = [];
        try {
          const acc = await this.rpcCall<{
            context?: { slot?: number };
            value?: {
              owner?: string;
              data?: {
                parsed?: {
                  type?: string;
                  info?: {
                    decimals?: number;
                    supply?: string;
                    mintAuthority?: string | null;
                    freezeAuthority?: string | null;
                    extensions?: Array<{ extension: string; state?: Record<string, any> }>;
                  };
                };
              };
            } | null;
          }>('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);

          const owner = acc?.value?.owner ?? '';
          const tokenProgram: SplMintAudit['tokenProgram'] =
            owner === TOKEN_2022_PROGRAM
              ? 'Token-2022'
              : owner === SPL_TOKEN_PROGRAM
                ? 'SPL Token'
                : 'Unknown';

          const info = acc?.value?.data?.parsed?.info;
          const decimals = typeof info?.decimals === 'number' ? info.decimals : null;
          const supplyUi =
            info?.supply && decimals !== null
              ? Number(info.supply) / Math.pow(10, decimals)
              : null;

          const mintAuthority = info?.mintAuthority ?? null;
          const freezeAuthority = info?.freezeAuthority ?? null;
          const mintAuthorityActive = info ? mintAuthority !== null : null;
          const freezeAuthorityActive = info ? freezeAuthority !== null : null;

          const rawExt = Array.isArray(info?.extensions) ? info.extensions : [];
          const extensions = rawExt.map((e) => e.extension);

          let permanentDelegateActive = false;
          let transferFeeBps: number | null = null;
          let nonTransferable = false;

          for (const ext of rawExt) {
            if (ext.extension === 'permanentDelegate' && ext.state?.delegate) {
              permanentDelegateActive = true;
            }
            if (ext.extension === 'transferFeeConfig') {
              const bps =
                ext.state?.newerTransferFee?.transferFeeBasisPoints ??
                ext.state?.olderTransferFee?.transferFeeBasisPoints ??
                null;
              if (typeof bps === 'number') {
                transferFeeBps = bps;
              }
            }
            if (ext.extension === 'nonTransferable') {
              nonTransferable = true;
            }
          }

          if (mintAuthorityActive) flags.push('Mint authority active (supply can be inflated)');
          if (freezeAuthorityActive) flags.push('Freeze authority active (accounts can be frozen)');
          if (permanentDelegateActive)
            flags.push('Token-2022 Permanent Delegate active (tokens can be seized/burned)');
          if (transferFeeBps !== null && transferFeeBps > 0)
            flags.push(`Token-2022 Transfer Fee: ${(transferFeeBps / 100).toFixed(2)}%`);
          if (nonTransferable) flags.push('Token-2022 Non-Transferable mint');

          // Try top holders via RPC only if Pro top holders wasn't supplied and custom RPC or light load
          let topHoldersTop10Pct = proTop10Pct;
          if (topHoldersTop10Pct === null && supplyUi && supplyUi > 0) {
            try {
              const largest = await this.rpcCall<{
                value?: Array<{ uiAmount?: number | null }>;
              }>('getTokenLargestAccounts', [mint]);
              const list = largest?.value ?? [];
              if (list.length > 0) {
                const top10Sum = list
                  .slice(0, 10)
                  .reduce((accSum, item) => accSum + (item.uiAmount ?? 0), 0);
                topHoldersTop10Pct = Math.min(100, (top10Sum / supplyUi) * 100);
              }
            } catch {
              // Public Solana RPC often 429s getTokenLargestAccounts; degrade cleanly
            }
          }

          return {
            mint,
            tokenProgram,
            decimals,
            supplyUi,
            mintAuthorityActive,
            mintAuthority,
            freezeAuthorityActive,
            freezeAuthority,
            permanentDelegateActive,
            transferFeeBps,
            nonTransferable,
            extensions,
            rpcSlot: acc?.context?.slot ?? null,
            topHoldersTop10Pct,
            source: proTop10Pct !== null ? 'coingecko-pro+rpc' : 'solana-rpc',
            flags,
          };
        } catch {
          return {
            mint,
            tokenProgram: 'Unknown',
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
            topHoldersTop10Pct: proTop10Pct,
            source: 'unavailable',
            flags: ['Solana RPC mint lookup temporarily unavailable'],
          };
        }
      },
      { staleTtlMs: 300_000, maxTtlMs: 1_800_000 }
    );
  }
}
