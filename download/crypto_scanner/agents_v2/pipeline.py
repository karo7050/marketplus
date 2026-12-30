"""
پایپلاین agents_v2 — اجرای شش ایجنت + Chief Analyst + ساخت ردیف agent_runs

Traceability کامل (الگوی AgentState در TradingAgents): هر اجرا شواهد هر ۶
ایجنت + دلیل‌های Chief + امضا + رژیم را در یک ردیف JSONB ذخیره می‌کند.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Dict, List, Optional

from agents_v2.base import AgentEvidence, build_ctx
from agents_v2.chief_analyst import WEIGHTS, THRESH_CONFIRMED_BREAKOUT, THRESH_RETEST, \
    THRESH_EARLY, THRESH_WATCHLIST, ACCUM_MAX_ATR
from agents_v2.specialists import SPECIALIST_AGENTS, MarketScannerAgent

CONFIG_VERSION = "agents_v2_p3"
# مهاجرت‌های ثابت پیکربندی — تغییر هرکدام = امضای جدید + نیازمند تأیید ادمین
_CONFIG_OBJ = {
    "version": CONFIG_VERSION,
    "weights": WEIGHTS,
    "thresholds": {
        "confirmed_breakout": THRESH_CONFIRMED_BREAKOUT,
        "retest": THRESH_RETEST,
        "early": THRESH_EARLY,
        "watchlist": THRESH_WATCHLIST,
        "accum_max_atr": ACCUM_MAX_ATR,
    },
}


def config_signature() -> str:
    """hash پایدار پیکربندی (deterministic)"""
    blob = json.dumps(_CONFIG_OBJ, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()[:16]


class AgentPipeline:
    def __init__(self, db=None):
        self.db = db
        self.signature = config_signature()
        self.chief = __import__("agents_v2.chief_analyst", fromlist=["ChiefAnalyst"]).ChiefAnalyst()

    def run(self, decision, coin: Optional[Dict] = None, run_id: str = "") -> Optional[Dict]:
        """
        ورودی: FinalDecision اسکنر (پس از scan_coin) + اطلاعات کوین
        خروجی: dict قابل insert در agent_runs — یا None در خطای غیرقابل‌بازسازی
        هرگز exception نمی‌دهد (fail-open، مثل بقیهٔ مسیرهای کمکی اسکنر)
        """
        try:
            ctx = build_ctx(decision, coin=coin, db=self.db)
            if not ctx["symbol"]:
                return None

            ev: Dict[str, AgentEvidence] = {}
            for agent in SPECIALIST_AGENTS:
                try:
                    ev[agent.NAME] = agent.run(ctx)
                except Exception as e:
                    ev[agent.NAME] = AgentEvidence(
                        name=agent.NAME, role="analyst", score=0.0, available=False,
                        note=f"agent exception → neutral: {str(e)[:100]}")

            chief = self.chief.decide(ev, ctx)

            market_scanner = ev.get("market_scanner")
            regime = (market_scanner.key_metrics or {}).get("regime") if market_scanner else None
            metrics = (getattr(decision, "data", {}) or {}).get("metrics") or {}

            row = {
                "run_id": run_id or f"manual-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}",
                "symbol": ctx["symbol"],
                "direction": ctx["direction"],
                "created_at": datetime.now(timezone.utc).isoformat(),
                "config_signature": self.signature,
                "market_regime": regime,
                "btc_trend": regime,
                "agents": {name: e.to_dict() for name, e in ev.items()},
                "debate": [],   # بحث شمارنده‌دار رزرو v2 (محدود به ۳ دور در طراحی)
                "final_decision": chief["final_decision"],
                "final_rating": chief["final_rating"],
                "evidence_score": chief["evidence_score"],
                "confidence": chief["confidence"],
                "status": "PENDING",
                "entry_price": ctx["entry_price"] or None,
                "stop_loss": ctx["stop_loss"] or None,
                "target_1": ctx["target_1"] or None,
                "rationale": chief["rationale"],
                "gate_applied": chief["gate_applied"],
                "strategy_version": metrics.get("strategy_version") or "v1",
            }
            # traceability کامل: rationale/gate Chief داخل JSONB شواهد هم ذخیره می‌شود
            row["agents"]["chief"] = {
                "rationale": chief["rationale"],
                "gate_applied": chief["gate_applied"],
                "strategy_version": row["strategy_version"],
                "weights": WEIGHTS,
            }
            return row
        except Exception as e:
            # پارسر deterministic — هرگز خاموش نمی‌ماند: خطا لاگ و None
            try:
                import logging
                logging.getLogger(__name__).warning(f"agent pipeline failed: {e}")
            except Exception:
                pass
            return None

    def insert_row(self, row: Dict) -> Optional[int]:
        """ذخیره در agent_runs (مهاجرت 0012) — fail-open.
        rationale/gate/strategy_version به‌صورت top-level در جدول نیستند؛
        داخل agents JSONB (blob Chief) حفظ شده‌اند."""
        if self.db is None or not getattr(self.db, "enabled", False):
            return None
        payload = {k: v for k, v in row.items()
                   if k not in ("rationale", "gate_applied", "strategy_version")}
        payload.setdefault("memory_note", None)
        try:
            return self.db.insert_agent_run(payload)
        except Exception:
            return None
