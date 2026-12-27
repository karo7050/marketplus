"""
verify_signals_48h.py - اعتبارسنجی مستقل سیگنال‌های ۴۸ ساعت گذشته
==================================================================
Independent verification of the last-48h LONG/SHORT signals.

What it does (never trusts the DB `result` column):
  1. Loads signals from Supabase REST (created_at >= now-48h).
  2. Fetches REAL 1h candles per symbol from the exchange chain
     (bybit -> okx -> gate -> mexc -> kucoin, same as production scanner).
  3. Walks candles AFTER created_at:
       LONG : high >= target_1 -> WIN | low <= stop_loss -> LOSS
       SHORT: low <= target_1  -> WIN | high >= stop_loss -> LOSS
       both inside one 1h candle -> refine with 15m candles.
  4. Also records: entry sanity (entry inside the candle that contains
     created_at), time-to-hit, MFE/MAE, current unrealized state for
     signals that never hit a level, TP2/TP3 touch info.
  5. Compares the independent verdict vs the stored DB result to catch
     settlement-engine discrepancies.
  6. Prints + saves a JSON summary with win rates per direction.

Honesty rules: no fabrication; symbols with no candle data on every
exchange are marked UNAVAILABLE and excluded from rates, reported apart.
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

# Credentials from environment — NEVER hardcode service keys (GitHub push
# protection blocks commits containing them; service keys in a public repo
# would mean full database exposure).
SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_KEY")
    or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or ""
).strip()

EXCHANGE_PRIORITY = ["bybit", "okx", "gate", "mexc", "kucoin"]
MAX_CANDLES = 500

import ccxt

_exchanges: Dict[str, object] = {}


def _get_exchange(ex_id: str):
    if ex_id in _exchanges:
        return _exchanges[ex_id]
    cls = getattr(ccxt, ex_id)
    ex = cls({"enableRateLimit": True, "options": {"defaultType": "spot"}})
    ex.load_markets()
    _exchanges[ex_id] = ex
    return ex


def fetch_candles(symbol: str, timeframe: str, since_ms: int) -> Tuple[Optional[List], Optional[str]]:
    """Try every exchange in priority order. Returns (candles, exchange_used)
    or (None, None) if none has the market / data -> honest UNAVAILABLE."""
    for ex_id in EXCHANGE_PRIORITY:
        try:
            ex = _get_exchange(ex_id)
            if symbol not in ex.markets:
                continue
            candles = ex.fetch_ohlcv(symbol, timeframe=timeframe,
                                     since=since_ms, limit=MAX_CANDLES)
            if candles:
                return candles, ex_id
        except Exception:
            continue
    return None, None


def parse_created_at(value) -> Optional[int]:
    try:
        s = str(value).strip().replace("Z", "+00:00")
        if " " in s and "T" not in s:
            s = s.replace(" ", "T", 1)
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def side_hit(direction: str, high: float, low: float, stop: float, tp: float):
    if direction == "LONG":
        return high >= tp, low <= stop
    return low <= tp, high >= stop


def pct(direction: str, level: float, entry: float) -> float:
    if direction == "LONG":
        raw = (level - entry) / entry * 100
    else:
        raw = (entry - level) / entry * 100
    return round(raw, 4)


def refine_15m(candles_15m, direction, hour_start_ms, stop, tp) -> str:
    hour_end = hour_start_ms + 3600_000
    sub = sorted((c for c in candles_15m or [] if hour_start_ms <= int(c[0]) < hour_end),
                 key=lambda c: int(c[0]))
    for c in sub:
        high, low = float(c[2]), float(c[3])
        hit_tp, hit_sl = side_hit(direction, high, low, stop, tp)
        if hit_tp and hit_sl:
            return "AMBIGUOUS"
        if hit_tp:
            return "WIN"
        if hit_sl:
            return "LOSS"
    return "AMBIGUOUS"


def evaluate(candles_1h, candles_15m, direction, entry, stop, tp, created_ms):
    """Full walk. Returns dict with result/return/when + which candle."""
    rows = sorted((c for c in candles_1h if int(c[0]) >= created_ms), key=lambda c: int(c[0]))
    for c in rows:
        high, low = float(c[2]), float(c[3])
        hit_tp, hit_sl = side_hit(direction, high, low, stop, tp)
        if hit_tp and hit_sl:
            verdict = refine_15m(candles_15m, direction, int(c[0]), stop, tp) if candles_15m else "AMBIGUOUS"
            if verdict == "WIN":
                return {"result": "WIN", "return_pct": pct(direction, tp, entry),
                        "hit_ms": int(c[0]) + 3600_000, "mode": "1h+15m-refined"}
            if verdict == "LOSS":
                return {"result": "LOSS", "return_pct": pct(direction, stop, entry),
                        "hit_ms": int(c[0]) + 3600_000, "mode": "1h+15m-refined"}
            return {"result": "AMBIGUOUS", "return_pct": None,
                    "hit_ms": int(c[0]) + 3600_000, "mode": "same-candle"}
        if hit_tp:
            return {"result": "WIN", "return_pct": pct(direction, tp, entry),
                    "hit_ms": int(c[0]) + 3600_000, "mode": "1h"}
        if hit_sl:
            return {"result": "LOSS", "return_pct": pct(direction, stop, entry),
                    "hit_ms": int(c[0]) + 3600_000, "mode": "1h"}
    return {"result": None, "return_pct": None, "hit_ms": None, "mode": "open"}


def main():
    if not SUPABASE_URL or not SUPABASE_KEY:
        print("SUPABASE_URL / SUPABASE_SERVICE_KEY missing - nothing to do")
        sys.exit(1)
    now = datetime.now(timezone.utc)
    now_ms = int(now.timestamp() * 1000)
    cutoff_ms = now_ms - 48 * 3600_000
    cutoff_dt = datetime.fromtimestamp(cutoff_ms / 1000, timezone.utc)
    cutoff_iso = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[verify] window: {cutoff_iso} .. {now.isoformat()}")

    # ---- 1. load signals from Supabase ----
    url = (f"{SUPABASE_URL}/rest/v1/signals"
           f"?select=id,symbol,direction,entry_price,stop_loss,target_1,target_2,"
           f"target_3,risk_reward,confidence,signal_strength,status,result,"
           f"return_pct,created_at,settled_at"
           f"&created_at=gte.{cutoff_iso}&order=created_at.asc&limit=300")
    req = urllib.request.Request(url, headers={
        "apikey": SUPABASE_KEY, "Authorization": f"Bearer {SUPABASE_KEY}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        signals = json.loads(r.read().decode())
    signals = [s for s in signals if s["direction"] in ("LONG", "SHORT")]
    print(f"[verify] loaded {len(signals)} LONG/SHORT signals")

    # ---- 2. cache candles per symbol ----
    sym_data: Dict[str, Dict] = {}
    for s in signals:
        sym = s["symbol"]
        if sym in sym_data:
            continue
        created_first = min(parse_created_at(x["created_at"]) for x in signals
                            if x["symbol"] == sym)
        since = created_first - 3600_000  # one candle buffer for entry check
        c1h, ex1 = fetch_candles(sym, "1h", since)
        c15, ex2 = (None, None)
        if c1h:
            c15, ex2 = fetch_candles(sym, "15m", since)
        sym_data[sym] = {"1h": c1h, "15m": c15, "ex": ex1, "ex15": ex2}
        time.sleep(0.15)
    print(f"[verify] candle cache: {sum(1 for v in sym_data.values() if v['1h'])}/"
          f"{len(sym_data)} symbols with real 1h data")

    # ---- 3. per-signal evaluation ----
    results = []
    for s in signals:
        sym = s["symbol"]
        d = sym_data.get(sym, {})
        candles_1h, candles_15m = d.get("1h"), d.get("15m")
        rec = {
            "id": s["id"], "symbol": sym, "direction": s["direction"],
            "created_at": s["created_at"], "status": s["status"],
            "db_result": s.get("result"), "db_return_pct": s.get("return_pct"),
            "entry": s.get("entry_price"), "sl": s.get("stop_loss"),
            "tp1": s.get("target_1"), "tp2": s.get("target_2"),
            "tp3": s.get("target_3"), "rr": s.get("risk_reward"),
            "confidence": s.get("confidence"),
            "candle_source": d.get("ex"),
        }
        created_ms = parse_created_at(s["created_at"])
        try:
            entry, stop, tp1 = float(s["entry_price"]), float(s["stop_loss"]), float(s["target_1"])
        except (TypeError, ValueError):
            rec["verdict"] = "SKIP-BAD-LEVELS"
            results.append(rec)
            continue

        if not candles_1h:
            rec["verdict"] = "UNAVAILABLE"
            rec["note"] = "no real candles on any exchange - excluded honestly"
            results.append(rec)
            continue

        # entry sanity: entry inside the candle containing created_at
        entry_ok, candle_ref = None, None
        for c in candles_1h:
            if int(c[0]) <= created_ms < int(c[0]) + 3600_000:
                candle_ref = c
                lo, hi = float(c[3]), float(c[2])
                entry_ok = lo <= entry <= hi
                break
        rec["entry_in_candle"] = entry_ok

        ev = evaluate(candles_1h, candles_15m, s["direction"], entry, stop, tp1, created_ms)
        rec["verdict"] = ev["result"] or "STILL_OPEN"
        rec["indep_return_pct"] = ev["return_pct"]
        rec["hit_mode"] = ev["mode"]
        if ev["hit_ms"]:
            rec["hours_to_hit"] = round((ev["hit_ms"] - created_ms) / 3600_000, 2)

        # MFE / MAE / current state for open signals
        rows = sorted((c for c in candles_1h if int(c[0]) >= created_ms), key=lambda c: int(c[0]))
        if rows:
            best = max(float(c[2]) for c in rows)
            worst = min(float(c[3]) for c in rows)
            last_close = float(rows[-1][4])
            if s["direction"] == "LONG":
                rec["mfe_pct"] = pct("LONG", best, entry)
                rec["mae_pct"] = pct("LONG", worst, entry)
                rec["unrealized_pct"] = pct("LONG", last_close, entry)
            else:
                rec["mfe_pct"] = pct("SHORT", worst, entry)
                rec["mae_pct"] = pct("SHORT", best, entry)
                rec["unrealized_pct"] = pct("SHORT", last_close, entry)
            rec["last_close"] = last_close
            # TP2/TP3 touch (informational, after entry)
            for k, tkey in (("tp2_hit", "tp2"), ("tp3_hit", "tp3")):
                t = s.get(tkey)
                if t:
                    try:
                        t = float(t)
                        for c in rows:
                            hi, lo = float(c[2]), float(c[3])
                            if (s["direction"] == "LONG" and hi >= t) or \
                               (s["direction"] == "SHORT" and lo <= t):
                                rec[k] = True
                                break
                    except (TypeError, ValueError):
                        pass

        # discrepancy vs DB (only meaningful for SETTLED rows)
        if s["status"] == "SETTLED" and rec["verdict"] in ("WIN", "LOSS", "AMBIGUOUS"):
            if (s.get("result") or "").upper() != rec["verdict"]:
                rec["discrepancy"] = f"db={s.get('result')} indep={rec['verdict']}"
        elif s["status"] == "SETTLED" and rec["verdict"] == "STILL_OPEN":
            rec["discrepancy"] = f"db={s.get('result')} indep=STILL_OPEN(levels not touched per candles)"
        elif s["status"] == "ACTIVE" and rec["verdict"] in ("WIN", "LOSS"):
            rec["discrepancy"] = f"db=ACTIVE indep={rec['verdict']} (settlement lag)"
        results.append(rec)

    # ---- 4. stats ----
    def rate(rs):
        settled = [r for r in rs if r["verdict"] in ("WIN", "LOSS")]
        wins = sum(1 for r in settled if r["verdict"] == "WIN")
        amb = sum(1 for r in rs if r["verdict"] == "AMBIGUOUS")
        open_ = sum(1 for r in rs if r["verdict"] == "STILL_OPEN")
        wr = round(wins / len(settled) * 100, 1) if settled else None
        rets = [r["indep_return_pct"] for r in settled if r["indep_return_pct"] is not None]
        avg_r = round(sum(rets) / len(rets), 2) if rets else None
        return {"total": len(rs), "settled": len(settled), "wins": wins,
                "losses": len(settled) - wins, "ambiguous": amb, "still_open": open_,
                "win_rate_pct": wr, "avg_return_pct_on_closed": avg_r,
                "unavailable": sum(1 for r in rs if r["verdict"] == "UNAVAILABLE")}

    summary = {
        "window": {"from": cutoff_iso, "to": now.strftime("%Y-%m-%dT%H:%M:%SZ")},
        "ALL": rate(results),
        "LONG": rate([r for r in results if r["direction"] == "LONG"]),
        "SHORT": rate([r for r in results if r["direction"] == "SHORT"]),
        "discrepancies": [r for r in results if r.get("discrepancy")],
        "entry_mismatch": [r["id"] for r in results if r.get("entry_in_candle") is False],
    }

    out = {"summary": summary, "signals": results}
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                           "verify_signals_48h_out.json"), "w") as f:
        json.dump(out, f, indent=1, default=str)

    print(json.dumps({k: v for k, v in summary.items() if k != "discrepancies"},
                     indent=1, default=str))
    print(f"[verify] discrepancies: {len(summary['discrepancies'])}")
    for d in summary["discrepancies"][:10]:
        print(f"  - {d['symbol']} {d['direction']} @{d['created_at'][:16]}: {d['discrepancy']}")
    print(f"[verify] entry outside its own candle: {len(summary['entry_mismatch'])}")
    print("[verify] full detail -> verify_signals_48h_out.json")


if __name__ == "__main__":
    main()
