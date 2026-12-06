-- A service's app setup (google_app, slack_app, hubspot_app, ...: the workspace's own Client ID and secret)
-- is configuration, not a connection: it doesn't count towards the plan's connection limit.
create or replace function private.enforce_integration_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare quota int;
begin
  if new.provider like '%\_app' then return new; end if;
  quota := private.plan_quota(new.workspace_id, 'integrations');
  if quota is not null and (select count(*) from public.integrations i where i.workspace_id = new.workspace_id and i.provider not like '%\_app') >= quota then
    raise exception 'Your plan allows % connections. Remove one or ask an administrator to upgrade the plan.', quota using errcode = 'P0001';
  end if;
  return new;
end;
$$;
