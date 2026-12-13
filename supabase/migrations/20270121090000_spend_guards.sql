-- Spending guard: a workspace whose AI spending in the last hour reaches its guard is paused for
-- new work (chats, workflows, custom agents) until an owner or admin presses Resume, or the hour's
-- spending drops. The guard is automatic (5 times the workspace's usual hour, at least $10), a
-- fixed amount an hour, or off (Settings → AI & spending). Owners and admins are told once per pause.
--   hourly_usd  null = automatic, 0 = off, more = dollars an hour
--   resumed_at  only spending after this counts (Resume)
--   tripped_at  when the owners were last told, so they're told once per pause
-- Written and read only by Baba's server.
--
-- Run this once in the Supabase SQL editor. Safe to run again.

create table if not exists public.spend_guards (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  hourly_usd numeric(10, 2) check (hourly_usd is null or hourly_usd = 0 or (hourly_usd >= 1 and hourly_usd <= 10000)),
  resumed_at timestamptz,
  resumed_by uuid references auth.users (id) on delete set null,
  tripped_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

alter table public.spend_guards enable row level security;
-- No policies: only the server (secret key) reads and writes it
revoke all on public.spend_guards from anon, authenticated;
grant select, insert, update, delete on public.spend_guards to service_role;
