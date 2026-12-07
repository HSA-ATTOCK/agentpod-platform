-- Insights and Errors for platform administrators (Admin → Insights, Admin → Errors).
--
-- app_events:   which pages people open in the app (the page's pattern only, e.g. /ask or
--               /workflows/[id], never what's typed in it) and a few app events (e.g. "installed
--               the app"). Kept 180 days. Written and read only by Baba's server.
-- error_events: every error Baba reports (the same ones that are emailed), grouped by kind,
--               with a count, first and last time, and the latest details. Written and read only
--               by Baba's server.
-- insights():   the numbers for the Insights page, worked out in the database.
--
-- Run this once in the Supabase SQL editor. Safe to run again.

-- 1. Page views and app events -------------------------------------------------------------

create table if not exists public.app_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  name text not null check (name ~ '^[a-z0-9_.:-]{1,60}$'),
  page text check (char_length(page) <= 200),
  props jsonb not null default '{}'::jsonb check (pg_column_size(props) <= 2000)
);

create index if not exists app_events_at_idx on public.app_events (at);
create index if not exists app_events_name_at_idx on public.app_events (name, at);
create index if not exists app_events_user_at_idx on public.app_events (user_id, at);

alter table public.app_events enable row level security;
-- No policies: people can't read or write it from the browser; only the server (secret key) can
revoke all on public.app_events from anon, authenticated;

-- 2. Errors, grouped ---------------------------------------------------------------------------

create table if not exists public.error_events (
  fingerprint text primary key check (char_length(fingerprint) <= 200),
  source text not null check (source in ('server', 'browser', 'baba-task')),
  message text not null check (char_length(message) <= 2000),
  location text check (char_length(location) <= 500),
  count integer not null default 1,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  last_details jsonb not null default '{}'::jsonb check (pg_column_size(last_details) <= 20000),
  resolved_at timestamptz
);

create index if not exists error_events_last_seen_idx on public.error_events (last_seen desc);

alter table public.error_events enable row level security;
revoke all on public.error_events from anon, authenticated;

-- Adds one occurrence (a resolved error that happens again is opened again)
create or replace function public.record_error(
  p_fingerprint text,
  p_source text,
  p_message text,
  p_location text,
  p_details jsonb
) returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.error_events (fingerprint, source, message, location, last_details)
  values (left(p_fingerprint, 200), p_source, left(p_message, 2000), left(p_location, 500), coalesce(p_details, '{}'::jsonb))
  on conflict (fingerprint) do update
    set count = public.error_events.count + 1,
        last_seen = now(),
        message = excluded.message,
        location = coalesce(excluded.location, public.error_events.location),
        last_details = excluded.last_details,
        resolved_at = null;
$$;

revoke all on function public.record_error(text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_error(text, text, text, text, jsonb) to service_role;

-- 3. The Insights numbers --------------------------------------------------------------------

create or replace function public.insights(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  days integer := least(greatest(coalesce(p_days, 30), 1), 180);
  since timestamptz := date_trunc('day', now()) - make_interval(days => days - 1);
  result jsonb;
begin
  with
  series as (
    select d::date as day from generate_series(since, date_trunc('day', now()), interval '1 day') as d
  ),
  -- Someone was "active" on a day if they opened the app or ran a task that day
  activity as (
    select user_id, at::date as day from public.app_events where at >= since and user_id is not null
    union
    select created_by, started_at::date from public.tasks where started_at >= since and created_by is not null
  ),
  signups as (
    select created_at::date as day, count(*) as n from auth.users where created_at >= since group by 1
  ),
  task_days as (
    select started_at::date as day,
           count(*) as total,
           count(*) filter (where status = 'succeeded') as succeeded,
           count(*) filter (where status = 'failed') as failed
    from public.tasks where started_at >= since group by 1
  ),
  daily as (
    select s.day,
           (select count(distinct a.user_id) from activity a where a.day = s.day) as active,
           coalesce(g.n, 0) as signups,
           coalesce(t.total, 0) as tasks,
           coalesce(t.succeeded, 0) as succeeded,
           coalesce(t.failed, 0) as failed
    from series s
    left join signups g on g.day = s.day
    left join task_days t on t.day = s.day
  ),
  -- What people use (from the records themselves, so nothing extra has to be tracked)
  features as (
    select 'Chats started' as label, count(*) as n from public.conversations where created_at >= since
    union all select 'Tasks run', count(*) from public.tasks where started_at >= since
    union all select 'Workflow runs', count(*) from public.tasks where started_at >= since and workflow_id is not null
    union all select 'Workflows created', count(*) from public.workflows where created_at >= since
    union all select 'Apps connected', count(*) from public.integrations where created_at >= since
    union all select 'Websites made', count(*) from public.sites where created_at >= since
    union all select 'Memory entries added', count(*) from public.memory_entries where created_at >= since
    union all select 'Documents uploaded', count(*) from public.knowledge_documents where created_at >= since
    union all select 'Custom agents made', count(*) from public.custom_agents where created_at >= since
    union all select 'Team invites sent', count(*) from public.workspace_invites where created_at >= since
    union all select 'Devices with notifications on', count(*) from public.push_subscriptions where created_at >= since
  ),
  pages as (
    select page, count(*) as views, count(distinct user_id) as people
    from public.app_events
    where name = 'page_view' and at >= since and page is not null
    group by page order by views desc limit 15
  ),
  events as (
    select name, count(*) as n, count(distinct user_id) as people
    from public.app_events
    where name <> 'page_view' and at >= since
    group by name order by n desc limit 15
  ),
  -- Of the people who signed up in this period: how many ran a task, and how many came back on a later day
  cohort as (
    select u.id, u.created_at::date as joined from auth.users u where u.created_at >= since
  ),
  funnel as (
    select count(*) as signed_up,
           count(*) filter (where exists (select 1 from public.tasks t where t.created_by = c.id)) as first_task,
           count(*) filter (where exists (
             select 1 from activity a where a.user_id = c.id and a.day > c.joined
           )) as came_back
    from cohort c
  ),
  app_usage as (
    select count(distinct user_id) filter (where (props ->> 'standalone')::boolean) as installed_app_users,
           count(distinct user_id) filter (where (props ->> 'mobile')::boolean) as phone_users,
           count(distinct user_id) as tracked_users
    from public.app_events where name = 'page_view' and at >= since
  )
  select jsonb_build_object(
    'days', days,
    'since', since,
    'daily', (select coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]'::jsonb) from daily d),
    'active_users', (select count(distinct user_id) from activity),
    'active_last_7', (select count(distinct user_id) from activity where day > (now() - interval '7 days')::date),
    'active_today', (select count(distinct user_id) from activity where day = now()::date),
    'features', (select coalesce(jsonb_agg(to_jsonb(f) order by f.n desc), '[]'::jsonb) from features f),
    'pages', (select coalesce(jsonb_agg(to_jsonb(p) order by p.views desc), '[]'::jsonb) from pages p),
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.n desc), '[]'::jsonb) from events e),
    'funnel', (select to_jsonb(f) from funnel f),
    'app_usage', (select to_jsonb(a) from app_usage a)
  ) into result;
  return result;
end;
$$;

revoke all on function public.insights(integer) from public, anon, authenticated;
grant execute on function public.insights(integer) to service_role;

-- Page views older than 180 days are deleted (called now and then by the server)
create or replace function public.prune_app_events() returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.app_events where at < now() - interval '180 days';
$$;

revoke all on function public.prune_app_events() from public, anon, authenticated;
grant execute on function public.prune_app_events() to service_role;
