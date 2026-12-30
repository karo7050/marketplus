"""
تسویه agent_runs (P3) — الگوی حافظهٔ TradingAgents: pending → settled با
بازده خام + alpha نسبت به BTC در همان پنجره + درس deterministic (memory_note).

اجرا در hourly-monitor (بعد از settlement سیگنال‌ها)؛ هرگز مانیتور را نمی‌شکند.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Dict, List, Optional

logger = logging.getLogger(__name__)

HOLDING_DAYS = 3          # پنجرهٔ نگهداری تصمیم ایجنت
MAX_SETTLE_PER_RUN = 100


def _candles(symbol: str, timeframe: str = "1h", limit: int = 200) -> Optional[list]:
    """کندل از همان زنجیرهٔ صرافی settlement (settle_signals) — fail-open"""
    try:
        import settle_signals
        ex = settle_signals._get_exchange()  # lazy ccxt client با همان اولویت صرافی‌ها
        if ex is None:
            return None
        return ex.fetch_ohlcv(symbol, timeframe, limit=limit)
    except Exception as e:
        logger.debug(f"agent settlement candles failed for {symbol}: {e}")
        return None


def _parse_iso(ts: str) -> Optional[datetime]:
    if not ts:
        return None
    try:
        s = str(ts).replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _dir_return(direction: str, entry: float, exit_px: float) -> float:
    """بازده جهت‌دار درصدی (LONG/SHORT) — علامت صادقانه"""
    if not entry or not exit_px:
        return 0.0
    raw = (exit_px - entry) / entry * 100.0
    return raw if direction == "LONG" else -raw


def build_memory_note(row: Dict, raw: float, alpha: float) -> str:
    """درس deterministic از نتیجه — بعداً به‌عنوان context فقط برای تصمیم‌گیر نهایی
    تزریق می‌شود (الگوی reflection در TradingAgents؛ اینجا قالب ثابت است)"""
    state = row.get("final_decision") or "?"
    regime = row.get("market_regime") or "?"
    rating = row.get("final_rating") or "?"
    if alpha >= 2:
        verdict = "POSITIVE — evidence pattern worked vs BTC"
    elif alpha <= -2:
        verdict = "NEGATIVE — evidence pattern failed vs BTC"
    else:
        verdict = "NEUTRAL — in line with BTC"
    return (f"state={state} rating={rating} regime={regime} "
            f"raw={raw:+.2f}% alpha={alpha:+.2f}% -> {verdict}")


def run_agent_settlement(db=None, holding_days: int = HOLDING_DAYS,
                         limit: int = MAX_SETTLE_PER_RUN) -> Dict:
    """
    تسویهٔ اجراهای PENDING قدیمی‌تر از holding_days.
    خروجی: {'checked': n, 'settled': n, 'skipped_no_data': n}
    """
    if db is None:
        from supabase_client import get_supabase_db
        db = get_supabase_db()
    if not getattr(db, "enabled", False):
        return {"checked": 0, "settled": 0, "skipped_no_data": 0}

    pending: List[Dict] = db.get_pending_agent_runs(older_than_days=holding_days,
                                                    limit=limit) or []
    summary = {"checked": len(pending), "settled": 0, "skipped_no_data": 0}
    now = datetime.now(timezone.utc)

    btc_candles = _candles("BTC/USDT", "1h", limit=300)
    for row in pending:
        try:
            created = _parse_iso(row.get("created_at"))
            entry = row.get("entry_price")
            direction = (row.get("direction") or "").upper()
            if created is None or not entry or direction not in ("LONG", "SHORT"):
                summary["skipped_no_data"] += 1
                continue
            candles = _candles(row.get("symbol") or "", "1h", limit=300)
            if not candles:
                summary["skipped_no_data"] += 1
                continue
            start_ms = int(created.timestamp() * 1000)
            after = [c for c in candles if c[0] >= start_ms and c[4]]
            if not after:
                summary["skipped_no_data"] += 1
                continue
            exit_px = float(after[-1][4])
            raw = _dir_return(direction, float(entry), exit_px)

            alpha = None
            if btc_candles:
                b_after = [c for c in btc_candles if c[0] >= start_ms and c[4]]
                if b_after:
                    btc_ret = (float(b_after[-1][4]) - float(b_after[0][1])) / float(b_after[0][1]) * 100.0
                    alpha = raw - btc_ret

            holding_days_actual = max(1, int((now - created).total_seconds() // 86400))
            fields = {
                "status": "SETTLED",
                "resolved_at": now.isoformat(),
                "holding_days": holding_days_actual,
                "outcome_raw_return_pct": round(raw, 4),
                "outcome_btc_return_pct": round((raw + alpha) if alpha is not None else None, 4) if alpha is not None else None,
                "outcome_alpha_pct": round(alpha, 4) if alpha is not None else None,
            }
            fields["memory_note"] = build_memory_note(row, raw, alpha if alpha is not None else 0.0)
            if db.settle_agent_run(row["id"], fields):
                summary["settled"] += 1
        except Exception as e:
            logger.debug(f"agent settlement row failed (id={row.get('id')}): {e}")
            summary["skipped_no_data"] += 1
    return summary
