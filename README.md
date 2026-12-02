# TailScope

**Live Solana long-tail execution, wash-trade forensics, and LP carry workbench powered by CoinGecko API, Solana Mainnet RPC, and Jupiter Quote API.**

Built for **Long Tail: A CoinGecko API Hackathon on Solana** (*Trading & Financial Markets* track).

> **Attribution:** [Data provided by CoinGecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com/).

---

## Why TailScope

On Solana's long tail (newly launched DEX pools, micro-cap tokens, and tokenized equities like `NVDAx`), headline TVL and 24-hour volume regularly hide four structural risks:

1. **Phantom Liquidity:** Reported pool TVL looks deep, yet actual `$5,000` swap execution incurs severe slippage due to concentrated out-of-range liquidity or asymmetric bins.
2. **Wash-Traded Volume:** A few repeating wallets ping-pong buys and sells within minutes to inflate 24-hour volume and fake LP fee APR.
3. **SPL & Token-2022 Authority Traps:** Active Mint Authority, Freeze Authority, Token-2022 Permanent Delegate, or hidden transfer fees can invalidate any trade thesis.
4. **IL-Dominated LP Carry:** High annualized fee estimates often underperform simple holding once realized volatility and impermanent loss are measured on real historical OHLCV.

TailScope combines live CoinGecko/GeckoTerminal onchain feeds, direct Solana Mainnet RPC mint parsing, and live multi-clip Jupiter quotes to quantify all four risks in a single workstation.

---

## Screenshots

### 1. Live Execution Depth Curve & Solana RPC SPL / Token-2022 Audit
![TailScope Execution & SPL Audit](docs/screenshots/01-execution-spl-audit.png)

### 2. Real-Time Orderflow Imbalance & Wash-Trade Forensics
![TailScope Orderflow & Wash-Trade Forensics](docs/screenshots/02-orderflow-wash-trade.png)

### 3. CLMM LP Carry & Realized Impermanent Loss Planner
![TailScope LP Carry & IL Planner](docs/screenshots/03-lp-carry-planner.png)

### 4. Fee- & Slippage-Adjusted Backtest Lab + Solana Actions / Blink Endpoint
![TailScope Backtest & Solana Blink](docs/screenshots/04-backtest-solana-blink.png)

---

## How CoinGecko API is used

TailScope runs **100% live out-of-the-box with zero API keys** via public CoinGecko & GeckoTerminal endpoints, and **automatically upgrades to CoinGecko Analyst Pro** (`https://pro-api.coingecko.com/api/v3/onchain/...` with `x-cg-pro-api-key`, 500 RPM, and `/top_holders`) when `COINGECKO_API_KEY` is configured in `.env`.

| Endpoint | Role in TailScope |
|---|---|
| `GET /networks/solana/trending_pools` | Live trending long-tail Solana pool discovery with hydrated token & DEX metadata |
| `GET /networks/solana/new_pools` | Newly deployed Solana pools for launchpad survival and early risk screening |
| `GET /networks/solana/pools?sort=h24_volume_usd_desc` | High-turnover cross-DEX Solana pool scanner |
| `GET /search/pools?network=solana` | Live ticker, mint, pool address, and **Tokenized Stock / RWA** (`NVDAx`, `TSLAx`, `SPYx`) lookup |
| `GET /networks/solana/pools/{address}/ohlcv/hour` | 72-hour real pool OHLCV candles driving realized volatility, CLMM in-range fraction, Impermanent Loss, and survivorship-free backtests |
| `GET /networks/solana/pools/{address}/trades` | Up to 300 real recent onchain swaps (wallet addresses, side, USD volume, timestamps) driving HHI concentration, Orderflow Imbalance (OFI), and round-trip wash-trade detection |
| `GET /networks/solana/tokens/{mint}/top_holders` *(Analyst Pro)* | Top-10 holder concentration enrichment when `COINGECKO_API_KEY` is provided |
| `GET /api/v3/simple/price` & `GET /api/v3/derivatives` | Live SOL & BTC macro anchors plus SOL perpetual funding rate, basis, and open interest |

To ensure reliable real-time operation even on keyless public rate limits, the Express backend (`server/src/clients/cache.ts`) implements **single-flight request coalescing**, **stale-while-revalidate (SWR) TTL caching**, and an **adaptive token-bucket rate limiter** that scales automatically from public spacing to 500 RPM with an Analyst key.

---

## How Solana is used

1. **Direct Solana Mainnet-Beta JSON-RPC Mint Forensics (`server/src/clients/solana.ts`):**
   - Calls `getAccountInfo(mint, { encoding: 'jsonParsed' })` directly on Solana Mainnet-Beta (`SOLANA_RPC_URL`) to verify live onchain program ownership (**SPL Token** vs **Token-2022 `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`**), **Mint Authority**, **Freeze Authority**, decimals, circulating supply, and dangerous Token-2022 extensions (`permanentDelegate`, `transferFeeConfig`, `nonTransferable`).
2. **Live Jupiter Aggregator Swap Quote Ladder (`server/src/clients/jupiter.ts`):**
   - Quotes real Solana swap routes (`USDC -> Token` and round-trip `Token -> USDC`) across `$100`, `$1,000`, `$5,000`, and `$25,000` clips plus any custom user-entered notional size.
   - Measures actual executable price impact (bps), round-trip spread/transfer-tax cost, active Solana DEX routing venues (Raydium, Orca, Meteora DLMM, PumpSwap, etc.), and **Phantom Liquidity Ratio** (actual impact vs theoretical `xy=k` impact).
3. **Solana Actions / Blinks Pre-Trade Audit Endpoint (`server/src/index.ts`):**
   - Exposes spec-compliant `GET /actions.json` and `GET /api/actions/inspect/:mint` (with `X-Action-Version: 2.1.3` and `X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` headers) returning a live pre-trade risk summary card for any Solana mint.

---

## Quantitative Methodology (`server/src/quant/`)

Every metric is computed deterministically from live data with unit tests in `server/src/quant/quant.test.ts`:

- **Wash-Trade & Orderflow Forensics (`washTrade.ts`):** Computes wallet volume Herfindahl-Hirschman Index (`HHI`), Top-3 wallet share, Orderflow Imbalance `OFI = (buyVol - sellVol) / totalVol`, and flags wallets executing matched buy/sell round-trips within 15 minutes (`min(buy, sell) / max(buy, sell) >= 0.70`).
- **Impermanent Loss & CLMM Carry (`lpCarry.ts`):** Computes hourly log-return annualized volatility, exact Constant-Product Impermanent Loss `IL(r) = |2*sqrt(r)/(1+r) - 1|`, and symmetric CLMM range scenarios (`±10%`, `±25%`, `±50%`, `Full Range`) comparing real in-range time and estimated fee APR against annualized IL drag.
- **Executable Depth Interpolation (`execution.ts`):** Interpolates maximum executable USD clip size at `100`, `200`, and `500` bps price impact directly from live Jupiter quotes.
- **Survivorship-Free Backtest (`backtest.ts`):** Evaluates `VWAP Mean-Reversion`, `EMA (6/18) Trend`, and `Volume Breakout` directly on real pool OHLCV candles while deducting pool fee bps + live-measured Jupiter slippage bps on every entry and exit leg.
- **TailScore (`tailScore.ts`):** Transparent `0–100` composite score (`Grade A–F`) summing four equal 25-point pillars: **Liquidity & Depth (0–25)**, **Orderflow Hygiene (0–25)**, **Onchain SPL Safety (0–25)**, and **LP Carry Stability (0–25)**.

---

## Quick Start

### Prerequisites
- Node.js `>= 20` (or Bun `>= 1.2`)

### 1. Clone & Install
```bash
git clone https://github.com/beaaan/tailscope-solana.git
cd tailscope-solana
npm install
# or: bun install
```

### 2. Configure Environment (Optional — Works Out-of-the-Box Without Keys)
```bash
cp .env.example .env
```
By default, TailScope runs live with **zero API keys**. To unlock 500 RPM and CoinGecko Analyst Pro endpoints (`/onchain/pools/megafilter`, `/top_holders`), set `COINGECKO_API_KEY` in `.env` (never commit `.env`).

### 3. Run in Development
```bash
npm run dev
# Frontend: http://localhost:5173
# API + Solana Actions: http://127.0.0.1:8787
```

### 4. Production Build, Tests & Single-Server Run
```bash
npm run typecheck
npm test
npm run build
npm start
# Serves the full production app + API at http://127.0.0.1:8787
```

---

## Project Structure

```text
tailscope-solana/
├── shared/
│   └── types.ts                 # Shared end-to-end TypeScript contracts
├── server/src/
│   ├── index.ts                 # Express API proxy, Solana Actions/Blink & static SPA server
│   ├── clients/
│   │   ├── cache.ts             # Single-flight SWR cache & token-bucket rate limiter
│   │   ├── coingecko.ts         # Tiered CoinGecko Analyst Pro / GeckoTerminal Solana client
│   │   ├── solana.ts            # Solana Mainnet-Beta JSON-RPC SPL / Token-2022 inspector
│   │   └── jupiter.ts           # Jupiter Swap Quote API v1 multi-clip depth client
│   └── quant/
│       ├── washTrade.ts         # HHI, OFI & round-trip wash-trade forensics
│       ├── lpCarry.ts           # Realized volatility, IL & CLMM net carry engine
│       ├── execution.ts         # Phantom liquidity & executable clip size interpolator
│       ├── backtest.ts          # Fee- & slippage-adjusted OHLCV backtest suite
│       ├── tailScore.ts         # Transparent 4-pillar 0-100 risk score
│       └── quant.test.ts        # Vitest quantitative unit test suite
├── client/src/
│   ├── App.tsx                  # Institutional dark-marine workbench UI
│   ├── components/Charts.tsx    # Bespoke SVG Slippage, OHLCV+CLMM Band & Equity charts
│   ├── lib/format.ts            # Tabular financial formatters
│   └── styles.css               # Design tokens & responsive layout (desktop + mobile)
├── docs/screenshots/            # Verified UI screenshots
├── .env.example                 # Safe configuration template (no secrets)
└── SPEC.md                      # Hackathon rubric & engineering specification
```

---

## Data Attribution & License

- Market, DEX pool, OHLCV, and trade data: **[Data provided by CoinGecko](https://www.coingecko.com/en/api)** and **[On-chain data provided by GeckoTerminal](https://www.geckoterminal.com/)**.
- Onchain SPL / Token-2022 account state: **Solana Mainnet-Beta RPC**.
- Executable swap quotes: **Jupiter Swap Quote API v1**.
- License: **MIT**
