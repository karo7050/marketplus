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
