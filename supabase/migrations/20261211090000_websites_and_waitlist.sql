-- Websites in one place, and the public waitlist.
--
-- 1. vercel_deploys: every deploy Baba makes to a workspace's Vercel account (from a chat, or
--    Redeploy / Roll back on a website's page). The website page shows who deployed what, from
--    which chat and which file, and Redeploy uses it to deploy the newest version again.
--    Vercel itself stays the source of truth for what's live; this is Baba's side of the story.
-- 2. waitlist_entries: people who joined the waitlist on the public home page. They show in
--    Admin → Registrations. Inviting one emails them a sign-up link, and their account is approved
--    as soon as they confirm that email address (no second approval).
-- 3. platform_settings.demo_video_url: the demo video on the home page (Admin → Settings).
--
-- Members read their workspace's deploys through Row Level Security; only Baba's server writes.
-- The waitlist is only read and written by Baba's server. Safe to run more than once.

-- ---- 1. Deploys ----

create table if not exists public.vercel_deploys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The Vercel project name (lower case)
  project text not null check (length(project) between 1 and 100),
  deployment_id text not null check (length(deployment_id) between 1 and 100),
  url text not null default '',
  production boolean not null default true,
  status text not null default 'building' check (status in ('building', 'ready', 'failed', 'canceled', 'timeout')),
  -- site: a website Baba previewed; zip: an app's source zip from a chat;
  -- rebuild: Vercel built the live deployment again; rollback: an earlier deployment made live again
  source text not null check (source in ('site', 'zip', 'rebuild', 'rollback')),
  site_id uuid references public.sites (id) on delete set null,
  site_version integer,
  zip_name text check (zip_name is null or length(zip_name) <= 200),
  conversation_id uuid references public.conversations (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  error text check (error is null or length(error) <= 2000)
);

create index if not exists vercel_deploys_project_idx on public.vercel_deploys (workspace_id, project, created_at desc);
create index if not exists vercel_deploys_site_idx on public.vercel_deploys (site_id) where site_id is not null;
create index if not exists vercel_deploys_conversation_idx on public.vercel_deploys (conversation_id) where conversation_id is not null;
create index if not exists vercel_deploys_created_by_idx on public.vercel_deploys (created_by);

alter table public.vercel_deploys enable row level security;
drop policy if exists "vercel_deploys: members read" on public.vercel_deploys;
create policy "vercel_deploys: members read" on public.vercel_deploys
  for select to authenticated using ((select private.is_workspace_member(workspace_id)));
revoke insert, update, delete on table public.vercel_deploys from anon, authenticated;

comment on table public.vercel_deploys is 'Deploys Baba made to the workspace''s Vercel account (Websites page).';

-- ---- 2. Waitlist ----

create table if not exists public.waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  email text not null check (length(email) between 3 and 254 and email = lower(email)),
  name text not null default '' check (length(name) <= 120),
  company text not null default '' check (length(company) <= 120),
  -- What they'd like Baba to do
  use_case text not null default '' check (length(use_case) <= 1000),
  -- The plan they were interested in (subscription_plans.key), if they picked one
  plan_key text check (plan_key is null or length(plan_key) <= 40),
  -- Where they came from (?ref= or utm_source, e.g. "linkedin")
  source text not null default '' check (length(source) <= 60),
  status text not null default 'waiting' check (status in ('waiting', 'invited', 'declined', 'joined')),
  created_at timestamptz not null default now(),
  invited_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  joined_at timestamptz,
  user_id uuid references auth.users (id) on delete set null
);

create unique index if not exists waitlist_entries_email_idx on public.waitlist_entries (email);
create index if not exists waitlist_entries_status_idx on public.waitlist_entries (status, created_at desc);
create index if not exists waitlist_entries_reviewed_by_idx on public.waitlist_entries (reviewed_by);
create index if not exists waitlist_entries_user_idx on public.waitlist_entries (user_id);

alter table public.waitlist_entries enable row level security;
revoke all on table public.waitlist_entries from anon, authenticated;

comment on table public.waitlist_entries is 'People who joined the waitlist on the home page (Admin → Registrations).';

-- An invited waitlist email is approved as soon as it's confirmed, like a workspace invite.
-- Anyone on the waitlist who makes an account is marked as joined (approved or not).
create or replace function private.approve_invited(user_id uuid, user_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  from_waitlist boolean;
begin
  select exists (
    select 1 from public.waitlist_entries w
    where w.email = lower(user_email) and w.status = 'invited'
  ) into from_waitlist;

  update public.platform_accounts a
  set status = 'approved', reviewed_at = now(),
      status_reason = case when from_waitlist then 'Invited from the waitlist' else 'Invited to a workspace' end
  where a.user_id = approve_invited.user_id
    and a.status = 'pending_approval'
    and (
      from_waitlist
      or exists (
        select 1 from public.workspace_invites i
        where lower(i.email) = lower(user_email) and i.status = 'pending' and i.expires_at > now()
      )
    );

  update public.waitlist_entries w
  set status = 'joined', joined_at = now(), user_id = approve_invited.user_id
  where w.email = lower(user_email) and w.status in ('waiting', 'invited');
end;
$$;
revoke execute on function private.approve_invited(uuid, text) from public, anon, authenticated;

-- ---- 3. Demo video ----

alter table public.platform_settings
  add column if not exists demo_video_url text check (demo_video_url is null or length(demo_video_url) <= 500);
