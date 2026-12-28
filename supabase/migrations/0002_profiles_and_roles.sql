-- ============================================================
-- MarketPlus V2 — Migration 0002
-- PROFILES & ROLES (Foundation for Supabase Auth — wired in Phase 3)
-- User roles: ADMIN (user mgmt, settings, monitoring) / USER.
-- Reversible: DOWN documented at bottom. No existing data touched.
-- ============================================================

-- ---------- helper: is current user an ADMIN? ----------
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

-- ---------- PROFILES ----------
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

drop policy if exists "profiles self select"    on profiles;
drop policy if exists "profiles self update"    on profiles;
drop policy if exists "profiles admin all"      on profiles;

create policy "profiles self select" on profiles
  for select to authenticated using (id = auth.uid());
create policy "profiles self update" on profiles
  for update to authenticated using (id = auth.uid())
  with check (id = auth.uid() and role = (select role from profiles p where p.id = auth.uid()));
create policy "profiles admin all" on profiles
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- self-insert safety (first login): a user may create only own row with role USER
drop policy if exists "profiles self insert" on profiles;
create policy "profiles self insert" on profiles
  for insert to authenticated with check (id = auth.uid() and role = 'USER');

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

-- trigger updated_at on profiles
drop trigger if exists trg_profiles_touch on profiles;
create trigger trg_profiles_touch
  before update on profiles
  for each row execute procedure public.touch_updated_at();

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
-- ============================================================
