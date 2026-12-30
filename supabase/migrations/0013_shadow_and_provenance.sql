-- ============================================================
-- 0013_shadow_and_provenance.sql  (G1/G2 — additive only)
-- 2026-12-30 · سه ستون صریح، بدون تغییر هیچ جدول موجود:
--
-- 1) signals.smc_shadow  (jsonb) — ثبت shadow ساختار علّی در کنار
--    smartmoneyconcepts فعلی (گزارش حسابرسی C.1). فقط ثبت؛ امتیازدهی
--    فعلی دست‌نخورده تا پایش ۲ هفته‌ای نرخ واگرایی تمام شود.
-- 2) scan_log.notes      (text)  — خلاصه پایش shadow هر اسکن
--    (تعداد diff / کل، درصدها) برای گزارش‌گیری.
-- 3) ohlcv.source        (text)  — منبع هر ردیف کندل تاریخی
--    (binance/okx/gate) — اثبات منشأ داده برای بک‌تست (G1).
-- ============================================================

alter table signals  add column if not exists smc_shadow jsonb;
alter table scan_log add column if not exists notes      text;
alter table ohlcv    add column if not exists source     text;
