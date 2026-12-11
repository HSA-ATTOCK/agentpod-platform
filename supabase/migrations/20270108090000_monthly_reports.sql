-- Monthly "what Baba did" report: an email on the 1st of each month (08:00 in the person's own
-- time zone) with the month before in a workspace: tasks, spending, the busiest helpers, files
-- made, websites published, form replies, and how it compares with the month before.
-- Off by default; switched on per person and workspace in Settings → Notifications.
-- Same rules as the weekly digest: people read only their own row; the server writes.

create table if not exists public.monthly_reports (
  user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  enabled boolean not null default false,
  -- The first day of the last month reported on, so it goes out once even with several servers
  last_month date,
  updated_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

create index if not exists monthly_reports_due_idx on public.monthly_reports (enabled) where enabled;
create index if not exists monthly_reports_workspace_idx on public.monthly_reports (workspace_id);

alter table public.monthly_reports enable row level security;

drop policy if exists "monthly reports: own read" on public.monthly_reports;
create policy "monthly reports: own read" on public.monthly_reports
  for select to authenticated using (user_id = (select auth.uid()) and private.is_workspace_member(workspace_id));

drop policy if exists "mfa: two-step verified" on public.monthly_reports;
create policy "mfa: two-step verified" on public.monthly_reports as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

revoke insert, update, delete, truncate on public.monthly_reports from anon, authenticated;
grant select on public.monthly_reports to authenticated;
