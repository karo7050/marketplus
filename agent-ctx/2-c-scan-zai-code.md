# Task 2-c-scan — MarketPlus scanner Stage 2 (settlement + quality gates)

Agent: Z.ai Code
Scope: ONLY /home/z/my-project/download/crypto_scanner/ (no src/, no root legacy py, no workflows). No git commit/push.

## Files changed (13)

| File | Summary |
|---|---|
| `supabase_client.py` | Added `update_signal(symbol, created_at, fields)` (returns bool, logs errors); `insert_signal(..., metrics=None)` writes extended metric columns (adx, atr, atr_pct, rvol, oi_change_pct, funding_rate, liquidity_usd, breakout_flag, market_regime) and falls back to a no-metrics insert with a ONE-TIME warning when Supabase reports a missing column (Postgres 42703 / PostgREST PGRST204); added `get_recent_news_keys(300)` for news dedup; added `_PostgrestRestClient` raw-REST fallback used ONLY when the `supabase` pip package is absent (dev sandbox) so the same code paths are testable. |
| `settle_signals.py` (NEW) | Settlement engine. PURE `evaluate_signal(candles_1h, candles_15m, direction, entry, stop, tp1, created_at_ms)` walks candles chronologically after signal creation: LONG high>=tp1 -> WIN, low<=sl -> LOSS (SHORT mirrored); same-candle TP+SL collision -> 15m refinement -> still ambiguous -> AMBIGUOUS. PURE `decide_settlement(evaluation, age_days)`: no-hit + age>7d -> EXPIRED (result stays NULL), age<=7d -> keep ACTIVE. `run_settlement(limit_per_run=60)` queries Supabase status='ACTIVE' older than 1h (oldest first), fetches Bybit spot 1h/15m candles via ccxt (lazy import), re-reads each row right before update (concurrency guard), updates via `update_signal`, prints/returns summary `{checked, settled_win, settled_loss, ambiguous, expired, kept, skipped, errors}`. |
| `run_hourly_monitor.py` | Added `_run_settlement_safely()` (try/except-wrapped `settle_signals.run_settlement(limit_per_run=60)`, logs summary); called both in the empty-watchlist early-return path and after `wl.cleanup_expired()` — monitor can never break from settlement. |
| `scanner.py` | RR gate FIXED: removed the dead pre-decision block; new gate runs AFTER direction/decision+setup assignment — LONG/SHORT with `risk_reward < 2.0` demoted to WAIT (scores kept, reason line `RR below 1:2 minimum — setup rejected` appended). RSI honesty: `rsi_1h/rsi_4h` are None when uncomputable (no fake 50); RSI saturation filter None-safe (any() over available values, `RSI unavailable` note when both missing); `market_scan_summary` shows `RSI unavailable` instead of crashing. New real-metrics dict built from already-computed values (4h ADX_14, 4h ATRr_14 + atr_pct, 1h volume_ratio RVOL, oi_change_pct/funding_rate from Coinalyze else Bybit funding fallback, order-book top-5 depth USD liquidity_usd, BTC regime label from `_pre_filter`, breakout_flag mapped from real setup entry_strategy text) stored in `decision.data['metrics']`. |
| `database.py` | `save_signal(..., metrics=None)` passes metrics through to `sb.insert_signal(..., metrics=metrics)`. `save_news(..., published_at=None)` stores the article's real pubDate (no longer ingestion `now`) in SQLite + Supabase; cross-run Supabase dedup via `_get_supabase_news_keys()` (loads last 300 (title, source) once per instance, exact-match skip, MD5 file cache untouched). |
| `news_agent.py` | `_fetch_rss` extracts `published_parsed`/`updated_parsed` (feedparser, UTC-normalized) -> ISO UTC `published_iso` via `calendar.timegm`; `run()` passes it to `save_news(published_at=...)`. |
| `coinalyze_data.py` | Removed hardcoded API key literal `5ac34643-...`; `API_KEY = os.environ.get('COINALYZE_API_KEY', '').strip()`; no key -> `_get_symbols()`/`get_oi_history`/`get_liquidations` return empty and `get_current_data` returns `{'available': False, ...}` so the existing Bybit fallback runs. |
| `run_scanner.py` | New `run()` wrapper: generates run_id, calls `start_scan(run_id)` (Supabase scan_log), delegates to `_run_impl(run_id)` (old body), and `finish_scan(...)` on early-return, normal end (total/longs/shorts counts) and exception (status ERROR + message) — all logging wrapped in try/except so it never breaks the scan. Passes `metrics` from `d.data['metrics']` into `db.save_signal`. |
| `indicators.py` | `get_current_state`: RSI is None when `RSI_14` missing/NaN (no fake 50); momentum/oversold/overbought flags None-safe. `calculate_atr_levels`: `rsi` None when uncomputable. |
| `pre_filter.py` | `btc_rsi` None-safe (`state.get('rsi')`), saturation regime checks guarded. |
| `signal_engine.py` | RSI momentum scoring + long/short reason lines None-safe; `RSI unavailable` note appended when state RSI is missing. |
| `report.py` | RSI Excel cells display '-' when RSI is None instead of `round(None)` crash. |
| `btc_benchmark.py` | BTC-pair RSI honest None fallback (was 50). |
| `dev_test_stage2.py` (NEW) | Verification harness (see below). |

## Verification
- `python3 -m py_compile` OK on all 14 files above (run from download/crypto_scanner).
- `dev_test_stage2.py`: 41/41 PASS (25 pure unit tests + 16 live Supabase checks). Real output captured in orchestrator report.
- Live smoke `settle_signals.py --limit=5`: query found 5 real ACTIVE signals, candle fetch errors counted gracefully here (ccxt not installed in sandbox; installed in CI), no crash, no data mutation.
- Schema confirmed from supabase_schema.sql: `signals.status` text (no CHECK) -> 'SETTLED'/'EXPIRED' legal; `signals.result` text free -> 'WIN'/'LOSS'/'AMBIGUOUS' legal; `return_pct`/`settled_at` nullable. Dashboard `get_performance` counts result IN ('WIN','LOSS').
- Metrics migration NOT yet applied: real insert attempt returned PostgREST `PGRST204` / "Could not find the 'adx' column" — fallback path verified live (one-time warning + insert without metrics, id=139).

## Notes for next agents
- Add Supabase migration: `alter table signals add column if not exists adx double precision, atr double precision, atr_pct double precision, rvol double precision, oi_change_pct double precision, funding_rate double precision, liquidity_usd double precision, breakout_flag text, market_regime text;` — code already handles both states.
- No new pip packages used. `supabase`/`ccxt`/`feedparser` absent in sandbox; present in CI via requirements.txt.
- TESTV3/USDT rows deleted; confirmed 0 rows remain.
