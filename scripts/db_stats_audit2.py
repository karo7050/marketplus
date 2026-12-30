#!/usr/bin/env python3
"""Follow-up stats: settled performance, confidence predictiveness, freshness."""
import json, urllib.request
from datetime import datetime, timezone, timedelta

URL = "https://awkcnbqpfgelgadevgcn.supabase.co/rest/v1"
KEY = "sb_publishable_NL1q5BR5x84jQ_SBN3SnnA_wCQTMt6z"

def get(table, params):
    qs = "&".join(f"{k}={v}" for k, v in params.items())
    req = urllib.request.Request(f"{URL}/{table}?{qs}")
    req.add_header("apikey", KEY)
    req.add_header("Authorization", f"Bearer {KEY}")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode() or "[]")

rows = get("signals", {"result": "not.eq.null", "select": "result,return_pct,created_at,direction,confidence,signal_strength", "limit": "2000", "order": "created_at.desc"})
wins = [r for r in rows if r["result"] == "WIN"]
losses = [r for r in rows if r["result"] == "LOSS"]
print(f"settled fetched: {len(rows)}  W:{len(wins)} L:{len(losses)}  WR={len(wins)/(len(wins)+len(losses))*100:.1f}%")

def avg(lst, f):
    v = [r[f] for r in lst if r.get(f) is not None]
    return round(sum(v)/len(v), 3) if v else None

print(f"avg return_pct  WIN={avg(wins,'return_pct')}  LOSS={avg(losses,'return_pct')}")
tot_ret = [r["return_pct"] for r in rows if r.get("return_pct") is not None]
print(f"avg return all: {round(sum(tot_ret)/len(tot_ret),3)}%  sum={round(sum(tot_ret),1)}%")
gp = sum(r["return_pct"] for r in wins if r.get("return_pct") is not None)
gl = -sum(r["return_pct"] for r in losses if r.get("return_pct") is not None and r["return_pct"] < 0)
print(f"profit_factor ~ {round(gp/gl,2) if gl else 'inf'}")

for d in ["LONG", "SHORT"]:
    w = [r for r in wins if r["direction"] == d]; l = [r for r in losses if r["direction"] == d]
    n = len(w)+len(l)
    if n: print(f"{d:6s}: {len(w)}W/{len(l)}L WR={len(w)/n*100:.1f}%")

print("\nWR by confidence bucket:")
for lo, hi in [(0.30,0.45),(0.45,0.55),(0.55,0.65),(0.65,1.01)]:
    w = [r for r in wins if lo <= (r.get("confidence") or 0) < hi]
    l = [r for r in losses if lo <= (r.get("confidence") or 0) < hi]
    n = len(w)+len(l)
    if n: print(f"  {lo:.2f}-{hi:.2f}: {len(w)}/{n} = {len(w)/n*100:.1f}%")

print("\nWR by signal_strength:")
for s in ["قوی", "متوسط", "ضعیف", None]:
    w = [r for r in wins if r.get("signal_strength") == s]; l = [r for r in losses if r.get("signal_strength") == s]
    n = len(w)+len(l)
    if n: print(f"  {s or 'NULL'}: {len(w)}/{n} = {len(w)/n*100:.1f}%")

cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
recent = [r for r in rows if r["created_at"] >= cutoff]
print(f"\nsettled in last 30d: {len(recent)}")
w = [r for r in recent if r["result"] == "WIN"]; l = [r for r in recent if r["result"] == "LOSS"]
if w or l: print(f"last-30d WR: {len(w)}/{len(w)+len(l)} = {len(w)/(len(w)+len(l))*100:.1f}%")

newest = get("signals", {"select": "created_at,status,direction,symbol,confidence", "limit": "5", "order": "created_at.desc"})
print("\nnewest signals:", json.dumps(newest, ensure_ascii=False))
scans = get("scan_log", {"select": "started_at,status,total_coins,longs,shorts,error", "limit": "5", "order": "started_at.desc"})
print("recent scans:", json.dumps(scans, ensure_ascii=False))
deriv = get("derivatives", {"select": "symbol,created_at,oi_value,funding_rate", "limit": "3", "order": "created_at.desc"})
print("derivatives newest:", json.dumps(deriv, ensure_ascii=False))
