-- Lets the platform admin raise (or lower) the spending cap per conversation for ONE workspace.
--
-- Until now the platform's limit on the cap per conversation came only from the workspace's plan
-- (or the platform default when it has no plan), so raising it for one customer meant raising it
-- for everyone on that plan. A workspace's own setting (Settings → AI & spending) still can't go
-- above this: the lower of the two applies. Empty (null) = use the plan's value, as before.

alter table public.workspace_limits
  add column if not exists task_cap_usd numeric(10, 2)
  check (task_cap_usd is null or (task_cap_usd > 0 and task_cap_usd <= 1000));

comment on column public.workspace_limits.task_cap_usd is
  'Platform override of the spending cap per conversation (USD); null = the plan''s value.';
