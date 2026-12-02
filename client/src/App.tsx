import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type {
  BacktestStrategyId,
  MacroSnapshot,
  PoolForensicsReport,
  PoolSummary,
  UniverseLens,
} from '@shared/types';
import {
  formatAge,
  formatBps,
  formatPct,
  formatPrice,
  formatTimeShort,
  formatUsd,
  shortAddr,
} from './lib/format';
import { EquityChart, OhlcvChart, SlippageChart } from './components/Charts';

type WorkbenchTab = 'execution' | 'orderflow' | 'lp' | 'backtest';
type SortKey = 'reserve' | 'volume' | 'volToTvl' | 'score';

interface CustomQuoteResult {
  sizeUsd: number;
  executable: boolean;
  buyImpactBps: number | null;
  roundTripCostBps: number | null;
  effectiveBuyPriceUsd: number | null;
  routeHops?: number;
  routeLabels: string[];
}

const LENS_LABELS: Array<{ id: UniverseLens; label: string }> = [
  { id: 'trending', label: 'Trending' },
  { id: 'new', label: 'New' },
  { id: 'volume', label: 'Volume' },
  { id: 'rwa', label: 'RWA' },
];

function scoreColor(score: number): string {
  if (score >= 75) return '#4bcc00';
  if (score >= 55) return '#38bdf8';
  if (score >= 40) return '#f59e0b';
  return '#f87171';
}

function pillarColor(val: number): string {
  if (val >= 20) return '#4bcc00';
  if (val >= 14) return '#38bdf8';
  if (val >= 9) return '#f59e0b';
  return '#f87171';
}

export default function App() {
  const [macro, setMacro] = useState<MacroSnapshot | null>(null);
  const [lens, setLens] = useState<UniverseLens>('trending');
  const [sortBy, setSortBy] = useState<SortKey>('reserve');
  const [pools, setPools] = useState<PoolSummary[]>([]);
  const [universeLoading, setUniverseLoading] = useState(true);
  const [universeError, setUniverseError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);

  const [selectedPoolAddr, setSelectedPoolAddr] = useState<string | null>(null);
  const [feeTierBps, setFeeTierBps] = useState<number>(30);
  const [report, setReport] = useState<PoolForensicsReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<WorkbenchTab>('execution');
  const [selectedRangePct, setSelectedRangePct] = useState<number | null>(25);
  const [strategyId, setStrategyId] = useState<BacktestStrategyId>('vwap-reversion');

  const [customClipInput, setCustomClipInput] = useState('2500');
  const [customQuote, setCustomQuote] = useState<CustomQuoteResult | null>(null);
  const [customQuoteLoading, setCustomQuoteLoading] = useState(false);

  const [blinkPreview, setBlinkPreview] = useState<string | null>(null);
  const [blinkLoading, setBlinkLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = useCallback((key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
  }, []);

  // Load CoinGecko macro snapshot
  useEffect(() => {
    let active = true;
    fetch('/api/macro')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: MacroSnapshot | null) => {
        if (active && data) setMacro(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Load pool universe when lens changes
  const fetchUniverse = useCallback(async (targetLens: UniverseLens) => {
    setUniverseLoading(true);
    setUniverseError(null);
    setSearchActive(false);
    try {
      const res = await fetch(`/api/universe?lens=${encodeURIComponent(targetLens)}`);
      if (!res.ok) throw new Error(`Failed to load ${targetLens} pools (${res.status})`);
      const data = (await res.json()) as { pools: PoolSummary[] };
      setPools(data.pools ?? []);
      if (data.pools?.length > 0) {
        setSelectedPoolAddr((prev) => {
          if (prev && data.pools.some((p) => p.poolAddress === prev)) return prev;
          return data.pools[0].poolAddress;
        });
      }
    } catch (err) {
      setUniverseError(err instanceof Error ? err.message : 'Unable to fetch Solana pools');
    } finally {
      setUniverseLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchUniverse(lens);
  }, [lens, fetchUniverse]);

  // Search pools / paste Solana mint or pool address
  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      void fetchUniverse(lens);
      return;
    }
    setUniverseLoading(true);
    setUniverseError(null);
    setSearchActive(true);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(`Search failed (${res.status})`);
      const data = (await res.json()) as { pools: PoolSummary[] };
      setPools(data.pools ?? []);
      if (data.pools?.length > 0) {
        setSelectedPoolAddr(data.pools[0].poolAddress);
      } else {
        setUniverseError(`No Solana pools matched "${q}". Try a ticker (BONK, NVDAx) or mint address.`);
      }
    } catch (err) {
      setUniverseError(err instanceof Error ? err.message : 'Pool search error');
    } finally {
      setUniverseLoading(false);
    }
  };

  // Load deep forensics report for selected pool
  useEffect(() => {
    if (!selectedPoolAddr) return;
    let active = true;
    setReportLoading(true);
    setReportError(null);
    setCustomQuote(null);
    setBlinkPreview(null);

    fetch(
      `/api/pool/${encodeURIComponent(selectedPoolAddr)}/forensics?feeTierBps=${encodeURIComponent(
        String(feeTierBps)
      )}`
    )
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || `HTTP ${r.status}`);
        }
        return r.json() as Promise<PoolForensicsReport>;
      })
      .then((data) => {
        if (active) setReport(data);
      })
      .catch((err) => {
        if (active) setReportError(err instanceof Error ? err.message : 'Failed to load forensics');
      })
      .finally(() => {
        if (active) setReportLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedPoolAddr, feeTierBps]);

  const sortedPools = useMemo(() => {
    const copy = [...pools];
    copy.sort((a, b) => {
      if (sortBy === 'reserve') return b.reserveUsd - a.reserveUsd;
      if (sortBy === 'volume') return b.volume24hUsd - a.volume24hUsd;
      if (sortBy === 'volToTvl') return b.volToTvl - a.volToTvl;
      return b.quickScore - a.quickScore;
    });
    return copy;
  }, [pools, sortBy]);

  const handleCustomQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!report?.pool.baseMint) return;
    const size = Number(customClipInput);
    if (!Number.isFinite(size) || size < 10) return;

    setCustomQuoteLoading(true);
    try {
      const decParam =
        report.splAudit.decimals !== null ? `&decimals=${report.splAudit.decimals}` : '';
      const res = await fetch(
        `/api/quote/custom?mint=${encodeURIComponent(report.pool.baseMint)}&sizeUsd=${size}${decParam}`
      );
      if (res.ok) {
        const data = (await res.json()) as CustomQuoteResult;
        setCustomQuote(data);
      }
    } finally {
      setCustomQuoteLoading(false);
    }
  };

  const handleFetchBlink = async () => {
    if (!report?.pool.baseMint) return;
    setBlinkLoading(true);
    try {
      const res = await fetch(
        `/api/actions/inspect/${encodeURIComponent(report.pool.baseMint)}?poolAddress=${encodeURIComponent(
          report.pool.poolAddress
        )}`
      );
      const json = await res.json();
      setBlinkPreview(JSON.stringify(json, null, 2));
    } catch {
      setBlinkPreview('Unable to fetch Solana Actions payload.');
    } finally {
      setBlinkLoading(false);
    }
  };

  const activeBacktest = report?.backtests[strategyId];
  const buyPct = report
    ? report.washTrade.totalVolumeUsd > 0
      ? (report.washTrade.buyVolumeUsd / report.washTrade.totalVolumeUsd) * 100
      : 50
    : 50;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <a href="/" className="brand-mark" aria-label="TailScope home">
              <span className="brand-icon" aria-hidden="true">
                <Activity size={15} strokeWidth={2.4} />
              </span>
              <span>TailScope</span>
            </a>

            <div className="macro-strip mono" aria-label="Solana and Bitcoin macro market telemetry">
              <span className="macro-item">
                <span>SOL</span>
                <span className="macro-val">{macro ? formatPrice(macro.solUsd) : '...'}</span>
                {macro && (
                  <span className={macro.solChange24h >= 0 ? 'pos' : 'neg'}>
                    {formatPct(macro.solChange24h)}
                  </span>
                )}
              </span>
              <span className="macro-item">
                <span>BTC</span>
                <span className="macro-val">{macro ? formatUsd(macro.btcUsd, false) : '...'}</span>
              </span>
              {macro?.solPerpFundingPct !== null && macro?.solPerpFundingPct !== undefined && (
                <span className="macro-item">
                  <span>SOL funding</span>
                  <span className={macro.solPerpFundingPct >= 0 ? 'pos' : 'neg'}>
                    {formatPct(macro.solPerpFundingPct)}
                  </span>
                </span>
              )}
              {macro?.solOpenInterestUsd !== null && macro?.solOpenInterestUsd !== undefined && (
                <span className="macro-item macro-oi">
                  <span>SOL OI</span>
                  <span className="macro-val">{formatUsd(macro.solOpenInterestUsd)}</span>
                </span>
              )}
            </div>
          </div>

          <form className="search-form" onSubmit={handleSearch} role="search">
            <Search size={15} color="#7f93ad" aria-hidden="true" />
            <input
              type="text"
              className="search-input"
              placeholder="Search Solana ticker, RWA (NVDAx), or paste mint/pool address"
              aria-label="Search Solana pool or paste mint address"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <button type="submit" className="search-btn">
              Inspect
            </button>
          </form>

          <div className="topbar-right">
            <span className="tier-label mono">
              {macro?.tier === 'analyst-pro' ? 'Analyst Pro API' : 'CoinGecko Live'}
            </span>
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noopener noreferrer"
              className="cg-attr-link"
            >
              <span>Data provided by CoinGecko</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>

      <main className="workspace">
        {/* Left Rail: Solana Long-Tail Pool Universe */}
        <aside className="panel scanner-panel" aria-label="Solana pool scanner">
          <div className="scanner-header">
            <div className="scanner-title-row">
              <h2 className="section-heading">
                {searchActive ? 'Search results' : 'Solana pool universe'}
              </h2>
              <button
                type="button"
                className="copy-btn"
                onClick={() => void fetchUniverse(lens)}
                aria-label="Refresh pool list"
              >
                <RefreshCw size={12} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="segmented" role="tablist" aria-label="Pool discovery lens">
              {LENS_LABELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={!searchActive && lens === item.id}
                  className={`seg-btn ${!searchActive && lens === item.id ? 'active' : ''}`}
                  onClick={() => {
                    setSearchQuery('');
                    setLens(item.id);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="scanner-controls">
              <span className="mono">{sortedPools.length} pools</span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>Sort</span>
                <select
                  className="select-compact"
                  aria-label="Sort pools by metric"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                >
                  <option value="reserve">Reserve USD</option>
                  <option value="volume">24h Volume</option>
                  <option value="volToTvl">Vol / TVL</option>
                  <option value="score">Quick Score</option>
                </select>
              </label>
            </div>
          </div>

          <div className="pool-list">
            {universeLoading && <div className="loading-state">Loading live Solana pools...</div>}
            {!universeLoading && universeError && <div className="error-state">{universeError}</div>}
            {!universeLoading &&
              !universeError &&
              sortedPools.map((p) => {
                const isSelected = p.poolAddress === selectedPoolAddr;
                return (
                  <button
                    key={p.poolAddress}
                    type="button"
                    className={`pool-row ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedPoolAddr(p.poolAddress)}
                  >
                    <div className="pool-row-main">
                      <div className="pool-name-line">
                        {p.baseImageUrl ? (
                          <img
                            src={p.baseImageUrl}
                            alt=""
                            className="token-avatar"
                            loading="lazy"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <span className="token-avatar-fallback" aria-hidden="true">
                            {p.baseSymbol.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                        <span className="pool-pair">{p.name}</span>
                      </div>
                      <div className="pool-meta-line mono">
                        <span>{p.dexName}</span>
                        <span>{formatAge(p.ageHours)}</span>
                        <span>TVL {formatUsd(p.reserveUsd)}</span>
                      </div>
                    </div>

                    <div className="pool-row-right mono">
                      <span className="pool-price">{formatPrice(p.priceUsd)}</span>
                      <div className="pool-submetrics">
                        <span className={p.priceChange24h >= 0 ? 'pos' : 'neg'}>
                          {formatPct(p.priceChange24h)}
                        </span>
                        <span>Vol {formatUsd(p.volume24hUsd)}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
          </div>
        </aside>

        {/* Right Stage: Deep Pool Microstructure & Execution Forensics */}
        <section className="workbench" aria-label="Selected pool forensics workbench">
          <div className="panel">
            {reportLoading && !report && (
              <div className="loading-state">
                Fetching live CoinGecko OHLCV, swap tape, Solana RPC mint authority, and Jupiter
                execution curves...
              </div>
            )}

            {reportError && !report && <div className="error-state">{reportError}</div>}

            {report && (
              <>
                <div className="workbench-header">
                  <div className="pool-identity">
                    <div className="pool-title-row">
                      <h1 className="pool-hero-title">{report.pool.name}</h1>
                      <span className="pool-price-hero mono">
                        {formatPrice(report.pool.priceUsd)}
                      </span>
                      <span
                        className={`mono ${report.pool.priceChange24h >= 0 ? 'pos' : 'neg'}`}
                        style={{ fontSize: '0.95rem', fontWeight: 600 }}
                      >
                        {formatPct(report.pool.priceChange24h)} (24h)
                      </span>
                      {reportLoading && (
                        <span style={{ fontSize: '0.8125rem', color: '#7f93ad' }}>
                          Updating...
                        </span>
                      )}
                    </div>

                    <div className="pool-subinfo">
                      <span>{report.pool.dexName}</span>
                      <span className="mono">Age {formatAge(report.pool.ageHours)}</span>
                      <button
                        type="button"
                        className="copy-btn mono"
                        onClick={() => copyText('mint', report.pool.baseMint)}
                      >
                        {copiedKey === 'mint' ? <Check size={12} /> : <Copy size={12} />}
                        <span>Mint {shortAddr(report.pool.baseMint)}</span>
                      </button>
                      <button
                        type="button"
                        className="copy-btn mono"
                        onClick={() => copyText('pool', report.pool.poolAddress)}
                      >
                        {copiedKey === 'pool' ? <Check size={12} /> : <Copy size={12} />}
                        <span>Pool {shortAddr(report.pool.poolAddress)}</span>
                      </button>
                      <a
                        href={`https://www.geckoterminal.com/solana/pools/${report.pool.poolAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        GeckoTerminal
                      </a>
                      <a
                        href={`https://solscan.io/token/${report.pool.baseMint}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Solscan
                      </a>
                    </div>
                  </div>

                  <div className="score-summary">
                    <div className="score-ring-wrap">
                      <span
                        className="score-number mono"
                        style={{ color: scoreColor(report.tailScore.total) }}
                      >
                        {report.tailScore.total}
                      </span>
                      <span className="score-grade mono">
                        TailScore {report.tailScore.grade}
                      </span>
                    </div>

                    <div className="pillar-bars">
                      {[
                        { label: 'Liquidity', val: report.tailScore.pillars.liquidityDepth },
                        { label: 'Orderflow', val: report.tailScore.pillars.orderflowHygiene },
                        { label: 'SPL safety', val: report.tailScore.pillars.onchainSafety },
                        { label: 'LP carry', val: report.tailScore.pillars.lpCarryStability },
                      ].map((p) => (
                        <div className="pillar-row" key={p.label}>
                          <div className="pillar-label-row">
                            <span>{p.label}</span>
                            <span className="mono">{p.val}/25</span>
                          </div>
                          <div className="pillar-track">
                            <div
                              className="pillar-fill"
                              style={{
                                width: `${(p.val / 25) * 100}%`,
                                background: pillarColor(p.val),
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Risk & Verification Summary */}
                <div className="flags-grid">
                  <div className="flag-col">
                    <span className="flag-col-title">Risk diagnostics</span>
                    {report.tailScore.redFlags.length === 0 ? (
                      <span style={{ fontSize: '0.8125rem', color: '#7f93ad' }}>
                        No critical execution or authority red flags detected.
                      </span>
                    ) : (
                      <ul className="flag-list">
                        {report.tailScore.redFlags.map((flag) => (
                          <li key={flag} className="flag-item">
                            <AlertTriangle size={14} color="#f59e0b" style={{ flexShrink: 0 }} />
                            <span>{flag}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="flag-col">
                    <span className="flag-col-title">Verified checks</span>
                    {report.tailScore.greenChecks.length === 0 ? (
                      <span style={{ fontSize: '0.8125rem', color: '#7f93ad' }}>
                        Proceed with tight slippage limits on thin long-tail pools.
                      </span>
                    ) : (
                      <ul className="flag-list">
                        {report.tailScore.greenChecks.map((check) => (
                          <li key={check} className="flag-item">
                            <CheckCircle2 size={14} color="#4bcc00" style={{ flexShrink: 0 }} />
                            <span>{check}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* 5-Column Key Quantitative Metrics */}
                <div className="metrics-strip">
                  <div className="metric-cell">
                    <span className="metric-label">Reported reserve</span>
                    <span className="metric-value mono">{formatUsd(report.pool.reserveUsd)}</span>
                    <span className="metric-sub mono">
                      Vol/TVL {report.pool.volToTvl.toFixed(2)}x
                    </span>
                  </div>
                  <div className="metric-cell">
                    <span className="metric-label">Max size at 2% impact</span>
                    <span className="metric-value mono">
                      {formatUsd(report.execution.maxClipAt200BpsUsd)}
                    </span>
                    <span className="metric-sub mono">{report.execution.verdict}</span>
                  </div>
                  <div className="metric-cell">
                    <span className="metric-label">Wash-trade estimate</span>
                    <span className="metric-value mono">
                      {report.washTrade.washVolumePct.toFixed(1)}%
                    </span>
                    <span className="metric-sub mono">
                      {report.washTrade.uniqueWallets} wallets ({report.washTrade.verdict})
                    </span>
                  </div>
                  <div className="metric-cell">
                    <span className="metric-label">SPL mint authorities</span>
                    <span className="metric-value mono">{report.splAudit.tokenProgram}</span>
                    <span className="metric-sub mono">
                      Mint{' '}
                      {report.splAudit.mintAuthorityActive === false
                        ? 'revoked'
                        : report.splAudit.mintAuthorityActive === true
                          ? 'active'
                          : 'n/a'}{' '}
                      / Freeze{' '}
                      {report.splAudit.freezeAuthorityActive === false
                        ? 'revoked'
                        : report.splAudit.freezeAuthorityActive === true
                          ? 'active'
                          : 'n/a'}
                    </span>
                  </div>
                  <div className="metric-cell">
                    <span className="metric-label">Realized volatility</span>
                    <span className="metric-value mono">
                      {report.lpCarry.annualizedVolPct.toFixed(0)}%
                    </span>
                    <span className="metric-sub mono">
                      {report.lpCarry.windowHours}h IL {report.lpCarry.fullRangeIlPct.toFixed(2)}%
                    </span>
                  </div>
                </div>

                {/* Workbench Tabs */}
                <div className="tabs-bar">
                  <div className="tabs-list" role="tablist" aria-label="Forensics modules">
                    {[
                      { id: 'execution', label: 'Execution & SPL audit' },
                      { id: 'orderflow', label: 'Orderflow & wash-trade' },
                      { id: 'lp', label: 'LP carry & IL planner' },
                      { id: 'backtest', label: 'Backtest & Solana Blink' },
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === t.id}
                        className={`tab-btn ${activeTab === t.id ? 'active' : ''}`}
                        onClick={() => setActiveTab(t.id as WorkbenchTab)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* TAB 1: Execution Depth & Solana RPC SPL Audit */}
                {activeTab === 'execution' && (
                  <div className="tab-body">
                    <form className="sizer-bar" onSubmit={handleCustomQuote}>
                      <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>
                        Live Jupiter clip simulator
                      </span>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: '0.8125rem', color: '#a3b3c9' }}>USDC size</span>
                        <input
                          type="number"
                          min={10}
                          max={250000}
                          step="any"
                          className="sizer-input mono"
                          value={customClipInput}
                          onChange={(e) => setCustomClipInput(e.target.value)}
                        />
                      </label>
                      <button type="submit" className="primary-btn" disabled={customQuoteLoading}>
                        {customQuoteLoading ? 'Quoting...' : 'Quote via Jupiter'}
                      </button>
                      {customQuote && (
                        <span className="mono" style={{ fontSize: '0.8125rem', color: '#f1f5f9' }}>
                          {customQuote.executable
                            ? `Impact ${formatBps(customQuote.buyImpactBps)} | Round-trip ${formatBps(
                                customQuote.roundTripCostBps
                              )} | Venues: ${customQuote.routeLabels.join(', ') || 'Direct'}`
                            : 'No route available at this notional size.'}
                        </span>
                      )}
                    </form>

                    <div className="two-col">
                      <div className="sub-block">
                        <div className="block-header">
                          <h2 className="block-title">Executable depth vs theoretical TVL</h2>
                          <span className="block-caption mono">
                            Depth ratio {(report.execution.effectiveDepthRatio * 100).toFixed(1)}%
                          </span>
                        </div>
                        <SlippageChart clips={report.execution.clips} />

                        <div className="data-table-wrap">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Clip</th>
                                <th className="right">Impact</th>
                                <th className="right">Round-trip</th>
                                <th className="right">xy=k</th>
                                <th className="right">Ratio</th>
                                <th>Venues</th>
                              </tr>
                            </thead>
                            <tbody className="mono">
                              {report.execution.clips.map((c) => (
                                <tr key={c.sizeUsd}>
                                  <td>{formatUsd(c.sizeUsd)}</td>
                                  <td className="right">
                                    {c.executable ? formatBps(c.buyImpactBps) : 'No route'}
                                  </td>
                                  <td className="right">
                                    {c.roundTripCostBps !== null
                                      ? formatBps(c.roundTripCostBps)
                                      : 'N/A'}
                                  </td>
                                  <td className="right">{formatBps(c.theoreticalCpImpactBps)}</td>
                                  <td className="right">
                                    {c.phantomRatio !== null ? `${c.phantomRatio.toFixed(2)}x` : 'N/A'}
                                  </td>
                                  <td style={{ fontFamily: 'var(--font-sans)' }}>
                                    {c.routeLabels.slice(0, 2).join(', ') || 'None'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className="sub-block">
                        <div className="block-header">
                          <h2 className="block-title">Solana RPC SPL & Token-2022 audit</h2>
                          <span className="block-caption mono">
                            {report.splAudit.rpcSlot
                              ? `Slot ${report.splAudit.rpcSlot.toLocaleString()}`
                              : report.dataSources.solanaRpc}
                          </span>
                        </div>

                        <div className="kv-grid">
                          <div className="kv-item">
                            <span className="kv-key">Token program</span>
                            <span className="kv-val mono">{report.splAudit.tokenProgram}</span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Decimals / Supply</span>
                            <span className="kv-val mono">
                              {report.splAudit.decimals ?? 'N/A'} /{' '}
                              {report.splAudit.supplyUi !== null
                                ? report.splAudit.supplyUi.toLocaleString('en-US', {
                                    maximumFractionDigits: 0,
                                  })
                                : 'N/A'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Mint authority</span>
                            <span
                              className={`kv-val mono ${
                                report.splAudit.mintAuthorityActive === false
                                  ? 'pos'
                                  : report.splAudit.mintAuthorityActive === true
                                    ? 'neg'
                                    : ''
                              }`}
                            >
                              {report.splAudit.mintAuthorityActive === false
                                ? 'Revoked (immutable supply)'
                                : report.splAudit.mintAuthorityActive === true
                                  ? `Active (${shortAddr(report.splAudit.mintAuthority)})`
                                  : 'Unavailable'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Freeze authority</span>
                            <span
                              className={`kv-val mono ${
                                report.splAudit.freezeAuthorityActive === false
                                  ? 'pos'
                                  : report.splAudit.freezeAuthorityActive === true
                                    ? 'neg'
                                    : ''
                              }`}
                            >
                              {report.splAudit.freezeAuthorityActive === false
                                ? 'Revoked'
                                : report.splAudit.freezeAuthorityActive === true
                                  ? `Active (${shortAddr(report.splAudit.freezeAuthority)})`
                                  : 'Unavailable'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Permanent delegate</span>
                            <span
                              className={`kv-val mono ${
                                report.splAudit.permanentDelegateActive ? 'neg' : 'pos'
                              }`}
                            >
                              {report.splAudit.permanentDelegateActive ? 'Active (High Risk)' : 'None'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Token-2022 transfer fee</span>
                            <span className="kv-val mono">
                              {report.splAudit.transferFeeBps !== null
                                ? `${report.splAudit.transferFeeBps} bps`
                                : '0 bps'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Spot vs Jupiter basis</span>
                            <span className="kv-val mono">
                              {report.execution.spotVsJupiterBps !== null
                                ? `${report.execution.spotVsJupiterBps > 0 ? '+' : ''}${
                                    report.execution.spotVsJupiterBps
                                  } bps`
                                : 'N/A'}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Token-2022 extensions</span>
                            <span className="kv-val mono">
                              {report.splAudit.extensions.length > 0
                                ? report.splAudit.extensions.join(', ')
                                : 'Standard SPL'}
                            </span>
                          </div>
                        </div>

                        <div className="kv-grid">
                          <div className="kv-item">
                            <span className="kv-key">Max clip at 100 bps</span>
                            <span className="kv-val mono">
                              {formatUsd(report.execution.maxClipAt100BpsUsd)}
                            </span>
                          </div>
                          <div className="kv-item">
                            <span className="kv-key">Max clip at 500 bps</span>
                            <span className="kv-val mono">
                              {formatUsd(report.execution.maxClipAt500BpsUsd)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 2: Orderflow & Wash-Trade Forensics */}
                {activeTab === 'orderflow' && (
                  <div className="tab-body">
                    <div className="kv-grid kv-grid-4">
                      <div className="kv-item">
                        <span className="kv-key">Sampled swaps</span>
                        <span className="kv-val mono">{report.washTrade.tradeCount}</span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Unique wallets</span>
                        <span className="kv-val mono">{report.washTrade.uniqueWallets}</span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Top-3 wallet share</span>
                        <span className="kv-val mono">
                          {report.washTrade.top3SharePct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Orderflow imbalance (OFI)</span>
                        <span
                          className={`kv-val mono ${report.washTrade.ofi >= 0 ? 'pos' : 'neg'}`}
                        >
                          {report.washTrade.ofi >= 0 ? '+' : ''}
                          {(report.washTrade.ofi * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Wash-suspect wallets</span>
                        <span className="kv-val mono">{report.washTrade.washWalletCount}</span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Round-trip wash share</span>
                        <span className="kv-val mono">
                          {report.washTrade.washVolumePct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Wallet HHI</span>
                        <span className="kv-val mono">
                          {report.washTrade.walletHhi.toFixed(3)}
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Median / P90 swap</span>
                        <span className="kv-val mono">
                          {formatUsd(report.washTrade.medianTradeUsd)} /{' '}
                          {formatUsd(report.washTrade.p90TradeUsd)}
                        </span>
                      </div>
                    </div>

                    {/* Buy vs Sell Bar */}
                    <div className="sub-block">
                      <div className="pillar-label-row mono">
                        <span className="pos">
                          Buy flow {formatUsd(report.washTrade.buyVolumeUsd)} ({buyPct.toFixed(1)}%)
                        </span>
                        <span className="neg">
                          Sell flow {formatUsd(report.washTrade.sellVolumeUsd)} (
                          {(100 - buyPct).toFixed(1)}%)
                        </span>
                      </div>
                      <div
                        style={{
                          height: 8,
                          background: '#f87171',
                          borderRadius: 4,
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${buyPct}%`,
                            height: '100%',
                            background: '#4bcc00',
                          }}
                        />
                      </div>
                    </div>

                    <div className="two-col">
                      <div className="sub-block">
                        <div className="block-header">
                          <h2 className="block-title">Top active wallets</h2>
                          <span className="block-caption">
                            Flags round-trip buy/sell wallets within 15m
                          </span>
                        </div>
                        <div className="data-table-wrap">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Wallet</th>
                                <th className="right">Swaps</th>
                                <th className="right">Buy USD</th>
                                <th className="right">Sell USD</th>
                                <th className="right">Share</th>
                                <th>Classification</th>
                              </tr>
                            </thead>
                            <tbody className="mono">
                              {report.washTrade.topWallets.map((w) => (
                                <tr key={w.wallet}>
                                  <td>
                                    <a
                                      href={`https://solscan.io/account/${w.wallet}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      {shortAddr(w.wallet)}
                                    </a>
                                  </td>
                                  <td className="right">{w.trades}</td>
                                  <td className="right pos">{formatUsd(w.buyUsd)}</td>
                                  <td className="right neg">{formatUsd(w.sellUsd)}</td>
                                  <td className="right">{w.sharePct.toFixed(1)}%</td>
                                  <td style={{ fontFamily: 'var(--font-sans)' }}>
                                    <span
                                      className={`status-pill ${
                                        w.isWashSuspect ? 'status-warn' : 'status-good'
                                      }`}
                                    >
                                      {w.isWashSuspect ? 'Wash suspect' : 'Organic'}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className="sub-block">
                        <div className="block-header">
                          <h2 className="block-title">Live onchain swap tape</h2>
                          <span className="block-caption">GeckoTerminal Solana trades</span>
                        </div>
                        <div className="data-table-wrap" style={{ maxHeight: 330, overflowY: 'auto' }}>
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Time</th>
                                <th>Side</th>
                                <th className="right">Notional</th>
                                <th className="right">Price</th>
                                <th>Trader</th>
                              </tr>
                            </thead>
                            <tbody className="mono">
                              {report.recentTrades.slice(0, 25).map((tr) => (
                                <tr key={`${tr.txHash}-${tr.timestamp}`}>
                                  <td>{formatTimeShort(tr.timestamp)}</td>
                                  <td className={tr.side === 'buy' ? 'pos' : 'neg'}>
                                    {tr.side === 'buy' ? 'Buy' : 'Sell'}
                                  </td>
                                  <td className="right">{formatUsd(tr.volumeUsd)}</td>
                                  <td className="right">{formatPrice(tr.priceUsd)}</td>
                                  <td>
                                    <a
                                      href={`https://solscan.io/tx/${tr.txHash}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      {shortAddr(tr.wallet)}
                                    </a>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 3: LP Carry & Impermanent Loss Planner */}
                {activeTab === 'lp' && (
                  <div className="tab-body">
                    <div className="sizer-bar">
                      <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>
                        Pool fee tier assumption
                      </span>
                      <div
                        className="segmented"
                        style={{ width: 280 }}
                        role="radiogroup"
                        aria-label="Pool fee tier in basis points"
                      >
                        {[10, 25, 30, 100].map((bps) => (
                          <button
                            key={bps}
                            type="button"
                            className={`seg-btn mono ${feeTierBps === bps ? 'active' : ''}`}
                            onClick={() => setFeeTierBps(bps)}
                          >
                            {(bps / 100).toFixed(2)}%
                          </button>
                        ))}
                      </div>
                      <span className="mono" style={{ fontSize: '0.8125rem', color: '#a3b3c9' }}>
                        Window {report.lpCarry.windowHours}h | Return{' '}
                        {formatPct(report.lpCarry.priceReturnPct)} | Ann. Vol{' '}
                        {report.lpCarry.annualizedVolPct.toFixed(0)}%
                      </span>
                    </div>

                    <OhlcvChart candles={report.ohlcv} rangePct={selectedRangePct} />

                    <div className="sub-block">
                      <div className="block-header">
                        <h2 className="block-title">CLMM range carry vs realized impermanent loss</h2>
                        <span className="block-caption">
                          Click any row to overlay that liquidity band on the OHLCV chart
                        </span>
                      </div>

                      <div className="data-table-wrap">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>LP range</th>
                              <th className="right">Efficiency</th>
                              <th className="right">In-range time</th>
                              <th className="right">Est. fee APR</th>
                              <th className="right">Window IL</th>
                              <th className="right">Ann. IL drag</th>
                              <th className="right">Net carry APR</th>
                              <th>Verdict</th>
                            </tr>
                          </thead>
                          <tbody className="mono">
                            {report.lpCarry.scenarios.map((s) => (
                              <tr
                                key={s.label}
                                className={selectedRangePct === s.rangePct ? 'row-active' : ''}
                                style={{ cursor: 'pointer' }}
                                onClick={() => setSelectedRangePct(s.rangePct)}
                              >
                                <td style={{ fontFamily: 'var(--font-sans)', fontWeight: 500 }}>
                                  {s.label}
                                </td>
                                <td className="right">{s.capitalMultiplier.toFixed(1)}x</td>
                                <td className="right">{s.inRangePct.toFixed(0)}%</td>
                                <td className="right pos">{s.estFeeAprPct.toFixed(1)}%</td>
                                <td className="right neg">-{s.realizedIlPct.toFixed(2)}%</td>
                                <td className="right neg">-{s.annualizedIlPct.toFixed(1)}%</td>
                                <td
                                  className={`right ${s.netCarryAprPct >= 0 ? 'pos' : 'neg'}`}
                                  style={{ fontWeight: 600 }}
                                >
                                  {formatPct(s.netCarryAprPct)}
                                </td>
                                <td style={{ fontFamily: 'var(--font-sans)' }}>
                                  <span
                                    className={`status-pill ${
                                      s.verdict === 'Positive Carry'
                                        ? 'status-good'
                                        : s.verdict === 'Marginal'
                                          ? 'status-warn'
                                          : 'status-bad'
                                    }`}
                                  >
                                    {s.verdict}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 4: Fee & Slippage-Adjusted Backtest + Solana Actions Blink */}
                {activeTab === 'backtest' && activeBacktest && (
                  <div className="tab-body">
                    <div className="sizer-bar">
                      <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>
                        Survivorship-free OHLCV strategy
                      </span>
                      <div
                        className="segmented"
                        style={{ gridTemplateColumns: 'repeat(3, 1fr)', width: 390 }}
                        role="radiogroup"
                        aria-label="Backtest strategy"
                      >
                        {(
                          [
                            ['vwap-reversion', 'VWAP Reversion'],
                            ['ema-crossover', 'EMA 6/18'],
                            ['vol-breakout', 'Vol Breakout'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={`seg-btn ${strategyId === id ? 'active' : ''}`}
                            onClick={() => setStrategyId(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <span className="mono" style={{ fontSize: '0.8125rem', color: '#a3b3c9' }}>
                        Cost per leg: {activeBacktest.feeBps} bps fee +{' '}
                        {activeBacktest.slippageBps} bps live Jupiter impact
                      </span>
                    </div>

                    <EquityChart points={activeBacktest.equityCurve} />

                    <div className="kv-grid kv-grid-4">
                      <div className="kv-item">
                        <span className="kv-key">Strategy net return</span>
                        <span
                          className={`kv-val mono ${activeBacktest.netReturnPct >= 0 ? 'pos' : 'neg'}`}
                        >
                          {formatPct(activeBacktest.netReturnPct)}
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Buy and hold return</span>
                        <span
                          className={`kv-val mono ${
                            activeBacktest.buyHoldReturnPct >= 0 ? 'pos' : 'neg'
                          }`}
                        >
                          {formatPct(activeBacktest.buyHoldReturnPct)}
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Max drawdown</span>
                        <span className="kv-val mono neg">
                          -{activeBacktest.maxDrawdownPct.toFixed(2)}%
                        </span>
                      </div>
                      <div className="kv-item">
                        <span className="kv-key">Sharpe / Win rate</span>
                        <span className="kv-val mono">
                          {activeBacktest.sharpeRatio.toFixed(2)} / {activeBacktest.winRatePct}% (
                          {activeBacktest.trades} trades)
                        </span>
                      </div>
                    </div>

                    <div className="blink-box">
                      <div className="block-header" style={{ paddingBottom: 6 }}>
                        <h2 className="block-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <ShieldCheck size={17} color="#4bcc00" />
                          <span>Solana Actions / Blink pre-trade risk endpoint</span>
                        </h2>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button
                            type="button"
                            className="copy-btn mono"
                            onClick={() =>
                              copyText(
                                'blink',
                                `${window.location.origin}/api/actions/inspect/${report.pool.baseMint}`
                              )
                            }
                          >
                            {copiedKey === 'blink' ? <Check size={12} /> : <Copy size={12} />}
                            <span>Copy Action URL</span>
                          </button>
                          <button
                            type="button"
                            className="primary-btn"
                            style={{ height: 28, padding: '0 10px' }}
                            onClick={() => void handleFetchBlink()}
                            disabled={blinkLoading}
                          >
                            {blinkLoading ? 'Loading...' : 'Preview Blink JSON'}
                          </button>
                        </div>
                      </div>
                      <span className="mono" style={{ fontSize: '0.8125rem', color: '#a3b3c9' }}>
                        GET /api/actions/inspect/{report.pool.baseMint}
                      </span>
                      {blinkPreview && <pre className="code-pre">{blinkPreview}</pre>}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="footer-inner">
          <div>
            <strong>TailScope</strong> for Solana traders and liquidity providers.{' '}
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">
              Data provided by CoinGecko
            </a>{' '}
            and{' '}
            <a href="https://www.geckoterminal.com/" target="_blank" rel="noopener noreferrer">
              On-chain data provided by GeckoTerminal
            </a>
            .
          </div>
          <div className="footer-links mono">
            <span>Solana Mainnet RPC</span>
            <span>Jupiter Quote API v1</span>
            <a href="/actions.json" target="_blank" rel="noopener noreferrer">
              actions.json
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
