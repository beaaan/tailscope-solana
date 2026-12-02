# TailScope — Hackathon Specification & Architecture

## 1. Official Hackathon Audit (Verified Live Dec 2, 2026)

- **Event:** **Long Tail: A CoinGecko API Hackathon on Solana** (Superteam Earn × CoinGecko)
- **Official Page:** `https://superteam.fun/earn/hackathon/long-tail`
- **Window:** Dec 1, 2026 – Dec 15, 2026 23:59 UTC (Winners announced Dec 22, 2026 12:00 UTC)
- **Target Local Freeze & Submission:** Cleanly shipped & verified **<= Dec 8, 2026**
- **Prize Pool:** `$25,000` USDC cash + `$84,240` in 1-year CoinGecko API plans across **4 tracks × 5 winners = 20 winners**
  - **Per Track:**
    - 1st: `$3,000 USDC` + 1-yr CoinGecko API Lite plan (`$5,988`)
    - 2nd: `$2,000 USDC` + 1-yr CoinGecko API Lite plan (`$5,988`)
    - 3rd: `$1,250 USDC` + 1-yr CoinGecko API Lite plan (`$5,988`)
    - 4th & 5th: 1-yr CoinGecko API Analyst plan (`$1,548`, non-cash)

### Selected Track (Highest EV & Deepest Quantitative Moat)
- **Track:** **Long Tail: Trading & Financial Markets with CoinGecko Data**
- **Slug:** `long-tail-trading-and-financial-markets-with-coingecko-data`
- **Official Brief:** *"Build tools that help traders, LPs and treasuries find, size, execute and manage positions on Solana. Trading bots, backtesters, risk dashboards, LP planners and execution tools all count. CoinGecko API covers tokenized stocks, ETFs and commodities as well as crypto, so your tool can work across both. The numbers must be right and the risk visible. You don't need to show profits."*
- **Track Judging Lens:** *"Are the numbers right, and is the risk handled?"*
- **5 Core Judging Criteria:**
  1. **Usefulness:** Solves a real problem for a specific user (Solana DEX traders, LPs, treasuries sizing long-tail positions).
  2. **CoinGecko Data at Work:** Deep, multi-endpoint integration driving quantitative decisions (not a thin wrapper or Builder Kit reskin).
  3. **Execution:** Works end-to-end out of the box from `README.md`, zero fake data, zero leaked keys.
  4. **Solana Integration:** Live Solana Mainnet-Beta RPC SPL/Token-2022 inspection + live Jupiter Swap Quote execution curve + Solana Actions / Blink risk endpoint.
  5. **Design & Demo:** Crisp institutional UX, clear `< 3 min` demo video (`< 60s` high-density walkthrough), 2–4 screenshots in README, strict CoinGecko API attribution.

### Mandatory Submission Checklist
- [ ] Public GitHub repository (`https://github.com/beaaan/tailscope-solana`)
- [ ] Working live app / local-ready build with `.env.example` (zero secrets ever committed)
- [ ] Demo video (`< 60s` HD MP4 ready for YouTube/Loom/X upload)
- [ ] `README.md` with setup steps, `.env.example`, **"How CoinGecko API is used"**, **"How Solana is used"**, and **3 committed screenshots** (`docs/screenshots/`)
- [ ] Mandatory CoinGecko attribution wherever data is shown: **"Data provided by CoinGecko"** & **"On-chain data provided by GeckoTerminal"** linking to `https://www.coingecko.com/en/api`
- [ ] Superteam Earn form answers prepared in local gitignored `HANDOFF.md`

---

## 2. Product Concept: **TailScope**

**One-line pitch:** Live Solana long-tail execution, wash-trade forensics, and LP carry workbench powered by CoinGecko Onchain API, Solana RPC, and Jupiter Quote liquidity verification.

### Why Traders & LPs Need TailScope
On Solana's long tail (new DEX launches, micro-cap pools, and tokenized stocks/RWAs), headline TVL and 24h volume are routinely distorted by:
1. **Phantom / out-of-range liquidity** (high headline TVL, brutal actual `$5k` swap slippage),
2. **Wash-traded volume** (a handful of wallets ping-ponging swaps to inflate 24h volume & fake APR),
3. **Hidden SPL / Token-2022 risks** (active Mint Authority, Freeze Authority, Permanent Delegate, or high Transfer Fee extensions), and
4. **Negative Net LP Carry** (annualized fee APR overwhelmed by realized impermanent loss under high volatility).

**TailScope** solves all four in one fast, auditable workstation — every metric computed from live data with transparent equations and zero fabricated numbers.

---

## 3. Data Architecture & Live API Tiers

### Tiered CoinGecko / GeckoTerminal Client (`server/src/clients/coingecko.ts`)
Works **100% live out-of-the-box with zero API keys**, and automatically upgrades when `COINGECKO_API_KEY` (Analyst/Pro) or `COINGECKO_DEMO_API_KEY` is provided in `.env`:
- **Tier 1 (Analyst/Pro via `COINGECKO_API_KEY`):** Routes onchain calls to `https://pro-api.coingecko.com/api/v3/onchain/...` with `x-cg-pro-api-key` header (unlocks 500 RPM, `/onchain/pools/megafilter`, `/onchain/networks/solana/tokens/{addr}/top_holders`, deeper OHLCV).
- **Tier 2 (Demo via `COINGECKO_DEMO_API_KEY`):** Uses `x-cg-demo-api-key` on `api.coingecko.com/api/v3` + GeckoTerminal v2.
- **Tier 3 (Zero-Key Public Live):** Uses `https://api.geckoterminal.com/api/v2/networks/solana/...` + `https://api.coingecko.com/api/v3/...` protected by:
  - **Single-flight in-flight deduplication**
  - **Stale-while-revalidate (SWR) TTL cache** (60s feeds, 180s OHLCV/trades, 300s token/RPC)
  - **Adaptive token-bucket queue** so zero `429` bursts ever hit the UI.

### Live CoinGecko & GeckoTerminal Endpoints Used
1. `GET /networks/solana/trending_pools?include=base_token,quote_token,dex` — Live trending long-tail Solana pools
2. `GET /networks/solana/new_pools?include=base_token,quote_token,dex` — Newly created pools for early survival / rug screening
3. `GET /networks/solana/pools?sort=h24_volume_usd_desc&include=base_token,quote_token,dex` — High-volume cross-DEX pools
4. `GET /search/pools?query={q}&network=solana` — Live search across Solana pools & tokenized assets (`NVDAx`, `TSLAx`, `AAPLx`, `SPYx`, `BONK`, `JUP`, any mint/ticker)
5. `GET /networks/solana/pools/{address}/ohlcv/hour?aggregate=1&limit=72` — Real hourly OHLCV candles for realized volatility, LP IL simulation & strategy backtest
6. `GET /networks/solana/pools/{address}/trades` — Real recent swap tape (wallet addresses, buy/sell side, USD notional, timestamps, tx hashes) for wash-trade & orderflow forensics
7. `GET /networks/solana/tokens/{mint}/info` (+ `/top_holders` on Analyst Pro) — Token metadata, CoinGecko ID, GT score & holder concentration
8. `GET https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin,usd-coin` — Macro anchor prices & 24h changes
9. `GET https://api.coingecko.com/api/v3/derivatives?include_tickers=unexpired` — SOL/BTC perp funding & basis anchor telemetry

### Live Solana Integration (`server/src/clients/solana.ts` & `jupiter.ts`)
1. **Solana Mainnet-Beta RPC (`SOLANA_RPC_URL`, default `https://api.mainnet-beta.solana.com`):**
   - `getAccountInfo(mint, { encoding: 'jsonParsed' })` — Live detection of SPL Token vs **Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`)**, active **Mint Authority**, active **Freeze Authority**, decimals, supply, and Token-2022 extensions (`transferFeeConfig`, `permanentDelegate`, `defaultAccountState`, `nonTransferable`).
2. **Jupiter Swap Quote API (`https://lite-api.jup.ag/swap/v1/quote`):**
   - Live multi-clip quote ladder (`$100`, `$1,000`, `$5,000`, `$25,000` USDC -> Token AND reverse Token -> USDC quote) to measure **true executable price impact (bps)**, **round-trip spread**, **effective depth ratio (`max_size_at_200bps / reserve_usd`)**, and **Jupiter vs CoinGecko spot price divergence**.
3. **Solana Actions / Blink Endpoint (`GET /actions.json` & `GET /api/actions/inspect/:mint`):**
   - Returns valid Solana Actions v2 metadata (`icon`, `title`, `description`, `label`, risk summary & Jupiter trade link) so Blink-aware wallets/bots can run pre-trade TailScope checks directly.

---

## 4. Quantitative Forensics Engine (`server/src/quant/`)

All modules are pure TypeScript functions with full unit test coverage (`vitest`):

1. **`washTrade.ts` — Orderflow & Wash-Trade Forensics**
   - From real pool trades:
     - Unique trader count (`uniqueTraders`), total trade count (`tradeCount`), buy/sell USD ratio, **Orderflow Imbalance `OFI = (buyVol - sellVol) / (buyVol + sellVol)`**
     - **Wallet Volume HHI (`0..1`)** and **Top-3 Wallet Volume Share (`%`)**
     - **Round-Trip Wash Detection:** Flags wallets executing both buys and sells within a 15-minute window where `min(buyUsd, sellUsd) / max(buyUsd, sellUsd) >= 0.70`, computing `washVolumePct`
     - **Bot Burstiness:** Fraction of consecutive trades occurring within `<= 2s` from repeating addresses.
2. **`lpCarry.ts` — Realized LP Impermanent Loss vs Fee Carry Simulator**
   - From live 72h hourly OHLCV + pool 24h volume & reserve USD:
     - Log-return realized hourly volatility & annualized volatility (`sigma_ann`)
     - Exact Uniswap v2 / Constant-Product IL formula: `IL(r) = 2*sqrt(r)/(1+r) - 1` where `r = P_end / P_start`
     - Concentrated Liquidity (CLMM — Orca Whirlpool / Raydium CLMM / Meteora DLMM) capital-efficiency multiplier & in-range time fraction across range widths (`±10%`, `±25%`, `±50%`, `Full Range`)
     - Estimated Fee APR (`(vol24h * feeBps/10000) / reserveUsd * 365`) vs annualized IL drag -> **Net Carry Verdict** (`Positive Carry`, `Marginal`, `IL-Dominated`).
3. **`execution.ts` — Executable Depth & Slippage Analyzer**
   - Consumes live Jupiter quote ladder (`$100`, `$1k`, `$5k`, `$25k`) + CoinGecko pool reserve & spot price:
     - Price impact curve in bps across clips
     - Round-trip spread (`buy_price_per_token` vs `sell_price_per_token`)
     - **Phantom Liquidity Ratio:** Compares theoretical constant-product impact (`size / (2 * reserve)`) vs actual Jupiter routed impact
     - **Recommended Max Single-Clip Size** for a user-selected max slippage tolerance (`50`, `100`, `200`, `500` bps).
4. **`backtest.ts` — Fee- & Slippage-Aware Strategy Backtester**
   - Runs directly on real pool OHLCV candles (no survivorship bias; works on declining/dead pools too):
     - Supports **VWAP Mean-Reversion**, **EMA Breakout (8/21)**, and **Volatility-Filtered Momentum**
     - Deducts real DEX fee + measured live Jupiter slippage bps on every entry & exit
     - Outputs equity curve vs Buy-and-Hold, net return %, max drawdown %, Sharpe ratio, trade count, and win rate.
5. **`tailScore.ts` — Composite TailScope Risk & Execution Score (`0–100`)**
   - Four transparent 25-point pillars:
     - `Liquidity & Depth (0–25)`
     - `Orderflow Hygiene (0–25)`
     - `Onchain SPL Safety (0–25)`
     - `LP Carry & Volatility (0–25)`
   - Risk grade (`A` / `B` / `C` / `D` / `F`) + explicit human-readable red flags & green checks.

---

## 5. UI / UX Direction (Precision Dark Marine Terminal)

- **Aesthetic:** Crisp institutional deep-marine ink dark workspace (`#090D14` base canvas, `#0F1622` primary panel surface, `#162032` elevated surface, `#1E2C42` crisp `1px` borders, `#22C55E` Gecko emerald accent, `#F59E0B` amber caution, `#EF4444` red risk, `#38BDF8` sky telemetry).
- **Immediate Workspace:** Opens directly into the live scanner & forensics workbench (no marketing hero banner).
- **Typography:** `Inter` + `JetBrains Mono` (`tabular-nums` for all numeric columns, prices, bps, and percentages; strict 3-step body hierarchy; sentence-case labels).
- **Layout:**
  - Compact single-line header: **TailScope** brand mark, live SOL/BTC macro ticker strip, API tier status indicator (`Live Public` / `Analyst Pro`), search / paste any Solana mint or pool input, and CoinGecko attribution link.
  - **Left Rail (Pool Universe Scanner):** Segmented switch (`Trending`, `New Pools`, `Top Volume`, `RWA / Stocks`) + filter/sort + interactive live pool table with Reserve, 24h Vol, Vol/TVL, 24h Δ, Orderflow skew, and quick risk badge.
  - **Right Main Stage (Selected Pool Deep Forensics Workbench):**
    - Pool header (pair, DEX, pool age, copyable mint/pool address, Solscan/GeckoTerminal links, live **TailScore 0–100** gauge with 4-pillar bar breakdown).
    - **4 Focused Tabs:**
      1. **Execution & Depth:** Interactive position sizer (`$100`–`$25k` + custom USD input + max bps slider), live **Jupiter multi-clip slippage curve** (SVG chart), round-trip cost, phantom liquidity diagnostic, and live **Solana RPC SPL / Token-2022 Authority Audit**.
      2. **Orderflow & Wash-Trade:** Real recent swap tape metrics (Unique wallets, Top-3 wallet share, Wash-trade %, OFI gauge, Buy/Sell volume bars) + top wallet concentration table + live tape viewer.
      3. **LP Carry & IL Planner:** Live 72h OHLCV price & volume chart + interactive CLMM range (`±10%`, `±25%`, `±50%`, `Full`) & fee-tier selector comparing Fee Yield vs Realized Impermanent Loss and Net Carry.
      4. **Backtest Lab:** Live fee- & slippage-adjusted strategy simulator on the pool's real OHLCV history (Strategy selector, interactive equity curve vs Buy-and-Hold, Sharpe, Max DD, Trade Log) + Solana Blink Action JSON preview.
  - **Mandatory CoinGecko Attribution Footer:** Clear *"Data provided by CoinGecko · On-chain data provided by GeckoTerminal"* with clickable link to `https://www.coingecko.com/en/api` plus Solana RPC & Jupiter attribution.
