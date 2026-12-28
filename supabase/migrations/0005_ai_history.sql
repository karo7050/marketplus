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
