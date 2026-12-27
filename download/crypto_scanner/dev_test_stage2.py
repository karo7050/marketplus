"""
Stage 2 dev verification for the settlement engine + Supabase signal updates.

Part 1 - PURE unit tests of settle_signals.evaluate_signal / decide_settlement
         (synthetic candles, no network):
           - WIN case  (LONG and SHORT)
           - LOSS case (LONG and SHORT)
           - AMBIGUOUS case (TP+SL in same 1h candle), incl. 15m refinement
           - EXPIRED case (no touch + age > 7 days) and KEEP (age <= 7 days)

Part 2 - LIVE round-trip against Supabase (real REST):
           insert TESTV3/USDT signal -> update_signal to settle it ->
           verify result fields -> DELETE the row -> verify 0 rows remain.

Env: SUPABASE_URL and SUPABASE_SERVICE_KEY must be set.
Run from download/crypto_scanner:
    SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 dev_test_stage2.py
"""
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TEST_SYMBOL = 'TESTV3/USDT'

_passed = 0
_failed = 0


def check(name: str, condition: bool, detail: str = ''):
    global _passed, _failed
    if condition:
        _passed += 1
        print(f"  PASS: {name}" + (f" ({detail})" if detail else ""))
    else:
        _failed += 1
        print(f"  FAIL: {name}" + (f" ({detail})" if detail else ""))


# =====================================================================
# Part 1 - Pure unit tests
# =====================================================================

def candle(ts_ms, o, h, l, c, v=1000.0):
    return [ts_ms, o, h, l, c, v]


def run_unit_tests():
    print("=" * 64)
    print("PART 1: evaluate_signal / decide_settlement unit tests")
    print("=" * 64)
    from settle_signals import evaluate_signal, decide_settlement, _parse_created_at_ms

    base_ms = int(datetime(2025, 1, 1, 12, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
    hour = 3600 * 1000

    # --- parse helper ---
    check("parse ISO created_at", _parse_created_at_ms("2025-01-01T12:00:00+00:00") == base_ms)
    check("parse Z-suffix ISO", _parse_created_at_ms("2025-01-01T12:00:00Z") == base_ms)

    # --- WIN case (LONG): TP1 hit before SL ---
    candles = [
        candle(base_ms, 100, 101, 99, 100),        # no touch
        candle(base_ms + hour, 100, 112, 98, 111),  # high >= 110 -> WIN
        candle(base_ms + 2 * hour, 111, 115, 108, 114),
    ]
    r = evaluate_signal(candles, None, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("LONG WIN detected", r['result'] == 'WIN', str(r))
    check("LONG WIN return_pct = +10", r['return_pct'] == 10.0, str(r['return_pct']))
    check("LONG WIN hit flag", r['hit'] is True)

    # --- LOSS case (LONG): SL hit before TP1 ---
    candles = [
        candle(base_ms, 100, 101, 99, 100),        # no touch
        candle(base_ms + hour, 100, 102, 94, 95),   # low <= 95 -> LOSS
    ]
    r = evaluate_signal(candles, None, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("LONG LOSS detected", r['result'] == 'LOSS', str(r))
    check("LONG LOSS return_pct = -5", r['return_pct'] == -5.0, str(r['return_pct']))

    # --- WIN case (SHORT): low <= tp1 first (tp1=90 below entry) ---
    candles = [
        candle(base_ms, 100, 100.5, 99.5, 100),
        candle(base_ms + hour, 100, 100.2, 88, 89),  # low <= 90 -> WIN
    ]
    r = evaluate_signal(candles, None, 'SHORT', 100.0, 105.0, 90.0, base_ms)
    check("SHORT WIN detected", r['result'] == 'WIN', str(r))
    check("SHORT WIN return_pct = +10", r['return_pct'] == 10.0, str(r['return_pct']))

    # --- LOSS case (SHORT): high >= stop (105) first ---
    candles = [
        candle(base_ms, 100, 100.5, 99.5, 100),
        candle(base_ms + hour, 100, 106, 99.8, 105.5),  # high >= 105 -> LOSS
    ]
    r = evaluate_signal(candles, None, 'SHORT', 100.0, 105.0, 90.0, base_ms)
    check("SHORT LOSS detected", r['result'] == 'LOSS', str(r))
    check("SHORT LOSS return_pct = -5", r['return_pct'] == -5.0, str(r['return_pct']))

    # --- AMBIGUOUS: TP1 AND SL inside the SAME 1h candle, no 15m data ---
    candles = [
        candle(base_ms, 100, 101, 99, 100),
        candle(base_ms + hour, 100, 112, 94, 103),  # high >= 110 AND low <= 95
    ]
    r = evaluate_signal(candles, None, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("1h collision without 15m -> AMBIGUOUS", r['result'] == 'AMBIGUOUS', str(r))
    check("AMBIGUOUS return_pct is None", r['return_pct'] is None)

    # --- AMBIGUOUS resolved by 15m: SL touched first in 15m -> LOSS ---
    candles_15m_loss = [
        candle(base_ms + hour, 100, 104, 96, 98),        # 12:xx no hit
        candle(base_ms + hour + 15 * 60000, 98, 99, 94, 95),  # SL first
        candle(base_ms + hour + 30 * 60000, 95, 113, 95, 110),  # TP after
    ]
    r = evaluate_signal(candles, candles_15m_loss, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("15m refinement -> LOSS", r['result'] == 'LOSS', str(r))
    check("refined LOSS return_pct = -5", r['return_pct'] == -5.0)

    # --- AMBIGUOUS resolved by 15m: TP hit first in 15m -> WIN ---
    candles_15m_win = [
        candle(base_ms + hour, 100, 104, 96, 102),
        candle(base_ms + hour + 15 * 60000, 102, 113, 101, 111),  # TP first
        candle(base_ms + hour + 30 * 60000, 111, 112, 94, 96),    # SL after
    ]
    r = evaluate_signal(candles, candles_15m_win, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("15m refinement -> WIN", r['result'] == 'WIN', str(r))

    # --- AMBIGUOUS stays ambiguous when 15m ALSO collides in one candle ---
    candles_15m_collide = [
        candle(base_ms + hour + 15 * 60000, 100, 112, 94, 103),  # both in one 15m
    ]
    r = evaluate_signal(candles, candles_15m_collide, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("15m collision -> still AMBIGUOUS", r['result'] == 'AMBIGUOUS', str(r))

    # --- EXPIRED case: neither TP1 nor SL ever touched ---
    sideways = [candle(base_ms + i * hour, 100, 103, 97, 100) for i in range(10)]
    r = evaluate_signal(sideways, None, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("sideways candles -> no hit", r['result'] is None and r['hit'] is False, str(r))
    act = decide_settlement(r, age_days=8.0)
    check("no hit + age 8d -> EXPIRE", act['action'] == 'expire', str(act))
    check("EXPIRED keeps result null", act['result'] is None)
    act = decide_settlement(r, age_days=3.0)
    check("no hit + age 3d -> KEEP ACTIVE", act['action'] == 'keep', str(act))

    # --- candles BEFORE created_at are ignored (strict walk after signal) ---
    candles = [
        candle(base_ms - hour, 100, 120, 90, 100),  # before signal: must be skipped
        candle(base_ms, 100, 101, 99, 100),
    ]
    r = evaluate_signal(candles, None, 'LONG', 100.0, 95.0, 110.0, base_ms)
    check("pre-signal candle ignored", r['result'] is None, str(r))

    # --- invalid inputs never fabricate a result ---
    check("invalid direction -> no result",
          evaluate_signal(candles, None, 'FLAT', 100, 95, 110, base_ms)['result'] is None)
    check("zero levels -> no result",
          evaluate_signal(candles, None, 'LONG', 0, 95, 110, base_ms)['result'] is None)
    check("bad created_at -> no result",
          evaluate_signal(candles, None, 'LONG', 100, 95, 110, None)['result'] is None)


# =====================================================================
# Part 2 - Live Supabase round-trip
# =====================================================================

def run_supabase_roundtrip():
    print("=" * 64)
    print("PART 2: LIVE Supabase round-trip (insert -> settle -> verify -> delete)")
    print("=" * 64)

    url = os.environ.get('SUPABASE_URL', '').strip()
    key = os.environ.get('SUPABASE_SERVICE_KEY', '').strip()
    if not url or not key:
        print("  FAIL: SUPABASE_URL / SUPABASE_SERVICE_KEY not set in env")
        global _failed
        _failed += 1
        return

    from supabase_client import SupabaseDB, METRIC_COLUMNS
    db = SupabaseDB()
    if not db.enabled:
        print("  FAIL: SupabaseDB not enabled (connection failed)")
        _failed += 1
        return
    print(f"  connected: {url}")

    def select_test_rows():
        res = (db._client.table('signals')
               .select('*')
               .eq('symbol', TEST_SYMBOL)
               .execute())
        return res.data or []

    def delete_test_rows():
        # small delete helper for the test symbol
        res = (db._client.table('signals')
               .delete()
               .eq('symbol', TEST_SYMBOL)
               .execute())
        return res.data or []

    # 0. defensive cleanup of leftovers from previous runs
    leftover = select_test_rows()
    if leftover:
        delete_test_rows()
        leftover = select_test_rows()
    check("no leftover TESTV3 rows before test", len(leftover) == 0, f"found {len(leftover)}")

    # 1. INSERT test signal (minimal fields, status ACTIVE)
    inserted_id = db.insert_signal({
        'symbol': TEST_SYMBOL,
        'direction': 'LONG',
        'entry_price': 100.0,
        'stop_loss': 95.0,
        'target_1': 110.0,
        'risk_reward': 2.0,
        'confidence': 0.8,
        'status': 'ACTIVE',
    })
    check("insert_signal returned id", inserted_id is not None, f"id={inserted_id}")

    rows = select_test_rows()
    check("inserted row visible in Supabase", len(rows) == 1, f"rows={len(rows)}")
    if not rows:
        return
    row = rows[0]
    created_at_str = row.get('created_at')
    check("row created_at present", bool(created_at_str), str(created_at_str))
    check("row starts ACTIVE", (row.get('status') or 'ACTIVE') == 'ACTIVE')
    check("row result initially NULL", row.get('result') is None)

    # 2. SETTLE via update_signal (the exact production path)
    settled_at = datetime.now(timezone.utc).isoformat()
    ok = db.update_signal(TEST_SYMBOL, created_at_str, {
        'result': 'WIN',
        'return_pct': 10.0,
        'status': 'SETTLED',
        'settled_at': settled_at,
    })
    check("update_signal settled the row", ok is True)

    rows = select_test_rows()
    check("still exactly 1 row after update", len(rows) == 1, f"rows={len(rows)}")
    if rows:
        r = rows[0]
        check("status == SETTLED", r.get('status') == 'SETTLED', str(r.get('status')))
        check("result == WIN", r.get('result') == 'WIN', str(r.get('result')))
        check("return_pct == 10.0", float(r.get('return_pct') or 0) == 10.0, str(r.get('return_pct')))
        check("settled_at written", r.get('settled_at') is not None, str(r.get('settled_at')))

    # 3. metrics insert path: another row WITH metrics (expects graceful
    #    fallback to no-metrics if the migration is not applied yet)
    metrics_id = db.insert_signal({
        'symbol': TEST_SYMBOL,
        'direction': 'SHORT',
        'entry_price': 50.0,
        'stop_loss': 52.5,
        'target_1': 45.0,
        'status': 'ACTIVE',
    }, metrics={'adx': 27.4, 'atr': 0.82, 'atr_pct': 1.64, 'rvol': 1.9,
                'oi_change_pct': 3.2, 'funding_rate': 0.0001,
                'liquidity_usd': 250000.0, 'breakout_flag': 'BREAKDOWN',
                'market_regime': 'neutral'})
    check("insert_signal with metrics returned id", metrics_id is not None, f"id={metrics_id}")
    rows = select_test_rows()
    check("metrics row present (2 rows total)", len(rows) == 2, f"rows={len(rows)}")
    if len(rows) == 2:
        metrics_row = next((r for r in rows if r.get('direction') == 'SHORT'), None)
        if metrics_row is not None:
            stored_metrics = {k: metrics_row.get(k) for k in METRIC_COLUMNS if metrics_row.get(k) is not None}
            print(f"    metrics stored: {stored_metrics}")
            check("metrics row has no result yet", metrics_row.get('result') is None)
        else:
            check("metrics row found by direction", False)

    # 4. DELETE the test rows and verify the table is clean
    delete_test_rows()
    rows_after = select_test_rows()
    check("TESTV3 rows deleted (0 rows remain)", len(rows_after) == 0, f"rows={len(rows_after)}")
    if len(rows_after) == 0:
        print("  CONFIRMED: TESTV3/USDT row(s) no longer exist in signals table")
    else:
        # never leave test data behind
        delete_test_rows()
        rows_after = select_test_rows()
        check("second delete pass cleaned table", len(rows_after) == 0, f"rows={len(rows_after)}")


if __name__ == '__main__':
    run_unit_tests()
    print()
    run_supabase_roundtrip()
    print("=" * 64)
    print(f"RESULT: {_passed} passed, {_failed} failed")
    print("=" * 64)
    sys.exit(0 if _failed == 0 else 1)
