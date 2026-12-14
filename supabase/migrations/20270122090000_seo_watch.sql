-- Weekly SEO watch: every Monday from 08:00 (the time zone of the workspace's first owner), the
-- workspace's owners and admins get a bell notice and an email: problems found on the workspace's
-- websites (new since last week, fixed, still to do) and, when Google is connected with Search
-- Console access, last week's clicks and searches against the week before. No AI involved.
--   enabled       on unless an owner or admin turns it off (Settings, or the website page → SEO check)
--   last_sent_on  the Monday it last went out, so it goes out once a week
--   last_issues   { "<site id>": ["<problem key>", ...] } from last time, to say what's new and fixed
-- Written and read only by Baba's server.
--
-- Run this once in the Supabase SQL editor. Safe to run again.

create table if not exists public.seo_watch (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  enabled boolean not null default true,
  last_sent_on date,
  last_issues jsonb,
  updated_at timestamptz not null default now()
);

alter table public.seo_watch enable row level security;
-- No policies: only the server (secret key) reads and writes it
revoke all on public.seo_watch from anon, authenticated;
grant select, insert, update, delete on public.seo_watch to service_role;
