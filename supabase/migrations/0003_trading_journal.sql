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
