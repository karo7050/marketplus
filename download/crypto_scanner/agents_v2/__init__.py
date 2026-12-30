"""
agents_v2 — پایپلاین شش ایجنت deterministic + Chief Analyst (P3)
مصوب مالک 2026-12-30 · طراحی از الگوی TradingAgents v0.7.1 (Apache-2.0) — C.9

قواعد ثابت این بسته:
1) کاملاً deterministic: ورودی یکسان → خروجی JSONB یکسان (بدون LLM، بدون تصادف).
2) هر ایجنت شواهد ساختاریافته می‌دهد: score در [-100, +100] که
   مثبت = حمایت از LONG، منفی = حمایت از SHORT (مستقل از جهت پیشنهادی).
3) Chief Analyst با وزن‌دهی ثابت تجمیع می‌کند؛ گیت رژیم BTC اجباری است
   (متریک market_regime تا امروز ذخیره می‌شد ولی استفاده نمی‌شد — F.3).
4) پارسر deterministic: هر خطا/داده‌ی ناکافی → REVIEW (هرگز Hold خاموش — C.9).
5) ACCUMULATION = برچسب در Watchlist؛ کوین کم‌نوسان هرگز حذف نمی‌شود
   (قانون مالک — D5/D9 فقط گیت کیفیت داده‌اند).
6) هیچ وعدهٔ بهبود WR: rating فقط کیفیت شواهد را نشان می‌دهد، نه پیش‌بینی.
"""

from agents_v2.base import AgentEvidence, Evidence
from agents_v2.pipeline import AgentPipeline

__all__ = ["AgentEvidence", "Evidence", "AgentPipeline"]
