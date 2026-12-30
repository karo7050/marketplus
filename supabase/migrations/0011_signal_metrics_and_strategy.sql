-- ============================================================
-- MarketPlus — Migration 0011
-- SIGNAL METRICS + STRATEGY SCAFFOLDING (pure ADD — zero data loss).
-- Fixes: scanner writes adx/atr/rvol/oi/funding/liquidity/regime etc.
--        that previously were silently dropped (schema drift).
-- Adds:  entry_type (EARLY/BREAKOUT/RETEST/PULLBACK/MARKET),
--        strategy_version (links every signal to a strategy config),
--        strategy_versions table + baseline v1 seed row.
-- HOW TO APPLY: Supabase Dashboard > SQL Editor > New query >
--               paste this whole file > Run.
-- Idempotent: safe to run twice. Reversible: DOWN documented below.
-- ============================================================

-- ---------- 1. signal metric columns (written by scanner since Dec) ----------
alter table signals add column if not exists adx            double precision;
alter table signals add column if not exists atr            double precision;
alter table signals add column if not exists atr_pct        double precision;
alter table signals add column if not exists rvol           double precision;
alter table signals add column if not exists oi_change_pct  double precision;
alter table signals add column if not exists funding_rate   double precision;
alter table signals add column if not exists liquidity_usd  double precision;
alter table signals add column if not exists breakout_flag  text;           -- BREAKOUT / BREAKDOWN / null
alter table signals add column if not exists market_regime  text;           -- strong_bullish .. strong_bearish, oversold_bounce, overbought_dump

-- ---------- 2. strategy scaffolding ----------
-- Entry classification so EARLY / BREAKOUT / RETEST can be evaluated
-- independently (user strategy requirement #1).
alter table signals add column if not exists entry_type text;              -- EARLY | BREAKOUT | RETEST | PULLBACK | MARKET
alter table signals add column if not exists strategy_version text default 'v1';

create index if not exists idx_signals_entry_type    on signals(entry_type, created_at desc);
create index if not exists idx_signals_strategy_ver  on signals(strategy_version, created_at desc);

-- ---------- 3. strategy_versions registry ----------
-- Every strategy configuration is versioned. The baseline (v1) freezes
-- the CURRENT production parameters so any future change is compared
-- against it. Production never auto-switches: approval_status gates it.
create table if not exists strategy_versions (
  id                bigserial primary key,
  version           text not null unique,                 -- 'v1', 'v2', ...
  created_at        timestamptz default now(),
  changes_summary   text,                                 -- what changed vs previous
  config            jsonb not null,                       -- full parameter set
  previous_version  text references strategy_versions(version),
  backtest_results  jsonb,                                -- filled by Phase 8
  paper_results     jsonb,                                -- filled by Phase 8
  approval_status   text default 'PROPOSED'               -- PROPOSED | APPROVED | REJECTED | RETIRED
);

-- Baseline v1 = the exact current production parameters (frozen snapshot).
insert into strategy_versions (version, changes_summary, config, approval_status)
values (
  'v1',
  'Baseline: current production scanner parameters (pre-V2). Frozen 2026-12-30 from audit.',
  '{
    "timeframes": ["1d", "4h", "1h", "15m"],
    "score_diff_min": 5,
    "confidence_formula": "min(score/80+0.2, 1.0)",
    "atr_stop_multiplier": 2.5,
    "atr_target_multiplier": 5.0,
    "rr_gate": 2.0,
    "rsi_filters": {"short_x": 0.2, "short_below": 25, "short_zero_below": 20, "long_x": 0.2, "long_above": 75, "long_zero_above": 80},
    "prefilter": {"min_volume_24h_usd": 5000000, "atr_pct_min": 1.0, "atr_pct_max": 15.0, "ob_depth_min_usd": 100000},
    "dedup_window_minutes": 90,
    "exchange_priority": ["bybit", "okx", "gate", "mexc", "kucoin"],
    "top_long": 5,
    "top_short": 5,
    "baseline_metrics": {"win_rate": 0.409, "avg_return_pct": -0.142, "profit_factor": 0.91, "long_wr": 0.297, "short_wr": 0.529, "sample": 215}
  }'::jsonb,
  'APPROVED'
)
on conflict (version) do nothing;

alter table strategy_versions enable row level security;
drop policy if exists "Public read strategy_versions" on strategy_versions;
create policy "Public read strategy_versions" on strategy_versions for select using (true);

grant all on strategy_versions to service_role;
grant select on strategy_versions to anon, authenticated;

-- ============================================================
-- DOWN (rollback, in order):
--   drop table if exists strategy_versions cascade;
--   drop index if exists idx_signals_entry_type, idx_signals_strategy_ver;
--   alter table signals
--     drop column if exists adx, drop column if exists atr,
--     drop column if exists atr_pct, drop column if exists rvol,
--     drop column if exists oi_change_pct, drop column if exists funding_rate,
--     drop column if exists liquidity_usd, drop column if exists breakout_flag,
--     drop column if exists market_regime, drop column if exists entry_type,
--     drop column if exists strategy_version;
-- ============================================================
