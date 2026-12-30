# MARKETPLUS — GitHub Research & Integration Audit

**Phase 1: Repository Discovery, Code Analysis and Integration Planning**
Date: 2026-12-30 · Auditor lane: research only · Status: **awaiting explicit owner approval — no implementation may start**

> **Compliance statement.** This audit changed nothing: no source code modified, nothing installed, nothing cloned into the project, no database schema changes, no GitHub Actions changes, no environment variables touched, nothing deployed, no AI providers connected. Coinalyze work remains deferred per owner instruction ("فعلا بگذر ازش"). All claims below were verified against fetched source code or live systems; anything not verifiable is explicitly marked.

**How this was produced.** Current-state facts were read directly from the local checkout of `main` (head `eb95342`), the workflow files, migration files, `requirements.txt`, and a live read-only Supabase REST query. External repositories were inspected via fetched raw source files and repo pages (GitHub API was rate-limited from the sandbox, so metadata came from repo HTML pages, raw.githubusercontent.com and PyPI JSON). Four parallel deep-dive passes covered all seven requested repositories plus discovery candidates; the most load-bearing claims (licenses, the look-ahead finding, repo relocations) were re-verified first-hand.

---

## A. Current MarketPlus Architecture (verified today)

### A.1 Repository, naming and deployment

- **Canonical repo:** `karo7050/marketplus`. The URL in the brief — `github.com/karo7050/crypto-scanner` — returns **HTTP 301 → `karo7050/marketplus`** (verified). The project was renamed; the old link still works via GitHub redirect. This closes the earlier "repo-name inconsistency" observation.
- **Checkout:** branch `main` @ `eb95342`, clean tree. Recent verified commits: `3adcc9a` (V2 P0-fix: metrics migration, hourly cadence, lifecycle settlement, security fixes), `6fe62cd` (light dispatch must not send Telegram), `38b6ff3` (OKX order-book crash fix + funding/OI fallback), `eacabad` (liquidity gate calibration: depth within ±0.5% of mid).
- **Deploy:** `.github/workflows/deploy-cloudflare.yml` → `@opennextjs/cloudflare` build → `wrangler.jsonc` worker `app` (`nodejs_compat`, static assets binding, observability on) → **https://app.marketplus.workers.dev** (live, verified in the earlier deployment fix).
- **Scheduled workflows (verified):** `crypto-scanner.yml` cron `30 * * * *` (hourly scan; full scan + Telegram only on every 4th run — owner rule); `hourly-monitor.yml` cron `0 * * * *` (signal settlement/lifecycle); `supabase-test.yml`.

### A.2 Frontend (src/)

- Next.js `^16.1.1`, React 19, TypeScript 5, Tailwind 4 + shadcn/radix UI kit. Deployed as a Cloudflare Worker via OpenNext — **runtime is JS/TS only**.
- **Charting (verified):** TradingView `lightweight-charts ^5.4.0` in `src/components/coin/candle-chart.tsx`; `recharts ^2.15.4` for stat charts; custom SVG `src/components/market/mini-candles.tsx`.
- **Data access:** `@supabase/supabase-js` REST from the client (`src/lib/platform-data.ts`, `scanner-data.ts`, `journal.ts`); API routes under `src/app/api/v1/*` (signals, watchlist, market/klines, market/overview, market/coins, performance, news, scan/run, agents/status, health, auth) guarded by `src/lib/cors.ts` — **origin-reflecting allow-list, verified** (production origin + localhost + preview pattern only) — and `src/lib/rate-limit.ts`.
- **Indicators:** hand-rolled TS in `src/lib/indicators.ts` — `ema`, `sma`, `rsi`, `macd`, `adx`, `atr`, `atrPct`, `vwap`, `bollinger` (verified function list).
- **Auth:** Supabase auth (Google OAuth verified live earlier). `next-auth` remains in package.json but is **unused** (no imports under src/ — grep verified). `prisma/` + `db/custom.db` are template scaffolding; the production data path is Supabase.
- Pages: dashboard `/`, scanner, signals, watchlist, journal, `coin/[symbol]`, news, agents, settings, login.

### A.3 Scanner pipeline (Python 3, ephemeral GitHub Actions)

- **Dependencies (verified `download/crypto_scanner/requirements.txt`):** `ccxt>=4.5.0`, `pandas`, `numpy`, `ta>=0.11.0`, `pandas-ta-classic>=0.4.2`, **`smartmoneyconcepts>=0.0.27`**, `supabase`, `requests`, `reportlab`/`matplotlib` (+ Persian PDF shaping libs), `feedparser`.
- **Flow:** `run_scanner.py` → `pre_filter.py` (liquidity gate: buy+sell depth within ±0.5% of mid — calibrated in `eacabad`; BTC regime label) → `data_fetcher.py` (ccxt-based, `import ccxt` verified at line 8; Binance/OKX; **Bybit is geo-blocked 403 from GitHub runners → OKX public REST fallback for candles/funding/OI**; CoinGecko/Coinpaprika direct; Coinalyze limited, key rotation pending by owner) → `scanner.py` (inline scoring; **threshold `abs(long_score − short_score) ≥ 5` at scanner.py:298**; SL = tightest of 3 candidates; entry is never validated against an actual fill; stores metrics incl. `market_regime` from pre-filter, `strategy_version='v1'`, `entry_type`, `exchange`) → Telegram digest 4-hourly (light dispatch sends nothing — `6fe62cd`).
- **SMC analysis in the live path (verified):** `scanner.py:83` calls `SMCAnalyzer.analyze_multi_tf(tf_data)`; `smc_analyzer.py` calls the `smartmoneyconcepts` library: `smc.swing_highs_lows(ohlc, swing_length=10)` (:56), `smc.bos_choch(...)` (:75), `smc.ob(...)` (:106), `smc.fvg(...)` (:153), `smc.liquidity(...)` (:171), `smc.retracements(...)` (:188). **The library's swing core uses a negative shift (`shift(-(window//2))`) — each bar's swing label is computed using the NEXT bars ("before and after" per its own docstring), and `bos_choch` retroactively deletes unbroken patterns.** Consequences in C.1.
- **Settlement:** `settle_signals.py` (hourly monitor) — TP1/SL/7-day expiry; deferred `ccxt` import fetches candles to populate lifecycle columns (`entered_at`, `tp*_at`, `stop_hit_at`, `mfe_pct`, `mae_pct`) — live since `3adcc9a`, 4/4 unit tests passed; first real writes happen from the next tick after the fix.
- **No persistent OHLCV store (verified):** no code writes historical candles anywhere; candles are fetched ad-hoc per run. The Supabase `ohlcv` table is **empty (REST count = 0, verified today)**. This blocks all backtesting until backfilled.

### A.4 Database (Supabase)

- Migrations **0001 → 0011 applied** (0011 = 9 metric columns `adx, atr, atr_pct, rvol, oi_change_pct, funding_rate, liquidity_usd, breakout_flag, market_regime` + lifecycle + `entry_type`/`strategy_version`/`exchange` + `strategy_versions` seed v1; 0010 = performance indexes). Conflicting duplicates (two 0005 files, stale `V2_PHASE2_APPLY_ALL.sql`) were moved to `legacy/sql_superseded/` with headers.
- Watchlist user-scoping (0009) and the anon-delete fix (S2) are in place; CORS fix (S3) verified above.
- **Live defect ledger** (`download/MarketPlus_DefectList_V2_2026-12-30.md`): F1–F12 and D1–D9 fixed and production-verified; open items are **U1/U2 = Coinalyze key rotation (owner action)**; **P1/P2 = Coinalyze history + Coinglass heatmap, deferred by owner decision**.

### A.5 Agent machinery (disconnected from production)

- `download/crypto_scanner/agents/*` (6 agents) + `core/*` (brain, debate system, decision engine) + `memory_log.json` (87 entries stuck ACTIVE) — invoked only manually via `run_multi_agent.py`; **not on the production scan path**. `legacy/scanner_root_copy/` is the archived root copy.

### A.6 Runtime limitations that constrain every integration decision

| Lane | Constraint |
|---|---|
| Cloudflare Worker (dashboard) | JS/TS only; CPU/wall-time caps; **no server-side WebSockets, no Python, no daemons** |
| GitHub Actions (scanner/jobs) | Ephemeral cron Python (pip, pandas, numpy available); practical ceiling of tens of minutes; **US-runner IPs → Bybit 403** |
| Supabase | REST + RLS is the integration bus; scanner writes, dashboard reads; additive-only migrations |
| External data | Bybit blocked; Coinglass paid (excluded); Coinalyze partial (key pending rotation); Binance `!forceOrder` throttled upstream (~1/s, per HyperData's disclosed measurement) |
| Policy | No automated trading anywhere; Telegram 4-hourly; honest nulls; no mock data; admin approval for strategy changes |

---

## B. GitHub Repository Comparison

Star counts are approximate page reads at audit time and are **not** a quality signal. "Maintenance" is relative to 2026-12-30.

### B.1 The seven requested repositories

| Repository (verified location) | Lang | License | Maintenance | Most useful verified modules | Runtime needs | Fit for MarketPlus | Difficulty |
|---|---|---|---|---|---|---|---|
| **Rinng** — brief URL 404; project lives at **`TOMY9527/rinng`** (old URL did not redirect; relocation inferred from LICENSE copyright "Nguyễn Văn Rin" + identical feature set) | Python (≥3.12,<3.13) + React web UI | **MIT** | Very young: last push 2026-11-16, ~0★, no adoption track record | `src/rinng/analysis/`: `smc.py` (structure_breaks, fair_value_gaps, order_blocks, premium_discount, displacement), `structure.py` (pivots, swings), `liquidity.py` (liquidity_levels, equal_levels, sweeps), `orderflow.py` (delta_features, footprint, imbalances, absorption), `volume_profile.py` (profile_from_ohlcv, poc_index, value_area), `wyckoff.py` (effort_result, climaxes, trading_ranges), `derivatives.py` (funding/oi/liquidation features, liquidation_clusters); `backtest/engine.py` (funding+fees+slippage) | polars, duckdb, **ta-lib C library**, Python 3.12-only; `rinng collect`/`live` are 24/7 processes (reject) | Analysis modules = strong **reference code** for the Actions lane (tests included: `tests/analysis/test_smc.py` etc.); web UI study-only (same stack as ours: React 19 + Tailwind 4 + shadcn + lightweight-charts 5.3) | Medium (adapt functions; py3.12 pin + ta-lib friction) |
| **HyperData Terminal** — `Co-Messi/HyperData-Terminal` (PyPI `hyperdata-terminal` 1.0.0, 2026-10-09) | Python (≥3.12, asyncio) | **Apache-2.0** | Push 2026-10-09 (~12 wk), 43★, 0 open issues | `data_layer/hub.py` (HyperDataHub), `liquidation_feed.py` (Binance/Bybit/OKX/**Hyperliquid** confirmed-liquidation WS collectors), `position_scanner.py` (Hyperliquid wallet positions), **`dashboards/liquidation_heatmap.py` → `compute_heatmap_buckets()` (self-computed heatmap from tracked positions — no Coinglass, no paid source)**, `orderflow_engine.py` (CVD snapshots, timeframe buckets), `health_monitor.py`+`verify_data.py` (LIVE/PARTIAL/STALE/DRIFT integrity labels), `mcp_server.py` (stdio MCP tools) | Long-running asyncio hub + held WebSockets + SQLite → **as a service: reject for our lanes**; per-module logic extractable for cron jobs; `hyperdata verify` = one-shot CLI | **Extract three ideas** (heatmap algorithm, integrity labeling, one-shot verify); Binance `!forceOrder` throttling caveat documented | Medium (port logic, not the app) |
| **TapeFlow** — `ianfigueroa/TapeFlow` | TypeScript (React 18 + Node) + C++20 engine | **MIT** | **Dormant: last push 2025-12-01 (~13 months)**, 23★ | `frontend/src/utils/calculations.ts` (calculateVWAP, calculateDelta, getCumulativeDelta/CVD, calculateOrderBookImbalance, calculateLiquidityAtLevel, getWeightedMidPrice), `analytics/calculators/VolumeProfileCalculator.ts` (addTrade, getProfile, findPOC, calculateValueArea), `components/AlgoSignals.tsx` (whale ≥$50K/$250K-BTC, velocity surge >300%/30s, wall, **spoof detection**, imbalance thresholds), `services/dataBuffer.ts` (5,000-trade ring buffer), `backend/adapters/binance.ts` (`@trade`, `@depth20@100ms`, `@forceOrder`), `frontend/src/paper/PaperTradingEngine.ts` (paper only) | Pure-TS calculators run client-side (perfect for Workers); live terminal needs two always-on Node processes (reject); README's "lightweight-charts" claim is **not** in its package.json (hand-written canvas — claim only) | **Port the calculators + thresholds** to Workers TS (client panels) and mirror in Actions Python (signal-time features); rendering patterns via lwc v5 primitives | Low–medium |
| **Crypto LOB Stream** — `Goodie-Goody/crypto-lob-stream` (brief URL 301-renames; PyPI `crypto-lob-stream` **0.15.0 published 2026-12-25**) | Python (≥3.11) | **MIT (code)**; the hosted HF dataset is **CC BY-NC-SA 4.0 (non-commercial)** | Active (PyPI 4 days ago); 8★ | `streamer.py` (`LOBStreamer.run()` **blocks until interrupted** → live = reject), `exchanges.py` (8 adapters: Binance spot/futures, Bybit spot/linear, OKX spot/swap, Coinbase, Kraken), `reconstruct.py` (`BookReconstructor`, ghost-level removal), `features/` (numba depth kernels; perps funding/OI/liquidation columns with staleness QC), `audit.py`/`check_books.py`, docs/DATA_QUALITY.md (gap tables from sequence IDs, checkpoints, dual timestamps); 30+ test files | Live recorder = continuous process (reject); **batch subcommands (`download`, `reconstruct`, `features`, `audit`) are one-shot → usable in ephemeral Actions** | Best-in-class **data-quality design to copy**; batch/HF-dataset lane viable for offline CVD/liquidity research (P3) | Low (pip install) for batch |
| **VectorBT** — `polakowo/vectorbt` (PyPI `vectorbt` **1.2.3, 2026-12-24**) | Python | **"Apache 2.0 with Commons Clause"** (verified — not plain Apache) | **Development resumed**: push 2026-12-28; OSS is now the "community edition" of paid VectorBT PRO | `vectorbt/portfolio/base.py`: `Portfolio.from_signals` (:2056), `from_orders` (:1624), `from_order_func` (:3309); built-in stats incl. **win rate, profit factor, max drawdown, Sharpe/Sortino/Calmar, expectancy** (base.py:663–790); walk-forward: `generic/splitters.py` (Rolling/Expanding/Range splitters); quantstats adapter in `returns/` | Heavy: py ≥3.11, **numpy≥2.4.6, pandas≥3.x, numba≥0.66** (pyproject) → pin exact versions; numba JIT warm-up per job; fine for ephemeral Actions | **Primary offline backtest harness** (research-only lane) | Low–medium (pinned install) |
| **Freqtrade** — `freqtrade/freqtrade` | Python (≥3.12) | **GPL-3.0-only** (verified: LICENSE = GNU GPL v3; pyproject `license = "GPL-3.0-only"`) — **NOT AGPL** | Very active: push 2026-12-29 | `optimize/backtesting.py` (`class Backtesting` :121, `backtest()` :1819 — next-candle fill semantics, fees, slippage, max_open_trades), `optimize/hyperopt/*` (13 loss functions: sharpe/sortino/calmar/max_drawdown/onlyprofit/...), `strategy/interface.py` (`IStrategy` :53), `plugins/protections/` (stoploss_guard, max_drawdown_protection, cooldown), `freqtrade download-data`; offline mode documented (backtesting/hyperopt need no exchange connectivity); `technical` lib and `freqtrade-strategies` (27 examples) are also GPL-3.0 | Runs as a **separate installed tool** (pip; TA-Lib now ships manylinux wheels); embedding = GPL contamination | **External offline cross-validator only** — zero code copying; study fill semantics to fix our "entry never validated" gap | Medium (config/data plumbing) |
| **TradingAgents** — `TauricResearch/TradingAgents` | Python pipeline at **tag v0.7.1**; `main` is now a TypeScript terminal app (v1.0.4) — study the tag | **Apache-2.0** | Active: push 2026-12-23 | (v0.7.1, LangGraph `StateGraph`) `graph/trading_graph.py` (`TradingAgentsGraph.propagate`), `graph/setup.py` (START → 4 parallel analysts + memory node → bull⇄bear debate bounded by counter → research manager → trader → aggressive/neutral/conservative risk debators → portfolio manager → END), `agents/state.py` (typed `AgentState` carrying every artifact), `agents/rating.py` (**deterministic 5-tier rating parser; unparseable → REVIEW, never silent Hold**), `memory/{log,reflection,settlement}.py` (pending→settled with raw + **alpha vs benchmark** return after holding_days; reflection lesson re-injected as context read only by the portfolio manager); v1.0.4 TS app adds "brief"-isolated subagent contexts + append-only JSONL `LogWriter` | Blueprint only — the repo itself needs LLM providers and is out of scope this phase (per brief §2G) | **Architecture blueprint** for the owner's planned 6 specialist agents + Chief Analyst + `agent_runs` traceability | n/a (study) |

### B.2 Additional discoveries

| Repository | Lang | License | Status (2026-12-30) | Why it matters here |
|---|---|---|---|---|
| **smart-money-concepts** — `joshyattridge/smart-money-concepts` (PyPI `smartmoneyconcepts` 0.0.27, 2026-04-03) | Python | MIT | **Stale ~9 months**; 2.4k★ | **Already a production dependency of the scanner** — and its core swing/BOS functions are **look-ahead-biased (verified first-hand; see C.1)**. Row-local functions (`fvg`, `previous_high_low`, `sessions`) are safe. |
| **ccxt** — `ccxt/ccxt` (v4.6.0, 2026-12-29) | JS/TS/Python/… | MIT | Ultra-active (~2–4 releases/month) | **Already a production dependency** (`data_fetcher.py:8`). Unified `fetch_open_interest`/`fetch_funding_rate(_history)` worth adopting as fallbacks. **Does not bypass the Bybit geo-block** (IP-level 403). |
| **cryptofeed** — canonical repo is **`bmoscon/cryptofeed`** (both `bmresearch/...` and `brycemresearch/...` 404) | Python (≥3.13 for v3) | **AGPL-3.0** | Active (push 2026-12-30) | Rich WS feeds (trades/L2/L3/funding/OI/liquidations) + Postgres backend pattern — but **FeedHandler is a continuous process** (reject) and AGPL forbids code copying. Reference only. |
| **binance/binance-public-data** | Python + shell | **No LICENSE file** (README claims MIT; data governed by Binance Vision Dataset Terms v1.1, 2026-12-21) | Official Binance org; push 2026-12-21 | Verified scripts: `python/download-kline.py`, `download-aggTrade.py`, … (there is **no** `download-data.py`); intervals include **1w/1d/4h/1h/15m/5m**; sha256 `.CHECKSUM` verification; ideal for backfilling `ohlcv` from Actions. No funding/OI history in Vision. Spot timestamps switch to **microseconds from 2025-01-01** (normalize). |
| **quantstats** — `ranaroussi/quantstats` | Python | **Apache-2.0** | Modernized recently (push 2026-11-02, py.typed) | `stats.py`: `win_rate` :564, `profit_factor` :2370, `sharpe` :938, `sortino` :1085, `max_drawdown` :2677, `drawdown_details` :3301, VaR/CVaR/tail/ulcer…; works on a plain returns `pd.Series` — perfect for settled-signal performance reports. Caveat: `yfinance` hard dependency (use stats-only path to avoid network). |
| **lightweight-charts** — `tradingview/lightweight-charts` (npm 5.4.0, 2026-12-09) | TS | Apache-2.0 | Active (~quarterly) | **Already adopted at v5.4.** Underuse candidates: `panes()` API, `createSeriesMarkers` primitive (v4 `setMarkers` deprecated), `createPriceLine`, watermarks, custom series/pane **primitives** (the supported route for footprint/heatmap-style overlays). No official React wrapper; community `lightweight-charts-react-components` 2.9.2 (MIT, 2026-12-29). |
| **klinecharts** — `klinecharts/KLineChart` (v10.1.2, 2026-12-28) | TS | Apache-2.0 | Active; 27 built-in indicators | Reject as a chart replacement (lwc v5 already covers us; swapping buys little). Its indicator-define/overlay model is a decent blueprint. **`@klinecharts/pro` is stale (2023-03, pre-v10) — reject.** |
| **pandas-ta ecosystem** | Python | MIT (forks) | **Canonical `twopirllc/pandas-ta` now 404** (deleted/renamed; unverifiable); classic 0.3.14b0 is numpy-2-broken; maintained forks: `freqtrade/pandas-ta` (PyPI `ft-pandas-ta`) and `xgboosted/pandas-ta-classic` | **MarketPlus already pins `pandas-ta-classic`** — the right call; do not switch to canonical `pandas-ta`. Hand-rolled indicators (already present) remain the lowest-risk option for anything custom. |

---

## C. Best Components to Reuse (exact modules)

**Framing.** MarketPlus already runs `ccxt`, `pandas-ta-classic` and `smartmoneyconcepts` in production. The audit's biggest value-adds are therefore: (1) a correctness fix in the SMC path already in production, (2) a historical data foundation, (3) an offline backtest harness, (4) performance analytics, (5) order-flow/liquidation enrichment, (6) an agent-architecture blueprint.

### C.1 FIX-FIRST — the `smart-money-concepts` look-ahead already in production

**Verified facts (read from source first-hand):**
- `smartmoneyconcepts/smc.py`, `swing_highs_lows` (:137): `swing_length *= 2`, then the label test is `high == high.shift(-(swing_length // 2)).rolling(swing_length).max()` — with the production call `swing_length=10`, that is **`shift(-10)`**: a bar is labeled a swing high only if it is the highest of the **previous 10 and next 10 bars** (the docstring itself says "before and after"). The last 10 bars of any window can never be labeled; earlier labels mutate as new candles arrive (repaint). A whole-series dedup loop and first/last-bar boundary fill extend the dependence on future data.
- `bos_choch` (:222) consumes that output, writes BOS/CHoCH at the second-to-last swing, and retroactively deletes unbroken patterns; `ob`, `liquidity`, `retracements` inherit the bias.
- Production calls these **in the live scoring path**: `scanner.py:83` → `smc_analyzer.py:56/75/106/153/171/188`.

**Two concrete harms:**
1. **Live:** recent-structure features are unstable and delayed — the newest bars carry no swing labels, and labels move as candles arrive. Signal features computed "at decision time" are not reproducible.
2. **Backtest:** any backtest that feeds these columns as-is will be inflated by classic look-ahead bias — the engine would "know" swing breaks before they were confirmable. This would silently poison every future strategy evaluation (including the planned vectorbt work).

**Recommended fix (P1, correctness debt):**
- Reimplement causal pivots + BOS/CHoCH confirmation inside `smc_analyzer.py` (MarketPlus already hand-rolls indicators elsewhere — `src/lib/indicators.ts`, `indicators.py`), or keep the library behind a **confirmation-offset wrapper** (a swing/BOS is usable only N bars after it forms; store `confirmation_index`). `rinng`'s `analysis/structure.py`/`smc.py` and its `tests/analysis/test_smc.py` are useful references (MIT).
- Keep the row-local functions (`fvg`, `previous_high_low`, `sessions`) — they are safe.
- Mandatory guard: a **prefix-stability (no-repaint) unit test** — features computed on `data[:k]` must equal features computed on `data[:k+m]` restricted to rows ≤ k−offset. This test should become part of CI for any structure code.

### C.2 `binance/binance-public-data` — the historical OHLCV foundation (highest leverage)

- Use `python/download-kline.py` (spot + USDⓈ-M futures) from a new ephemeral Actions job to backfill **1W / 1D / 4H / 1H / 15M / 5M** into the existing empty Supabase `ohlcv` table (write the loader; none is included). sha256 `.CHECKSUM` verification is built into `utility.py`.
- Tier the backfill (5M is heavy): full history for 1W/1D/4H/1H/15M; 5M limited (e.g., 180 days) and top-N symbols.
- Caveats: no LICENSE file (README says MIT; data itself under Vision Dataset Terms); **spot timestamps become microseconds from 2025-01-01 — normalize**; monthly files appear monthly, dailies next-day; no funding/OI history here (keep REST/ccxt for those).
- Payoff: unlocks the entire backtest lane (C.3, C.4) and, later, honest metric backfill for the 247 legacy signals (the pre-fix rows with NULL metrics noted in the defect list).

### C.3 `vectorbt` — offline backtest harness (research-only lane)

- Verified entry points: `Portfolio.from_signals` (`vectorbt/portfolio/base.py:2056`), `from_orders` (:1624), `from_order_func` (:3309); built-in **win rate, profit factor, max drawdown, Sharpe/Sortino/Calmar, expectancy**; walk-forward via `generic/splitters.py` (`RollingSplitter`, `ExpandingSplitter`, …); quantstats adapter in `returns/`.
- License: **Apache-2.0 with Commons Clause** (verified) — safe as an installed offline tool; do not copy its code into MarketPlus; do not sell the tool itself.
- Deps are bleeding-edge (`numpy>=2.4.6`, `pandas>=3.x`, `numba>=0.66`) — **pin exact versions** in a separate research requirements file; numba JIT warm-up per job is acceptable for weekly/manual research runs on Actions.
- Use: reproduce scanner v1 on the backfilled `ohlcv` (entries = scanner conditions, exits = TP1/SL/7d), then sweep `score_diff` threshold, BTC-regime gating (currently stored but unused), and SL selection (tightest-of-3 vs alternatives). Findings feed `strategy_versions` v2 **only with admin approval** (owner rule).

### C.4 `freqtrade` — external offline validator (GPL boundary respected)

- Verified: **GPL-3.0-only** (LICENSE read directly; `pyproject.toml` line 16). Backtesting engine `freqtrade/optimize/backtesting.py` (`Backtesting` :121, `backtest()` :1819) models **next-candle fills, fees, slippage, max_open_trades** — precisely the realism MarketPlus lacks ("entry never fill-validated"). Hyperopt suite with 13 loss functions; protections (`stoploss_guard`, `max_drawdown_protection`, `cooldown_period`) as risk-rule reference; documented offline mode (backtesting/hyperopt run on downloaded data, no exchange connectivity).
- **Hard rule: zero code copying** from freqtrade, `technical`, or `freqtrade-strategies` into MarketPlus (GPL contamination would force GPL on the whole product). Use it strictly as separately installed software in an offline Actions job (or locally), exchanging only data files (CSV/Parquet) and reports.
- Concrete value: run the same trade list through freqtrade's engine to quantify how many scanner entries would NOT have filled at the assumed price, and to sanity-check vectorbt results against a second independent engine.

### C.5 `quantstats` — signal performance analytics (plug-and-play)

- Apache-2.0; verified `stats.py` functions: `win_rate` :564, `profit_factor` :2370, `payoff_ratio` :2242, `sharpe` :938, `sortino` :1085, `calmar` :1788, `max_drawdown` :2677, `drawdown_details` :3301, VaR/CVaR, tail_ratio, ulcer_index. Works on a plain `pd.Series` of returns — no broker engine needed.
- Build a per-signal return series from settled signals (R-multiples or %; lifecycle columns `mfe_pct`/`mae_pct` now populate) → weekly/monthly WR, PF, drawdown, expectancy report (JSON + HTML artifact) for the dashboard performance panel and a periodic Telegram digest.
- Note: `yfinance` is a hard dependency of the package; call `quantstats.stats` functions directly (no report HTML) to avoid pulling the network stack, or accept the dep in the offline job only. Apache-2.0 also permits extracting individual functions with attribution if a leaner subset is preferred.

### C.6 HyperData Terminal — extract three ideas, not the runtime

1. **Self-computed liquidation heatmap** — `dashboards/liquidation_heatmap.py` → `compute_heatmap_buckets()`/`PriceBucket` builds a liquidation map from tracked Hyperliquid positions via public `api.hyperliquid.xyz/info`. **This is the only credible free, non-Coinglass heatmap approach found in this audit** — directly relevant to the owner's deferred heatmap item. Poll-based REST fits an ephemeral Actions job.
2. **Data-integrity labeling** — `health_monitor.py` + `verify_data.py` + `docs/DATA_INTEGRITY.md`: per-source `method` tags, LIVE/PARTIAL/STALE/DRIFT labels, estimated-vs-confirmed liquidation separation. Adopt as columns/labels on MarketPlus data writes (aligns with the honest-nulls doctrine; makes "freshness" explicit per row).
3. **One-shot healthcheck** — `hyperdata verify` exits non-zero on degraded data: candidate as an optional Actions step guarding the scan.
- Reject as runtime: the asyncio hub (held WebSockets + SQLite writer), the MCP server, the terminal UI. Document the Binance `!forceOrder` ~1/s upstream throttling caveat in any liquidation pipeline.

### C.7 TapeFlow — portable pure-TS order-flow math (MIT, dormant upstream)

- Port targets (all verified source files): `frontend/src/utils/calculations.ts` (`calculateDelta`, `getCumulativeDelta`, `calculateOrderBookImbalance`, `calculateLiquidityAtLevel`, `getWeightedMidPrice`, `calculateVWAP`); `analytics/calculators/VolumeProfileCalculator.ts` (POC, value area, session profiles); threshold constants from `AlgoSignals.tsx` (whale ≥ $50K / $250K BTC, velocity surge >300% of 30s average, wall detection, **spoof detection = level-size drop vs prior book**, imbalance thresholds); ring-buffer pattern from `services/dataBuffer.ts`.
- Where they run: (a) **Workers TS client** — coin-page order-flow panels fed by the existing Binance depth/klines REST, accumulated client-side (no backend change); (b) **Actions Python mirror** — signal-time delta/imbalance features written to metrics; (c) rendering via **lightweight-charts v5 custom primitives** (footprint/heatmap-style overlays).
- Reject: `backend/` WS proxy and the C++ engine (simulates its own market); **`PaperTradingEngine` must not be wired to anything** (no-trading rule — study only). Treat as an algorithm source, not a dependency (13 months dormant).

### C.8 `crypto-lob-stream` — batch historical pipeline + data-quality patterns (MIT code)

- Batch lane (P3): `pip install crypto-lob-stream` in an offline Actions job → `download()` the free Hugging Face dataset → `reconstruct()`/`build_features()` for CVD/liquidity **research** that calibrates the P2 order-flow features. The dataset license (CC BY-NC-SA 4.0) makes derived data research-only/non-commercial.
- Live lane: `LOBStreamer.run()` blocks forever → needs an always-on process → **reject** under the no-new-server rule (revisit only if real-time L2 becomes a hard requirement).
- Adopt regardless: its data-quality design — gap tables from sequence IDs, snapshot anchoring, ghost-level removal, checkpoints, dual timestamps, checksum verification (docs/DATA_QUALITY.md; 30+ test files).

### C.9 TradingAgents (tag v0.7.1) — the blueprint for the owner's P3–P5 agent roadmap

- Verified (at the tag): `graph/setup.py` wires START → 4 parallel analysts + a memory node → bull⇄bear debate (**counter-bounded loops** via `graph/conditional_logic.py`) → research manager → trader → aggressive/neutral/conservative risk debators → portfolio manager; `agents/state.py` `AgentState` carries every artifact (per-stage reports, debate histories + round counts, plans, final decision, **`final_rating`**); `agents/rating.py` is a **deterministic parser** — unparseable output becomes `REVIEW`, never a silent Hold; `memory/log.py` keeps `pending → settled` decisions with raw + **alpha vs benchmark** return (`memory/settlement.py`), and `memory/reflection.py` turns outcomes into lessons re-injected as context read only by the final decisioner.
- Mapping to MarketPlus (implementation-neutral; **no LLM providers connected in this phase**):
  - 6 specialist agents = analyst layer; Chief Analyst = research-manager + portfolio-manager roles, emitting the owner's decision enum (`VALID / EARLY / WATCHLIST / ACCUMULATION / NEAR_ENTRY / WAIT_* / NO_TRADE`) through a deterministic parser with a REVIEW-equivalent fallback.
  - `agent_runs` table = `AgentState` serialization: run key (symbol | date | config-signature), per-stage structured reports, debate histories + round counters, final decision + rating, status (pending/settled), outcome (raw_return, alpha_return, holding_days, resolution_date), `memory_note`.
  - Debate loops must be counter-bounded (as upstream does) — no unbounded agent chatter.
  - BTC regime (currently stored but unused in scoring) should be a **mandatory input** to the Chief Analyst gate — this is where the LONG win-rate problem gets systematically addressed.
  - The v1.0.4 TS app's "brief"-isolated subagent contexts + append-only JSONL log reinforce the same design: isolated specialist contexts, fully recorded runs.

### C.10 `lightweight-charts` v5 — already adopted; upgrade surface

- MarketPlus already uses v5.4 (`candle-chart.tsx`). Worth enabling: **panes API** (separate indicator sub-charts), **`createSeriesMarkers`** primitive (v4 `series.setMarkers` is deprecated) to annotate `entry_type` (EARLY/BREAKOUT/RETEST) on candles, `series.createPriceLine` for entry/TP/SL, watermark utilities, and **custom series/pane primitives** as the supported route for footprint/heatmap-style overlays. No migration needed; optional community React wrapper (`lightweight-charts-react-components`, MIT).

### C.11 `ccxt` — already in production; deepen, not adopt

- Verified present (`data_fetcher.py:8`, `getattr(ccxt, ex_id)` at :33; deferred import in `settle_signals.py`). Upgrades: adopt unified `fetch_open_interest` / `fetch_funding_rate_history` as additional fallbacks alongside the existing hand-rolled OKX fallback; cheap candle-source diversity (Coinbase/Kraken/Gate). Reminder: **ccxt cannot bypass the Bybit geo-block** (IP-level).

---

## D. Best Additional GitHub Discoveries (beyond the seven)

1. **smart-money-concepts** — the decisive discovery of this audit is negative-but-critical: it is *already* our dependency, and its core is look-ahead-biased (C.1).
2. **ccxt** (already ours) — deepen as the unified REST fallback layer.
3. **quantstats** — immediate performance-reporting win (C.5).
4. **binance-public-data** — the data foundation that unblocks everything else (C.2).
5. **lightweight-charts-react-components** (MIT, v2.9.2, 2026-12-29) — optional React ergonomics on top of the library we already ship.
6. **pandas-ta ecosystem warning** — canonical repo 404; stay on `pandas-ta-classic` (already pinned) or hand-roll.
7. **Hyperliquid public REST** (`api.hyperliquid.xyz/info`) — free confirmed-liquidations/positions source discovered via HyperData Terminal; candidate for free liquidation features (P2/P3). **ToS review required before production use** (flagged unverified).
8. **Binance `!forceOrder`** — free confirmed liquidations, but it is a WebSocket stream with ~1/s upstream throttling; ephemeral Actions can only sample short windows. All-market liquidation capture therefore favors the Hyperliquid REST route (C.6a) in our infrastructure.
9. **Wyckoff** — no mature, maintained OSS engine was found anywhere in this audit; the only concrete implementation located is `rinng`'s `analysis/wyckoff.py` (`effort_result`, `climaxes`, `trading_ranges`) — MIT but very young and unproven. Treat as research reference only.
10. **yfinance** — candidate free source for the owner's macro lane (gold `GC=F`, silver `SI=F`, crude `CL=F`). Not deeply audited in this pass (flagged unverified); quantstats already drags it in as a hard dependency.

---

## E. Integration Architecture

### E.1 Runtime placement — three lanes and one bus

| Lane | What runs there | Components |
|---|---|---|
| **Lane 1 — Cloudflare Worker (JS/TS, client/runtime)** | Lightweight, stateless, client-side compute | lwc v5 upgrades (panes, markers, price lines, primitives); TapeFlow calculator ports (`src/lib/orderflow.ts`); dashboard panels; integrity/freshness badges |
| **Lane 2 — GitHub Actions (ephemeral Python, cron/manual)** | Everything batch: backfills, feature engineering, reports, backtests | ohlcv backfill (binance-public-data); quantstats reports; causal-SMC feature code; Hyperliquid liquidation snapshot job; vectorbt/freqtrade offline jobs; `hyperdata verify`-style healthchecks |
| **Lane 3 — Offline research (not in prod)** | Experiments that never touch production behavior | vectorbt parameter sweeps; freqtrade cross-validation; crypto-lob-stream dataset research; aggTrades CVD studies; TradingAgents blueprint study |
| **Bus — Supabase (REST, RLS, additive-only)** | The single integration point | signals + metrics (live); `ohlcv` (backfill); later `agent_runs`, `chief_analyst_decisions`, `signal_events` (already in the approved roadmap); optional `backtest_runs` (needs approval) |

**Rule honored throughout: no new always-on server in any P1/P2 recommendation.** A small independent service becomes worth discussing only if real-time L2 order books or continuous liquidation capture become hard requirements (P3 decision, e.g., a crypto-lob-stream recorder or the HyperData hub on a minimal box).

### E.2 The three integration approaches, mapped

| Approach | Components using it |
|---|---|
| **A. Extract an algorithm and implement it in the existing stack** (preferred — simplest reliable) | Causal pivots/BOS-CHoCH rework (C.1); TapeFlow calculators → TS + Python (C.7); HyperData heatmap + integrity labels (C.6); quantstats metrics (C.5); binance-public-data loader (C.2); lwc v5 upgrades (C.10); ccxt unified fallbacks (C.11) |
| **B. Small independent service with a documented API** | **None recommended now.** Future candidates only: crypto-lob-stream live recorder; HyperData hub/MCP (if the owner later accepts a minimal always-on host) |
| **C. Research/backtesting/offline only** | vectorbt harness (C.3); freqtrade validator (C.4); crypto-lob-stream dataset (C.8); TradingAgents study (C.9); aggTrades CVD research |

### E.3 Target data flow

```
                 +-------------------- GitHub Actions (ephemeral Python) --------------------+
                 | crypto-scanner.yml (30 * * *)  -> scan -> score -> signals (+metrics)      |
   providers --> | hourly-monitor.yml (0 * * *)   -> settlement -> lifecycle (mfe/mae)        |
   Binance/OKX   | [NEW P1] backfill-ohlcv.yml    -> ohlcv table (1W..15M, tiered 5M)         |
   CoinGecko/CP  | [NEW P1] performance-report.py (quantstats) -> report artifacts            |
   Coinalyze(*)  | [P2] backtest-research.yml (vectorbt offline) -> backtest reports          |
   Hyperliquid   | [P2] feature jobs (delta/imbalance/heatmap) -> feature columns (shadow)    |
                 +------------------------------+---------------------------+----------------+
                                                v                           v
                              Supabase Postgres (RLS)  -- additive only -->  ohlcv, agent_runs*,
                                                |                           chief_analyst_decisions*
                                                v                           (* = approved roadmap)
                              +--------- Cloudflare Worker (OpenNext) ---------+
                              | Next.js 16 dashboard (English UI)              |
                              | lwc v5 charts + order-flow panels (Lane 1)    |--> Telegram digest
                              +------------------------------------------------+    (4-hourly)
```
(*) Coinalyze remains limited until the owner rotates the key (U1); coverage gaps stay honest-null.

### E.4 Database impact — additive only

- Backfill targets the **existing** `ohlcv` table (no schema change; upsert on symbol/timeframe/ts keys).
- Future additive objects (each with its own migration + approval): `agent_runs`, `chief_analyst_decisions`, `signal_events` (already in the approved roadmap), optional `backtest_runs` (P2) and optional integrity columns (`data_freshness`, `source_method`) on writes.
- Legacy-signal metric backfill (pre-fix rows, id ≤ 259) becomes possible only after G1 exists (matches the defect list's P6 note).

### E.5 Licensing / security guardrails

| Source | License | Rule |
|---|---|---|
| freqtrade, `technical`, `freqtrade-strategies` | GPL-3.0-only | **Never copy code.** External installed tool only; data-file exchange |
| cryptofeed | AGPL-3.0 | No code copy; runtime rejected (always-on WS) |
| vectorbt | Apache-2.0 + **Commons Clause** | Installed offline tool OK; no copying into the product; no selling of the tool itself |
| smart-money-concepts, TapeFlow, rinng, crypto-lob-stream (code), lightweight-charts, klinecharts | MIT / Apache-2.0 | Copy/port allowed with attribution; keep upstream credits in `NOTICE` when extracting |
| crypto-lob-stream **HF dataset** | CC BY-NC-SA 4.0 | Research-only, non-commercial derived data |
| binance-public-data | No LICENSE file | Script usage OK (repo README claims MIT); data under Binance Vision Dataset Terms v1.1 |
| Hyperliquid public API | n/a | **ToS unreviewed — legal check before production use** |
| Secrets | — | None added in this audit; existing COINALYZE_API_KEY rotation remains owner action U1 |

---

## F. Priority Ranking

### F.1 The ten improvement areas (brief §7)

| # | Area | Current MarketPlus limitation (verified) | Proposed component | How it would work | Expected benefit | Complexity | Cost | Drawbacks | How to test effectiveness |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Market-data quality | Candles fetched ad-hoc each run; no history; single-source fragility (Bybit 403) | binance-public-data (C.2) + ccxt fallbacks (C.11) + HyperData-style integrity labels (C.6) | Actions backfill into `ohlcv`; unified REST fallbacks; freshness/method tags on writes | Reproducible features; gap-aware data; degraded-source visibility | Low | Zero (Vision archive) | 5M volume heavy (tier it); no funding/OI history in Vision | Row counts per symbol/TF vs archive; checksum pass rate; gap report |
| 2 | Multi-TF structure | Swing labels repaint & lag 10 bars (C.1); 1W/5M TFs missing | Causal pivots + BOS/CHoCH (C.1), rinng reference (B.1) | Reimplement confirmation-offset structure in `smc_analyzer.py`; add 1W/5M to `multi_tf` | Reproducible, honest structure features; correct weekly-first workflow | Medium | Zero | Feature values change vs v1 (shadow first) | Prefix-stability unit test; golden fixtures; shadow diff-rate |
| 3 | Support/resistance | No level registry; smc liquidity tainted | previous_high_low (row-local, safe) + volume profile POC/VA (TapeFlow `VolumeProfileCalculator` port or rinng `profile_from_ohlcv`) | Build S/R levels from causal swings + prior-period H/L + POC/VA; store per signal | Concrete levels for entries/stops; retest zones become computable | Medium | Zero | Levels need lookback conventions agreed upfront | Level-touch forward-return stats on historical set |
| 4 | Order-flow interpretation | Only static depth; no delta/CVD | TapeFlow calculators (C.7) + klines taker-buy volume | TS client panels + Python signal-time features (delta, CVD slope, imbalance) | Adds the missing Volume/Delta/CVD layer of the owner's methodology | Low–medium | Zero | Spot klines proxy ≠ true futures delta (until aggTrades) | Correlation of features vs next-N-bar returns; shadow mode |
| 5 | Liquidity & heatmap | Coinglass paid (excluded); `liquidity_usd` only ±0.5% depth | HyperData `compute_heatmap_buckets` on Hyperliquid (C.6a) + causal liquidity clusters | Periodic REST snapshot → liquidation clusters per price bucket | Free, self-computed heatmap; sweep-reversal context | Medium | Zero | Hyperliquid ToS unreviewed; coverage = HL perps only | Snapshot vs manual API samples; sweep→reversal outcome stats |
| 6 | Accumulation detection | None (states exist as text only) | rinng `wyckoff.py` reference + range/volume heuristics (C.1/D.9) | Range detection + volume dry-up/climax labels → ACCUMULATION state | Watchlist gains a real accumulation signal instead of exclusions | Medium–high | Zero | Wyckoff labeling is subjective; needs human-validated sample | Labeled accumulation zones → forward returns; owner spot-checks |
| 7 | Reduced false breakouts | BOS from biased lib; no retest validation | Causal BOS + displacement filter + retest-zone logic (C.1/C.7) | Confirm break only after N-bar close + retest hold; log false-BOS rate | Fewer false BREAKOUT `entry_type` labels | Medium | Zero | More WAIT states (fewer signals) | False-BOS rate before/after on backfilled history |
| 8 | Entry timing | Entry never fill-validated; no 5M TF | freqtrade fill semantics study (C.4) + 5M early-entry engine | Model next-candle fills; 5M CHoCH as EARLY trigger | Realistic entry prices; EARLY entries become measurable | Medium | Zero | Adds scan runtime | Fill-failure rate; slippage vs candle-open baseline |
| 9 | Reliable backtesting | Impossible today (`ohlcv` empty; biased features) | vectorbt (C.3) + binance-public-data (C.2) | Offline Actions job; walk-forward splitters; metric sweep | The PF 0.91 baseline finally becomes decomposable and improvable | Medium | Zero | Bleeding-edge pins; backtest ≠ live (document assumptions) | Reproduce the 215 settled live signals within tolerance before trusting sweeps |
| 10 | Historical performance measurement | Lifecycle columns just fixed; no reporting layer | quantstats (C.5) | Returns series from settled signals → WR/PF/DD/expectancy reports | Owner-facing honest measurement; tracks future changes | Low | Zero | Small samples early — label honestly | Cross-check report metrics vs SQL-computed values |

### F.2 Classification

**Priority 1 — high value, low complexity (do first):**
1. **C.1 causal-SMC fix** (correctness debt; unblocks honest backtests) — shadow-first.
2. **C.2 ohlcv backfill** (data foundation).
3. **C.5 quantstats performance reports** (measurement layer).
4. **C.10 lightweight-charts v5 upgrades** (markers/price lines/panes — pure frontend).
5. **C.11 ccxt unified OI/funding fallbacks** (resilience).
6. **C.6b integrity/freshness labels on data writes** (honest-nulls enforcement).

**Priority 2 — high value, medium complexity:**
7. **C.3 vectorbt offline harness** + threshold/regime/SL sweeps feeding `strategy_versions` (admin-approval gate).
8. **C.7 TapeFlow port** (client panels + signal-time features).
9. **C.6a Hyperliquid liquidation-heatmap job** (free replacement direction for the deferred Coinglass item).
10. **C.4 freqtrade external cross-validation** (fill realism; second engine).
11. **C.9 agent_runs + Chief Analyst blueprint** (owner roadmap P3–P5; no new AI providers in this phase).

**Priority 3 — advanced/deferred:**
- crypto-lob-stream batch research lane; footprint/DOM visuals via lwc primitives; Wyckoff phase engine; spoofing detection; macro lane (gold/silver/oil via yfinance — unverified); any always-on L2/liquidation service decision.

**Reject:**
- cryptofeed runtime and any code copy (AGPL + always-on).
- Any freqtrade/`technical`/`freqtrade-strategies` code copying (GPL-3.0-only).
- TapeFlow `PaperTradingEngine` wired to anything (violates the no-trading rule); TapeFlow backend/C++ engine (always-on; simulated market).
- HyperData hub/MCP as a runtime service (always-on asyncio + WS).
- klinecharts as a chart replacement and `@klinecharts/pro` (stale 2023, pre-v10).
- Canonical `pandas-ta` (repo 404; governance risk).
- Coinglass paid reliance; any live-trade execution anywhere (freqtrade live, bot frameworks, order placement).

### F.3 Strategy coverage matrix (brief §6)

| Methodology element | Current state | Recommended component → lane |
|---|---|---|
| Weekly market structure first | 1W TF missing; swings tainted | Causal swing engine on 1W (C.1) → Lane 2 |
| Major S/R levels | None stored | Causal swings + `previous_high_low` + POC/VA (C.7/C.1) → Lane 2 |
| Refine via 1D / 4H / 1H | `multi_tf.py` exists (uses tainted swings) | Same causal engine per TF → Lane 2 |
| 15M normal entries | Present | Keep; add causal confirmation |
| 5M/15M early entries | EARLY exists as text; no 5M TF | Add 5M to `multi_tf`; `entry_type=EARLY` stored (0011 ready) → Lane 2 |
| Breakouts / pullbacks / retests / pattern-break | BOS/CHoCH biased; retest not computed | Causal BOS + displacement filter + retest zone (C.1/C.7) |
| RSI, ADX | Present (scanner + `indicators.py`) | Keep |
| SMA 7/25, EMA 25/50/100 | Present | Keep |
| Fibonacci, Ichimoku (optional) | Absent | Optional flags via `pandas-ta-classic` (already pinned) — only if owner asks |
| Volume, OI, Delta, CVD, Funding | Volume/funding/OI present (OKX fallback); no delta/CVD | TapeFlow port + klines taker volume (C.7); LOB/aggTrades research later (C.8) |
| BTC + dominance before altcoins | Dominance via CoinGecko global; regime stored but **unused** | Chief Analyst gate (C.9) + backtest regime sweeps (C.3) |
| BTC-relative strength | Absent | Ratio feature (coin/BTC returns) — trivial add, Lane 2 |
| Gold, silver, crude | Absent | yfinance candidates (unverified) → Lane 2, P3 |
| Liquidity & heatmap | ±0.5% depth only; heatmap missing | Hyperliquid heatmap job (C.6a) + causal liquidity clusters; order-book depth retained |
| Six decision states (Early/Confirmed Breakout/Retest/Watchlist/Accumulation/No Trade) | `entry_type` column ready; states not systematic | Chief Analyst enum + deterministic parser (C.9); **Accumulation = low-volatility/range coins are tagged ACCUMULATION in the Watchlist, never auto-excluded** (owner rule; the D5/D9 liquidity gate stays a data-quality gate only) |

---

## G. Implementation Roadmap (small, testable phases — for AFTER approval)

Sequenced to slot into the owner's approved V2 roadmap (P2 Strategy Rule Engine → P3 six agents → P4 Chief Analyst → P5 dashboard). Every phase is additive, reversible, and lands shadow-first where it can change signal behavior.

| Phase | Scope | Required components | Files likely affected | Dependencies | Risks | Testing method | Rollback strategy |
|---|---|---|---|---|---|---|---|
| **G1 — Data Foundation** (P1) | Backfill `ohlcv` 1W/1D/4H/1H/15M (5M tiered); integrity/freshness tags | C.2, C.6b, C.11 | NEW `.github/workflows/backfill-ohlcv.yml`; NEW `scripts/backfill_ohlcv.py`; `download/crypto_scanner/supabase_client.py` (write helper); `data_fetcher.py` (unified fallbacks) | None | 5M volume; timestamp normalization (microseconds ≥2025); rate limits | Checksum verification; per-symbol/TF row counts; duplicate-upsert test; gap report; dry-run mode first | Disable workflow; additive table only; revert data_fetcher changes |
| **G2 — Causal Structure v0 (shadow)** (P1) | Causal pivots + BOS/CHoCH confirmation-offset; keep row-local FVG/prev-HL; prefix-stability test | C.1 (rinng reference) | `download/crypto_scanner/smc_analyzer.py`; NEW `causal_pivots.py`; `scanner.py` (import swap); NEW tests | None (can run before/parallel to G1) | Feature values change vs v1 → shadow mode: compute both, log old+new, **no decision change** | Prefix-stability (no-repaint) unit test; golden fixtures; shadow diff-rate monitored in scan_log for ~2 weeks | Revert import swap (old path intact); shadow columns additive |
| **G3 — Performance Reporting** (P1) | quantstats WR/PF/DD/expectancy over settled signals; weekly artifact | C.5 | NEW `scripts/performance_report.py`; NEW `.github/workflows/performance-report.yml`; optional read-side in `src/app/api/v1/performance/route.ts` | Settled signals with lifecycle columns (already live) | yfinance hard-dep (use stats-only path); small samples early — label honestly | Cross-check every report metric against SQL-computed values; golden fixture | Script-only; delete workflow; no schema |
| **G4 — Chart & Order-flow UI** (P1→P2) | lwc v5 markers (entry_type), price lines (entry/TP/SL), panes; order-flow panel (delta/CVD/imbalance client-side) | C.10, C.7 (TS half) | `src/components/coin/candle-chart.tsx`; NEW `src/components/coin/orderflow-panel.tsx`; NEW `src/lib/orderflow.ts` | None | Client CPU on rapid updates (throttle; ring-buffer pattern); Workers bundle size | Unit tests of ported calculators vs TapeFlow originals' outputs; visual snapshots; English UI | Component-level revert; no data impact |
| **G5 — Backtest Harness** (P2) | vectorbt offline job reproducing scanner v1; sweep `score_diff`, regime gating, SL choice; walk-forward | C.3 (+C.2 data) | NEW `scripts/backtest/run_vbt.py`; NEW `requirements-research.txt` (pinned); NEW `.github/workflows/backtest-research.yml` (manual dispatch) | G1 (`ohlcv`), G2 (causal features — mandatory, else results are poisoned) | Bleeding-edge pins; JIT warm-up; backtest≠live assumptions must be documented | **Acceptance gate: reproduce the 215 settled live signals within a stated tolerance (e.g., WR/PF delta ≤2–3pp) before trusting any sweep**; deterministic seeds | Offline-only; artifacts; no prod impact |
| **G6 — External Validator** (P2) | freqtrade as installed external tool; fill-failure + second-engine check | C.4 | NEW `research/freqtrade_bridge/` (CSV/Parquet exchange + configs + docs); no repo code imports freqtrade | G1, G5 | GPL boundary (strict no-copy); epochs budget | Same live-set reproduction acceptance gate as G5; compare fill assumptions | Remove job; nothing in prod depends on it |
| **G7 — Agent Pipeline Alignment** (P2; = owner P3–P5) | `agent_runs` migration; 6 deterministic specialists; Chief Analyst weighted-evidence decisioner with the 7-state enum + deterministic parser + REVIEW fallback; counter-bounded debate; BTC regime as mandatory gate; traceability; English dashboard | C.9 blueprint | NEW `supabase/migrations/0012_agent_runs.sql` (future, additive); NEW `agents_v2/`; `chief_analyst.py`; `src/app/agents/page.tsx` (EN) | G2 features | Scope creep (implement state machine + traceability first); unbounded loops (counter-bounded, as upstream) | Unit tests for every state transition; golden decision fixtures; traceability completeness check (every decision carries a full artifact set) | Feature flag; additive tables; existing machinery untouched |
| **G8 — Advanced (P3, each needs its own approval)** | Hyperliquid liquidation-heatmap job; crypto-lob-stream offline research; footprint/DOM visuals via lwc primitives; Wyckoff engine; macro lane (gold/silver/oil) | C.6a, C.8, D.9, D.10 | NEW `scripts/liquidation_snapshot.py` + additive table; NEW `research/lob/`; lwc primitive components | G4 (visuals), G1 (features) | Hyperliquid ToS unreviewed; HL coverage limited to HL perps; Wyckoff subjectivity | Snapshot vs manual samples; owner spot-checks | Disable job / remove components; additive only |

**Sequencing logic:** G1+G2 are the foundation (data you can trust + features that don't lie). G3 gives immediate measurement. G5/G6 are gated on both. G7 matches the owner's already-approved agent roadmap and can start independently after G2 (its features feed the Chief Analyst). G4 is independent and can ship any time.

---

## H. Expected Benefits and Limitations

### What can realistically improve

1. **Data quality and reproducibility** — a real historical OHLCV store, checksummed sources, unified fallbacks, and explicit freshness/integrity labels make every feature computable twice with the same answer.
2. **Correctness of structure analysis** — the causal-SMC fix removes a live repaint/look-ahead defect that today affects the production scoring path; this is a *correctness* improvement, not a tuning change.
3. **Honest measurement** — quantstats + lifecycle columns turn the known baseline (247 signals, WR 40.9%, PF 0.91) into a tracked, decomposable metric set instead of an anecdote.
4. **Backtesting capability** — for the first time, threshold/regime/SL questions can be answered on data instead of intuition (after G1+G2, with the live-set reproduction acceptance gate).
5. **Methodology coverage** — the owner's full workflow (weekly-first structure → S/R → 4H/1H → 15M entries → 5M early → order-flow → BTC-first → six states) gets concrete, storable, testable feature equivalents.
6. **Traceability** — the TradingAgents blueprint gives `agent_runs`/Chief Analyst a proven state-machine + decision-artifact design.

### What cannot be guaranteed

1. **No win-rate or profit-factor improvement is promised.** The baseline is net-losing (PF 0.91). Whether any change helps must be proven on the backtest harness and then on a forward sample of sufficient size — the owner rule on sample size applies to everything here.
2. **Backtest ≠ live.** Fill realism, slippage, funding, latency, and API partiality mean backtest results are estimates; the freqtrade cross-validation exists precisely to quantify this gap.
3. **The SMC fix will change live behavior.** Shadow mode will show divergences; some signals will differ. This is intended (correctness), but it must be expected and monitored.
4. **Free-data fragility persists.** Bybit geo-block, Coinalyze coverage limits (until U1 key rotation), Hyperliquid coverage limited to HL perps and ToS unreviewed, Binance `!forceOrder` throttling — honest nulls remain part of the design.
5. **Infrastructure ceilings.** Workers cannot run Python or hold WebSockets; Actions jobs are ephemeral; anything real-time (L2 streams, continuous liquidation capture) requires a service decision that this audit deliberately does not take.
6. **License boundaries.** GPL/AGPL sources are usable only as external tools; Commons Clause limits resale of vectorbt itself; CC BY-NC-SA data is research-only. None of these block the P1/P2 plan, but they constrain how code is adopted.
7. **AI provider work is out of scope this phase** (brief §2G/§9): the agent pipeline work (G7) is architecture and determinism first; no new models or providers are connected as part of this plan.

---

## Appendix — Verification log

**Verified first-hand by the auditor (direct fetch / direct read):**
- `github.com/karo7050/crypto-scanner` → 301 → `karo7050/marketplus`; local remote = `karo7050/marketplus.git`; `main` @ `eb95342`.
- Cron expressions in `.github/workflows/crypto-scanner.yml` (`30 * * * *`) and `hourly-monitor.yml` (`0 * * * *`).
- `download/crypto_scanner/requirements.txt` (ccxt, pandas-ta-classic, smartmoneyconcepts>=0.0.27), `scanner.py:83/:298/:424-443`, `smc_analyzer.py:56-188`, `data_fetcher.py:8/:33`, `settle_signals.py` ccxt usage, `src/lib/cors.ts` allow-list, `src/lib/indicators.ts` function list, `wrangler.jsonc`, `package.json` (lwc ^5.4.0; next-auth present but unimported).
- Supabase REST: `ohlcv` row count = 0.
- vectorbt `LICENSE.md` (Commons Clause text read directly); freqtrade `LICENSE` (GNU GPL v3) + `pyproject.toml` `license = "GPL-3.0-only"`; `smartmoneyconcepts/smc.py` on HEAD (shift(-1) at :74-100; `swing_highs_lows` at :137 with `shift(-(window//2))` and the "before and after" docstring); `github.com/TOMY9527/rinng` HTTP 200; `github.com/RinNguyens/rinng` 404.

**Verified by research passes with cited sources (raw file reads at the cited paths/tags):** all file/function citations in B/C (TradingAgents at tag v0.7.1; TapeFlow frontend files; HyperData modules; crypto-lob-stream modules + PyPI 0.15.0; binance-public-data scripts; quantstats `stats.py` line numbers; vectorbt `portfolio/base.py` line numbers; npm metadata for lightweight-charts/klinecharts; cryptofeed backends tree).

**Unavailable / unverified (stated plainly):**
- GitHub REST API was rate-limited from the audit sandbox; metadata came from repo HTML pages, raw files and PyPI JSON. Star counts are approximate page reads; TradingAgents' exact count could not be reliably read and is omitted.
- The Rinng relocation (`RinNguyens/rinng` → `TOMY9527/rinng`) is inferred from the LICENSE copyright and identical feature set — GitHub's rename redirect did **not** resolve for the old URL, so the transfer is not confirmed by GitHub itself.
- `twopirllc/pandas-ta` is 404 (deleted or renamed — reason unknown); OpenBB's fork also 404s.
- `binance-public-data` has no LICENSE file (README claims MIT); whether data.binance.vision hosts funding/OI history: probe 404 → assume absent.
- TapeFlow README's "lightweight-charts" claim is not confirmed by its package.json.
- `@klinecharts/pro` React compatibility unverified (and moot — rejected as stale).
- Hyperliquid API Terms of Service not reviewed — legal check required before production use.
- yfinance for gold/silver/crude flagged as a candidate only (not audited in this pass).

**Compliance recap (brief §9):** no source modified · nothing installed · nothing cloned into the project · no schema changes · nothing deleted or replaced · no env changes · no Actions changes · nothing deployed · no new AI models/providers · no agent-architecture changes. Report ends here; **implementation waits for explicit owner approval.**




