"""
ماژول ساختار علّی (Causal Structure) — نسخهٔ بدون ری‌پینت
Causal pivots + BOS/CHoCH with confirmation offset.

چرا این ماژول وجود دارد (گزارش حسابرسی 2026-12-30 — C.1):
کتابخانهٔ smartmoneyconcepts در تابع swing_highs_lows از shift(-(window//2))
استفاده می‌کند؛ یعنی برچسب هر کندل با کندل‌های «آینده» محاسبه می‌شود
(look-ahead/repaint). پیامدها:
1) در لایو: برچسب‌های w کندل آخر هیچ‌وقت تولید نمی‌شوند و برچسب‌های قدیمی با
   رسیدن کندل جدید جابه‌جا می‌شوند → امتیاز لحظهٔ تصمیم قابل بازتولید نیست.
2) در بک‌تست: موتور بک‌تست شکست را قبل از قابل‌تأییدشدن «می‌داند»
   → نتایج بک‌تست متورم می‌شود و هر ارزیابی استراتژی مسموم می‌شود.

قانون این ماژول — فقط اطلاعات موجود تا انتهای کندل t:
- پیوت در اندیس i فقط در کندل i+w «تأیید» می‌شود (تکمیل پنجرهٔ راست).
- BOS/CHoCH در همان کندلی که شکست close رخ می‌دهد ثبت می‌شود و هرگز تغییر نمی‌کند.
- توابع سطر-محلی و ایمن کتابخانه (fvg، previous_high_low) دست‌نخورده می‌مانند
  و همچنان از smc_analyzer استفاده می‌کنند.

تساوی قیمت‌ها (deterministic): پیوت باید از همهٔ کندل‌های سمت چپ پنجره
اکیداً بالاتر (سقف) و از سمت راست بالاتر یا مساوی باشد → اولین کندلِ
ماکس برندهٔ تساوی است و فقط یکی ثبت می‌شود.

تست ثبات پیشوند (prefix-stability): ویژگی‌های محاسبه‌شده روی data[:k] باید
با ویژگی‌های محاسبه‌شده روی data[:k+m] محدود به سطرهای <= k یکسان باشند
(تست در tests_causal.py).

مرجع طراحی: rinng (MIT) analysis/structure.py — به‌عنوان الگو، نه کپی.
"""

from __future__ import annotations

import logging
from typing import Dict, Optional, Tuple

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)

# مثل swing_length=10 مسیر تولید فعلی؛ پنجرهٔ تأیید = w کندل بعد از پیوت
DEFAULT_SWING_LENGTH = 10


def swing_highs_lows_causal(
    ohlc: pd.DataFrame, swing_length: int = DEFAULT_SWING_LENGTH
) -> pd.DataFrame:
    """
    پیوت‌های علّی.

    ورودی: DataFrame با ستون‌های open/high/low/close/volume (مثل مسیر تولید).
    خروجی: DataFrame با اندیس همان ورودی و ستون‌های:
      HighLow       : 1 (پیوت سقف) / -1 (پیوت کف) / 0
      Level         : قیمت پیوت (NaN برای غیرپیوت‌ها)
      confirmed_at  : اندیسی که پیوت در آن «معلوم» می‌شود (i+w)؛ برای
                      w کندل آخرِ سری، پیوت‌ها هنوز تأیید نشده‌اند
                      (confirmed_at = -1 → در تصمیم‌گیری استفاده نمی‌شوند).

    یک پیوت سقف در i: high[i] اکیداً > ماکسِ w کندل چپِ آن و >= ماکسِ
    w کندل راستِ آن. تعریف کاملاً محلی و deterministic است.
    """
    if ohlc is None or len(ohlc) < 2 * swing_length + 2:
        return pd.DataFrame(
            {"HighLow": [], "Level": [], "confirmed_at": []},
            index=pd.Index([], dtype=int),
        )

    h = ohlc["high"].to_numpy(dtype=float)
    l = ohlc["low"].to_numpy(dtype=float)
    n = len(h)
    w = max(2, int(swing_length))

    labels = np.zeros(n, dtype=int)
    levels = np.full(n, np.nan)
    confirmed_at = np.full(n, -1, dtype=int)

    for i in range(w, n - w):
        # --- پیوت سقف ---
        left_h = h[i - w : i]
        right_h = h[i + 1 : i + w + 1]
        if h[i] > left_h.max() and h[i] >= right_h.max():
            labels[i] = 1
            levels[i] = h[i]
            confirmed_at[i] = i + w
            continue  # سقف و کف هم‌زمان بی‌معناست؛ اولویت با بررسی سقف
        # --- پیوت کف ---
        left_l = l[i - w : i]
        right_l = l[i + 1 : i + w + 1]
        if l[i] < left_l.min() and l[i] <= right_l.min():
            labels[i] = -1
            levels[i] = l[i]
            confirmed_at[i] = i + w

    return pd.DataFrame(
        {"HighLow": labels, "Level": levels, "confirmed_at": confirmed_at},
        index=ohlc.index,
    )


def bos_choch_causal(
    ohlc: pd.DataFrame, swings: pd.DataFrame
) -> Tuple[pd.DataFrame, int, Optional[Dict]]:
    """
    موتور BOS/CHoCH علّی (state machine روی کندل‌ها).

    ورودی: کندل‌ها + خروجی swing_highs_lows_causal.
    خروجی: (events_df, trend_final, last_event)
      events_df  : DataFrame با اندیس کندل وقوع رویداد و ستون‌های
                   BOS (1/-1) و CHOCH (1/-1) — مثل شکل خروجی کتابخانه ولی علّی.
      trend_final: +1 ساختار صعودی / -1 ساختار نزولی / 0 بی‌طرف
      last_event : {'type': 'BOS'|'CHOCH', 'dir': 1|-1, 'bar': int,
                    'level': float, 'confirmed_at': int} یا None

    منطق هر کندل t (فقط close های <= t و پیوت‌های confirmed_at <= t):
      - پیوت‌هایی که در همین کندل تأیید می‌شوند ثبت می‌شوند.
      - شکست صعودی: close > آخرین پیوت‌سقفِ تأییدنشکن → رویداد؛
        اگر روند قبلاً صعودی بود = BOS، وگرنه = CHoCH. روند = صعودی.
      - شکست نزولی: قرینه با آخرین پیوت‌کفِ تأییدنشکن.
      - سطح شکسته‌شده باطل می‌شود (تا پیوت تأییدشدهٔ بعدی، رویداد تکرار نمی‌شود).
      - اگر هر دو شکست در یک کندل رخ دهد (کندل عظیم)، رویدادِ مخالفِ روندِ
        جاری اولویت دارد (تغییر کاراکتر واقعی همان است) — قانون deterministic.
    """
    c = ohlc["close"].to_numpy(dtype=float)
    n = len(c)

    if swings is None or len(swings) == 0:
        empty = pd.DataFrame({"BOS": [], "CHOCH": []}, index=pd.Index([], dtype=int))
        return empty, 0, None

    hs = swings["HighLow"].to_numpy()
    lv = swings["Level"].to_numpy()
    cf = swings["confirmed_at"].to_numpy()
    # صف پیوت‌ها بر اساس زمان تأیید
    order = np.argsort(np.where(cf >= 0, cf, np.inf), kind="stable")
    pend_high: list = []  # [(bar, level)] پیوت‌سقف‌های تأییدنشکن
    pend_low: list = []

    bos = np.zeros(n, dtype=int)
    choch = np.zeros(n, dtype=int)
    trend = 0
    last_event: Optional[Dict] = None
    ptr = 0

    for t in range(n):
        # 1) پیوت‌هایی که در کندل t تأیید می‌شوند
        while ptr < len(order) and cf[order[ptr]] == t:
            j = order[ptr]
            if hs[j] == 1:
                pend_high.append((int(j), float(lv[j])))
            elif hs[j] == -1:
                pend_low.append((int(j), float(lv[j])))
            ptr += 1

        if t == 0 or np.isnan(c[t]):
            continue

        # آخرین پیوت تأییدنشکن هر سمت
        sh_level = pend_high[-1][1] if pend_high else None
        sl_level = pend_low[-1][1] if pend_low else None

        up_break = sh_level is not None and c[t] > sh_level
        down_break = sl_level is not None and c[t] < sl_level

        if up_break and down_break:
            # هر دو در یک کندل: مخالفِ روندِ جاری اولویت دارد
            if trend == 1:
                up_break = False
            else:
                down_break = False

        if up_break:
            etype = "BOS" if trend == 1 else "CHOCH"
            if etype == "BOS":
                bos[t] = 1
            else:
                choch[t] = 1
            trend = 1
            last_event = {
                "type": etype, "dir": 1, "bar": t, "level": float(sh_level),
                "confirmed_at": t,
            }
            pend_high.pop()  # سطح شکسته‌شده باطل شد
        elif down_break:
            etype = "BOS" if trend == -1 else "CHOCH"
            if etype == "BOS":
                bos[t] = -1
            else:
                choch[t] = -1
            trend = -1
            last_event = {
                "type": etype, "dir": -1, "bar": t, "level": float(sl_level),
                "confirmed_at": t,
            }
            pend_low.pop()

    events = pd.DataFrame({"BOS": bos, "CHOCH": choch}, index=ohlc.index)
    return events, trend, last_event


def causal_structure(
    ohlc: pd.DataFrame, swing_length: int = DEFAULT_SWING_LENGTH
) -> Dict:
    """
    خلاصهٔ ساختار علّی یک تایم‌فریم — هم‌شکل خروجی smc_analyzer.analyze
    تا مقایسهٔ shadow apples-to-apples باشد.

    خروجی:
      available, swing_count, trend (+1/-1/0),
      last_event {type, dir, bar, level} | None,
      structure_dir ('bullish'|'bearish'|'neutral'),
      structure_score (2/-2 برای BOS، 1/-1 برای CHoCH، 0 بدون رویداد),
      nearest_swing_high / nearest_swing_low (آخرین پیوت‌های تأییدشده +
      فاصلهٔ درصدی تا close) — فقط پیوت‌هایی که تا کندل آخر تأیید شده‌اند.
    """
    out: Dict = {"available": False}
    if ohlc is None or len(ohlc) < 2 * swing_length + 2:
        return out
    try:
        swings = swing_highs_lows_causal(ohlc, swing_length)
        events, trend, last_event = bos_choch_causal(ohlc, swings)

        out["available"] = True
        out["swing_count"] = int((swings["HighLow"] != 0).sum())
        out["trend"] = int(trend)
        out["last_event"] = dict(last_event) if last_event else None
        out["confirmed_swings"] = int(
            ((swings["HighLow"] != 0) & (swings["confirmed_at"] < len(swings))).sum()
        )
        out["pending_swings"] = int(
            ((swings["HighLow"] != 0) & (swings["confirmed_at"] >= len(swings))).sum()
        )

        # نگاشت مثل smc_analyzer (آخرین رویداد)
        if last_event is None:
            out["structure_dir"] = "neutral"
            out["structure_score"] = 0
        else:
            d = last_event["dir"]
            if last_event["type"] == "BOS":
                out["structure_dir"] = "bullish" if d == 1 else "bearish"
                out["structure_score"] = 2 if d == 1 else -2
            else:
                out["structure_dir"] = (
                    "bullish_reversal" if d == 1 else "bearish_reversal"
                )
                out["structure_score"] = 1 if d == 1 else -1

        # نزدیک‌ترین پیوت‌های تأییدشده (فقط معلوم‌ها — بدون ری‌پینت)
        try:
            last_close = float(ohlc["close"].iloc[-1])
            known = swings[
                (swings["HighLow"] != 0) & (swings["confirmed_at"] < len(swings))
            ]
            highs = known[known["HighLow"] == 1]
            lows = known[known["HighLow"] == -1]
            if len(highs) > 0:
                sh = float(highs["Level"].iloc[-1])
                out["nearest_swing_high"] = sh
                out["dist_to_swing_high_pct"] = (sh - last_close) / last_close * 100
            if len(lows) > 0:
                sl = float(lows["Level"].iloc[-1])
                out["nearest_swing_low"] = sl
                out["dist_to_swing_low_pct"] = (last_close - sl) / last_close * 100
        except Exception:
            pass

        return out
    except Exception as e:
        logger.debug(f"causal_structure failed: {e}")
        return {"available": False, "error": str(e)[:120]}


def analyze_multi_tf_causal(
    timeframes_data: Dict[str, Optional[pd.DataFrame]],
    swing_length: int = DEFAULT_SWING_LENGTH,
) -> Dict:
    """
    ترکیب چند-تایم‌فریمی ساختار علّی — هم‌وزن و هم‌آستانهٔ
    SMCAnalyzer.analyze_multi_tf (4h وزن 3، 1h وزن 2، 15m وزن 1؛ آستانهٔ ±1.0)
    تا عدد shadow دقیقاً قابل مقایسه با نسخهٔ فعلی باشد.
    """
    result = {
        "4h": {}, "1h": {}, "15m": {},
        "combined_score": 0.0,
        "combined_direction": "neutral",
        "engine": "causal_v0",
    }
    for tf in ["4h", "1h", "15m"]:
        df = timeframes_data.get(tf)
        if df is not None:
            result[tf] = causal_structure(df, swing_length)

    scores, directions = [], []
    for tf, w in [("4h", 3), ("1h", 2), ("15m", 1)]:
        tf_data = result.get(tf, {})
        if tf_data.get("available"):
            scores.append(tf_data.get("structure_score", 0) * w)
            directions.append(tf_data.get("structure_dir", "neutral"))
    if scores:
        weighted = sum(scores) / (3 + 2 + 1)
        result["combined_score"] = weighted
        if weighted > 1.0:
            result["combined_direction"] = "bullish"
        elif weighted < -1.0:
            result["combined_direction"] = "bearish"
    return result


def shadow_diff(old_smc: Dict, causal: Dict) -> Dict:
    """
    مقایسهٔ خروجی قدیم و علّی برای ثبت در shadow log — هیچ تأثیری روی تصمیم ندارد.
    """
    try:
        old_dir = old_smc.get("combined_direction", "neutral")
        new_dir = causal.get("combined_direction", "neutral")
        return {
            "old_direction": old_dir,
            "causal_direction": new_dir,
            "old_score": round(float(old_smc.get("combined_score", 0) or 0), 3),
            "causal_score": round(float(causal.get("combined_score", 0) or 0), 3),
            "diff": old_dir != new_dir,
            "engine": causal.get("engine", "causal_v0"),
        }
    except Exception:
        return None
