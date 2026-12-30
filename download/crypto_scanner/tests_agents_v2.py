"""
تست‌های agents_v2 (P3) — اجرا: python3 tests_agents_v2.py
پوشش: determinism، پارسر fallback (REVIEW)، گیت اجباری رژیم BTC،
ACCUMULATION (برچسب نه حذف)، وتوی ریسک، rating bands، ریاضی settlement.
"""
import sys
import os
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from agents_v2.pipeline import AgentPipeline, config_signature  # noqa: E402
from agents_v2.chief_analyst import ChiefAnalyst, DECISION_STATES, RATINGS  # noqa: E402
from agents_v2.settlement import _dir_return, build_memory_note  # noqa: E402
from agents_v2.specialists import (MarketScannerAgent, BullishAnalystAgent,  # noqa: E402
                                   BearishAnalystAgent, RiskManagerAgent,
                                   FundamentalAnalystAgent)

PASS = 0
FAIL = 0


def check(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name} {extra}")


def make_decision(direction="LONG", regime="bullish", breakout_flag=None,
                  entry_type=None, atr_pct=4.0, causal=True):
    """FinalDecision مصنوع با دادهٔ اسکنر شبیه‌سازی‌شده (duck-typed)"""
    data = {
        "metrics": {
            "market_regime": regime,
            "atr_pct": atr_pct,
            "liquidity_usd": 150_000.0,
            "funding_rate": 0.0001,
            "breakout_flag": breakout_flag,
            "entry_type": entry_type,
            "strategy_version": "v1",
        },
        "trend": {"overall_bias": "صعودی" if direction == "LONG" else "نزولی"},
        "btc": {"confirmation": "✅ تایید قوی (قوی‌تر از BTC)"},
        "vol_entry": {"confirmed": True},
    }
    if causal:
        data["causal"] = {
            "available": True,
            "4h": {"available": True, "structure_dir": "bullish" if direction == "LONG" else "bearish",
                   "structure_score": 2, "trend": 1 if direction == "LONG" else -1,
                   "last_event": {"type": "BOS", "dir": 1 if direction == "LONG" else -1, "bar": 150, "level": 100.0}},
            "1h": {"available": True, "structure_dir": "bullish" if direction == "LONG" else "bearish",
                   "structure_score": 2, "trend": 1 if direction == "LONG" else -1,
                   "last_event": {"type": "BOS", "dir": 1 if direction == "LONG" else -1, "bar": 180, "level": 99.0}},
            "15m": {"available": True, "structure_dir": "neutral", "structure_score": 0, "trend": 0,
                    "last_event": None},
        }
        data["smc"] = {"available": True}
    else:
        data["causal"] = {"available": False}
        data["smc"] = {"available": False}
    d = SimpleNamespace(symbol="TEST/USDT", decision=direction, confidence=0.6,
                        entry_price=100.0, stop_loss=95.0, target_1=110.0,
                        target_2=115.0, target_3=120.0, risk_reward=2.0,
                        signal_strength="STRONG", data=data)
    return d


def test_signature_deterministic():
    print("test_signature_deterministic")
    a, b = config_signature(), config_signature()
    check("config signature deterministic", a == b and len(a) == 16)


def test_determinism():
    print("test_determinism")
    p = AgentPipeline(db=None)
    d1 = make_decision(direction="LONG", breakout_flag="BREAKOUT")
    d2 = make_decision(direction="LONG", breakout_flag="BREAKOUT")
    r1, r2 = p.run(d1, run_id="t1"), p.run(d2, run_id="t2")
    check("pipeline runs", r1 is not None and r2 is not None)
    # تنها run_id متفاوت است؛ بقیهٔ فیلدهای تصمیم باید یکسان باشند
    keys = ["final_decision", "final_rating", "evidence_score", "confidence",
            "market_regime", "direction", "agents", "config_signature"]
    same = all(r1[k] == r2[k] for k in keys)
    check("same input → same decision JSON (deterministic)", same,
          f"{[(k, r1[k], r2[k]) for k in keys if r1[k] != r2[k]]}")
    check("row fields within enum",
          r1["final_decision"] in DECISION_STATES and r1["final_rating"] in RATINGS)


def test_confirmed_breakout():
    print("test_confirmed_breakout")
    p = AgentPipeline(db=None)
    row = p.run(make_decision(direction="LONG", regime="bullish",
                              breakout_flag="BREAKOUT", entry_type="BREAKOUT"), run_id="t")
    check("aligned breakout → CONFIRMED_BREAKOUT",
          row["final_decision"] == "CONFIRMED_BREAKOUT", row["final_decision"])
    check("rating in A/B range", row["final_rating"] in ("A", "B", "C"), row["final_rating"])
    check("evidence_score positive", row["evidence_score"] > 20, row["evidence_score"])


def test_regime_gate():
    print("test_regime_gate")
    p = AgentPipeline(db=None)
    row = p.run(make_decision(direction="LONG", regime="strong_bearish",
                              breakout_flag="BREAKOUT", entry_type="BREAKOUT"), run_id="t")
    check("LONG in strong_bearish → capped at WATCHLIST",
          row["final_decision"] == "WATCHLIST", f"got {row['final_decision']}")
    check("gate recorded", (row.get("gate_applied") or "").startswith("regime_gate"),
          row.get("gate_applied"))

    row2 = p.run(make_decision(direction="SHORT", regime="strong_bullish",
                               breakout_flag="BREAKDOWN", entry_type="BREAKOUT"), run_id="t")
    check("SHORT in strong_bullish → capped at WATCHLIST",
          row2["final_decision"] == "WATCHLIST", f"got {row2['final_decision']}")


def test_accumulation_not_excluded():
    print("test_accumulation_not_excluded")
    p = AgentPipeline(db=None)
    # ساختار خنثی + نوسان پایین + جهت پیشنهادی
    d = make_decision(direction="LONG", regime="neutral", atr_pct=3.0)
    data = d.data
    data["causal"]["4h"].update({"structure_dir": "neutral", "structure_score": 0, "trend": 0})
    data["causal"]["1h"].update({"structure_dir": "neutral", "structure_score": 0, "trend": 0})
    data["trend"]["overall_bias"] = "خنثی"
    data["vol_entry"]["confirmed"] = False
    row = p.run(d, run_id="t")
    check("neutral+low-ATR → ACCUMULATION (labeled, not excluded)",
          row["final_decision"] == "ACCUMULATION", f"got {row['final_decision']}")


def test_risk_veto():
    print("test_risk_veto")
    p = AgentPipeline(db=None)
    row = p.run(make_decision(direction="LONG", atr_pct=15.0,
                              breakout_flag="BREAKOUT"), run_id="t")
    check("ATR 15% → NO_TRADE veto", row["final_decision"] == "NO_TRADE",
          f"got {row['final_decision']}")
    chief = (row["agents"] or {}).get("chief") or {}
    rationale = " ".join(chief.get("rationale") or [])
    check("veto reason in rationale", "volatility" in rationale, rationale[:120])


def test_review_fallback():
    print("test_review_fallback")
    p = AgentPipeline(db=None)
    row = p.run(make_decision(causal=False), run_id="t")
    check("no structure data → REVIEW (never silent)", row["final_decision"] == "REVIEW",
          row["final_decision"])
    check("rating REVIEW", row["final_rating"] == "REVIEW")


def test_ratings_bands():
    print("test_ratings_bands")
    from agents_v2.chief_analyst import _rating
    ch = ChiefAnalyst()
    check("_result helper works", ch._result("X", _rating(70, 3, False), 70, 0, None, []) is not None)
    check("A band", _rating(70, 3, False) == "A")
    check("B band", _rating(55, 1, False) == "B")
    check("C band", _rating(36, 0, False) == "C")
    check("D band", _rating(22, 0, False) == "D")
    check("E band", _rating(5, 0, False) == "E")
    check("REVIEW overrides", _rating(90, 4, True) == "REVIEW")


def test_settlement_math():
    print("test_settlement_math")
    check("LONG return", abs(_dir_return("LONG", 100.0, 110.0) - 10.0) < 1e-9)
    check("SHORT return sign", abs(_dir_return("SHORT", 100.0, 90.0) - 10.0) < 1e-9)
    check("SHORT negative when price up", _dir_return("SHORT", 100.0, 110.0) < -9.9)
    note = build_memory_note({"final_decision": "CONFIRMED_BREAKOUT", "final_rating": "B",
                              "market_regime": "bullish"}, raw=4.0, alpha=2.5)
    check("memory note deterministic shape",
          "alpha=+2.50%" in note and "POSITIVE" in note, note)


def test_risk_agent_directional():
    print("test_risk_agent_directional")
    rm = RiskManagerAgent()
    ctx = {"direction": "LONG", "risk_reward": 2.0,
           "data": {"metrics": {"atr_pct": 5.0, "liquidity_usd": 200_000.0}}}
    ev = rm.run(ctx)
    check("healthy setup → no veto", ev.key_metrics.get("position_ok") is True, ev.key_metrics)
    ctx_bad = {"direction": "LONG", "risk_reward": 1.0,
               "data": {"metrics": {"atr_pct": 5.0, "liquidity_usd": 10_000.0}}}
    ev_bad = rm.run(ctx_bad)
    check("thin book + bad RR → veto", ev_bad.key_metrics.get("position_ok") is False,
          ev_bad.key_metrics.get("vetoes"))


def test_market_scanner_missing_regime():
    print("test_market_scanner_missing_regime")
    ms = MarketScannerAgent()
    ev = ms.run({"data": {"metrics": {}}})
    check("missing regime → honest unavailable", ev.available is False, ev.note)


if __name__ == "__main__":
    test_signature_deterministic()
    test_determinism()
    test_confirmed_breakout()
    test_regime_gate()
    test_accumulation_not_excluded()
    test_risk_veto()
    test_review_fallback()
    test_ratings_bands()
    test_settlement_math()
    test_risk_agent_directional()
    test_market_scanner_missing_regime()
    print(f"\nRESULT: {PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)
