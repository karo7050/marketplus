"""
شش ایجنت تخصصی deterministic (P3)

هر ایجنت: ctx → AgentEvidence (score -100..+100؛ مثبت = لانگ‌پسند).
هیچ LLM و هیچ تصادف در کار نیست؛ همهٔ آستانه‌ها ثابت و مستند هستند.

  1. MarketScannerAgent   — رژیم BTC + قدرت نسبی نسبت به BTC (CONTEXT)
  2. BullishAnalystAgent  — شواهد ساختاری/مومنتوم صعودی
  3. BearishAnalystAgent  — شواهد ساختاری/مومنتوم نزولی
  4. FundamentalAnalystAgent — مارکت‌کپ/گردش/فاندینگ/OI (پوزیشن‌گیری جمعیت)
  5. RiskManagerAgent     — وتوهای ریسک (نوسان، نقدینگی، RR) — حق وتو دارد
  6. BacktesterAgent      — تاریخچهٔ واقعی سیگنال‌های همان symbol+direction
"""
from __future__ import annotations

from typing import Dict

from agents_v2.base import AgentEvidence, Bullet, clip_score, safe_get


def _structure_scores(data: Dict) -> Dict:
    """
    استخراج یکنواخت ساختار از دادهٔ اسکنر: causal اگر هست، وگرنه smc (قدیم).
    توجه: analyze_multi_tf / analyze_multi_tf_causal کلید available سطح-بالا
    ندارند — موجودی در سطح هر TF چک می‌شود.
    خروجی: {'4h': dir, '1h': dir, '15m': dir, 'causal_used': bool, 'smc_any': bool,
             'last_event_4h': {...}|None, 'last_event_1h': {...}}
    dir ∈ bullish/bearish/bullish_reversal/bearish_reversal/neutral
    """
    causal = data.get("causal") or {}
    smc = data.get("smc") or {}

    def _any_avail(src):
        return any(bool((src.get(tf) or {}).get("available")) for tf in ("4h", "1h", "15m"))

    out = {"causal_used": False, "smc_any": _any_avail(smc),
           "last_event_4h": None, "last_event_1h": None}
    src, other = causal, smc
    if _any_avail(causal):
        out["causal_used"] = True
    elif _any_avail(smc):
        src, other = smc, causal
    for tf in ("4h", "1h", "15m"):
        tfd = src.get(tf) or {}
        out[tf] = tfd.get("structure_dir", "neutral") if tfd.get("available") else "neutral"
    le4 = (src.get("4h") or {}).get("last_event")
    le1 = (src.get("1h") or {}).get("last_event")
    out["last_event_4h"] = le4
    out["last_event_1h"] = le1
    return out


def _dir_sign(structure_dir: str) -> int:
    """جهت ساختار → علامت: صعودی +1، نزولی -1، خنثی 0"""
    return {
        "bullish": 1, "bullish_reversal": 1,
        "bearish": -1, "bearish_reversal": -1,
    }.get(structure_dir, 0)


class MarketScannerAgent:
    """ایجنت زمینهٔ بازار — رژیم BTC + قدرت نسبی (تحلیل BTC اول متدولوژی مالک)"""
    NAME = "market_scanner"

    # آستانه‌های ثابت رژیم → امتیاز زمینه (مثبت لانگ‌پسند)
    REGIME_SCORES = {
        "strong_bullish": 30, "bullish": 18, "neutral": 0,
        "bearish": -18, "strong_bearish": -30,
        "oversold_bounce": -8,   # BTC اشباع فروش → ریسک ادامه ریزش برای شورت کمتر؛ زمینه دووجهی
        "overbought_dump": 8,
    }

    def run(self, ctx: Dict) -> AgentEvidence:
        data = ctx.get("data") or {}
        metrics = data.get("metrics") or {}
        regime = metrics.get("market_regime") or (safe_get(data, "btc") or {}).get("regime") or "unknown"
        score = self.REGIME_SCORES.get(regime, 0)
        bullets = [Bullet(4, f"BTC regime: {regime} → context {score:+d}")]

        # قدرت نسبی کوین نسبت به BTC (btc_benchmark: confirmation/multiplier)
        btc = data.get("btc") or {}
        conf = str(btc.get("confirmation") or "")
        key = {"regime": regime, "btc_pair_confirmation": conf}
        if "قوی‌تر از BTC" in conf:
            score += 8
            bullets.append(Bullet(2, "Coin stronger than BTC (relative strength +)"))
        elif "ضعیف‌تر از BTC" in conf:
            score -= 8
            bullets.append(Bullet(2, "Coin weaker than BTC (relative strength -)"))

        return AgentEvidence(
            name=self.NAME, role="context", score=clip_score(score),
            bullets=bullets, key_metrics=key,
            available=regime != "unknown",
            note="" if regime != "unknown" else "market_regime missing — honest null",
        )


class BullishAnalystAgent:
    """شواهد صعودی — ساختار علّی اول، سپس روند/مومنتوم/حجم"""
    NAME = "bullish_analyst"

    # وزن هر منبع شاهد (ثابت)
    W_TF4H, W_TF1H, W_TF15M = 25, 15, 10
    W_TREND, W_VOL_ENTRY, W_PA = 20, 10, 10

    def run(self, ctx: Dict) -> AgentEvidence:
        data = ctx.get("data") or {}
        st = _structure_scores(data)
        score, bullets, key = 0.0, [], {"structure_source": "causal" if st["causal_used"] else "smc_v1"}

        if not st["causal_used"] and not st["smc_any"]:
            return AgentEvidence(self.NAME, "analyst", 0,
                                 bullets=[Bullet(5, "No structure data available")],
                                 available=False, note="honest null")

        for tf, w in (("4h", self.W_TF4H), ("1h", self.W_TF1H), ("15m", self.W_TF15M)):
            s = _dir_sign(st.get(tf) or "neutral")
            if s > 0:
                score += w
                bullets.append(Bullet(3, f"{tf} structure bullish (+{w})"))
            elif s < 0:
                score -= w // 2   # ساختار مخالف برای روایت صعودی نیم‌وزن منفی
                bullets.append(Bullet(2, f"{tf} structure bearish ({-(w//2)})"))
        if st.get("last_event_4h") and st["last_event_4h"].get("dir") == 1:
            score += 5
            bullets.append(Bullet(2, f"4h last event: {st['last_event_4h'].get('type')} bullish (+5)"))

        trend = data.get("trend") or {}
        bias = str(trend.get("overall_bias") or "")
        if "صعودی" in bias or bias.lower() == "bullish":
            score += self.W_TREND
            bullets.append(Bullet(3, f"MTF trend alignment bullish (+{self.W_TREND})"))
        elif bias:
            score -= self.W_TREND // 2
            bullets.append(Bullet(2, f"MTF trend not bullish ({-(self.W_TREND//2)})"))

        ve = data.get("vol_entry") or {}
        # volume-confirmation فقط برای روایت هم‌جهت با پیشنهاد شمرده می‌شود
        # تا در تجمیع، شاهد یک‌بار حساب شود (نه دوبار با علامت مخالف)
        if (ve.get("confirmed") or ve.get("volume_confirm")) and ctx.get("direction") == "LONG":
            score += self.W_VOL_ENTRY
            bullets.append(Bullet(2, f"Volume confirms entry (+{self.W_VOL_ENTRY})"))
        key["trend_bias"] = bias
        key["bull_score_raw"] = round(score, 1)
        return AgentEvidence(self.NAME, "analyst", clip_score(score), bullets, key)


class BearishAnalystAgent:
    """شواهد نزولی — قرینهٔ صعودی"""
    NAME = "bearish_analyst"
    W_TF4H, W_TF1H, W_TF15M = 25, 15, 10
    W_TREND, W_VOL_ENTRY = 20, 10

    def run(self, ctx: Dict) -> AgentEvidence:
        data = ctx.get("data") or {}
        st = _structure_scores(data)
        score, bullets, key = 0.0, [], {"structure_source": "causal" if st["causal_used"] else "smc_v1"}

        if not st["causal_used"] and not st["smc_any"]:
            return AgentEvidence(self.NAME, "analyst", 0,
                                 bullets=[Bullet(5, "No structure data available")],
                                 available=False, note="honest null")

        for tf, w in (("4h", self.W_TF4H), ("1h", self.W_TF1H), ("15m", self.W_TF15M)):
            s = _dir_sign(st.get(tf) or "neutral")
            if s < 0:
                score += w
                bullets.append(Bullet(3, f"{tf} structure bearish (+{w})"))
            elif s > 0:
                score -= w // 2
                bullets.append(Bullet(2, f"{tf} structure bullish ({-(w//2)})"))
        if st.get("last_event_4h") and st["last_event_4h"].get("dir") == -1:
            score += 5
            bullets.append(Bullet(2, f"4h last event: {st['last_event_4h'].get('type')} bearish (+5)"))

        trend = data.get("trend") or {}
        bias = str(trend.get("overall_bias") or "")
        if "نزولی" in bias or bias.lower() == "bearish":
            score += self.W_TREND
            bullets.append(Bullet(3, f"MTF trend alignment bearish (+{self.W_TREND})"))
        elif bias:
            score -= self.W_TREND // 2
            bullets.append(Bullet(2, f"MTF trend not bearish ({-(self.W_TREND//2)})"))

        ve = data.get("vol_entry") or {}
        if (ve.get("confirmed") or ve.get("volume_confirm")) and ctx.get("direction") == "SHORT":
            score += self.W_VOL_ENTRY
            bullets.append(Bullet(2, f"Volume confirms entry (+{self.W_VOL_ENTRY})"))
        key["trend_bias"] = bias
        key["bear_score_raw"] = round(score, 1)
        return AgentEvidence(self.NAME, "analyst", clip_score(score), bullets, key)


class FundamentalAnalystAgent:
    """پایه‌های بنیادی قابل‌سنجش: مارکت‌کپ، گردش حجم، پوزیشن‌گیری جمعیت (funding/OI)"""
    NAME = "fundamental_analyst"

    EXTREME_FUNDING = 0.00075   # 0.075% — شلوغی پوزیشن‌ها (contrarian هشدار)
    HIGH_TURNOVER = 0.15        # volume/mcap روزانه ≥ 15%

    def run(self, ctx: Dict) -> AgentEvidence:
        data = ctx.get("data") or {}
        metrics = data.get("metrics") or {}
        coin = ctx.get("coin") or {}
        score, bullets = 0.0, []
        key = {}

        mcap = coin.get("market_cap") or 0
        vol24 = coin.get("volume_24h") or coin.get("total_volume") or 0
        if mcap >= 1_000_000_000:
            score += 8
            bullets.append(Bullet(2, f"Large cap (${mcap/1e9:.1f}B) — stabler liquidity (+8)"))
        elif mcap > 0 and mcap < 200_000_000:
            score -= 8
            bullets.append(Bullet(2, f"Small cap (${mcap/1e6:.0f}M) — fragility (-8)"))
        key["market_cap"] = mcap

        if mcap > 0 and vol24 > 0:
            turnover = vol24 / mcap
            key["turnover_24h"] = round(turnover, 3)
            if turnover >= self.HIGH_TURNOVER:
                bullets.append(Bullet(2, f"High 24h turnover ({turnover*100:.0f}%) — liquid market"))
            else:
                score -= 5
                bullets.append(Bullet(1, f"Low turnover ({turnover*100:.0f}%) — attention risk (-5)"))

        funding = metrics.get("funding_rate")
        if funding is not None:
            key["funding_rate"] = funding
            if funding > self.EXTREME_FUNDING:
                score -= 15   # لانگ‌ها شلوغ → ریسک squeeze؛ شورت‌پسند
                bullets.append(Bullet(3, f"Funding crowded long ({funding*100:.4f}%) → squeeze risk (-15)"))
            elif funding < -self.EXTREME_FUNDING:
                score += 15   # شورت‌ها شلوغ → پتانسیل short-squeeze؛ لانگ‌پسند
                bullets.append(Bullet(3, f"Funding crowded short ({funding*100:.4f}%) → squeeze potential (+15)"))
            else:
                bullets.append(Bullet(1, f"Funding neutral ({funding*100:.4f}%)"))

        oi_chg = metrics.get("oi_change_pct")
        if oi_chg is not None:
            key["oi_change_pct"] = oi_chg
            if oi_chg >= 5:
                bullets.append(Bullet(1, f"OI rising fast (+{oi_chg:.1f}%) — new money entering"))

        return AgentEvidence(self.NAME, "fundamental", clip_score(score), bullets, key,
                             available=bool(mcap or funding is not None),
                             note="" if (mcap or funding is not None) else "no fundamental inputs")


class RiskManagerAgent:
    """حافظ ریسک — حق وتو دارد (نتایج باخت‌های LONG را می‌شناسد)"""
    NAME = "risk_manager"

    ATR_VETO_PCT = 12.0        # نوسان 24h بیش از 12% → وتو
    LIQ_FLOOR_USD = 25_000.0   # عمق ±0.5% کمتر از این → وتو
    MIN_RR = 1.5

    def run(self, ctx: Dict) -> AgentEvidence:
        data = ctx.get("data") or {}
        metrics = data.get("metrics") or {}
        direction = ctx.get("direction")
        score, bullets = 0.0, []
        vetoes = []

        atr_pct = metrics.get("atr_pct")
        if atr_pct is not None and atr_pct > self.ATR_VETO_PCT:
            vetoes.append(f"volatility {atr_pct:.1f}% > {self.ATR_VETO_PCT}%")
        elif atr_pct is not None:
            if atr_pct < 1.5:
                score -= 10
                bullets.append(Bullet(2, f"Very low volatility ({atr_pct:.1f}%) — dead tape (-10)"))
            else:
                bullets.append(Bullet(1, f"Volatility OK ({atr_pct:.1f}%)"))

        liq = metrics.get("liquidity_usd")
        if liq is not None and liq < self.LIQ_FLOOR_USD:
            vetoes.append(f"order book depth ${liq:,.0f} < ${self.LIQ_FLOOR_USD:,.0f}")
        elif liq is not None:
            bullets.append(Bullet(1, f"Order-book depth ${liq:,.0f} (±0.5%)"))

        rr = ctx.get("risk_reward") or 0
        if rr and rr < self.MIN_RR:
            vetoes.append(f"RR {rr:.2f} < {self.MIN_RR}")
        elif rr:
            score += 8
            bullets.append(Bullet(2, f"RR {rr:.2f} acceptable (+8)"))

        # وتی رژیم هارد برای جهت مخالف (گیت نهایی با Chief است — اینجا فقط هشدار)
        regime = metrics.get("market_regime")
        if regime == "strong_bearish" and direction == "LONG":
            score -= 25
            bullets.append(Bullet(4, "LONG into strong_bearish regime (-25)"))
        elif regime == "strong_bullish" and direction == "SHORT":
            score -= 25
            bullets.append(Bullet(4, "SHORT into strong_bullish regime (-25)"))

        key = {"atr_pct": atr_pct, "liquidity_usd": liq, "risk_reward": rr,
               "vetoes": vetoes, "position_ok": not vetoes}
        # امتیاز ریسک برای جهت پیشنهادی: مثبت = ریسک‌پسند برای همان جهت
        if direction == "LONG":
            adj = score
        elif direction == "SHORT":
            adj = -score
        else:
            adj = score * 0.5
        return AgentEvidence(self.NAME, "risk", clip_score(adj), bullets, key,
                             note="; ".join(vetoes))


class BacktesterAgent:
    """تاریخچهٔ واقعی همان symbol+direction از جدول signals (fail-open)"""
    NAME = "backtester"
    MIN_SAMPLE = 5

    def run(self, ctx: Dict) -> AgentEvidence:
        db = ctx.get("db")
        symbol, direction = ctx.get("symbol"), ctx.get("direction")
        if db is None or not getattr(db, "enabled", False) or direction not in ("LONG", "SHORT"):
            return AgentEvidence(self.NAME, "history", 0,
                                 [Bullet(1, "No settled history lookup possible")],
                                 available=False, note="db missing or direction NEUTRAL")
        try:
            res = (
                db._client.table("signals")
                .select("result,return_pct")
                .eq("symbol", symbol)
                .eq("direction", direction)
                .in_("result", ["WIN", "LOSS"])
                .limit(500)
                .execute()
            )
            rows = res.data or []
            n = len(rows)
            key = {"sample": n}
            if n < self.MIN_SAMPLE:
                return AgentEvidence(self.NAME, "history", 0,
                                     [Bullet(1, f"Insufficient history ({n} < {self.MIN_SAMPLE}) — neutral evidence")],
                                     key, available=False, note="insufficient sample")
            wins = sum(1 for r in rows if r.get("result") == "WIN")
            wr = wins / n
            rets = [float(r["return_pct"]) for r in rows if r.get("return_pct") is not None]
            avg_ret = sum(rets) / len(rets) if rets else 0.0
            key.update({"win_rate": round(wr, 3), "avg_return_pct": round(avg_ret, 3)})
            score = clip_score((wr - 0.5) * 100, -40, 40)
            note = ("WR" if wr >= 0.5 else "WR") + f"={wr*100:.0f}% over {n} settled {direction} signals"
            return AgentEvidence(self.NAME, "history", score,
                                 [Bullet(3, note + f" → history score {score:+.0f}")], key)
        except Exception as e:
            return AgentEvidence(self.NAME, "history", 0,
                                 [Bullet(1, f"History lookup failed: {str(e)[:80]}")],
                                 available=False, note="db error — fail-open neutral")


SPECIALIST_AGENTS = [
    MarketScannerAgent(),
    BullishAnalystAgent(),
    BearishAnalystAgent(),
    FundamentalAnalystAgent(),
    RiskManagerAgent(),
    BacktesterAgent(),
]
