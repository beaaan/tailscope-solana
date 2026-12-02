export type ApiTier = 'analyst-pro' | 'demo-key' | 'public-live';

export type UniverseLens = 'trending' | 'new' | 'volume' | 'rwa';

export interface MacroSnapshot {
  solUsd: number;
  solChange24h: number;
  btcUsd: number;
  btcChange24h: number;
  solPerpFundingPct: number | null;
  solPerpBasisPct: number | null;
  solOpenInterestUsd: number | null;
  updatedAt: string;
  tier: ApiTier;
}

export interface PoolSummary {
  poolAddress: string;
  name: string;
  dexId: string;
  dexName: string;
  baseSymbol: string;
  baseName: string;
  baseMint: string;
  baseImageUrl: string | null;
  quoteSymbol: string;
  quoteMint: string;
  priceUsd: number;
  priceChange5m: number;
  priceChange1h: number;
  priceChange6h: number;
  priceChange24h: number;
  volume24hUsd: number;
  volume1hUsd: number;
  reserveUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volToTvl: number;
  txBuys24h: number;
  txSells24h: number;
  buyers24h: number;
  sellers24h: number;
  orderflowSkew24h: number; // -1 to +1
  poolCreatedAt: string | null;
  ageHours: number | null;
  quickScore: number; // 0-100 fast pre-screen score
  lensTag: UniverseLens | 'search';
}

export interface OhlcvCandle {
  timestamp: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface PoolTrade {
  txHash: string;
  timestamp: number; // unix seconds
  side: 'buy' | 'sell';
  volumeUsd: number;
  priceUsd: number;
  wallet: string;
}

export interface WalletConcentrationRow {
  wallet: string;
  trades: number;
  buyUsd: number;
  sellUsd: number;
  totalUsd: number;
  sharePct: number;
  isWashSuspect: boolean;
}

export interface WashTradeMetrics {
  tradeCount: number;
  uniqueWallets: number;
  totalVolumeUsd: number;
  buyVolumeUsd: number;
  sellVolumeUsd: number;
  ofi: number; // -1..+1
  walletHhi: number; // 0..1
  top3SharePct: number;
  washWalletCount: number;
  washVolumePct: number;
  burstTradePct: number;
  medianTradeUsd: number;
  p90TradeUsd: number;
  verdict: 'Organic' | 'Concentrated' | 'Wash-Elevated';
  topWallets: WalletConcentrationRow[];
}

export interface SlippageQuotePoint {
  sizeUsd: number;
  buyImpactBps: number | null;
  sellImpactBps: number | null;
  roundTripCostBps: number | null;
  effectiveBuyPriceUsd: number | null;
  routeHops: number;
  routeLabels: string[];
  theoreticalCpImpactBps: number;
  phantomRatio: number | null; // actualImpact / theoreticalImpact
  executable: boolean;
  error?: string;
}

export interface ExecutionAnalysis {
  spotPriceUsd: number;
  jupiterMidPriceUsd: number | null;
  spotVsJupiterBps: number | null;
  reserveUsd: number;
  clips: SlippageQuotePoint[];
  maxClipAt100BpsUsd: number;
  maxClipAt200BpsUsd: number;
  maxClipAt500BpsUsd: number;
  effectiveDepthRatio: number; // maxClipAt200BpsUsd / reserveUsd
  verdict: 'Deep Executable' | 'Thin Depth' | 'Phantom / Illiquid';
}

export interface LpRangeScenario {
  label: string;
  rangePct: number | null; // null = full range
  capitalMultiplier: number;
  inRangePct: number;
  estFeeAprPct: number;
  realizedIlPct: number;
  annualizedIlPct: number;
  netCarryAprPct: number;
  verdict: 'Positive Carry' | 'Marginal' | 'IL-Dominated';
}

export interface LpCarryAnalysis {
  feeTierBps: number;
  windowHours: number;
  startPrice: number;
  endPrice: number;
  minPrice: number;
  maxPrice: number;
  priceReturnPct: number;
  realizedHourlyVolPct: number;
  annualizedVolPct: number;
  fullRangeIlPct: number;
  estFullRangeFeeAprPct: number;
  scenarios: LpRangeScenario[];
}

export interface SplMintAudit {
  mint: string;
  tokenProgram: 'SPL Token' | 'Token-2022' | 'Unknown';
  decimals: number | null;
  supplyUi: number | null;
  mintAuthorityActive: boolean | null;
  mintAuthority: string | null;
  freezeAuthorityActive: boolean | null;
  freezeAuthority: string | null;
  permanentDelegateActive: boolean;
  transferFeeBps: number | null;
  nonTransferable: boolean;
  extensions: string[];
  rpcSlot: number | null;
  topHoldersTop10Pct: number | null;
  source: 'solana-rpc' | 'coingecko-pro+rpc' | 'unavailable';
  flags: string[];
}

export type BacktestStrategyId = 'vwap-reversion' | 'ema-crossover' | 'vol-breakout';

export interface BacktestEquityPoint {
  timestamp: number;
  strategyEquity: number;
  buyHoldEquity: number;
  price: number;
}

export interface BacktestResult {
  strategyId: BacktestStrategyId;
  strategyName: string;
  feeBps: number;
  slippageBps: number;
  trades: number;
  winRatePct: number;
  netReturnPct: number;
  buyHoldReturnPct: number;
  excessReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  equityCurve: BacktestEquityPoint[];
}

export interface TailScoreBreakdown {
  total: number; // 0-100
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  pillars: {
    liquidityDepth: number; // 0-25
    orderflowHygiene: number; // 0-25
    onchainSafety: number; // 0-25
    lpCarryStability: number; // 0-25
  };
  redFlags: string[];
  greenChecks: string[];
}

export interface PoolForensicsReport {
  pool: PoolSummary;
  ohlcv: OhlcvCandle[];
  recentTrades: PoolTrade[];
  washTrade: WashTradeMetrics;
  execution: ExecutionAnalysis;
  lpCarry: LpCarryAnalysis;
  splAudit: SplMintAudit;
  backtests: Record<BacktestStrategyId, BacktestResult>;
  tailScore: TailScoreBreakdown;
  apiTier: ApiTier;
  generatedAt: string;
  dataSources: {
    marketData: string;
    onchainData: string;
    solanaRpc: string;
    executionQuotes: string;
  };
}
