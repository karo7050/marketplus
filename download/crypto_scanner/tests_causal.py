"""
تست‌های causal_pivots — ثبات پیشوند (بدون ری‌پینت) + sanity
اجرا:  python3 tests_causal.py
"""
import sys
import numpy as np
import pandas as pd

sys.path.insert(0, __file__.rsplit("/", 1)[0] or ".")

from causal_pivots import (  # noqa: E402
    swing_highs_lows_causal,
    bos_choch_causal,
    causal_structure,
    analyze_multi_tf_causal,
    shadow_diff,
    DEFAULT_SWING_LENGTH,
)

W = DEFAULT_SWING_LENGTH
PASS = 0
FAIL = 0


def check(name: str, cond: bool, extra: str = ""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name} {extra}")


def make_ohlc(close: np.ndarray, seed: int = 7) -> pd.DataFrame:
    """ساخت OHLC مصنوعی حول سری close با نویز کم داخل کندل.
    نکته: هر آرایه از rng جداگانه رسم می‌شود تا prefix اولین k سطر مستقل از
    طول کل سری باشد (برای تست ثبات پیشوند)."""
    rng_h = np.random.default_rng(seed)
    rng_l = np.random.default_rng(seed + 1)
    rng_v = np.random.default_rng(seed + 2)
    n = len(close)
    openp = np.roll(close, 1)
    openp[0] = close[0]
    spread = np.abs(close) * 0.004 + 1e-9
    high = np.maximum(openp, close) + spread * rng_h.uniform(0.2, 1.0, n)
    low = np.minimum(openp, close) - spread * rng_l.uniform(0.2, 1.0, n)
    vol = rng_v.uniform(800, 1200, n)
    return pd.DataFrame(
        {"open": openp, "high": high, "low": low, "close": close, "volume": vol}
    )


def random_walk(n: int, seed: int = 42) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return 100 + np.cumsum(rng.normal(0, 1.0, n))


def test_prefix_stability():
    """هستهٔ تست: ویژگی‌ها روی data[:k] == ویژگی‌ها روی data[:k+m] محدود به ردیف‌های <= k-1-w (پیوت‌ها) و < k (رویدادها/روند)"""
    print("test_prefix_stability")
    n, k, m = 400, 260, 90
    base = make_ohlc(random_walk(n, seed=11), seed=11)
    # پسوند متخاصم: بعد از k فشار نزولی شدید — برچسب‌های قبل نباید تغییر کنند
    tail = base.iloc[:k].copy()
    crash = tail["close"].iloc[-1] * np.linspace(0.97, 0.80, m)
    adv = make_ohlc(np.concatenate([tail["close"].to_numpy(), crash]), seed=11)

    s_prefix = swing_highs_lows_causal(base.iloc[:k], W)
    s_full = swing_highs_lows_causal(adv, W)

    # پیوت‌های کاملاً داخل پیشوند (i <= k-1-w) باید عیناً یکی باشند
    safe = k - 1 - W
    a = s_prefix.iloc[: safe + 1]
    b = s_full.iloc[: safe + 1]
    check(
        "swing labels prefix-stable (rows <= k-1-w)",
        (a["HighLow"].to_numpy() == b["HighLow"].to_numpy()).all()
        and np.allclose(a["Level"].fillna(-1), b["Level"].fillna(-1)),
    )

    # رویدادهای قبل از k باید یکسان باشند (پسوند متخاصم اثری نداشته باشد)
    e_prefix, trend_p, last_p = bos_choch_causal(base.iloc[:k], s_prefix)
    e_full, trend_f, last_f = bos_choch_causal(adv, s_full)
    ep = e_prefix.iloc[:k]
    ef = e_full.iloc[:k]
    check(
        "BOS/CHoCH events prefix-stable (rows < k)",
        (ep["BOS"].to_numpy() == ef["BOS"].to_numpy()).all()
        and (ep["CHOCH"].to_numpy() == ef["CHOCH"].to_numpy()).all(),
    )
    # روند نهایی در لحظهٔ k باید از دو مسیر یکی باشد
    # (trend روی پیشوند = روند پس از پردازش k کندل اول)
    e2, trend_at_k, _ = bos_choch_causal(adv.iloc[:k], s_full.iloc[:k])
    check("trend at time k identical", trend_at_k == trend_p)

    # ساختار خلاصه در لحظه k
    st_pre = causal_structure(base.iloc[:k], W)
    st_cut = causal_structure(adv.iloc[:k], W)
    check(
        "summary structure at k identical under adversarial future",
        st_pre["structure_dir"] == st_cut["structure_dir"]
        and st_pre["structure_score"] == st_cut["structure_score"],
    )


def trending(n: int, start: float, slope: float, osc: float = 5.0) -> np.ndarray:
    """روند با نوسان (موج سینوسی روی شیب) تا پیوت‌های واقعی ساخته شود؛
    سری صرفاً یکنواخت هیچ پیوتی تولید نمی‌کند و رفتار neutral درست است."""
    i = np.arange(n, dtype=float)
    return start + slope * i + osc * np.sin(i / 5.0)


def test_directional_sanity():
    """روند صعودی با شکست → ساختار صعودی؛ نزولی → ساختار نزولی"""
    print("test_directional_sanity")
    up = np.concatenate([trending(50, 100, 0.0), trending(80, 100, 1.5)])
    df = make_ohlc(up, seed=3)
    st = causal_structure(df, W)
    check("uptrend ends bullish", st["structure_dir"] in ("bullish", "bullish_reversal"),
          f"got {st.get('structure_dir')}")
    check("uptrend last event bullish BOS/CHoCH",
          st.get("last_event") is not None and st["last_event"]["dir"] == 1,
          f"got {st.get('last_event')}")

    down = np.concatenate([trending(50, 120, 0.0), trending(80, 120, -1.5)])
    df = make_ohlc(down, seed=4)
    st = causal_structure(df, W)
    check("downtrend ends bearish", st["structure_dir"] in ("bearish", "bearish_reversal"),
          f"got {st.get('structure_dir')}")
    check("downtrend last event bearish",
          st.get("last_event") is not None and st["last_event"]["dir"] == -1,
          f"got {st.get('last_event')}")


def test_choch_detection():
    """صعود تأییدشده → شکست کف = CHoCH نزولی (BOS صعودی قبلش روند را +1 کرده)"""
    print("test_choch_detection")
    # فاز ۱: صعود ملایم با کف‌های محلی → فاز ۲: پایل صعودی تند (BOS صعودی، روند=+1)
    # → فاز ۳: ریزش تند؛ شکست کف وقتی روند +1 است = CHoCH نزولی
    up = np.concatenate([
        trending(90, 80, 0.6),
        trending(25, 80 + 0.6 * 90, 1.6),
        trending(60, 80 + 0.6 * 90 + 1.6 * 25, -1.8),
    ])
    df = make_ohlc(up, seed=5)
    from causal_pivots import bos_choch_causal
    swings = swing_highs_lows_causal(df, W)
    events, trend, last_event = bos_choch_causal(df, swings)
    # فاز ۳ از کندل ۱۱۵ شروع می‌شود؛ باید یک CHOCH نزولی داخل فاز ۳ ثبت شده باشد
    phase3 = events.iloc[115:]
    check("reversal produces bearish CHoCH in drop phase",
          bool((phase3["CHOCH"] == -1).any()),
          f"choch_rows={np.where(phase3['CHOCH'] == -1)[0][:5]} last={last_event}")


def test_tie_handling():
    """دو سقف مساوی در پنجره → فقط اولی پیوت است (deterministic)"""
    print("test_tie_handling")
    closes = np.concatenate([np.linspace(100, 110, 30), [120.0, 120.0], np.linspace(110, 100, 30), np.linspace(100, 95, 20)])
    df = make_ohlc(closes, seed=9)
    # دو کندل مساوی 120 -> فقط اولی پیوت سقف (قانون اکیداً-بزرگ‌تر-از-چپ)
    swings = swing_highs_lows_causal(df, W)
    tops = np.where(swings["HighLow"].to_numpy() == 1)[0]
    levels = [round(float(swings['Level'].iloc[i]), 6) for i in tops]
    check("equal highs -> single pivot (earliest)", len(tops) == 1, f"pivots={len(tops)} levels={levels}")


def test_determinism():
    """دو بار اجرا → خروجی یکسان"""
    print("test_determinism")
    df = make_ohlc(random_walk(300, seed=77), seed=77)
    a = causal_structure(df, W)
    b = causal_structure(df, W)
    check("structure deterministic", a == b)


def test_multi_tf_shape():
    """شکل خروجی multi-TF با وزن‌های 3/2/1 مثل نسخهٔ فعلی"""
    print("test_multi_tf_shape")
    tf = {"4h": make_ohlc(random_walk(200, seed=1), seed=1),
          "1h": make_ohlc(random_walk(200, seed=2), seed=2),
          "15m": make_ohlc(random_walk(200, seed=3), seed=3)}
    out = analyze_multi_tf_causal(tf)
    check("multi-tf has combined fields",
          "combined_score" in out and "combined_direction" in out and out.get("engine") == "causal_v0")
    check("combined in [-2, 2]",
          -2.0 <= out["combined_score"] <= 2.0, f"score={out['combined_score']}")
    d = shadow_diff({"combined_direction": "bullish", "combined_score": 1.5}, out)
    check("shadow_diff shape", d is not None and {"diff", "old_direction", "causal_direction"} <= set(d.keys()))


def test_pending_swings_honest():
    """w کندل آخر نباید پیوت تأییدشده داشته باشند (honest pending)"""
    print("test_pending_swings_honest")
    df = make_ohlc(random_walk(250, seed=21), seed=21)
    swings = swing_highs_lows_causal(df, W)
    idx = np.where(swings["HighLow"].to_numpy() != 0)[0]
    n = len(df)
    ok = all(swings["confirmed_at"].iloc[i] >= i + W and swings["confirmed_at"].iloc[i] < n for i in idx)
    check("all pivots have confirmed_at = i+w (< n)", ok)
    check("no pivots confirmed in future beyond series", all(int(swings["confirmed_at"].iloc[i]) <= n for i in idx))
    st = causal_structure(df, W)
    check("pending_swings counted", st.get("available") and st.get("pending_swings", 0) >= 0)


if __name__ == "__main__":
    test_prefix_stability()
    test_directional_sanity()
    test_choch_detection()
    test_tie_handling()
    test_determinism()
    test_multi_tf_shape()
    test_pending_swings_honest()
    print(f"\nRESULT: {PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)
