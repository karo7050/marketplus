#!/usr/bin/env python3
"""Read-only stats from live Supabase via REST (publishable key, public-read tables)."""
import json, urllib.request, collections

URL = "https://awkcnbqpfgelgadevgcn.supabase.co/rest/v1"
KEY = "sb_publishable_NL1q5BR5x84jQ_SBN3SnnA_wCQTMt6z"

def q(table, params, head=False):
    qs = "&".join(f"{k}={v}" for k, v in params.items())
    req = urllib.request.Request(f"{URL}/{table}?{qs}", method="HEAD" if head else "GET")
    req.add_header("apikey", KEY)
    req.add_header("Authorization", f"Bearer {KEY}")
    if head:
        req.add_header("Prefer", "count=exact")
    with urllib.request.urlopen(req, timeout=30) as r:
        cnt = r.headers.get("content-range")
        count = int(cnt.split("/")[-1]) if cnt else None
        body = json.loads(r.read().decode() or "[]") if not head else None
        return count, body

def count(table, **filters):
    filters["limit"] = "0"
    c, _ = q(table, filters, head=True)
    return c

print("=== TABLE COUNTS ===")
for t in ["signals", "coins", "ohlcv", "news", "derivatives", "performance", "watchlist", "scan_log"]:
    try:
        print(f"{t:14s}: {count(t)}")
    except Exception as e:
        print(f"{t:14s}: ERROR {e}")

print("\n=== SIGNALS BY STATUS ===")
for s in ["ACTIVE", "SETTLED", "EXPIRED", "WATCH", "NEAR_ENTRY", "ENTERED", "COMPLETED", "WIN", "LOSS"]:
    try:
        c = count("signals", **{"status": f"eq.{s}"})
        if c: print(f"{s:12s}: {c}")
    except Exception as e:
        print(f"{s:12s}: ERR {e}")

print("\n=== SIGNALS BY RESULT (settled) ===")
for r_ in ["WIN", "LOSS", "AMBIGUOUS"]:
    try:
        c = count("signals", **{"result": f"eq.{r_}"})
        print(f"{r_:10s}: {c}")
    except Exception as e:
        print(f"{r_:10s}: ERR {e}")

print("\n=== SIGNALS BY DIRECTION ===")
for d in ["LONG", "SHORT", "NEUTRAL"]:
    try:
        print(f"{d:8s}: {count('signals', **{'direction': f'eq.{d}'})}")
    except Exception as e:
        print(f"{d:8s}: ERR {e}")

# settled rows for win-rate math
try:
    c, rows = q("signals", {"result": "notis.null", "select": "result,return_pct,created_at,direction,confidence", "limit": "2000", "order": "created_at.desc"})
    if rows:
        wins = [r for r in rows if r["result"] == "WIN"]
        losses = [r for r in rows if r["result"] == "LOSS"]
        def avg(lst, f):
            v = [r[f] for r in lst if r.get(f) is not None]
            return sum(v) / len(v) if v else None
        print(f"\n=== SETTLED STATS (last {len(rows)} settled) ===")
        print(f"win_rate: {len(wins)}/{len(wins)+len(losses)} = {len(wins)/(len(wins)+len(losses))*100:.1f}%" if (wins or losses) else "no W/L")
        print(f"avg_return WIN: {avg(wins,'return_pct')}, LOSS: {avg(losses,'return_pct')}")
        for d in ["LONG", "SHORT"]:
            w = [r for r in wins if r["direction"] == d]; l = [r for r in losses if r["direction"] == d]
            if w or l: print(f"{d}: {len(w)}W/{len(l)}L = {len(w)/(len(w)+len(l))*100:.1f}%  conf_med ~")
        # last 30 days activity
        from datetime import datetime, timezone, timedelta
        cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        recent = [r for r in rows if r["created_at"] >= cutoff]
        print(f"settled in last 30d: {len(recent)}")
        # confidence predictiveness
        for lo, hi in [(0.3,0.45),(0.45,0.55),(0.55,0.65),(0.65,1.01)]:
            b_w = [r for r in wins if lo <= (r.get('confidence') or 0) < hi]
            b_l = [r for r in losses if lo <= (r.get('confidence') or 0) < hi]
            n = len(b_w)+len(b_l)
            if n: print(f"conf {lo:.2f}-{hi:.2f}: {len(b_w)}/{n} = {len(b_w)/n*100:.1f}% WR")
except Exception as e:
    print("settled ERR:", e)

print("\n=== SIGNAL FRESHNESS ===")
try:
    c, rows = q("signals", {"select": "created_at,status", "limit": "1", "order": "created_at.desc"})
    print("newest signal:", rows[0]["created_at"] if rows else None)
    c, rows = q("scan_log", {"select": "started_at,status,total_coins,longs,shorts,error", "limit": "5", "order": "started_at.desc"})
    for r_ in rows: print("scan:", r_["started_at"], r_["status"], f"coins={r_['total_coins']} L={r_['longs']} S={r_['shorts']}", r_.get("error") or "")
except Exception as e:
    print("freshness ERR:", e)

print("\n=== METRIC COLUMNS EXIST IN LIVE DB? ===")
try:
    c, rows = q("signals", {"select": "adx,atr_pct,rvol,oi_change_pct,funding_rate,liquidity_usd,breakout_flag,market_regime", "limit": "1", "order": "created_at.desc"})
    print("metrics columns OK, sample:", rows[0] if rows else None)
except Exception as e:
    print("metrics ERR:", str(e)[:200])

print("\n=== DERIVATIVES FRESHNESS ===")
try:
    c, rows = q("derivatives", {"select": "symbol,created_at,oi_value,funding_rate", "limit": "3", "order": "created_at.desc"})
    for r_ in rows: print(r_)
except Exception as e:
    print("deriv ERR:", e)
