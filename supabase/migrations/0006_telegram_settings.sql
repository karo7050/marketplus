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
