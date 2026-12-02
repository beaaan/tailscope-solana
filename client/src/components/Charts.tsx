import type {
  BacktestEquityPoint,
  OhlcvCandle,
  SlippageQuotePoint,
} from '@shared/types';
import { formatPrice, formatUsd } from '../lib/format';

export function SlippageChart({ clips }: { clips: SlippageQuotePoint[] }) {
  const width = 560;
  const height = 210;
  const padL = 54;
  const padR = 18;
  const padT = 16;
  const padB = 34;

  const valid = clips.filter((c) => c.executable && c.buyImpactBps !== null);
  if (valid.length === 0) {
    return (
      <div className="chart-box">
        <div className="loading-state">No executable Jupiter routes returned for this mint.</div>
      </div>
    );
  }

  const maxBps = Math.max(
    100,
    ...clips.map((c) => Math.max(c.buyImpactBps ?? 0, Math.min(2000, c.theoreticalCpImpactBps)))
  );
  const yMax = Math.ceil(maxBps / 50) * 50;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xPos = (idx: number) =>
    clips.length <= 1 ? padL + plotW / 2 : padL + (idx / (clips.length - 1)) * plotW;
  const yPos = (bps: number) => padT + plotH - (Math.min(yMax, bps) / yMax) * plotH;

  const actualPts = clips
    .map((c, idx) => (c.buyImpactBps !== null ? `${xPos(idx)},${yPos(c.buyImpactBps)}` : null))
    .filter((p): p is string => Boolean(p))
    .join(' ');

  const theoPts = clips
    .map((c, idx) => `${xPos(idx)},${yPos(Math.min(yMax, c.theoreticalCpImpactBps))}`)
    .join(' ');

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(yMax * f));

  return (
    <div className="chart-box">
      <div className="chart-legend">
        <span>
          <span className="legend-dot" style={{ background: '#4bcc00' }} />
          Live Jupiter impact (bps)
        </span>
        <span>
          <span className="legend-dot" style={{ background: '#38bdf8' }} />
          Theoretical constant-product impact (xy=k)
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label="Jupiter execution slippage curve versus theoretical pool depth"
      >
        {yTicks.map((tick) => {
          const y = yPos(tick);
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1e2c42" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="#7f93ad"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
              >
                {tick}
              </text>
            </g>
          );
        })}

        <polyline
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeDasharray="5 4"
          points={theoPts}
        />

        {actualPts && (
          <polyline fill="none" stroke="#4bcc00" strokeWidth="2.5" points={actualPts} />
        )}

        {clips.map((c, idx) => {
          const x = xPos(idx);
          return (
            <g key={c.sizeUsd}>
              <text
                x={x}
                y={height - 10}
                textAnchor="middle"
                fill="#a3b3c9"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
              >
                {formatUsd(c.sizeUsd)}
              </text>
              {c.buyImpactBps !== null && (
                <>
                  <circle
                    cx={x}
                    cy={yPos(c.buyImpactBps)}
                    r="4.5"
                    fill="#070b12"
                    stroke="#4bcc00"
                    strokeWidth="2.5"
                  />
                  <text
                    x={x}
                    y={Math.max(12, yPos(c.buyImpactBps) - 10)}
                    textAnchor="middle"
                    fill="#f1f5f9"
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {c.buyImpactBps.toFixed(0)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function OhlcvChart({
  candles,
  rangePct,
}: {
  candles: OhlcvCandle[];
  rangePct: number | null;
}) {
  const width = 620;
  const height = 225;
  const padL = 68;
  const padR = 16;
  const padT = 14;
  const padB = 28;

  if (candles.length < 2) {
    return (
      <div className="chart-box">
        <div className="loading-state">Insufficient hourly OHLCV candles for this pool.</div>
      </div>
    );
  }

  const startPrice = candles[0].close;
  const lowerBand = rangePct !== null ? startPrice / (1 + rangePct / 100) : null;
  const upperBand = rangePct !== null ? startPrice * (1 + rangePct / 100) : null;

  const minPrice = Math.min(
    ...candles.map((c) => c.low || c.close),
    lowerBand ?? Infinity
  );
  const maxPrice = Math.max(
    ...candles.map((c) => c.high || c.close),
    upperBand ?? -Infinity
  );
  const span = Math.max(maxPrice - minPrice, maxPrice * 0.01, 1e-12);
  const maxVol = Math.max(1, ...candles.map((c) => c.volumeUsd));

  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xPos = (i: number) => padL + (i / (candles.length - 1)) * plotW;
  const yPos = (p: number) => padT + plotH - ((p - minPrice) / span) * plotH;

  const linePts = candles.map((c, i) => `${xPos(i)},${yPos(c.close)}`).join(' ');
  const areaPts = `${padL},${padT + plotH} ${linePts} ${xPos(candles.length - 1)},${padT + plotH}`;

  const yTicks = [minPrice, minPrice + span * 0.5, maxPrice];

  return (
    <div className="chart-box">
      <div className="chart-legend">
        <span>
          <span className="legend-dot" style={{ background: '#38bdf8' }} />
          Hourly close (GeckoTerminal OHLCV)
        </span>
        {rangePct !== null && (
          <span>
            <span className="legend-dot" style={{ background: '#4bcc00' }} />
            Selected CLMM band (±{rangePct}%)
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label="Hourly pool OHLCV price and CLMM liquidity range chart"
      >
        <defs>
          <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {lowerBand !== null && upperBand !== null && (
          <rect
            x={padL}
            y={yPos(upperBand)}
            width={plotW}
            height={Math.max(2, yPos(lowerBand) - yPos(upperBand))}
            fill="rgba(75, 204, 0, 0.10)"
            stroke="rgba(75, 204, 0, 0.45)"
            strokeDasharray="4 3"
          />
        )}

        {yTicks.map((p, idx) => {
          const y = yPos(p);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1e2c42" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="#7f93ad"
                fontSize="10.5"
                fontFamily="JetBrains Mono, monospace"
              >
                {formatPrice(p)}
              </text>
            </g>
          );
        })}

        {/* Volume bars at bottom 22% */}
        {candles.map((c, i) => {
          const barH = (c.volumeUsd / maxVol) * (plotH * 0.24);
          const barW = Math.max(2, plotW / candles.length - 1.5);
          return (
            <rect
              key={c.timestamp}
              x={xPos(i) - barW / 2}
              y={padT + plotH - barH}
              width={barW}
              height={barH}
              fill="rgba(148, 163, 184, 0.22)"
            />
          );
        })}

        <polygon points={areaPts} fill="url(#priceFill)" />
        <polyline fill="none" stroke="#38bdf8" strokeWidth="2" points={linePts} />
      </svg>
    </div>
  );
}

export function EquityChart({ points }: { points: BacktestEquityPoint[] }) {
  const width = 620;
  const height = 210;
  const padL = 52;
  const padR = 16;
  const padT = 14;
  const padB = 28;

  if (points.length < 2) {
    return (
      <div className="chart-box">
        <div className="loading-state">Insufficient candles to render equity curve.</div>
      </div>
    );
  }

  const allVals = points.flatMap((p) => [p.strategyEquity, p.buyHoldEquity]);
  const minVal = Math.min(...allVals, 95);
  const maxVal = Math.max(...allVals, 105);
  const span = Math.max(maxVal - minVal, 1);

  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const xPos = (i: number) => padL + (i / (points.length - 1)) * plotW;
  const yPos = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;

  const stratPts = points.map((p, i) => `${xPos(i)},${yPos(p.strategyEquity)}`).join(' ');
  const holdPts = points.map((p, i) => `${xPos(i)},${yPos(p.buyHoldEquity)}`).join(' ');
  const yTicks = [minVal, (minVal + maxVal) / 2, maxVal];

  return (
    <div className="chart-box">
      <div className="chart-legend">
        <span>
          <span className="legend-dot" style={{ background: '#4bcc00' }} />
          Strategy equity (net of fee + Jupiter slippage)
        </span>
        <span>
          <span className="legend-dot" style={{ background: '#94a3b8' }} />
          Buy and hold baseline (100)
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label="Fee and slippage adjusted strategy equity curve versus buy and hold"
      >
        {yTicks.map((v, idx) => {
          const y = yPos(v);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1e2c42" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="#7f93ad"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
              >
                {v.toFixed(0)}
              </text>
            </g>
          );
        })}

        <line
          x1={padL}
          y1={yPos(100)}
          x2={width - padR}
          y2={yPos(100)}
          stroke="#2c405f"
          strokeDasharray="3 3"
        />

        <polyline fill="none" stroke="#94a3b8" strokeWidth="1.8" strokeDasharray="5 4" points={holdPts} />
        <polyline fill="none" stroke="#4bcc00" strokeWidth="2.4" points={stratPts} />
      </svg>
    </div>
  );
}
