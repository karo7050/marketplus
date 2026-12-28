-- ============================================================
-- MarketPlus V2 — Migration 0008
-- SIGNALS LIFECYCLE EXTENSION (pure ADD COLUMN — zero data loss).
-- New statuses (app-level, no CHECK to keep old data valid):
--   WATCH, ACTIVE, NEAR_ENTRY, ENTERED, TP1, TP2, TP3,
--   STOP_HIT, INVALIDATED, EXPIRED, COMPLETED, SETTLED(legacy)
-- Reversible: DOWN documented at bottom.
-- ============================================================

alter table signals add column if not exists exchange text;                 -- source exchange for entry audit
alter table signals add column if not exists entered_at timestamptz;        -- entry actually touched
alter table signals add column if not exists tp1_at timestamptz;
alter table signals add column if not exists tp2_at timestamptz;
alter table signals add column if not exists tp3_at timestamptz;
alter table signals add column if not exists stop_hit_at timestamptz;
alter table signals add column if not exists invalidated_at timestamptz;
alter table signals add column if not exists invalidation_reason text;
alter table signals add column if not exists expires_at timestamptz;        -- signal TTL
alter table signals add column if not exists mfe_pct double precision;      -- max favorable excursion
alter table signals add column if not exists mae_pct double precision;      -- max adverse excursion

-- lifecycle query performance
create index if not exists idx_signals_status_created     on signals(status, created_at desc);
create index if not exists idx_signals_symbol_dir_created on signals(symbol, direction, created_at desc);
create index if not exists idx_signals_settled_result     on signals(result, created_at desc) where result is not null;

-- ============================================================
-- DOWN:
--   drop index if exists idx_signals_status_created,
--     idx_signals_symbol_dir_created, idx_signals_settled_result;
--   alter table signals
--     drop column if exists exchange, drop column if exists entered_at,
--     drop column if exists tp1_at,   drop column if exists tp2_at,
--     drop column if exists tp3_at,   drop column if exists stop_hit_at,
--     drop column if exists invalidated_at,
--     drop column if exists invalidation_reason,
--     drop column if exists expires_at, drop column if exists mfe_pct,
--     drop column if exists mae_pct;
-- ============================================================
