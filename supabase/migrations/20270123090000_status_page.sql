-- Public status page (/status): notices that platform administrators write ("Slow AI replies, we're
-- on it"), and one row a day per part of Baba with how many of the checks (every 5 minutes) passed,
-- for the 30-day history. Written and read only by Baba's server; the page shows no private data.
--   status_notices.level  info, degraded, outage or maintenance
--   status_days           checks and failures for each part (database, ai) on each day (UTC)
--
-- Run this once in the Supabase SQL editor. Safe to run again.

create table if not exists public.status_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '' check (char_length(body) <= 2000),
  level text not null default 'info' check (level in ('info', 'degraded', 'outage', 'maintenance')),
  started_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists status_notices_started on public.status_notices (started_at desc);

create table if not exists public.status_days (
  day date not null,
  component text not null check (component in ('database', 'ai')),
  checks integer not null default 0 check (checks >= 0),
  failures integer not null default 0 check (failures >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, component)
);

alter table public.status_notices enable row level security;
alter table public.status_days enable row level security;
-- No policies: only the server (secret key) reads and writes them
revoke all on public.status_notices from anon, authenticated;
revoke all on public.status_days from anon, authenticated;
grant select, insert, update, delete on public.status_notices to service_role;
grant select, insert, update, delete on public.status_days to service_role;
