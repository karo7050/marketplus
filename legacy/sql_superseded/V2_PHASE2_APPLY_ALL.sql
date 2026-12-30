-- ============================================================
-- SUPERSEDED (2026-12-30): consolidated bundle of migrations 0001-0009
-- as of rev.2. The CANONICAL migration set is now the numbered files
-- supabase/migrations/0001 ... 0011 (0010 performance indexes and
-- 0011 signal metrics + strategy_versions are NOT in this bundle).
-- For a fresh environment apply the numbered files IN ORDER instead.
-- Kept for historical reference only. Do NOT run on production.
-- ============================================================

-- ============================================================
-- MarketPlus V2 — PHASE 2 CONSOLIDATED APPLY (rev.2, 2026-12-28)
-- FIX: profiles table now created BEFORE is_admin() (42P01 fixed)
-- HOW TO APPLY: Supabase Dashboard > SQL Editor > New query > paste
-- this whole file > Run. Idempotent: safe to run twice (or after a
-- failed run). Does NOT delete or modify any existing row.
-- ============================================================

-- ====================== 0001_baseline_existing_schema.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0001
-- BASELINE: existing 8 tables (idempotent re-create)
-- Purpose: any fresh environment can rebuild the CURRENT state
--          before V2 extensions are applied. NO data is removed.
-- Reversible: DOWN = drop the 8 tables (documented at bottom).
-- ============================================================
create extension if not exists "uuid-ossp";

-- ---------- 1. COINS ----------
create table if not exists coins (
  id bigserial primary key,
  symbol text not null unique,
  name text,
  market_cap double precision,
  current_price double precision,
  volume_24h double precision,
  price_change_24h double precision,
  updated_at timestamptz default now()
);
create index if not exists idx_coins_symbol on coins(symbol);
create index if not exists idx_coins_updated on coins(updated_at desc);

-- ---------- 2. OHLCV ----------
create table if not exists ohlcv (
  id bigserial primary key,
  symbol text not null,
  timeframe text not null,
  timestamp bigint not null,
  open double precision,
  high double precision,
  low double precision,
  close double precision,
  volume double precision,
  unique(symbol, timeframe, timestamp)
);
create index if not exists idx_ohlcv_symbol_tf on ohlcv(symbol, timeframe, timestamp desc);

-- ---------- 3. SIGNALS ----------
create table if not exists signals (
  id bigserial primary key,
  symbol text not null,
  direction text not null check (direction in ('LONG','SHORT','NEUTRAL')),
  entry_price double precision,
  stop_loss double precision,
  target_1 double precision,
  target_2 double precision,
  target_3 double precision,
  risk_reward double precision,
  confidence double precision default 0,
  signal_strength text,
  long_score double precision default 0,
  short_score double precision default 0,
  rsi_1h double precision,
  rsi_4h double precision,
  reasons_pro text,
  reasons_con text,
  brain_reasoning text,
  status text default 'ACTIVE',
  result text,
  return_pct double precision,
  created_at timestamptz default now(),
  settled_at timestamptz
);
create index if not exists idx_signals_symbol on signals(symbol);
create index if not exists idx_signals_created on signals(created_at desc);
create index if not exists idx_signals_status on signals(status);
create index if not exists idx_signals_direction on signals(direction);

-- ---------- 4. NEWS ----------
create table if not exists news (
  id bigserial primary key,
  title text not null,
  title_fa text,
  source text,
  link text,
  direction text,
  impact text,
  sentiment text,
  keywords text,
  published_at timestamptz,
  created_at timestamptz default now()
);
create index if not exists idx_news_created on news(created_at desc);
create index if not exists idx_news_direction on news(direction);
create index if not exists idx_news_impact on news(impact);

-- ---------- 5. DERIVATIVES ----------
create table if not exists derivatives (
  id bigserial primary key,
  symbol text not null,
  oi_value double precision,
  oi_change_pct double precision,
  funding_rate double precision,
  predicted_funding double precision,
  long_ratio double precision,
  short_ratio double precision,
  long_liquidations double precision,
  short_liquidations double precision,
  buy_volume double precision,
  sell_volume double precision,
  buy_pct double precision,
  created_at timestamptz default now()
);
create index if not exists idx_deriv_symbol on derivatives(symbol);
create index if not exists idx_deriv_created on derivatives(created_at desc);

-- ---------- 6. PERFORMANCE ----------
create table if not exists performance (
  id bigserial primary key,
  date text not null unique,
  total_signals integer default 0,
  winning_signals integer default 0,
  losing_signals integer default 0,
  win_rate double precision default 0,
  avg_win double precision default 0,
  avg_loss double precision default 0,
  profit_factor double precision default 0,
  max_drawdown double precision default 0
);

-- ---------- 7. WATCHLIST ----------
create table if not exists watchlist (
  id bigserial primary key,
  symbol text not null unique,
  direction text,
  entry_price double precision,
  stop_loss double precision,
  targets text,
  status text default 'WATCHING',
  added_at timestamptz default now(),
  last_update timestamptz default now()
);
create index if not exists idx_watchlist_status on watchlist(status);

-- ---------- 8. SCAN_LOG ----------
create table if not exists scan_log (
  id bigserial primary key,
  run_id text not null,
  started_at timestamptz default now(),
  finished_at timestamptz,
  total_coins integer default 0,
  longs integer default 0,
  shorts integer default 0,
  status text default 'RUNNING',
  error text
);
create index if not exists idx_scanlog_started on scan_log(started_at desc);

-- ---------- RLS (same as production today) ----------
alter table coins       enable row level security;
alter table ohlcv       enable row level security;
alter table signals     enable row level security;
alter table news        enable row level security;
alter table derivatives enable row level security;
alter table performance enable row level security;
alter table watchlist   enable row level security;
alter table scan_log    enable row level security;

drop policy if exists "Public read coins"       on coins;
drop policy if exists "Public read ohlcv"       on ohlcv;
drop policy if exists "Public read signals"     on signals;
drop policy if exists "Public read news"        on news;
drop policy if exists "Public read derivatives" on derivatives;
drop policy if exists "Public read performance" on performance;
drop policy if exists "Public read watchlist"   on watchlist;
drop policy if exists "Public read scan_log"    on scan_log;

create policy "Public read coins"       on coins       for select using (true);
create policy "Public read ohlcv"       on ohlcv       for select using (true);
create policy "Public read signals"     on signals     for select using (true);
create policy "Public read news"        on news        for select using (true);
create policy "Public read derivatives" on derivatives for select using (true);
create policy "Public read performance" on performance for select using (true);
create policy "Public read watchlist"   on watchlist   for select using (true);
create policy "Public read scan_log"    on scan_log    for select using (true);

-- ---------- PRIVILEGES (service key needs them; RLS not enough) ----------
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select on all tables in schema public to anon, authenticated;
alter default privileges in schema public grant all  on tables    to service_role;
alter default privileges in schema public grant all  on sequences to service_role;
alter default privileges in schema public grant select on tables  to anon, authenticated;

-- ============================================================
-- DOWN (reversible — never run in production unless full reset):
--   drop table if exists scan_log, watchlist, performance,
--     derivatives, news, signals, ohlcv, coins cascade;
-- ============================================================


-- ====================== 0002_profiles_and_roles.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0002 (rev.2)
-- PROFILES & ROLES (Foundation for Supabase Auth — wired in Phase 3)
--
-- rev.2 fixes (2026-12-28):
--   1. profiles TABLE is created BEFORE is_admin() — PostgreSQL
--      validates LANGUAGE SQL function bodies at creation time,
--      so the helper must come after its table (42P01 fix).
--   2. "self update" policy no longer uses a recursive subquery
--      on the same table (infinite-recursion risk); role escalation
--      is now blocked by a BEFORE trigger instead.
-- User roles: ADMIN / USER. Reversible: DOWN at bottom.
-- ============================================================

-- ---------- PROFILES (first — helpers below depend on it) ----------
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'USER' check (role in ('ADMIN','USER')),
  display_name text,
  telegram_user_id text unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_profiles_role on profiles(role);

alter table profiles enable row level security;

-- ---------- helper: is current user an ADMIN? ----------
-- (security definer => reads profiles as owner, no RLS recursion)
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role = 'ADMIN' and is_active
  );
$$;

-- ---------- helper: touch updated_at (reused by later migrations) ----------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------- helper: block self-promotion to ADMIN ----------
-- Users may edit their own profile row, but NEVER their role.
-- Role changes are allowed only for: ADMIN sessions, or
-- no-JWT contexts (service_role backend / SQL Editor).
create or replace function public.guard_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is distinct from old.role then
    if auth.uid() is not null and not public.is_admin() then
      raise exception 'ROLE_CHANGES_REQUIRE_ADMIN';
    end if;
  end if;
  return new;
end;
$$;

-- ---------- RLS policies ----------
drop policy if exists "profiles self select"  on profiles;
drop policy if exists "profiles self insert"  on profiles;
drop policy if exists "profiles self update"  on profiles;
drop policy if exists "profiles admin all"    on profiles;

create policy "profiles self select" on profiles
  for select to authenticated using (id = auth.uid());
create policy "profiles self insert" on profiles
  for insert to authenticated with check (id = auth.uid() and role = 'USER');
create policy "profiles self update" on profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "profiles admin all" on profiles
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------- auto-create profile on signup ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', new.email)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ---------- triggers ----------
drop trigger if exists trg_profiles_touch on profiles;
create trigger trg_profiles_touch
  before update on profiles
  for each row execute procedure public.touch_updated_at();

drop trigger if exists trg_profiles_guard_role on profiles;
create trigger trg_profiles_guard_role
  before update on profiles
  for each row execute procedure public.guard_profile_role();

-- ---------- PRIVILEGES ----------
grant select, update on profiles to authenticated;
grant all on profiles to service_role;

-- ============================================================
-- DOWN:
--   drop trigger if exists on_auth_user_created on auth.users;
--   drop table if exists profiles cascade;
--   drop function if exists public.is_admin();
--   drop function if exists public.handle_new_user();
--   drop function if exists public.touch_updated_at();
--   drop function if exists public.guard_profile_role();
-- ============================================================


-- ====================== 0003_trading_journal.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0003
-- TRADING JOURNAL (Supabase-backed, per-user, replaces localStorage
-- in Phase 8 with data import — nothing is deleted meanwhile).
-- Multiple exits / partial close / partial TP / SL updates /
-- break-even / trailing are modeled via child exits table.
-- Reversible: DOWN documented at bottom.
-- ============================================================

-- ---------- main trade ----------
create table if not exists trading_journal (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  exchange text,
  direction text not null check (direction in ('LONG','SHORT')),
  status text not null default 'OPEN' check (status in ('OPEN','PARTIAL','CLOSED')),
  entry_price double precision,
  exit_price double precision,          -- weighted average on full close
  stop_loss double precision,
  take_profit double precision,
  position_size_usd double precision,   -- margin
  quantity double precision,
  leverage double precision default 1,
  fees_usd double precision default 0,
  funding_fees_usd double precision default 0,
  risk_amount_usd double precision,
  risk_reward double precision,
  strategy text,
  timeframe text,
  entry_reason text,
  exit_reason text,
  notes text,
  screenshots jsonb not null default '[]'::jsonb,
  realized_pnl_usd double precision,    -- NET of fees + funding
  r_multiple double precision,
  signal_id bigint references signals(id) on delete set null,
  opened_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_journal_user_opened on trading_journal(user_id, opened_at desc);
create index if not exists idx_journal_user_status on trading_journal(user_id, status);
create index if not exists idx_journal_symbol on trading_journal(symbol);

-- ---------- child exits (partial close / multiple TP) ----------
create table if not exists trading_journal_exits (
  id uuid primary key default gen_random_uuid(),
  trade_id uuid not null references trading_journal(id) on delete cascade,
  quantity double precision not null,
  exit_price double precision not null,
  fee_usd double precision default 0,
  funding_fee_usd double precision default 0,
  exit_type text check (exit_type in ('TP1','TP2','TP3','STOP','BREAK_EVEN','TRAILING','MANUAL') or exit_type is null),
  note text,
  exited_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_jexits_trade on trading_journal_exits(trade_id);

-- ---------- RLS: STRICTLY PRIVATE per user ----------
alter table trading_journal        enable row level security;
alter table trading_journal_exits  enable row level security;

drop policy if exists "journal own select"  on trading_journal;
drop policy if exists "journal own insert"  on trading_journal;
drop policy if exists "journal own update"  on trading_journal;
drop policy if exists "journal own delete"  on trading_journal;

create policy "journal own select" on trading_journal
  for select to authenticated using (user_id = auth.uid());
create policy "journal own insert" on trading_journal
  for insert to authenticated with check (user_id = auth.uid());
create policy "journal own update" on trading_journal
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "journal own delete" on trading_journal
  for delete to authenticated using (user_id = auth.uid());

drop policy if exists "jexits own select" on trading_journal_exits;
drop policy if exists "jexits own insert" on trading_journal_exits;
drop policy if exists "jexits own update" on trading_journal_exits;
drop policy if exists "jexits own delete" on trading_journal_exits;

create policy "jexits own select" on trading_journal_exits
  for select to authenticated using (
    exists (select 1 from trading_journal t where t.id = trade_id and t.user_id = auth.uid())
  );
create policy "jexits own insert" on trading_journal_exits
  for insert to authenticated with check (
    exists (select 1 from trading_journal t where t.id = trade_id and t.user_id = auth.uid())
  );
create policy "jexits own update" on trading_journal_exits
  for update to authenticated using (
    exists (select 1 from trading_journal t where t.id = trade_id and t.user_id = auth.uid())
  ) with check (
    exists (select 1 from trading_journal t where t.id = trade_id and t.user_id = auth.uid())
  );
create policy "jexits own delete" on trading_journal_exits
  for delete to authenticated using (
    exists (select 1 from trading_journal t where t.id = trade_id and t.user_id = auth.uid())
  );

drop trigger if exists trg_journal_touch on trading_journal;
create trigger trg_journal_touch
  before update on trading_journal
  for each row execute procedure public.touch_updated_at();

-- ---------- PRIVILEGES: authenticated users only; anon gets NOTHING ----------
grant select, insert, update, delete on trading_journal, trading_journal_exits to authenticated;
grant all on trading_journal, trading_journal_exits to service_role;

-- ============================================================
-- DOWN:
--   drop table if exists trading_journal_exits cascade;
--   drop table if exists trading_journal cascade;
-- ============================================================


-- ====================== 0004_chart_drawings.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0004
-- CHART DRAWINGS (per-user, Supabase-persisted; replaces
-- localStorage in Phase 7 with data import).
-- Coordinates are ALWAYS price/time (never screen pixels).
-- HTF drawings stay visible on LTF because payload stores real
-- unix timestamps + price levels (client renders by time window).
-- Reversible: DOWN documented at bottom.
-- ============================================================

create table if not exists chart_drawings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  timeframe text not null,          -- native TF the drawing was made on: 1W/1D/4H/1H/15m/5m
  drawing_type text not null,       -- HLINE/TREND/RAY/FIB_RETRACE/FIB_EXT/CHANNEL/RECT/LONG_POS/SHORT_POS/TEXT/MEASURE
  payload jsonb not null,           -- {points:[{time,price}], color, thickness, locked, hidden, label, template}
  z_index integer not null default 0,
  template_name text,               -- named drawing template (optional)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_drawings_user_symbol on chart_drawings(user_id, symbol);
create index if not exists idx_drawings_symbol_tf on chart_drawings(symbol, timeframe);

alter table chart_drawings enable row level security;

drop policy if exists "drawings own select" on chart_drawings;
drop policy if exists "drawings own insert" on chart_drawings;
drop policy if exists "drawings own update" on chart_drawings;
drop policy if exists "drawings own delete" on chart_drawings;

create policy "drawings own select" on chart_drawings
  for select to authenticated using (user_id = auth.uid());
create policy "drawings own insert" on chart_drawings
  for insert to authenticated with check (user_id = auth.uid());
create policy "drawings own update" on chart_drawings
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "drawings own delete" on chart_drawings
  for delete to authenticated using (user_id = auth.uid());

drop trigger if exists trg_drawings_touch on chart_drawings;
create trigger trg_drawings_touch
  before update on chart_drawings
  for each row execute procedure public.touch_updated_at();

grant select, insert, update, delete on chart_drawings to authenticated;
grant all on chart_drawings to service_role;

-- ============================================================
-- DOWN: drop table if exists chart_drawings cascade;
-- ============================================================


-- ====================== 0005_ai_history.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0005
-- AI ASSISTANT HISTORY (per-user, private).
-- Answers are stored as JSONB with the mandated 7-part structure:
-- summary / evidence / timeframe / futures / strengths-weaknesses /
-- invalidation / data_timestamp. Evidence references REAL scanner
-- data only — no fabrication at DB level either.
-- Reversible: DOWN documented at bottom.
-- ============================================================

create table if not exists ai_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  question text not null,
  answer jsonb not null,
  signal_id bigint references signals(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_aihist_user_symbol on ai_history(user_id, symbol, created_at desc);

alter table ai_history enable row level security;

drop policy if exists "aihist own select" on ai_history;
drop policy if exists "aihist own insert" on ai_history;
drop policy if exists "aihist own delete" on ai_history;

create policy "aihist own select" on ai_history
  for select to authenticated using (user_id = auth.uid());
create policy "aihist own insert" on ai_history
  for insert to authenticated with check (user_id = auth.uid());
create policy "aihist own delete" on ai_history
  for delete to authenticated using (user_id = auth.uid());

grant select, insert, delete on ai_history to authenticated;
grant all on ai_history to service_role;

-- ============================================================
-- DOWN: drop table if exists ai_history cascade;
-- ============================================================


-- ====================== 0006_telegram_settings.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0006
-- TELEGRAM SETTINGS (per-user identity link + alert preferences).
-- Identity linking happens in Phase 11 with a verification code
-- flow; this migration only provides the secure storage.
-- Reversible: DOWN documented at bottom.
-- ============================================================

create table if not exists telegram_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  telegram_chat_id text,
  telegram_username text,
  verified boolean not null default false,
  verification_code text,
  alert_prefs jsonb not null default '{}'::jsonb,
  -- alert_prefs keys (documented contract):
  --   new_signals, near_entry, tp_sl, invalidation, trend_change,
  --   market_alerts, important_news, daily_report  (true/false each)
  daily_report_hour_tehran smallint default 9,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table telegram_settings enable row level security;

drop policy if exists "tg own select" on telegram_settings;
drop policy if exists "tg own insert" on telegram_settings;
drop policy if exists "tg own update" on telegram_settings;
drop policy if exists "tg own delete" on telegram_settings;

create policy "tg own select" on telegram_settings
  for select to authenticated using (user_id = auth.uid());
create policy "tg own insert" on telegram_settings
  for insert to authenticated with check (user_id = auth.uid());
create policy "tg own update" on telegram_settings
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "tg own delete" on telegram_settings
  for delete to authenticated using (user_id = auth.uid());

drop trigger if exists trg_tg_touch on telegram_settings;
create trigger trg_tg_touch
  before update on telegram_settings
  for each row execute procedure public.touch_updated_at();

grant select, insert, update, delete on telegram_settings to authenticated;
grant all on telegram_settings to service_role;

-- ============================================================
-- DOWN: drop table if exists telegram_settings cascade;
-- ============================================================


-- ====================== 0007_audit_logs.sql ======================
-- ============================================================
-- MarketPlus V2 — Migration 0007
-- AUDIT LOGS (security-relevant actions; insert-only for users,
-- readable by ADMIN only. IP stored as HASH for privacy).
-- Reversible: DOWN documented at bottom.
-- ============================================================

create table if not exists audit_logs (
  id bigserial primary key,
  user_id uuid references auth.users(id) on delete set null,
  action text not null,               -- e.g. 'auth.login', 'watchlist.add', 'journal.import'
  entity_type text,
  entity_id text,
  detail jsonb,
  ip_hash text,                       -- sha256(ip + salt), never raw IP
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_created on audit_logs(created_at desc);
create index if not exists idx_audit_user on audit_logs(user_id);
create index if not exists idx_audit_action on audit_logs(action);

alter table audit_logs enable row level security;

drop policy if exists "audit insert any authed" on audit_logs;
drop policy if exists "audit select admin"      on audit_logs;

create policy "audit insert any authed" on audit_logs
  for insert to authenticated with check (auth.uid() is not null);
create policy "audit select admin" on audit_logs
  for select to authenticated using (public.is_admin());

grant insert on audit_logs to authenticated;
grant all on audit_logs to service_role;

-- ============================================================
-- DOWN: drop table if exists audit_logs cascade;
-- ============================================================


-- ====================== 0008_signals_lifecycle_extension.sql ======================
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


-- ====================== 0009_watchlist_user_scoping.sql ======================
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


-- ====================== 0010_performance_indexes.sql ======================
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
