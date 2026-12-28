-- ============================================================
-- MarketPlus V2 — Migration 0009
-- WATCHLIST USER SCOPING (multi-user ready, behavior-preserving).
-- - adds user_id (nullable): NULL rows = legacy SHARED platform list
-- - replaces global unique(symbol) with:
--     unique(user_id, symbol) where user_id is not null
--     unique(symbol)          where user_id is null  (old invariant)
-- - RLS: public can READ shared rows; users read/write OWN rows.
--   All current Worker traffic uses service_role (bypasses RLS),
--   so EXISTING behavior is unchanged. Zero rows exist today.
-- Reversible: DOWN documented at bottom.
-- ============================================================

alter table watchlist add column if not exists user_id uuid references auth.users(id) on delete cascade;

-- relax the legacy global unique on symbol (safe: table currently empty;
-- drop-then-guard keeps data intact even if rows exist)
alter table watchlist drop constraint if exists watchlist_symbol_key;

create unique index if not exists uq_watchlist_user_symbol
  on watchlist(user_id, symbol) where user_id is not null;
create unique index if not exists uq_watchlist_shared_symbol
  on watchlist(symbol) where user_id is null;

create index if not exists idx_watchlist_user on watchlist(user_id);

-- ---------- RLS ----------
alter table watchlist enable row level security;

drop policy if exists "Public read watchlist"   on watchlist;   -- replaced below (scoped)
drop policy if exists "watchlist read shared"   on watchlist;
drop policy if exists "watchlist read own"      on watchlist;
drop policy if exists "watchlist write own"     on watchlist;
drop policy if exists "watchlist update own"    on watchlist;
drop policy if exists "watchlist delete own"    on watchlist;

create policy "watchlist read shared" on watchlist
  for select to anon, authenticated using (user_id is null);
create policy "watchlist read own" on watchlist
  for select to authenticated using (user_id = auth.uid());
create policy "watchlist write own" on watchlist
  for insert to authenticated with check (user_id = auth.uid());
create policy "watchlist update own" on watchlist
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "watchlist delete own" on watchlist
  for delete to authenticated using (user_id = auth.uid());

-- privileges unchanged: service_role all (from baseline), anon read-only
grant select on watchlist to anon, authenticated;
grant insert, update, delete on watchlist to authenticated;
grant all on watchlist to service_role;

-- ============================================================
-- DOWN:
--   drop index if exists uq_watchlist_user_symbol;
--   drop index if exists uq_watchlist_shared_symbol;
--   alter table watchlist add constraint watchlist_symbol_key unique (symbol);
--   drop policy if exists "watchlist read shared" on watchlist;
--   ... (policies) ...
--   alter table watchlist drop column if exists user_id;
-- ============================================================
