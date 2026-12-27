# Task 2-b-ui — Dashboard UI upgrade on top of the Stage-2 data layer

Agent: Z.ai Code (task 2-b-ui)
Scope: UI files only (scanner/dashboard/signals pages, layout, header, news-card,
signals components, api.ts additive, scanner page rewrite). No git commit/push,
no server start/kill, no build. Did NOT touch scanner-data.ts, indicators.ts,
types/index.ts, api routes, download/, workflows, wrangler.jsonc.

## Summary

Made every previously-dead control real, rewrote the Coin Scanner into a
multi-select filter engine (15 chips, AND/OR combine, configurable thresholds,
presets, pagination, column visibility, null-aware sorting), split the Signals
page into true Active vs settled/expired History with per-section error
handling, made the header "Live" badge a real 60s health poll, and removed the
dead toast/Prisma infra. Honest-null rules respected everywhere ('—' chips with
data-availability counts, migration hints in empty states).

## Files changed / created / deleted

| File | Change |
|---|---|
| `src/app/scanner/page.tsx` | REWRITE (core deliverable). 15 multi-select filter chips (ALL resets), AND/OR segmented combine (default AND), real-data predicates with null-safe semantics, collapsible "Filter Settings" panel (8 labeled numeric/select inputs incl. page-size; persisted `mp-scanner-thresholds-v1`; reset-to-defaults), presets (inline name input + Save, apply/delete chips, `mp-scanner-presets-v1`), Clear Filters, sortable headers extended to 11 keys (added vs_btc/rvol/atr_pct/oi_change_pct; nulls sort LAST regardless of direction), client-side pagination (25/50/100, default 50, "Page 2 of 5 · showing 51–100 of 230", page reset to 1 on filters/search/sort/data/page-size change), column-visibility Popover with checkboxes (`mp-scanner-columns-v1`; Symbol + Signal fixed), availability counts inside RVOL/OI/VOLATILITY/BREAKOUT/BREAKDOWN chips, honest empty states (empty-DB / watch-only stage note / filter hints / "available after the DB metrics migration"), stat cards gain a small "filtered: N" chip when filters/search are active (global numbers unchanged), STRONG VS BTC now uses the REAL vs_btc field (was change_24h>0 fallback), HIGH VOLUME works for all rows (was only 30 enriched), ADX column renders '—' for null and sorts nulls-last, breakout flag surfaces as a tiny badge in the Signal column. SSR-safe: localStorage restore deferred one tick after hydration (no hydration mismatch). |
| `src/app/signals/page.tsx` | Active tab = `api.activeSignals()` (unchanged); History tab = `api.signals(200,"ALL")` filtered to non-ACTIVE rows; per-section errors via `Promise.allSettled` → ErrorState+Retry per section (was silent `.catch(() => [])` fake empty states); tab badges follow the new lists; History empty copy: "No settled signals yet — the settlement engine marks outcomes automatically". |
| `src/app/page.tsx` | Run Scan banner reworded honestly: "Scan trigger dispatched — DB snapshot: N signals (latest rows) · X long · Y short · Z active — these are the latest stored rows, not live scan output; fresh scan results appear ~5 min after trigger." Toast logic untouched. |
| `src/app/layout.tsx` | Unmounted `@/components/ui/toaster` (Radix toast); Sonner Toaster stays. |
| `src/components/layout/site-header.tsx` | Static "Live" badge → real `LiveStatusBadge`: polls `/api/v1/health` every 60s via existing `api.health()` (no new deps), ok→green LIVE / degraded→amber DEGRADED / fetch failure→red OFFLINE (muted "…" only until first poll). Same small pulsing-dot chip look; now `role="status" aria-live="polite"` (no longer aria-hidden). Deferred first poll (react-hooks lint pattern) + cleanup. |
| `src/components/news/news-card.tsx` | No link → plain non-interactive card (no hover bg, no cursor-pointer, no group-hover title color); link present → identical look as before. |
| `src/components/signals/performance-panel.tsx` | "Based on N settled signals" now uses settled_count ?? total_signals; additive Open/Expired/Ambiguous counter chips when the new backend counters are present (shown honestly incl. 0). |
| `src/lib/api.ts` | ADDITIVE only: `signals(limit, status?: SignalStatus)` appends `&status=`; `activeSignals(limit?)` appends `?limit=`; new exported `SignalStatus = "ACTIVE"\|"SETTLED"\|"EXPIRED"\|"ALL"`. |
| `src/components/coin/indicator-grid.tsx` | Removed unused re-export `export { Gauge, Wind, ChartColumn }` + trimmed imports. Coin page consumes macd/vwap/bb/adx/atr from analysis unchanged (verified — no edits needed there). |
| `src/components/market/news-ticker.tsx` | Removed the `void baseSymbol;` hack + the now-unused import. |
| `src/hooks/use-toast.ts` | DELETED (only importer was ui/toaster.tsx). |
| `src/components/ui/toaster.tsx` | DELETED. |
| `src/lib/db.ts` | DELETED (grep-verified zero imports across the repo before deletion). |

## Verification (real output)

- `bun run lint` → exit 0, no output (0 errors/warnings).
- `bunx tsc --noEmit` → only 3 PRE-EXISTING errors outside my scope (unchanged
  from before this task; reported, not fixed):
  - `examples/websocket/frontend.tsx(4,20)` TS2307 socket.io-client
  - `examples/websocket/server.ts(2,24)` TS2307 socket.io
  - `skills/image-edit/scripts/image-edit.ts(10,4)` TS2561
  Zero errors in any file I touched. (The previously-reported
  scanner-data.ts errors are gone — data agent fixed them.)
- Grep-verified: `use-toast|ui/toaster|lib/db` → 0 matches anywhere in src/.
- Live dev server (no Supabase env — honest empty data): `/`, `/scanner`,
  `/signals`, `/news`, `/coin/BTC` all HTTP 200 and compile clean;
  `/api/v1/signals?limit=5&status=ALL` and `/api/v1/signals/active?limit=2`
  → 200 (params accepted); `/api/v1/health` polled every 60s by the new header
  badge (dev.log shows `[health] status:"degraded"` → badge renders DEGRADED).
- NOT verifiable without a browser (honest): visual chip active states with
  real data, AND/OR outcomes, pagination/clamping interactions, localStorage
  persistence across reloads (thresholds/columns/presets), preset apply,
  OFFLINE badge state, linkless news card look (needs data), signals error
  panels (all APIs 200 locally), mobile rendering. Logic paths are lint+type
  clean and follow the codebase's verified patterns.

## Filter semantics as implemented (final defaults)

- LONG/SHORT SETUP: direction === LONG/SHORT
- STRONG VS BTC: `vs_btc > 2` (% points; configurable)
- HIGH VOLUME: `volume_24h >= median(volume_24h>0) × 1.5` (factor configurable,
  computed median shown in settings)
- HIGH RVOL: `rvol >= 1.5` (nulls excluded; chip shows data count)
- HIGH OI ACTIVITY: `|oi_change_pct| >= 5` (nulls excluded; chip count)
- HIGH LIQUIDITY: `(liquidity_usd ?? volume_24h) >= $10M` (fallback labeled)
- HIGH VOLATILITY: `atr_pct >= 3` (nulls excluded; chip count)
- BREAKOUT/BREAKDOWN: normalized flag === BREAKOUT/BREAKDOWN (string enum per
  spec; legacy boolean encoding true→BREAKOUT / false→BREAKDOWN also handled
  since types/index.ts still types it `boolean|null`)
- STRONG BULLISH: LONG && vs_btc > 0 && rsi_1h >= 55 (any null → excluded)
- STRONG BEARISH: SHORT && vs_btc < 0 && rsi_1h <= 45
- HIGH OPPORTUNITY: `max(long_score??0, short_score??0) >= 60`
- WATCH ONLY: direction not in (LONG, SHORT)
- Combine: AND = intersection, OR = union; no chips → all rows (search still applies)

## localStorage keys

- `mp-scanner-thresholds-v1` (7 thresholds + pageSize)
- `mp-scanner-presets-v1` (array of {id,name,chips,thresholds,combine})
- `mp-scanner-columns-v1` (Record<ColumnKey, boolean>)

## Notes for next agents

- `ui/toast.tsx` intentionally left in place (not in my delete list) — now
  orphaned after use-toast/toaster deletion; safe to drop in a cleanup pass.
- breakout_flag runtime may be string ('BREAKOUT'/'BREAKDOWN') or legacy
  boolean — scanner normalizes both; update `src/types/index.ts` to
  `'BREAKOUT'|'BREAKDOWN'|null` when allowed to touch it.
- rvol/oi_change_pct/atr_pct/adx/liquidity columns default OFF in the scanner
  (null until the metrics migration) — flip DEFAULT_COLUMNS after migration.
- Header badge + SystemMonitor both poll /api/v1/health every 60s — acceptable
  (health is cheap + cached server-side), but could be unified later.
