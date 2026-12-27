# Task 2-a-data — Backend data layer upgrade (batch tickers, real indicators, settlement-aware performance)

## Summary

Upgraded the MarketPlus backend data layer: one-request batch ticker map
enriches EVERY coin row (slice(0,30) removed) with price/change_24h/volume_24h
plus a real `vs_btc`; a new pure-TS indicator library now feeds REAL
server-side ADX/ATR/ATR%/MACD/VWAP/Bollinger into coin analysis; signal APIs
got clamped limits + a `?status=` filter; performance() is settlement-aware
(AMBIGUOUS/EXPIRED handling, real max_drawdown, settled/open/expired counts).
Smoke test `scripts/stage2-smoke.ts` runs green against the live Supabase
project. **My scoped files contribute 0 lint errors / 0 warnings.**

## Files changed / created

| File | Change |
|---|---|
| `src/lib/indicators.ts` | NEW — pure TS, zero-dep indicators: `ema`, `sma`, `rsi`, `macd`, `adx` (Wilder +DI/-DI), `atr`, `atrPct`, `vwap` (UTC session anchor), `bollinger`; all return null on insufficient data, series fns mark warm-up with NaN |
| `src/lib/scanner-data.ts` | `getTickerMap()` (all USDT tickers in ONE request, 60s cache, 8s timeout, empty-map degrade); `coins()` enriches every row from the map + per-coin fallback for unmapped symbols + `vs_btc` on every row; `fetchKlines()` (Bybit kline primary → binance.vision fallback, 60s cache, returns `{source, candles}`); `coinAnalysis()` computes adx/atr/atr_pct (4h), macd (1h), vwap (1h), bb (4h), rsi_1d, recomputes rsi_1h/rsi_4h from klines ONLY when DB null (provenance in `indicators_source`); `formatSignalRow` passes through optional metric columns (adx, atr, atr_pct, rvol, oi_change_pct, funding_rate, liquidity_usd, breakout_flag, market_regime) defensively; `signals(limit, status)` filter + clamp 1..500; `activeSignals(limit=500)`; `news()` clamped 1..200 (route file untouched); `performance()` rewritten settlement-aware |
| `src/types/index.ts` | `CoinRow` + `Signal`: optional vs_btc + metric fields (now correctly `number \| null`); `CoinAnalysis`: macd `{value,signal,hist,macd,histogram}`, vwap, bb, atr_pct, rsi_1d, trend_1d, indicators_source; `PerformanceStats`: settled_count/open_count/expired_count/ambiguous_count |
| `src/app/api/v1/signals/route.ts` | `?status=ACTIVE|SETTLED|EXPIRED|ALL` (default ALL) + `?limit` clamped 1..500 |
| `src/app/api/v1/signals/active/route.ts` | default `.limit(500)` (was unbounded) + `?limit` clamped 1..500 |
| `src/app/api/v1/performance/route.ts` | no change needed — aggregation lives in `scannerData.performance()` |
| `scripts/stage2-smoke.ts` | NEW — real smoke test (env-only secrets, never printed): coins/coinAnalysis/signals/activeSignals/performance + clamp + latency checks |

## Verified endpoints (curl, from this sandbox egress)

- `https://data-api.binance.vision/api/v3/ticker/24hr` (no symbol) → **200**,
  3779 tickers / **804 USDT pairs** in one 1.9 MB response. Fields verified:
  `symbol`, `lastPrice`, `priceChangePercent` (PERCENT as string, e.g. "0.655"),
  `quoteVolume` (quote-USD string). Chosen as the PRIMARY batch-ticker source.
- `https://api.binance.com/...` → 200 here but known-blocked from Workers
  egress; kept as secondary host in the same loop.
- `https://api.bybit.com/v5/market/tickers?category=spot` → **403 CloudFront
  from this sandbox egress** (unverifiable here); implemented as SECONDARY
  source (fields: `symbol`, `lastPrice`, `price24hPcnt` FRACTION,
  `turnover24h`).
- Klines: Bybit `GET /v5/market/kline?category=spot&symbol=X&interval=15|60|240|D&limit=200`
  is PRIMARY (403 here; response `result.list` = `[start,o,h,l,c,vol,turnover]`
  newest-first per v5 docs — parser sorts ascending defensively). Fallback
  `https://data-api.binance.vision/api/v3/klines?symbol=X&interval=15m|1h|4h|1d&limit=200`
  → **200 verified**, rows `[openTime,o,h,l,c,vol,...]` oldest-first. From this
  sandbox every kline is served by binance.vision via the fallback.

## Indicator formulas (one line each)

- **ema(p)**: alpha=2/(p+1), SMA-seeded at index p-1, warm-up NaN
- **sma(p)**: rolling window mean, warm-up NaN
- **rsi(14)**: Wilder — first avg over 14 changes, then avg=(prev*13+cur)/14; RSI=100-100/(1+RS); null when flat (0 gain & 0 loss)
- **macd(12,26,9)**: EMA12−EMA26 line (from idx 25), signal=EMA9 of the line, hist=line−signal
- **adx(14)**: TR/+DM/−DM Wilder sum-smoothing (next=prev−prev/14+cur), DX=100·|+DI−−DI|/(+DI+−DI), ADX=14-smoothed DX, needs ≥28 candles
- **atr(14)**: TR=max(h−l,|h−pc|,|l−pc|), SMA-seeded then Wilder-smoothed, needs ≥15 candles
- **atrPct**: atr/lastClose×100
- **vwap**: Σ(typical·vol)/Σ(vol) reset at each UTC day boundary (unix-sec times normalized)
- **bollinger(20,2)**: mid=SMA20, sd=population stddev over window, ±2σ

## Smoke test REAL output (SUPABASE_URL/KEY via env, secrets not printed)

```
===== coins() =====
count=32 in 2138ms
enriched: price=30/32, vs_btc=30/32, volume>0=29/32
  NIGHT/USDT     price=0.038900  24h=4.29%  vol=1232850  vs_btc=3.39
  MON/USDT       price=0.008957  24h=1.83%  vol=3257379  vs_btc=0.93
  ZRO/USDT       price=0.616000  24h=-0.96%  vol=1269671  vs_btc=-1.86
===== coinAnalysis('BTC') =====
price=49666.18 (source: binance.vision) | cold=305ms warm=247ms
adx(4h)=40.98  atr(4h)=758.1977  atr_pct=1.527
macd(1h)=value=24.2310 signal=-11.2183 hist=35.4493
vwap(1h,UTC session)=49359.28
bollinger(4h,20,2)=upper=50404.69 mid=49290.60 lower=48176.51
rsi_1h=59.50 (src: computed from binance.vision 1h klines)  rsi_4h=60.24
(src: computed from binance.vision 4h klines)  rsi_1d=48.62
===== signals(limit=5) =====  count=5 (limit applied: yes)  #134 NIGHT/USDT SHORT ACTIVE ...
===== activeSignals() ===== count=133 (bounded by default .limit(500): yes); (9999) clamped -> 133
===== performance() =====
{ total_signals: 0, wins: 0, losses: 0, win_rate: 0, avg_win: 0, avg_loss: 0,
  profit_factor: 0, max_drawdown: 0, settled_count: 0, open_count: 133,
  expired_count: 0, ambiguous_count: 0 }  -> SMOKE OK
```
(2/32 coins have no price: symbols not listed on Binance spot; Bybit/coinbase
fallbacks unreachable from this sandbox — honest nulls by design. First-run
coins() latency ~2-3.5s cold incl. 1.9MB map; warm/fast after.)

Settlement aggregation math verified synthetically (no DB writes): rows
WIN+2.5, LOSS−1.2, WIN+3.1, AMBIGUOUS+0.2, EXPIRED, ACTIVE → wins=2 losses=1
win_rate=0.667 avg_win=2.8 avg_loss=−1.2 profit_factor=4.667 max_drawdown=1.2
settled=4 open=1 expired=1 ambiguous=1. Live DB check: a transiently SETTLED
row (parallel settlement agent testing) was correctly picked up by
`signals(50,'SETTLED')` filter.

## Latency decision (15m)

coinAnalysis cold=305–962ms, warm=247–294ms (3 kline fetches parallelized with
ticker + 2 Supabase queries; klines cached 60s). Well under the 3s budget —
**15m kept skipped** because nothing consumes it (coin page renders the 15m
MTF row as "not collected by scanner" by design) and skipping keeps cold calls fast.

## Verification

- `bun run lint`: my scoped files → **0 errors 0 warnings** (checked with
  `bunx eslint <all 7 scoped files>` exit 0). Full-repo `bun run lint` exits 1
  ONLY due to **pre-existing** `tmp-report/generate_report.js` (2
  `no-require-imports` errors; tmp-report/ was created 07:24 by an earlier
  report task, before this task started, untracked, outside my file scope).
- `bunx tsc --noEmit`: no errors in any of my files (only pre-existing
  examples/websocket + skills/image-edit errors remain, same as before).
- Live dev server (no Supabase env configured there): `/api/v1/performance`
  returns the new additive counters; `/api/v1/coins/BTC/analysis` returns real
  adx/atr/macd/vwap/bb (200, 912ms incl. compile); `/api/v1/signals?status=…&limit=…`
  and `/api/v1/signals/active?limit=…` return 200 with clamped counts.

## Notes for next agents

- The signals table does NOT yet have adx/atr/... columns (verified via REST
  probe). Everything reads defensively (select * + safe access) so the
  migration can land anytime; `CoinListRow`/`SignalRow`/`CoinRow`/`Signal`
  already expose the fields.
- `total_signals` in performance() now equals settled_count — matches the
  performance panel's "Based on N settled signals" copy.
- If the scanner UI wants kline-derived ADX in the table (not just DB columns),
  it needs a separate decision — table rows only carry DB values + tickers.
- `/api/v1/news` route file was NOT in scope; the unclamped-limit issue is
  fixed at the lib level (`scannerData.news` clamps 1..200).
- Dev server has no SUPABASE_URL/KEY env → live pages show honest empty DB
  data until configured (pre-existing; smoke test uses env vars).
- tmp-report/ lint errors: whoever owns that artifact should either delete it
  or add `"tmp-report/**"` to `ignores` in eslint.config.mjs.
