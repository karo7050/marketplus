"""
G1 — backfill تاریخی OHLCV به جدول Supabase `ohlcv` (گزارش حسابرسی C.2)
Historical OHLCV backfill — مصوب مالک 2026-12-30.

چه می‌کند:
- نمادها: صریح (--symbols) یا خودکار = نمادهای جدول signals + top بازار از coins
- کندل: ccxt با pagination (binance → okx → gate → mexc؛ هرکدام که از IP جواب داد)
- تایم‌فریم‌های لایه‌بندی‌شده (tiered) با پیش‌فرض محافظه‌کارانه:
    1w: کامل | 1d: ~1100 روز | 4h: ~730 روز | 1h: ~365 روز | 15m: ~180 روز
    5m: ~90 روز فقط برای --top5m نماد اول
- افزایشی (incremental): از max(timestamp) موجود ادامه می‌دهد → اجرای مجدد ارزان است
- upsert با on_conflict=symbol,timeframe,timestamp → اجرای تکراری امن است
- هر ردیف ستون source (binance/okx/...) می‌گیرد (مهاجرت 0013) — اثبات منشأ
- dry-run: فقط شمارش، بدون نوشتن

هشدارهای حسابرسی رعایت‌شده:
- timestamp ها ms از ccxt REST (مشکل میکروثانیه Vision ≥2025 اینجا موضوعیت ندارد)
- funding/OI در Vision نیست → خارج از دامنه این اسکریپت
- بدون هیچ عدد جعلی: نماد بدون داده در صرافی انتخابی صادقانه skip می‌شود

اجرا:
  python3 backfill_ohlcv.py --dry-run
  python3 backfill_ohlcv.py --max-symbols 60
  python3 backfill_ohlcv.py --symbols BTC/USDT,ETH/USDT --tfs 1d,4h,1h
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TF_MS = {
    "5m": 5 * 60 * 1000,
    "15m": 15 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "4h": 4 * 60 * 60 * 1000,
    "1d": 24 * 60 * 60 * 1000,
    "1w": 7 * 24 * 60 * 60 * 1000,
}

# لایه‌بندی حسابرسی: تاریخچه کامل سبک، سنگین‌ها محدود (C.2)
TF_DEFAULT_DAYS = {
    "1w": 0,       # کامل (~500 کندل)
    "1d": 1100,    # ~3 سال
    "4h": 730,     # ~2 سال
    "1h": 365,     # ~1 سال
    "15m": 180,    # ~6 ماه
    "5m": 90,      # ~3 ماه (فقط top-5m)
}

EXCHANGE_PRIORITY = ["binance", "okx", "gate", "mexc", "kucoin"]
# حداکثر کندل در هر درخواست ccxt — مقدار امن برای هر صرافی
PER_REQUEST_LIMIT = {"binance": 1000, "okx": 300, "gate": 500, "mexc": 200, "kucoin": 500}

UPSERT_BATCH = 500


def connect_exchange(preferred: str = None):
    """اولین صرافی زنده از اولویت؛ preferred آن را جلو می‌اندازد."""
    import ccxt
    order = list(EXCHANGE_PRIORITY)
    if preferred and preferred in order:
        order.remove(preferred)
        order.insert(0, preferred)
    for ex_id in order:
        try:
            ex = getattr(ccxt, ex_id)({
                "enableRateLimit": True,
                "options": {"defaultType": "spot"},
            })
            ex.load_markets()
            probe = ex.fetch_ohlcv("BTC/USDT", "1d", limit=2)
            if probe:
                print(f"[exchange] connected: {ex_id} ({len(ex.symbols)} symbols)")
                return ex, ex_id
        except Exception as e:
            print(f"[exchange] {ex_id} unavailable: {str(e)[:110]}")
    raise RuntimeError("no exchange reachable — check network/IP blocks")


def pick_symbols(sb, args) -> list:
    """نمادها: صریح یا signals ∪ coins (مرتب با مارکت‌کپ)"""
    explicit = [s.strip().upper() for s in (args.symbols or "").split(",") if s.strip()]
    if explicit:
        return explicit
    out, seen = [], set()

    def add(sym):
        if sym and sym not in seen and sym.endswith("/USDT"):
            seen.add(sym)
            out.append(sym)

    # 1) نمادهایی که واقعاً سیگنال داشته‌اند (اولویت — داده برای ارزیابی آنها لازم است)
    try:
        res = sb._client.table("signals").select("symbol").limit(5000).execute()
        for row in res.data or []:
            s = (row.get("symbol") or "").upper()
            if s and not s.endswith("/USDT") and "/" not in s:
                s = f"{s}/USDT"
            add(s)
    except Exception as e:
        print(f"[symbols] signals lookup failed: {e}")
    n_from_signals = len(out)

    # 2) تا سقف max-symbols از universe بازار (coins مرتب با مارکت‌کپ)
    need = args.max_symbols - len(out)
    if need > 0:
        try:
            res = (
                sb._client.table("coins")
                .select("symbol,market_cap")
                .order("market_cap", desc=True)
                .limit(300)
                .execute()
            )
            for row in res.data or []:
                if len(out) >= args.max_symbols:
                    break
                base = (row.get("symbol") or "").upper()
                if base:
                    add(f"{base}/USDT")
        except Exception as e:
            print(f"[symbols] coins lookup failed: {e}")

    print(f"[symbols] {len(out)} symbols (signals={n_from_signals}, market-cap fill rest)")
    return out[: args.max_symbols]


def last_ts_in_db(sb, symbol: str, timeframe: str):
    """max timestamp موجود برای نماد+tf (incremental)"""
    try:
        res = (
            sb._client.table("ohlcv")
            .select("timestamp")
            .eq("symbol", symbol)
            .eq("timeframe", timeframe)
            .order("timestamp", desc=True)
            .limit(1)
            .execute()
        )
        if res.data:
            return int(res.data[0]["timestamp"])
    except Exception as e:
        print(f"[db] last_ts failed {symbol} {timeframe}: {str(e)[:100]}")
    return None


def fetch_candles(ex, symbol: str, timeframe: str, since_ms: int, max_days: int,
                  hard_cap: int = 120_000) -> list:
    """pagination کامل تا الان؛ hard_cap برای ایمنی jobهای ephemeral"""
    tf_ms = TF_MS[timeframe]
    now_ms = int(time.time() * 1000)
    if max_days and max_days > 0:
        earliest = now_ms - max_days * 24 * 60 * 60 * 1000
        since_ms = max(since_ms, earliest)
    limit = PER_REQUEST_LIMIT.get(getattr(ex, "id", ""), 200)
    out, since = [], since_ms
    while since < now_ms and len(out) < hard_cap:
        try:
            batch = ex.fetch_ohlcv(symbol, timeframe, since=since, limit=limit)
        except Exception as e:
            print(f"    [fetch] {symbol} {timeframe} error: {str(e)[:100]}")
            break
        if not batch:
            break
        out.extend(batch)
        last = batch[-1][0]
        if last <= since:  # صرافی جلو نرفت → جلوگیری از حلقه بی‌نهایت
            break
        since = last + tf_ms
        # توجه: شرط توقفِ «batch ناقص» امن نیست (بعضی صرافی‌ها پنجره‌های
        # جزئی می‌دهند)؛ حلقه تا رسیدن به الان ادامه دارد و با hard_cap
        # و «last<=since» تضمین توقف داریم.
        time.sleep(0.05)
    # dedup + مرتب‌سازی
    seen, rows = set(), []
    for ts, o, h, l, c, v in out:
        if ts in seen or o is None or c is None:
            continue
        seen.add(ts)
        rows.append((int(ts), float(o), float(h), float(l), float(c), float(v or 0)))
    rows.sort(key=lambda r: r[0])
    return rows


def upsert_rows(sb, rows, symbol, timeframe, source, dry_run) -> int:
    if dry_run or not rows:
        return len(rows)
    payload = [
        {
            "symbol": symbol,
            "timeframe": timeframe,
            "timestamp": r[0],
            "open": r[1],
            "high": r[2],
            "low": r[3],
            "close": r[4],
            "volume": r[5],
            "source": source,
        }
        for r in rows
    ]
    written = 0
    for i in range(0, len(payload), UPSERT_BATCH):
        batch = payload[i : i + UPSERT_BATCH]
        try:
            sb._client.table("ohlcv").upsert(
                batch, on_conflict="symbol,timeframe,timestamp"
            ).execute()
            written += len(batch)
        except Exception as e:
            print(f"    [db] upsert failed {symbol} {timeframe} batch {i//UPSERT_BATCH}: {str(e)[:120]}")
    return written


def main():
    ap = argparse.ArgumentParser(description="Historical OHLCV backfill into Supabase ohlcv")
    ap.add_argument("--symbols", default="", help="comma list like BTC/USDT,ETH/USDT (default: auto)")
    ap.add_argument("--max-symbols", type=int, default=60)
    ap.add_argument("--tfs", default="1w,1d,4h,1h,15m", help="comma list of timeframes")
    ap.add_argument("--top5m", type=int, default=25, help="how many leading symbols also get 5m")
    ap.add_argument("--exchange", default=None, help="force exchange id (binance/okx/gate/...)")
    ap.add_argument("--dry-run", action="store_true", help="fetch & count only, no DB writes")
    ap.add_argument("--max-candles", type=int, default=120_000, help="safety cap per symbol+tf")
    args = ap.parse_args()

    tfs = [t.strip() for t in args.tfs.split(",") if t.strip() in TF_MS]
    if not tfs:
        print("no valid timeframes"); sys.exit(1)

    from supabase_client import get_supabase_db
    sb = get_supabase_db()
    if not args.dry_run and not getattr(sb, "enabled", False):
        print("Supabase not configured (SUPABASE_URL / key missing) and not dry-run")
        sys.exit(1)

    ex, ex_id = connect_exchange(args.exchange)
    source = ex_id
    symbols = pick_symbols(sb, args)

    print(f"[plan] symbols={len(symbols)} tfs={tfs} dry_run={args.dry_run} exchange={ex_id}")
    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "exchange": ex_id, "dry_run": args.dry_run,
        "tfs": tfs, "symbols": len(symbols), "per_symbol": {}, "total_rows": 0,
    }

    for si, symbol in enumerate(symbols, 1):
        sym_summary = {}
        for tf in tfs:
            # 5m فقط برای نمادهای اول (لایه‌بندی)
            if tf == "5m" and si > args.top5m:
                continue
            known = last_ts_in_db(sb, symbol, tf) if getattr(sb, "enabled", False) else None
            max_days = TF_DEFAULT_DAYS.get(tf, 365)
            # از since=0 صرافی‌هایی مثل OKX لیست خالی می‌دهند؛ نقطهٔ شروع واقعی:
            # «۸ سال پیش» (قبل از لیست‌شدن اکثر ارزها) یا پنجرهٔ لایه‌بندی همان tf
            default_start = int(time.time() * 1000) - 8 * 365 * 24 * 60 * 60 * 1000
            since = (known + TF_MS[tf]) if known else default_start
            mode = "incremental" if known else "full"
            rows = fetch_candles(ex, symbol, tf, since, max_days, args.max_candles)
            written = upsert_rows(sb, rows, symbol, tf, source, args.dry_run)
            sym_summary[tf] = {"fetched": len(rows), "written": written, "mode": mode,
                               "had_from_db": bool(known)}
            summary["total_rows"] += written
            if rows:
                print(f"  [{si}/{len(symbols)}] {symbol} {tf}: +{written} ({mode}, "
                      f"{datetime.fromtimestamp(rows[0][0]/1000, tz=timezone.utc):%Y-%m-%d}"
                      f"→{datetime.fromtimestamp(rows[-1][0]/1000, tz=timezone.utc):%Y-%m-%d})")
            elif known:
                print(f"  [{si}/{len(symbols)}] {symbol} {tf}: up-to-date")
            else:
                print(f"  [{si}/{len(symbols)}] {symbol} {tf}: NO DATA (honest skip)")
        if sym_summary:
            summary["per_symbol"][symbol] = sym_summary

    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "output")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"backfill_summary_{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(f"[done] total_rows={summary['total_rows']} summary={out_path}")


if __name__ == "__main__":
    main()
