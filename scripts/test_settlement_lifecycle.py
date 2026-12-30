#!/usr/bin/env python3
"""Unit-test the new lifecycle logic in settle_signals (pure functions)."""
import sys
sys.path.insert(0, "/home/z/my-project/download/crypto_scanner")

from settle_signals import evaluate_signal, _lifecycle_fields, decide_settlement

def c(ts, o, h, l, cl):
    return [ts, o, h, l, cl, 1000]

H = 3600 * 1000
T0 = 1_700_000_000_000

# --- Case 1: LONG, entry touched, MFE +6%, then SL hit (classic tight-stop loss)
candles = [
    c(T0,        100, 101, 99.5, 100),    # entry touched at 100
    c(T0 + H,    100, 105, 99.8, 104),    # MFE 5%
    c(T0 + 2*H,  104, 106, 100.5, 101),   # MFE 6%
    c(T0 + 3*H,  101, 101.5, 96.5, 97),   # SL 96.5 hit
]
ev = evaluate_signal(candles, None, "LONG", 100.0, 96.5, 110.0, T0)  # TP 110 unreachable
assert ev["result"] == "LOSS", ev
assert ev["entered_at_ms"] == T0, ev
assert ev["stop_hit_ms"] == T0 + 3*H, ev
assert ev["tp1_at_ms"] is None, ev
assert abs(ev["mfe_pct"] - 6.0) < 0.01, ev
assert abs(ev["mae_pct"] - 3.5) < 0.01, ev  # low 96.5 -> -3.5%
lf = _lifecycle_fields(ev)
assert set(lf) == {"entered_at", "stop_hit_at", "mfe_pct", "mae_pct"}, lf
print("case1 LOSS w/ MFE 6% MAE 3.5%: OK")

# --- Case 2: SHORT, never enters, expires
candles = [c(T0 + i*H, 100, 101, 99, 100) for i in range(3)]  # price stays 99-101; short entry 100 -> touched!
# use entry above range to avoid touch: entry=102
ev2 = evaluate_signal(candles, None, "SHORT", 102.0, 106.0, 94.0, T0)
assert ev2["result"] is None and ev2["entered_at_ms"] is None, ev2
assert ev2["mfe_pct"] is not None, ev2  # favorable = (entry-low)/entry = 3/102
assert abs(ev2["mfe_pct"] - 2.9412) < 0.01, ev2
assert ev2["mae_pct"] == 0.0, ev2  # price never went above short entry
d = decide_settlement(ev2, age_days=8.0)
assert d["action"] == "expire", d
lf2 = _lifecycle_fields(ev2)
assert "entered_at" not in lf2 and abs(lf2.get("mfe_pct") - 2.9412) < 0.01, lf2
print("case2 EXPIRED untouched, MFE 3%: OK")

# --- Case 3: LONG TP hit on first candle (entry = price gap up handled)
candles3 = [c(T0, 99, 107, 98.5, 106)]
ev3 = evaluate_signal(candles3, None, "LONG", 100.0, 96.5, 106.0, T0)
assert ev3["result"] == "WIN", ev3
assert ev3["tp1_at_ms"] == T0
assert ev3["entered_at_ms"] == T0  # low 98.5 <= 100
print("case3 WIN TP1: OK")

# --- Case 4: bad inputs stay safe
ev4 = evaluate_signal([], None, "LONG", 0, -1, 100, None)
assert ev4["result"] is None and ev4["mfe_pct"] is None
print("case4 invalid input safe: OK")

print("ALL SETTLEMENT LIFECYCLE TESTS PASSED")
