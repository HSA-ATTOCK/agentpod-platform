-- Notification extras (Settings → Notifications):
--   1. Quiet hours: a daily window when Baba doesn't send phone / computer notifications.
--      One setting per person (it's about their phone, not a workspace), saved on their profile.
--   2. Weekly digest: an email every Monday morning with the week's tasks, spending, approvals
--      waiting and workflow runs. Off by default, per person and workspace. Only the server writes.

-- 1. Quiet hours ---------------------------------------------------------------
alter table public.profiles
  add column if not exists quiet_hours jsonb
  check (
    quiet_hours is null
    or (
      jsonb_typeof(quiet_hours) = 'object'
      and pg_column_size(quiet_hours) < 512
      and coalesce(quiet_hours ->> 'from', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      and coalesce(quiet_hours ->> 'to', '') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    )
  );

-- People can change their own quiet hours (the "profiles: update self" policy limits it to their own row)
grant update (quiet_hours) on public.profiles to authenticated;

-- 2. Weekly digest -------------------------------------------------------------
create table if not exists public.weekly_digests (
  user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  enabled boolean not null default false,
  -- The Monday (local date) of the last week sent, so it goes out once even with several servers
  last_sent_on date,
  updated_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

create index if not exists weekly_digests_due_idx on public.weekly_digests (enabled) where enabled;
create index if not exists weekly_digests_workspace_idx on public.weekly_digests (workspace_id);

alter table public.weekly_digests enable row level security;

drop policy if exists "digests: own read" on public.weekly_digests;
create policy "digests: own read" on public.weekly_digests
  for select to authenticated using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));

drop policy if exists "mfa: two-step verified" on public.weekly_digests;
create policy "mfa: two-step verified" on public.weekly_digests as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

revoke insert, update, delete, truncate on public.weekly_digests from anon, authenticated;
