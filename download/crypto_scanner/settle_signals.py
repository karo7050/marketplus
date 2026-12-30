"""
Signal Settlement Engine - تسویه سیگنال‌ها
Settles ACTIVE signals against real price candles.

Problem it solves:
    Signals were written to Supabase with status='ACTIVE' and never touched
    again -> result/return_pct/settled_at stayed NULL forever and the
    dashboard performance endpoint returned zeros.

Design:
    - run_settlement(): network I/O (Supabase query + ccxt candles) with a
      batch limit so an hourly run processes a bounded slice.
    - evaluate_signal(): PURE candle-walk logic (no network) so it is
      unit-testable.
    - decide_settlement(): PURE mapping from evaluation + age to action.

Schema constraints verified from supabase_schema.sql:
    - signals.status  : text default 'ACTIVE'  (no CHECK constraint -> 'SETTLED'/'EXPIRED' allowed)
    - signals.result  : text, nullable          (free text -> 'WIN'/'LOSS'/'AMBIGUOUS' allowed)
    - signals.return_pct : double precision, nullable
    - signals.settled_at : timestamptz, nullable
    The dashboard performance endpoint counts result IN ('WIN','LOSS').

Rules (per settlement spec):
    LONG : high >= target_1 -> WIN  | low <= stop_loss -> LOSS
    SHORT: low <= target_1  -> WIN  | high >= stop_loss -> LOSS
    TP and SL inside the SAME 1h candle -> refine with 15m candles of that
    hour; still ambiguous -> result='AMBIGUOUS' (status SETTLED).
    Neither level touched and age > 7 days -> status='EXPIRED' (result NULL).
    Neither level touched and age <= 7 days -> stays ACTIVE.
"""
import os
import sys
import logging
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

logger = logging.getLogger(__name__)

# Batch / policy controls
MAX_CANDLES = 500          # max candles fetched per timeframe
GRACE_MINUTES = 60         # only settle signals older than 1h
EXPIRY_DAYS = 7            # no TP/SL hit after 7 days -> EXPIRED

_exchange = None           # cached ccxt bybit instance (lazy)


# ----------------------------------------------------------------------
# Parsing helpers
# ----------------------------------------------------------------------

def _parse_created_at_ms(value) -> Optional[int]:
    """Parse a Supabase timestamptz (ISO str / datetime / epoch) to epoch ms."""
    try:
        if value is None:
            return None
        if isinstance(value, datetime):
            dt = value
        elif isinstance(value, (int, float)):
            v = float(value)
            if v > 1e14:  # already ms
                return int(v)
            return int(v * 1000)
        else:
            s = str(value).strip().replace("Z", "+00:00")
            if " " in s and "T" not in s:
                s = s.replace(" ", "T", 1)
            dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def _candles_after(candles: Optional[List], created_at_ms: int) -> List:
    """Keep ccxt-style candles [ts_ms, o, h, l, c, v] whose OPEN time is at or
    after the signal's creation instant, sorted chronologically."""
    out = []
    for c in candles or []:
        try:
            ts = int(c[0])
            if ts >= created_at_ms:
                out.append(c)
        except Exception:
            continue
    out.sort(key=lambda c: int(c[0]))
    return out


# ----------------------------------------------------------------------
# PURE evaluation logic (unit-testable, no network)
# ----------------------------------------------------------------------

def _side_hit(direction: str, high: float, low: float, stop: float, tp1: float):
    """Return (hit_tp, hit_sl) for one candle, given direction."""
    if direction == "LONG":
        return high >= tp1, low <= stop
    return low <= tp1, high >= stop


def _pct(direction: str, level: float, entry: float, is_win: bool) -> float:
    """return_pct for TP (WIN) or SL (LOSS) fills, rounded to 4 decimals."""
    if direction == "LONG":
        raw = (level - entry) / entry * 100
    else:
        raw = (entry - level) / entry * 100
    # LOSS levels produce negative returns by construction; keep the sign honest.
    return round(raw, 4)


def _refine_with_15m(candles_15m, direction: str, hour_start_ms: int,
                     stop: float, tp1: float) -> str:
    """Disambiguate one 1h candle with the 15m candles inside that hour.
    Returns 'WIN', 'LOSS' or 'AMBIGUOUS'."""
    hour_end_ms = hour_start_ms + 3600 * 1000
    sub = sorted(
        (c for c in candles_15m or [] if hour_start_ms <= int(c[0]) < hour_end_ms),
        key=lambda c: int(c[0]),
    )
    for c in sub:
        try:
            high = float(c[2])
            low = float(c[3])
        except Exception:
            continue
        hit_tp, hit_sl = _side_hit(direction, high, low, stop, tp1)
        if hit_tp and hit_sl:
            return "AMBIGUOUS"
        if hit_tp:
            return "WIN"
        if hit_sl:
            return "LOSS"
    return "AMBIGUOUS"


def evaluate_signal(candles_1h, candles_15m, direction: str, entry: float,
                    stop: float, tp1: float, created_at_ms: Optional[int]) -> Dict:
    """
    Walk 1h candles chronologically AFTER the signal's created_at.

    candles_*: ccxt-style lists [ts_ms, open, high, low, close, volume]
               (candles_15m may be None -> same-candle collisions stay AMBIGUOUS)

    Returns:
        {'result': 'WIN'|'LOSS'|'AMBIGUOUS'|None,
         'return_pct': float|None, 'hit': bool,
         'mfe_pct': float|None,   # max favorable excursion, % from entry
         'mae_pct': float|None,   # max adverse excursion, % from entry
         'entered_at_ms': int|None,  # first candle ts where entry was touched
         'tp1_at_ms': int|None,      # candle ts where TP1 was hit
         'stop_hit_ms': int|None}    # candle ts where SL was hit
    """
    try:
        entry = float(entry)
        stop = float(stop)
        tp1 = float(tp1)
    except (TypeError, ValueError):
        return {"result": None, "return_pct": None, "hit": False,
                "mfe_pct": None, "mae_pct": None,
                "entered_at_ms": None, "tp1_at_ms": None, "stop_hit_ms": None}
    if entry <= 0 or stop <= 0 or tp1 <= 0:
        return {"result": None, "return_pct": None, "hit": False,
                "mfe_pct": None, "mae_pct": None,
                "entered_at_ms": None, "tp1_at_ms": None, "stop_hit_ms": None}
    direction = (direction or "").upper()
    if direction not in ("LONG", "SHORT"):
        return {"result": None, "return_pct": None, "hit": False,
                "mfe_pct": None, "mae_pct": None,
                "entered_at_ms": None, "tp1_at_ms": None, "stop_hit_ms": None}
    if created_at_ms is None:
        return {"result": None, "return_pct": None, "hit": False,
                "mfe_pct": None, "mae_pct": None,
                "entered_at_ms": None, "tp1_at_ms": None, "stop_hit_ms": None}

    is_long = direction == "LONG"
    mfe = None   # best price move in the signal's favor, %
    mae = None   # worst adverse move, %
    entered_at_ms = None
    tp1_at_ms = None
    stop_hit_ms = None

    for c in _candles_after(candles_1h, created_at_ms):
        try:
            ts = int(c[0])
            high = float(c[2])
            low = float(c[3])
        except Exception:
            continue

        # Entry touch: LONG needs price to come DOWN to entry, SHORT up to it.
        if entered_at_ms is None:
            if (is_long and low <= entry <= high) or (not is_long and high >= entry >= low):
                entered_at_ms = ts

        # Excursions vs entry (direction-adjusted, clamped >= 0: MFE/MAE are
        # magnitudes — a candle that never moves against/for the signal
        # contributes zero, never a negative value)
        fav = ((high - entry) if is_long else (entry - low)) / entry * 100.0
        adv = ((entry - low) if is_long else (high - entry)) / entry * 100.0
        fav = max(fav, 0.0)
        adv = max(adv, 0.0)
        mfe = max(mfe, fav) if mfe is not None else fav
        mae = max(mae, adv) if mae is not None else adv

        hit_tp, hit_sl = _side_hit(direction, high, low, stop, tp1)
        if hit_tp and tp1_at_ms is None:
            tp1_at_ms = ts
        if hit_sl and stop_hit_ms is None:
            stop_hit_ms = ts
        if hit_tp and hit_sl:
            # Both levels inside one 1h candle -> refine with 15m if available
            verdict = _refine_with_15m(candles_15m, direction, ts, stop, tp1)
            if verdict == "WIN":
                return {"result": "WIN",
                        "return_pct": _pct(direction, tp1, entry, True), "hit": True,
                        "mfe_pct": round(mfe, 4), "mae_pct": round(mae, 4),
                        "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
                        "stop_hit_ms": stop_hit_ms}
            if verdict == "LOSS":
                return {"result": "LOSS",
                        "return_pct": _pct(direction, stop, entry, False), "hit": True,
                        "mfe_pct": round(mfe, 4), "mae_pct": round(mae, 4),
                        "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
                        "stop_hit_ms": stop_hit_ms}
            return {"result": "AMBIGUOUS", "return_pct": None, "hit": True,
                    "mfe_pct": round(mfe, 4), "mae_pct": round(mae, 4),
                    "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
                    "stop_hit_ms": stop_hit_ms}
        if hit_tp:
            return {"result": "WIN",
                    "return_pct": _pct(direction, tp1, entry, True), "hit": True,
                    "mfe_pct": round(mfe, 4), "mae_pct": round(mae, 4),
                    "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
                    "stop_hit_ms": stop_hit_ms}
        if hit_sl:
            return {"result": "LOSS",
                    "return_pct": _pct(direction, stop, entry, False), "hit": True,
                    "mfe_pct": round(mfe, 4), "mae_pct": round(mae, 4),
                    "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
                    "stop_hit_ms": stop_hit_ms}

    # Neither TP1 nor SL was touched within available candle data
    return {"result": None, "return_pct": None, "hit": False,
            "mfe_pct": round(mfe, 4) if mfe is not None else None,
            "mae_pct": round(mae, 4) if mae is not None else None,
            "entered_at_ms": entered_at_ms, "tp1_at_ms": tp1_at_ms,
            "stop_hit_ms": stop_hit_ms}


def _ms_to_iso(ms: Optional[int]) -> Optional[str]:
    """Epoch ms -> UTC ISO string, or None."""
    if ms is None:
        return None
    try:
        return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat()
    except Exception:
        return None


def _lifecycle_fields(evaluation: Dict) -> Dict:
    """Map an evaluation dict to the 0008 lifecycle columns (additive-safe:
    only keys with real values are included, NULL stays NULL)."""
    fields: Dict = {}
    if evaluation.get("entered_at_ms"):
        fields["entered_at"] = _ms_to_iso(evaluation["entered_at_ms"])
    if evaluation.get("tp1_at_ms"):
        fields["tp1_at"] = _ms_to_iso(evaluation["tp1_at_ms"])
    if evaluation.get("stop_hit_ms"):
        fields["stop_hit_at"] = _ms_to_iso(evaluation["stop_hit_ms"])
    if evaluation.get("mfe_pct") is not None:
        fields["mfe_pct"] = evaluation["mfe_pct"]
    if evaluation.get("mae_pct") is not None:
        fields["mae_pct"] = evaluation["mae_pct"]
    return {k: v for k, v in fields.items() if v is not None}


def decide_settlement(evaluation: Dict, age_days: float) -> Dict:
    """
    PURE: map an evaluation result + signal age to the settlement action.

    Returns:
        {'action': 'settle'|'expire'|'keep',
         'result': 'WIN'|'LOSS'|'AMBIGUOUS'|None,
         'return_pct': float|None}
    """
    result = evaluation.get("result")
    if result in ("WIN", "LOSS"):
        return {"action": "settle", "result": result,
                "return_pct": evaluation.get("return_pct")}
    if result == "AMBIGUOUS":
        return {"action": "settle", "result": "AMBIGUOUS", "return_pct": None}
    if age_days > EXPIRY_DAYS:
        return {"action": "expire", "result": None, "return_pct": None}
    return {"action": "keep", "result": None, "return_pct": None}


# ----------------------------------------------------------------------
# Network I/O
# ----------------------------------------------------------------------

def _get_exchange(force_retry: bool = False):
    """Lazy ccxt client using the SAME exchange priority chain as the main
    scanner (config.EXCHANGE_PRIORITY: bybit -> okx -> gate -> mexc -> kucoin).
    Each candidate is validated with a real BTC/USDT OHLCV probe, because some
    providers (e.g. Bybit) 403 GitHub Actions runners while others work.
    Imported here so importing this module never requires ccxt (keeps unit
    tests dependency-free)."""
    global _exchange
    if _exchange is not None and not force_retry:
        return _exchange
    import ccxt  # deferred: only settlement runs need it

    import config as _cfg

    last_error = None
    for ex_id in getattr(_cfg, "EXCHANGE_PRIORITY", ["bybit"]):
        try:
            ex_class = getattr(ccxt, ex_id)
            ex = ex_class({"enableRateLimit": True,
                           "options": {"defaultType": "spot"}})
            ex.load_markets()
            probe = ex.fetch_ohlcv("BTC/USDT", "1h", limit=2)
            if probe:
                _exchange = ex
                return _exchange
        except Exception as e:  # noqa: BLE001 — try the next provider
            last_error = e
            continue
    raise RuntimeError(
        f"No exchange reachable for settlement candles; last error: {last_error}"
    )


def _fetch_candles(symbol: str, timeframe: str, since_ms: int,
                   max_candles: int = MAX_CANDLES) -> List:
    """Fetch OHLCV candles since the given epoch ms; on exchange failure,
    re-select the next working provider once before giving up."""
    global _exchange
    try:
        ex = _get_exchange()
    except Exception:
        _exchange = None
        ex = _get_exchange(force_retry=True)
    try:
        candles = ex.fetch_ohlcv(symbol, timeframe=timeframe, since=since_ms,
                                 limit=max_candles)
        return candles or []
    except Exception:
        # current provider may have started blocking mid-run — try the next one
        _exchange = None
        ex = _get_exchange(force_retry=True)
        candles = ex.fetch_ohlcv(symbol, timeframe=timeframe, since=since_ms,
                                 limit=max_candles)
        return candles or []


# ----------------------------------------------------------------------
# Settlement runner
# ----------------------------------------------------------------------

def run_settlement(limit_per_run: int = 60) -> Dict:
    """
    Settle up to `limit_per_run` ACTIVE signals older than GRACE_MINUTES.

    Batch control: signals are processed oldest-first, limited per run, so
    the hourly monitor bounds its work even after long downtime.

    Returns summary dict and prints it:
        {checked, settled_win, settled_loss, ambiguous, expired, errors, ...}
    """
    summary = {
        "checked": 0,
        "settled_win": 0,
        "settled_loss": 0,
        "ambiguous": 0,
        "expired": 0,
        "kept": 0,
        "skipped": 0,
        "errors": 0,
    }

    # Supabase client (import inside: keeps this module importable without env)
    try:
        from supabase_client import get_supabase_db
        db = get_supabase_db()
    except Exception as e:
        logger.warning(f"Settlement: Supabase client unavailable: {e}")
        print(f"[Settlement] Supabase client unavailable: {e}")
        return summary
    if not db.enabled:
        logger.info("Settlement: Supabase not configured - nothing to do")
        print("[Settlement] Supabase not configured - nothing to do")
        return summary

    now = datetime.now(timezone.utc)
    now_ms = int(now.timestamp() * 1000)
    cutoff_1h = (now - timedelta(minutes=GRACE_MINUTES)).isoformat()

    # Oldest-first ACTIVE signals past the 1h grace window
    try:
        result = (
            db._client.table("signals")
            .select("symbol,created_at,direction,entry_price,stop_loss,target_1,status")
            .eq("status", "ACTIVE")
            .lt("created_at", cutoff_1h)
            .order("created_at", desc=False)
            .limit(int(limit_per_run))
            .execute()
        )
        rows = result.data or []
    except Exception as e:
        logger.warning(f"Settlement: query failed: {e}")
        print(f"[Settlement] query failed: {e}")
        summary["errors"] += 1
        return summary

    for row in rows:
        summary["checked"] += 1
        symbol = (row.get("symbol") or "").strip()
        direction = (row.get("direction") or "").upper()
        created_at_raw = row.get("created_at")
        created_at_str = db._iso(created_at_raw)

        try:
            created_ms = _parse_created_at_ms(created_at_raw)
            if not symbol or created_ms is None:
                summary["errors"] += 1
                continue

            try:
                entry_f = float(row.get("entry_price"))
                stop_f = float(row.get("stop_loss"))
                tp1_f = float(row.get("target_1"))
            except (TypeError, ValueError):
                # Missing/invalid levels -> cannot evaluate honestly, skip
                summary["skipped"] += 1
                continue
            if entry_f <= 0 or stop_f <= 0 or tp1_f <= 0:
                summary["skipped"] += 1
                continue
            if direction not in ("LONG", "SHORT"):
                summary["skipped"] += 1
                continue

            # 1. Fetch 1h candles since signal creation (skip on failure: never fabricate)
            try:
                candles_1h = _fetch_candles(symbol, "1h", created_ms, MAX_CANDLES)
            except Exception as e:
                logger.warning(f"Settlement: candles fetch failed for {symbol}: {e}")
                summary["errors"] += 1
                continue

            # 2. Evaluate on 1h; refine with 15m only when a same-candle collision appears
            evaluation = evaluate_signal(candles_1h, None, direction,
                                         entry_f, stop_f, tp1_f, created_ms)
            if evaluation["result"] == "AMBIGUOUS":
                try:
                    candles_15m = _fetch_candles(symbol, "15m", created_ms, MAX_CANDLES)
                    evaluation = evaluate_signal(candles_1h, candles_15m, direction,
                                                 entry_f, stop_f, tp1_f, created_ms)
                except Exception as e:
                    logger.warning(f"Settlement: 15m refinement failed for {symbol}: {e}")
                    # keep the AMBIGUOUS evaluation from the 1h walk

            age_days = (now_ms - created_ms) / 86400000.0
            action = decide_settlement(evaluation, age_days)

            if action["action"] == "keep":
                summary["kept"] += 1
                continue

            # 3. Concurrency guard: re-read the row right before updating;
            #    another settlement run may have settled it meanwhile.
            try:
                recheck = (
                    db._client.table("signals")
                    .select("status")
                    .eq("symbol", symbol)
                    .eq("created_at", created_at_str)
                    .limit(1)
                    .execute()
                )
                re_rows = recheck.data or []
                if not re_rows or (re_rows[0].get("status") or "ACTIVE") != "ACTIVE":
                    summary["skipped"] += 1
                    continue
            except Exception as e:
                # re-read is best-effort; the update itself remains filtered
                logger.debug(f"Settlement: re-check skipped for {symbol}: {e}")

            if action["action"] == "settle":
                fields = {
                    "result": action["result"],
                    "status": "SETTLED",
                    "settled_at": now.isoformat(),
                }
                if action["result"] in ("WIN", "LOSS") and action.get("return_pct") is not None:
                    fields["return_pct"] = action["return_pct"]
                # 0008 lifecycle columns: entered_at / tp1_at / stop_hit_at /
                # mfe_pct / mae_pct — computed from the same real candle walk.
                fields.update(_lifecycle_fields(evaluation))
                updated = db.update_signal(symbol, created_at_str, fields)
                if not updated and any(k in fields for k in (
                        "entered_at", "tp1_at", "stop_hit_at", "mfe_pct", "mae_pct")):
                    # Migration 0008 columns missing? Fall back to the legacy
                    # 4-field update instead of losing the settlement.
                    legacy = {k: fields[k] for k in (
                        "result", "status", "settled_at", "return_pct") if k in fields}
                    updated = db.update_signal(symbol, created_at_str, legacy)
                if updated:
                    if action["result"] == "WIN":
                        summary["settled_win"] += 1
                    elif action["result"] == "LOSS":
                        summary["settled_loss"] += 1
                    else:
                        summary["ambiguous"] += 1
                    logger.info(
                        f"Settlement: {symbol} {direction} -> {action['result']} "
                        f"({action.get('return_pct')}) age={age_days:.1f}d "
                        f"mfe={evaluation.get('mfe_pct')} mae={evaluation.get('mae_pct')}"
                    )
                else:
                    summary["errors"] += 1
            elif action["action"] == "expire":
                # result/return_pct/settled_at stay untouched (NULL);
                # MFE/MAE are still recorded — an expired signal that ran
                # +12% before expiring is exactly what Phase 6 must learn from.
                expire_fields = {"status": "EXPIRED"}
                expire_fields.update(_lifecycle_fields(evaluation))
                updated = db.update_signal(symbol, created_at_str, expire_fields)
                if not updated and len(expire_fields) > 1:
                    updated = db.update_signal(symbol, created_at_str, {"status": "EXPIRED"})
                if updated:
                    summary["expired"] += 1
                    logger.info(f"Settlement: {symbol} {direction} -> EXPIRED age={age_days:.1f}d")
                else:
                    summary["errors"] += 1

        except Exception as e:
            logger.warning(f"Settlement: unexpected error for {symbol}: {e}")
            summary["errors"] += 1

    line = (
        f"[Settlement] checked={summary['checked']} win={summary['settled_win']} "
        f"loss={summary['settled_loss']} ambiguous={summary['ambiguous']} "
        f"expired={summary['expired']} kept={summary['kept']} "
        f"skipped={summary['skipped']} errors={summary['errors']}"
    )
    print(line)
    logger.info(line)
    return summary


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    limit = 60
    for arg in sys.argv[1:]:
        if arg.startswith("--limit="):
            try:
                limit = int(arg.split("=", 1)[1])
            except ValueError:
                pass
    run_settlement(limit_per_run=limit)
