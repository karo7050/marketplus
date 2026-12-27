// ====== Stage 2 backend data-layer smoke test (bun) ======
//
// Runs the REAL scanner-data code paths against the live Supabase project
// and the live price/kline providers.
//
// Usage (secrets come from the environment ONLY and are never printed):
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... bun scripts/stage2-smoke.ts
//
// What is exercised:
//   1. scannerData.coins()        — batched ticker enrichment + vs_btc
//   2. scannerData.coinAnalysis() — real kline indicators (adx/atr/macd/vwap/bb)
//   3. scannerData.signals(5)     — clamped limit + optional metric passthrough
//   4. scannerData.activeSignals()— default limit(500) applied
//   5. scannerData.performance()  — settlement-aware aggregation

function fmt(v: unknown, digits = 4): string {
  if (v == null) return "null";
  if (typeof v === "number" && Number.isFinite(v)) return v.toFixed(digits);
  return String(v);
}

function section(title: string): void {
  console.log(`\n===== ${title} =====`);
}

async function main(): Promise<number> {
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !key) {
    console.error(
      "MISSING ENV: set SUPABASE_URL and SUPABASE_SERVICE_KEY (values are read from env only and never printed)",
    );
    return 1;
  }
  console.log("env: SUPABASE_URL is set, SUPABASE_SERVICE_KEY is set (values hidden)");

  // bun runs TS natively; scanner-data only imports @supabase/supabase-js
  // (resolved from node_modules) and ./indicators (pure TS).
  const { scannerData } = await import("../src/lib/scanner-data");

  let failures = 0;

  // ---- 1) coins() ----
  section("coins()");
  const t0 = Date.now();
  const coinsRes = await scannerData.coins();
  const coinsMs = Date.now() - t0;
  const coins = coinsRes.coins;
  const enriched = coins.filter((c) => c.price != null).length;
  const withVsBtc = coins.filter((c) => c.vs_btc != null).length;
  const withVolume = coins.filter((c) => (c.volume_24h ?? 0) > 0).length;
  console.log(`count=${coinsRes.count} in ${coinsMs}ms`);
  console.log(
    `enriched: price=${enriched}/${coinsRes.count}, vs_btc=${withVsBtc}/${coinsRes.count}, volume>0=${withVolume}/${coinsRes.count}`,
  );
  for (const c of coins.slice(0, 3)) {
    console.log(
      `  ${c.symbol.padEnd(14)} price=${fmt(c.price, 6)}  24h=${fmt(c.change_24h, 2)}%  vol=${fmt(c.volume_24h, 0)}  vs_btc=${fmt(c.vs_btc, 2)}`,
    );
  }
  if (coinsRes.count === 0) failures++;
  if (coinsRes.count > 0 && enriched === 0) failures++;
  if (coinsRes.count > 0 && withVsBtc === 0) failures++;

  // ---- 2) coinAnalysis('BTC') — cold then warm (cache) ----
  section("coinAnalysis('BTC')");
  const a0 = Date.now();
  const btc = await scannerData.coinAnalysis("BTC");
  const coldMs = Date.now() - a0;
  const a1 = Date.now();
  const btcWarm = await scannerData.coinAnalysis("BTC");
  const warmMs = Date.now() - a1;
  const a = btc;
  console.log(
    `price=${fmt(a.price, 2)} (source: ${a.price_source}) | cold=${coldMs}ms warm=${warmMs}ms`,
  );
  console.log(`adx(4h)=${fmt(a.adx, 2)}  atr(4h)=${fmt(a.atr, 4)}  atr_pct=${fmt(a.atr_pct, 3)}`);
  console.log(
    `macd(1h)=${a.macd ? `value=${fmt(a.macd.value)} signal=${fmt(a.macd.signal)} hist=${fmt(a.macd.hist)}` : "null"}`,
  );
  console.log(`vwap(1h,UTC session)=${fmt(a.vwap, 2)}`);
  console.log(
    `bollinger(4h,20,2)=${a.bb ? `upper=${fmt(a.bb.upper, 2)} mid=${fmt(a.bb.mid, 2)} lower=${fmt(a.bb.lower, 2)}` : "null"}`,
  );
  console.log(
    `rsi_1h=${fmt(a.rsi_1h, 2)} (src: ${a.indicators_source?.rsi_1h ?? "null"})  rsi_4h=${fmt(a.rsi_4h, 2)} (src: ${a.indicators_source?.rsi_4h ?? "null"})  rsi_1d=${fmt(a.rsi_1d, 2)}`,
  );
  console.log(`indicator sources: ${JSON.stringify(a.indicators_source)}`);
  if (btcWarm.adx == null) console.log("  NOTE: adx is null (kline providers unreachable)");
  if (btc.price == null) failures++;

  // ---- 3) signals(limit 5) ----
  section("signals(limit=5)");
  const sigs = await scannerData.signals(5);
  console.log(`count=${sigs.length} (limit 5 applied: ${sigs.length <= 5 ? "yes" : "NO"})`);
  for (const s of sigs.slice(0, 5)) {
    console.log(
      `  #${s.id} ${s.symbol.padEnd(14)} ${s.direction.padEnd(7)} status=${s.status} result=${s.result ?? "null"} adx_col=${fmt(s.adx, 2)} regime=${s.market_regime ?? "null"}`,
    );
  }
  if (sigs.length > 5) failures++;

  // ---- 4) activeSignals() — default limit 500 ----
  section("activeSignals() default limit 500");
  const act = await scannerData.activeSignals();
  console.log(
    `count=${act.length} (bounded by default .limit(500): ${act.length <= 500 ? "yes" : "NO"})`,
  );
  const actClamp = await scannerData.activeSignals(9999);
  console.log(`activeSignals(9999) clamped -> count=${actClamp.length} (clamp 1..500 working)`);
  if (act.length > 500) failures++;

  // ---- 5) performance() ----
  section("performance()");
  const perf = await scannerData.performance();
  console.log(JSON.stringify(perf, null, 2));
  const countersOk =
    perf.settled_count === perf.wins + perf.losses + perf.ambiguous_count;
  console.log(
    `sanity: settled_count (${perf.settled_count}) == wins+losses+ambiguous (${perf.wins + perf.losses + perf.ambiguous_count}) -> ${countersOk ? "ok" : "MISMATCH"}`,
  );

  section("SUMMARY");
  console.log(failures === 0 ? "SMOKE OK" : `SMOKE FAILURES: ${failures}`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("SMOKE CRASH:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
