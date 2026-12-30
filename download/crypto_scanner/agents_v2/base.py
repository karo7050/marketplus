"""ساختارهای پایهٔ شواهد (evidence) — مشترک بین همهٔ ایجنت‌ها"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional


@dataclass
class Bullet:
    """یک شاهد با وزن نسبی (1-5) — برای traceability کامل هر تصمیم"""
    weight: int
    text: str


@dataclass
class AgentEvidence:
    """خروجی استاندارد هر ایجنت تخصصی"""
    name: str
    role: str                 # context | analyst | risk | history | fundamental
    score: float              # -100..+100 (مثبت = لانگ‌پسند، منفی = شورت‌پسند)
    bullets: List[Bullet] = field(default_factory=list)
    key_metrics: Dict = field(default_factory=dict)
    available: bool = True    # False → داده کافی نبود (honest)
    note: str = ""

    def to_dict(self) -> Dict:
        return {
            "name": self.name,
            "role": self.role,
            "score": round(float(self.score), 2),
            "bullets": [{"weight": b.weight, "text": b.text} for b in self.bullets],
            "key_metrics": _jsonable(self.key_metrics),
            "available": self.available,
            "note": self.note,
        }


def _jsonable(v):
    """تبدیل مقادیر غیر-JSON-safe (numpy و ...) به مقادیر پایه"""
    try:
        import numpy as np
        if isinstance(v, np.integer):
            return int(v)
        if isinstance(v, np.floating):
            return float(v)
        if isinstance(v, np.bool_):
            return bool(v)
        if isinstance(v, np.ndarray):
            return v.tolist()
    except ImportError:
        pass
    if isinstance(v, dict):
        return {k: _jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    return v


def clip_score(x: float, lo: float = -100.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, float(x)))


# Type alias for readability
Evidence = AgentEvidence


def safe_get(d: Optional[Dict], *keys, default=None):
    """دسترسی ایمن به dict تودرتو"""
    cur = d
    for k in keys:
        if not isinstance(cur, dict):
            return default
        cur = cur.get(k)
    return cur if cur is not None else default


def build_ctx(decision, coin: Optional[Dict] = None, db=None) -> Dict:
    """
    ساخت context مشترک از FinalDecision اسکنر.
    decision: duck-typed FinalDecision (symbol/decision/entry_price/.../data)
    coin: اطلاعات CoinGecko (market_cap و ...) — اختیاری
    db: SupabaseDB برای ایجنت history — اختیاری
    """
    data = getattr(decision, "data", {}) or {}
    direction = getattr(decision, "decision", None)
    # Decision enum یا رشته — هر دو پذیرفته می‌شود (deterministic)
    dir_name = getattr(direction, "value", direction) or "NEUTRAL"
    return {
        "symbol": getattr(decision, "symbol", ""),
        "base": (getattr(decision, "symbol", "") or "").replace("/USDT", ""),
        "direction": str(dir_name).upper(),
        "entry_price": float(getattr(decision, "entry_price", 0) or 0),
        "stop_loss": float(getattr(decision, "stop_loss", 0) or 0),
        "target_1": float(getattr(decision, "target_1", 0) or 0),
        "risk_reward": float(getattr(decision, "risk_reward", 0) or 0),
        "confidence": float(getattr(decision, "confidence", 0) or 0),
        "data": data,
        "coin": coin or {},
        "db": db,
    }
