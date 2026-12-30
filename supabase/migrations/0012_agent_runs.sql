-- ============================================================
-- 0012_agent_runs.sql  (P3 — Agent Intelligence, additive only)
-- 2026-12-30 · مصوب مالک: اجرای نقشه P3→P4→P5 پس از تأیید فاز تحقیق
--
-- طراحی از الگوی TradingAgents (tag v0.7.1, Apache-2.0) — C.9 گزارش
-- حسابرسی گیت‌هاب: state machine، artifact کامل هر تصمیم، پارسر
-- deterministic، حافظه pending→settled با alpha نسبت به بنچمارک.
--
-- جدول فیزیکی: agent_runs (serialization کامل هر اجرای پایپلاین)
-- نما (view): chief_analyst_decisions — ستون‌های تصمیم برای داشبورد/REST
--   (بدون تکرار داده؛ security_invoker=true تا RLS جدول پایه اعمال شود)
-- ============================================================

create table if not exists agent_runs (
  id                        bigserial primary key,
  run_id                    text not null,               -- scan-... یا manual-...
  symbol                    text not null,               -- مثل BTC/USDT
  direction                 text,                        -- پیشنهاد لِین: LONG | SHORT | NEUTRAL
  created_at                timestamptz default now(),
  config_signature          text,                        -- hash پیکربندی agents_v2 (تغییر پارامترها = تغییر امضا)
  market_regime             text,                        -- رژیم BTC لحظه تصمیم (گیت اجباری)
  btc_trend                 text,
  agents                    jsonb,                       -- خروجی ساختاریافته هر ۶ ایجنت (شواهد + وزن + امتیاز)
  debate                    jsonb,                       -- ردهای بحث شمارنده‌دار (محدود؛ رزرو v2)
  final_decision            text,                        -- EARLY | CONFIRMED_BREAKOUT | RETEST_ENTRY | WATCHLIST | ACCUMULATION | NO_TRADE | REVIEW
  final_rating              text,                        -- A | B | C | D | E | REVIEW
  evidence_score            double precision,            -- شواهد وزنی تجمیعی -100..+100 نسبت به جهت پیشنهادی
  confidence                double precision,
  signal_id                 bigint,                      -- اتصال اختیاری به signals.id
  status                    text default 'PENDING',      -- PENDING | SETTLED | REVIEW
  entry_price               double precision,
  stop_loss                 double precision,
  target_1                  double precision,
  resolved_at               timestamptz,
  holding_days              integer,
  outcome_raw_return_pct    double precision,            -- بازده خام از entry تا تسویه
  outcome_btc_return_pct    double precision,            -- بازده BTC در همان پنجره
  outcome_alpha_pct         double precision,            -- خام منهای بنچمارک (آموزش حافظه)
  memory_note               text                         -- درس deterministic برای تزریق به تصمیم‌های بعدی
);

create index if not exists idx_agent_runs_symbol   on agent_runs(symbol, created_at desc);
create index if not exists idx_agent_runs_status   on agent_runs(status, created_at desc);
create index if not exists idx_agent_runs_decision on agent_runs(final_decision, created_at desc);

-- نمای تصمیم‌های Chief Analyst (P4) — بدون تکرار داده
drop view if exists chief_analyst_decisions;
create view chief_analyst_decisions as
  select id, run_id, symbol, direction, created_at, config_signature,
         market_regime, btc_trend, final_decision, final_rating,
         evidence_score, confidence, signal_id, status,
         entry_price, stop_loss, target_1, resolved_at, holding_days,
         outcome_raw_return_pct, outcome_btc_return_pct, outcome_alpha_pct,
         memory_note
  from agent_runs;
-- PG15+: RLS جدول پایه از دید view-owner دور نمی‌ماند
alter view chief_analyst_decisions set (security_invoker = true);

-- RLS: خواندن عمومی، نوشتن فقط service key (مثل بقیه جداول)
alter table agent_runs enable row level security;
drop policy if exists "Public read agent_runs" on agent_runs;
create policy "Public read agent_runs" on agent_runs for select using (true);

grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select on chief_analyst_decisions to anon, authenticated, service_role;
