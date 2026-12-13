-- Weekly admin report: one email every Monday (08:00 in each platform administrator's own time
-- zone) with last week's errors, stuck chats, AI spending and new people, instead of an email per
-- error. On for every platform administrator unless they turn it off in Admin → System health.
-- A row exists only once an administrator has had a report or changed the setting.
-- Written and read only by Baba's server.
--
-- Run this once in the Supabase SQL editor. Safe to run again.

create table if not exists public.admin_weekly_reports (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null default true,
  -- The Monday of the last report sent, so it goes out once even with several servers
  last_sent_on date,
  updated_at timestamptz not null default now()
);

alter table public.admin_weekly_reports enable row level security;
-- No policies: only the server (secret key) reads and writes it
revoke all on public.admin_weekly_reports from anon, authenticated;
