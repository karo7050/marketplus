"""
Runner مستقل agents_v2 — اجرای دستی پایپلاین ایجنت‌ها روی نمادهای دلخواه.

  python3 run_agents_v2.py --symbols BTC/USDT,ETH/USDT
  python3 run_agents_v2.py --symbols BTC/USDT --no-db      # فقط چاپ، بدون نوشتن DB

برای اجرای خودکار در مسیر اسکنر، run_scanner.py در full mode پس از ثبت
سیگنال‌ها پایپلاین را صدا می‌زند (AGENTS_V2_ENABLED).
"""
import argparse
import json
import logging
import os
import sys
import uuid
from datetime import datetime, timezone

os.environ.setdefault("TZ", "Asia/Tehran")
try:
    import time
    time.tzset()
except AttributeError:
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import config  # noqa: E402
from data_fetcher import DataFetcher  # noqa: E402
from scanner import UnifiedScanner  # noqa: E402
from agents_v2.pipeline import AgentPipeline  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger("agents_v2")


def main():
    ap = argparse.ArgumentParser(description="agents_v2 manual runner")
    ap.add_argument("--symbols", required=True, help="comma list, e.g. BTC/USDT,ETH/USDT")
    ap.add_argument("--no-db", action="store_true", help="print only, no agent_runs insert")
    ap.add_argument("--json", action="store_true", help="print full JSON rows")
    args = ap.parse_args()

    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    db = None
    if not args.no_db:
        from supabase_client import get_supabase_db
        db = get_supabase_db()
        if not getattr(db, "enabled", False):
            print("[warn] Supabase disabled — results will only be printed")

    fetcher = DataFetcher()
    scanner = UnifiedScanner(fetcher)
    pipeline = AgentPipeline(db=db)
    run_id = f"manual-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:6]}"

    # رژیم BTC — در مسیر اسکن کامل توسط pre_filter ستون metrics می‌شود؛ در اجرای
    # دستی اینجا همین تحلیل را یک‌بار می‌گیریم تا گیت Chief فعال باشد (honest null
    # اگر داده BTC در دسترس نباشد)
    regime_label = None
    try:
        from pre_filter import PreFilter
        _reg = PreFilter._check_btc_regime(fetcher)
        regime_label = _reg.get("trend")
        logger.info(f"BTC regime (standalone): {regime_label}")
    except Exception as e:
        logger.warning(f"regime lookup failed (agents run without regime gate): {e}")

    # coin info برای ایجنت fundamental (مثل مسیر اسکنر)
    try:
        coins = {c["symbol"]: c for c in fetcher.fetch_top_market_cap_coins()}
    except Exception as e:
        logger.warning(f"coin list failed (fundamental agent gets empty coin info): {e}")
        coins = {}

    print(f"[agents_v2] run_id={run_id} signature={pipeline.signature} symbols={symbols}")
    results = []
    for sym in symbols:
        # فرمت دیکشنری کوین مثل مسیر تولید: {'symbol': 'BTC/USDT', 'base': 'BTC'}
        coin = coins.get(sym) or {"symbol": sym, "base": sym.replace("/USDT", "")}
        try:
            decision = scanner.scan_coin(coin)
            if regime_label:
                m = getattr(decision, "data", {}).get("metrics") or {}
                m.setdefault("market_regime", regime_label)
                if hasattr(decision, "data") and decision.data is not None:
                    decision.data.setdefault("metrics", m)
        except Exception as e:
            print(f"  {sym}: scan failed: {e}")
            continue
        row = pipeline.run(decision, coin=coin, run_id=run_id)
        if row is None:
            print(f"  {sym}: pipeline returned None (honest skip)")
            continue
        new_id = pipeline.insert_row(row) if db else None
        results.append(row)
        print(f"  {sym:<14} {row['direction']:<7} → {row['final_decision']:<19} "
              f"rating={row['final_rating']:<6} score={row['evidence_score']:+.1f} "
              f"regime={row['market_regime']} id={new_id or '-'}")

    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2, default=str))
    print(f"[done] {len(results)} runs")


if __name__ == "__main__":
    main()
