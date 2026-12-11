-- Social media posts Baba made or will make (Facebook Pages, Instagram, LinkedIn). Each one was
-- approved by a person in the chat before it was saved here. Scheduled posts wait here until their
-- time; Baba's scheduler then posts them (once: a post is claimed before it is sent). Posts that
-- went out straight away are kept too, as a record.
-- Members of the workspace can read them; only the server writes.

create table if not exists public.social_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  network text not null check (network in ('facebook', 'instagram', 'linkedin')),
  -- The Page name, @instagram name or LinkedIn name it goes out as
  account text not null,
  -- What was approved: text, link, link title, photo address, LinkedIn company page
  payload jsonb not null,
  publish_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'publishing', 'published', 'failed', 'cancelled')),
  -- The post's address once published, or why it failed
  result text,
  published_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists social_posts_due_idx on public.social_posts (publish_at) where status = 'scheduled';
create index if not exists social_posts_workspace_idx on public.social_posts (workspace_id, publish_at desc);

alter table public.social_posts enable row level security;

drop policy if exists "social posts: members read" on public.social_posts;
create policy "social posts: members read" on public.social_posts
  for select to authenticated using (private.is_workspace_member(workspace_id));

drop policy if exists "mfa: two-step verified" on public.social_posts;
create policy "mfa: two-step verified" on public.social_posts as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

revoke insert, update, delete, truncate on public.social_posts from anon, authenticated;
grant select on public.social_posts to authenticated;
