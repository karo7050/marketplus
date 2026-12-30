-- ============================================================
-- MarketPlus — Migration 0005
-- WATCHLIST PER-USER SCOPE (safe, additive, non-destructive)
--
-- The dashboard code scopes the watchlist to the signed-in user ONLY
-- when this column exists; before it is applied the shared-list
-- behavior is preserved (graceful degradation, no breakage).
-- Existing rows stay shared (user_id NULL) — nothing is deleted.
-- ============================================================

alter table watchlist
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create index if not exists idx_watchlist_user on watchlist(user_id);

-- DOWN:
--   alter table watchlist drop column if exists user_id;
