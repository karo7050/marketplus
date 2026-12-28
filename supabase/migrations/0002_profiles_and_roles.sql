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
