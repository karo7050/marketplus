"""
Chief Analyst (P4) — تجمیع وزنی شواهد + گیت اجباری رژیم BTC + پارسر deterministic

الگوی تصمیم (به‌ترتیب — اولین قاعدهٔ منطبق برنده است؛ کاملاً deterministic):
  0) دادهٔ ساختار در دسترس نیست یا استثنا → REVIEW (هرگز Hold خاموش — C.9)
  1) وتوی RiskManager → NO_TRADE (با ذکر وتو)
  2) رژیم BTC مخالف جهت پیشنهادی → سقف WATCHLIST (گیت اجباری؛ F.3/C.9)
  3) ساختار خنثی + نوسان پایین + شواهد میانه → ACCUMULATION
     (قانون مالک: کوین کم‌نوسان برچسب می‌گیرد و در Watchlist می‌ماند، نه حذف)
  4) breakout_flag BREAKOUT/BREAKDOWN + ساختار علّی هم‌جهت + score بالا
     → CONFIRMED_BREAKOUT
  5) entry_type=RETEST + ساختار هم‌جهت + score → RETEST_ENTRY
  6) CHoCH علّی هم‌جهت در 1h/15m + score → EARLY
  7) score ≥ آستانه → WATCHLIST
  8) در غیر این صورت → NO_TRADE

Rating (کیفیت شواهد، نه پیش‌بینی عملکرد): A ≥65&conf≥3, B ≥55|(≥45&conf≥2),
C ≥35, D ≥20, E <20, REVIEW برای داده ناکافی.
"""
from __future__ import annotations

from typing import Dict, List, Optional

from agents_v2.base import AgentEvidence, safe_get
from agents_v2.specialists import _dir_sign

# وزن‌های تجمیع — ثابت و بخشی از config_signature
# (کالیبراسیون اولیه P3: حداکثر واقع‌بینانهٔ score قوی ≈ 60؛ آستانه‌ها متناسب است)
WEIGHTS = {
    "market_scanner": 0.15,
    "side": 0.40,          # ایجنت هم‌جهت با پیشنهاد (bullish برای LONG)
    "opposite": 0.10,      # ایجنت مخالف (شواهد خلاف جهت، با وزن کم)
    "fundamental_analyst": 0.10,
    "risk_manager": 0.15,
    "backtester": 0.15,
}

# آستانه‌های تصمیم — ثابت (کالیبراسیون اولیه؛ تغییر = امضای جدید + تأیید ادمین)
THRESH_CONFIRMED_BREAKOUT = 35.0
THRESH_RETEST = 32.0
THRESH_EARLY = 28.0
THRESH_WATCHLIST = 15.0
ACCUM_SCORE_BAND = (-30.0, 30.0)
ACCUM_MAX_ATR = 6.0

# گیت اجباری رژیم (از pre_filter.btc_regime)
REGIME_LONG_CAPS = {"bearish": "WATCHLIST", "strong_bearish": "WATCHLIST",
                    "oversold_bounce": "WATCHLIST"}
REGIME_SHORT_CAPS = {"bullish": "WATCHLIST", "strong_bullish": "WATCHLIST",
                     "overbought_dump": "WATCHLIST"}

DECISION_STATES = ["EARLY", "CONFIRMED_BREAKOUT", "RETEST_ENTRY",
                   "WATCHLIST", "ACCUMULATION", "NO_TRADE", "REVIEW"]
RATINGS = ["A", "B", "C", "D", "E", "REVIEW"]


def _aggregate(ev: Dict[str, AgentEvidence], direction: str) -> float:
    """تجمیع وزنی — خروجی: شواهد نسبت به جهت پیشنهادی (-100..+100)"""
    side_name = "bullish_analyst" if direction == "LONG" else "bearish_analyst"
    opp_name = "bearish_analyst" if direction == "LONG" else "bullish_analyst"

    def sc(name):
        e = ev.get(name)
        if e is None or not e.available:
            return 0.0
        return float(e.score)

    total = (
        WEIGHTS["market_scanner"] * sc("market_scanner")
        + WEIGHTS["side"] * sc(side_name)
        - WEIGHTS["opposite"] * sc(opp_name)   # شواهد مخالف وزنِ مخالف می‌گیرد
        + WEIGHTS["fundamental_analyst"] * sc("fundamental_analyst")
        + WEIGHTS["risk_manager"] * sc("risk_manager")
        + WEIGHTS["backtester"] * sc("backtester")
    )
    return max(-100.0, min(100.0, total))


def _confirmations(ev: Dict[str, AgentEvidence], direction: str) -> int:
    """تعداد تأییدهای مستقل هم‌جهت (برای rating)"""
    side_name = "bullish_analyst" if direction == "LONG" else "bearish_analyst"
    n = 0
    for name in ("market_scanner", side_name, "fundamental_analyst", "backtester"):
        e = ev.get(name)
        if e and e.available:
            s = float(e.score)
            if (direction == "LONG" and s > 10) or (direction == "SHORT" and s < -10):
                n += 1
    return n


def _rating(score: float, confirmations: int, review: bool) -> str:
    if review:
        return "REVIEW"
    if score >= 65 and confirmations >= 3:
        return "A"
    if score >= 55 or (score >= 45 and confirmations >= 2):
        return "B"
    if score >= 35:
        return "C"
    if score >= 20:
        return "D"
    return "E"


class ChiefAnalyst:
    NAME = "chief_analyst"

    def decide(self, ev: Dict[str, AgentEvidence], ctx: Dict) -> Dict:
        """
        ورودی: شواهد ایجنت‌ها + ctx (symbol/direction/data)
        خروجی: {'final_decision', 'final_rating', 'evidence_score',
                'confidence', 'gate_applied', 'rationale': [..]}
        هر استثنا → REVIEW (پارسر deterministic با fallback صریح)
        """
        try:
            direction = ctx.get("direction") or "NEUTRAL"
            data = ctx.get("data") or {}
            metrics = data.get("metrics") or {}
            rationale: List[str] = []

            # 0) داده کافی؟ — available در سطح هر TF است (analyze_multi_tf کلید
            # available سطح-بالا ندارد)
            def _has_structure(src):
                return any(bool((src.get(tf) or {}).get("available"))
                           for tf in ("4h", "1h", "15m"))

            smc_ok = _has_structure(data.get("smc") or {})
            causal_ok = _has_structure(data.get("causal") or {})
            if not (smc_ok or causal_ok):
                return self._result("REVIEW", "REVIEW", 0.0, 0.0, None,
                                    ["No structure data available — honest REVIEW"])

            if direction not in ("LONG", "SHORT"):
                return self._result("REVIEW", "REVIEW", 0.0, 0.0, None,
                                    [f"Direction {direction} outside LONG/SHORT — REVIEW"])

            score = _aggregate(ev, direction)
            confs = _confirmations(ev, direction)
            rationale.append(f"weighted evidence vs {direction}: {score:+.1f} (confirmations={confs})")

            # 1) وتوی ریسک
            risk = ev.get("risk_manager")
            vetoes = safe_get(risk.key_metrics if risk else {}, "vetoes", default=[]) or []
            if vetoes:
                rationale.append("risk veto: " + "; ".join(vetoes))
                return self._result("NO_TRADE", _rating(score, confs, False), score, 0.0,
                                    "risk_veto", rationale)

            # 2) گیت اجباری رژیم BTC
            regime = metrics.get("market_regime") or safe_get(
                ev.get("market_scanner").key_metrics if ev.get("market_scanner") else {},
                "regime", default=None)
            cap = None
            if direction == "LONG":
                cap = REGIME_LONG_CAPS.get(regime)
            elif direction == "SHORT":
                cap = REGIME_SHORT_CAPS.get(regime)

            # ساختار علّی (ترجیح) — برای قواعد 3-6
            causal = data.get("causal") or {}
            trend4h = (causal.get("4h") or {}).get("trend", None)
            last_1h = (causal.get("1h") or {}).get("last_event") or {}
            last_15m = (causal.get("15m") or {}).get("last_event") or {}
            dir_sign = 1 if direction == "LONG" else -1

            aligned_4h = trend4h == dir_sign
            aligned_struct = (
                _dir_sign((causal.get("4h") or {}).get("structure_dir", "neutral")) == dir_sign
                or _dir_sign((causal.get("1h") or {}).get("structure_dir", "neutral")) == dir_sign
            )
            choch_aligned = (
                (last_1h.get("type") == "CHOCH" and last_1h.get("dir") == dir_sign)
                or (last_15m.get("type") == "CHOCH" and last_15m.get("dir") == dir_sign)
            )
            breakout_flag = metrics.get("breakout_flag")
            entry_type = metrics.get("entry_type")
            atr_pct = metrics.get("atr_pct")

            # 2b) گیت اعمال می‌شود؟ — تصمیم خام بدون گیت را می‌سازیم سپس کپ می‌کنیم
            raw = None
            if (breakout_flag in ("BREAKOUT", "BREAKDOWN")
                    and aligned_struct and score >= THRESH_CONFIRMED_BREAKOUT):
                raw = "CONFIRMED_BREAKOUT"
                rationale.append(f"breakout_flag={breakout_flag} + aligned causal structure + score≥{THRESH_CONFIRMED_BREAKOUT}")
            elif entry_type == "RETEST" and aligned_struct and score >= THRESH_RETEST:
                raw = "RETEST_ENTRY"
                rationale.append(f"entry_type=RETEST + aligned structure + score≥{THRESH_RETEST}")
            elif choch_aligned and score >= THRESH_EARLY:
                raw = "EARLY"
                rationale.append(f"causal CHoCH aligned on 1h/15m + score≥{THRESH_EARLY}")

            # 3) ACCUMULATION — قانون مالک: برچسب، نه حذف
            structures = [
                (causal.get("4h") or {}).get("structure_dir", "neutral"),
                (causal.get("1h") or {}).get("structure_dir", "neutral"),
            ]
            all_neutral = all(s == "neutral" for s in structures)
            if raw is None and all_neutral and atr_pct is not None \
                    and atr_pct < ACCUM_MAX_ATR \
                    and ACCUM_SCORE_BAND[0] <= score <= ACCUM_SCORE_BAND[1]:
                return self._result("ACCUMULATION", _rating(score, confs, False),
                                    score, self._confidence(score), None,
                                    rationale + [f"neutral structure + ATR {atr_pct:.1f}%<{ACCUM_MAX_ATR}% + mid evidence → ACCUMULATION (stays in watchlist)"])

            if raw:
                if cap:
                    rationale.append(f"REGIME GATE: regime={regime} vs {direction} → capped {raw}→{cap}")
                    return self._result(cap, _rating(score, confs, False), score,
                                        self._confidence(score), f"regime_gate:{regime}",
                                        rationale)
                return self._result(raw, _rating(score, confs, False), score,
                                    self._confidence(score), None, rationale)

            # 7) WATCHLIST / 8) NO_TRADE (گیت رژیم روی WATCHLIST هم اعمال می‌شود)
            if score >= THRESH_WATCHLIST:
                if cap:
                    rationale.append(f"REGIME GATE: regime={regime} vs {direction} → WATCHLIST-only")
                return self._result("WATCHLIST", _rating(score, confs, False), score,
                                    self._confidence(score),
                                    f"regime_gate:{regime}" if cap else None, rationale)
            rationale.append(f"score < {THRESH_WATCHLIST} → NO_TRADE")
            return self._result("NO_TRADE", _rating(score, confs, False), score,
                                0.0, None, rationale)
        except Exception as e:
            return self._result("REVIEW", "REVIEW", 0.0, 0.0, None,
                                [f"parser exception → REVIEW: {str(e)[:120]}"])

    @staticmethod
    def _confidence(score: float) -> float:
        """اعتماد نقشه‌ای خطی از شواهد — 0..1 (تزئینی، مستند در گزارش)"""
        return round(max(0.0, min(1.0, (score + 20) / 120)), 3)

    @staticmethod
    def _result(state, rating, score, confidence, gate, rationale):
        return {
            "final_decision": state,
            "final_rating": rating,
            "evidence_score": round(float(score), 2),
            "confidence": float(confidence),
            "gate_applied": gate,
            "rationale": rationale,
        }
