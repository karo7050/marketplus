-- ============================================================
-- MarketPlus V2 — Migration 0010
-- PERFORMANCE INDEXES (query acceleration only — no data change).
-- Targets the queries the dashboard actually runs today:
--   - performance endpoint: signals where result in (WIN, LOSS)
--   - news list ordered by published/created
--   - per-symbol derivatives history
-- Reversible: DOWN = drop the indexes.
-- ============================================================

create index if not exists idx_news_published on news(published_at desc);
create index if not exists idx_news_created_title on news(created_at desc, title text_pattern_ops);
create index if not exists idx_deriv_symbol_created on derivatives(symbol, created_at desc);
create index if not exists idx_scanlog_run on scan_log(run_id);

-- ============================================================
-- DOWN:
--   drop index if exists idx_news_published, idx_news_created_title,
--     idx_deriv_symbol_created, idx_scanlog_run;
-- ============================================================
