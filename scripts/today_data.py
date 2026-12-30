"""Pull live MarketPlus data from Supabase (read-only, publishable key) for the daily report."""
import json
import urllib.request
from collections import Counter

BASE = 'https://awkcnbqpfgelgadevgcn.supabase.co/rest/v1'
KEY = 'sb_publishable_NL1q5BR5x84jQ_SBN3SnnA_wCQTMt6z'
HDR = {'apikey': KEY, 'Authorization': 'Bearer ' + KEY, 'Accept': 'application/json'}

TEHRAN_DAY_START_UTC = '2026-12-29T20:30:00'  # 2026-12-30 00:00 Asia/Tehran


def get(path):
    req = urllib.request.Request(BASE + path, headers=HDR)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())


def get_count(path):
    req = urllib.request.Request(
        BASE + path + (('&' if '?' in path else '?') + 'limit=0'),
        headers={**HDR, 'Prefer': 'count=exact'})
    with urllib.request.urlopen(req, timeout=30) as r:
        cr = r.headers.get('content-range', '')
        return cr.split('/')[-1] if cr else None


out = {}
rows = get('/signals?select=*&order=created_at.desc&limit=1')
cols = sorted(rows[0].keys()) if rows else []
out['columns'] = cols

allr = get('/signals?select=' + ','.join(cols) + '&order=created_at.desc&limit=1000')
out['signals_total_count_header'] = get_count('/signals?select=*')
out['signals_fetched'] = len(allr)

st = Counter(r.get('status') for r in allr)
out['status_counts'] = dict(st)
oc = Counter(r.get('result') for r in allr if r.get('status') == 'SETTLED')
out['result_counts_settled'] = dict(oc)
pnls = [float(r['return_pct']) for r in allr if r.get('return_pct') is not None]
out['n_with_return'] = len(pnls)
if pnls:
    out['ret_sum_pct'] = round(sum(pnls), 3)
    out['ret_avg_pct'] = round(sum(pnls) / len(pnls), 3)
wins = [float(r['return_pct']) for r in allr if r.get('result') == 'WIN' and r.get('return_pct') is not None]
losses = [float(r['return_pct']) for r in allr if r.get('result') == 'LOSS' and r.get('return_pct') is not None]
out['avg_win_pct'] = round(sum(wins) / len(wins), 2) if wins else None
out['avg_loss_pct'] = round(sum(losses) / len(losses), 2) if losses else None
by_side = {}
for r in allr:
    if r.get('status') == 'SETTLED' and r.get('result') in ('WIN', 'LOSS'):
        d = r.get('direction', '?')
        by_side.setdefault(d, Counter())[r['result']] += 1
out['wr_by_direction'] = {
    d: {'W': c.get('WIN', 0), 'L': c.get('LOSS', 0),
        'wr_pct': round(100 * c.get('WIN', 0) / (c.get('WIN', 0) + c.get('LOSS', 0)), 1)}
    for d, c in by_side.items()}


def day(s):
    return s[:10] if s else None


created = Counter(day(r.get('created_at')) for r in allr)
out['created_by_utc_day'] = dict(sorted((d, c) for d, c in created.items() if d)[-5:])
settled = Counter(day(r.get('settled_at')) for r in allr if r.get('settled_at'))
out['settled_by_utc_day'] = dict(sorted((d, c) for d, c in settled.items() if d)[-5:])

tod = [r for r in allr if r.get('created_at') and r['created_at'] >= TEHRAN_DAY_START_UTC]
out['today_created_tehran'] = len(tod)
keys = ('symbol', 'direction', 'entry_price', 'stop_loss', 'target_1', 'status', 'result', 'return_pct',
        'entry_type', 'breakout_flag', 'market_regime', 'adx', 'atr_pct', 'rvol',
        'oi_change_pct', 'funding_rate', 'liquidity_usd', 'exchange', 'strategy_version',
        'created_at', 'confidence')
out['today_signals'] = [{k: r.get(k) for k in keys if k in r} for r in tod]

stod = [r for r in allr if r.get('settled_at') and r['settled_at'] >= TEHRAN_DAY_START_UTC]
out['today_settled_tehran'] = [{k: r.get(k) for k in ('symbol', 'direction', 'result', 'return_pct', 'settled_at')} for r in stod]

w = oc.get('WIN', 0)
l = oc.get('LOSS', 0)
out['wr_all_settled_pct'] = round(100 * w / (w + l), 1) if (w + l) else None

lifecycle = {
    'n_entered_at': sum(1 for r in allr if r.get('entered_at')),
    'n_mfe': sum(1 for r in allr if r.get('mfe_pct') is not None),
    'n_mae': sum(1 for r in allr if r.get('mae_pct') is not None),
}
out['lifecycle_writes'] = lifecycle

active = [r for r in allr if r.get('status') == 'ACTIVE']
out['active_n'] = len(active)
out['active_sample'] = [{k: r.get(k) for k in ('symbol', 'direction', 'entry_price', 'stop_loss', 'target_1', 'entry_type', 'created_at')} for r in active[:8]]

try:
    out['ohlcv_count'] = get_count('/ohlcv?select=*')
except Exception as e:
    out['ohlcv_err'] = str(e)[:100]

try:
    sl = get('/scan_log?select=*&order=created_at.desc&limit=10')
    slkeys = [k for k in sl[0].keys()] if sl else []
    out['scan_log_keys'] = slkeys
    out['scan_log_recent'] = [{k: r.get(k) for k in slkeys} for r in sl]
except Exception as e:
    out['scan_log_err'] = str(e)[:150]

print(json.dumps(out, ensure_ascii=False, indent=1, default=str))
