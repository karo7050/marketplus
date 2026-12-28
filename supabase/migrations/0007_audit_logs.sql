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
