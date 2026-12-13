-- Automation extras (2027-01). Safe to run more than once.

-- n8n_workflow_versions: a copy of an n8n workflow taken just before Baba changed, restored or
--   deleted it, so "go back to yesterday's version" (and bringing back a deleted workflow) works.
--   snapshot is the workflow as n8n had it (name, nodes, connections, settings). Baba keeps the
--   newest 30 per workflow. Only Baba's server reads and writes it.
create table if not exists public.n8n_workflow_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  workflow_id text not null check (char_length(workflow_id) between 1 and 100),
  name text not null default '' check (char_length(name) <= 200),
  reason text not null check (reason in ('before_change', 'before_delete', 'before_restore')),
  snapshot jsonb not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists n8n_workflow_versions_workflow_idx on public.n8n_workflow_versions (workspace_id, workflow_id, created_at desc);

alter table public.n8n_workflow_versions enable row level security;
revoke all on public.n8n_workflow_versions from anon, authenticated;
grant select, insert, update, delete on public.n8n_workflow_versions to service_role;

-- site_n8n_forms: a website whose form messages are also sent to a workflow in the workspace's n8n
--   (its Webhook step's path). One per site. last_* say how the latest send went, so Baba and the
--   website page can show "the last form message didn't reach n8n". Only Baba's server reads and writes it.
create table if not exists public.site_n8n_forms (
  site_id uuid primary key references public.sites (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  workflow_id text not null check (char_length(workflow_id) between 1 and 100),
  workflow_name text not null default '' check (char_length(workflow_name) <= 200),
  webhook_path text not null check (char_length(webhook_path) between 1 and 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_sent_at timestamptz,
  last_status int,
  last_error text check (char_length(last_error) <= 500)
);

create index if not exists site_n8n_forms_workspace_idx on public.site_n8n_forms (workspace_id);

alter table public.site_n8n_forms enable row level security;
revoke all on public.site_n8n_forms from anon, authenticated;
grant select, insert, update, delete on public.site_n8n_forms to service_role;

-- site_review_links: a private review page for a website preview (/review/<token>), so a client
--   can look at the preview and leave comments without an account. The token is the secret part of
--   the address; the link works until it is stopped (revoked_at). One working link per site:
--   making a new one stops the old one. Only Baba's server reads and writes it.
create table if not exists public.site_review_links (
  id uuid primary key default gen_random_uuid(),
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{32,64}$'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  views integer not null default 0 check (views >= 0),
  last_viewed_at timestamptz
);

create unique index if not exists site_review_links_one_active_idx on public.site_review_links (site_id) where revoked_at is null;
create index if not exists site_review_links_workspace_idx on public.site_review_links (workspace_id);

alter table public.site_review_links enable row level security;
revoke all on public.site_review_links from anon, authenticated;
grant select, insert, update, delete on public.site_review_links to service_role;

-- site_review_comments: what clients wrote on a review page (their name, the comment, where on
--   the website it's about and the version they saw). The team ticks them off (resolved_at). Kept when a link
--   is stopped. Only Baba's server reads and writes it.
create table if not exists public.site_review_comments (
  id uuid primary key default gen_random_uuid(),
  link_id uuid references public.site_review_links (id) on delete set null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 80),
  body text not null check (char_length(body) between 1 and 2000),
  page text not null default '' check (char_length(page) <= 200),
  version int,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null
);

create index if not exists site_review_comments_site_idx on public.site_review_comments (site_id, created_at desc);
create index if not exists site_review_comments_workspace_idx on public.site_review_comments (workspace_id);

alter table public.site_review_comments enable row level security;
revoke all on public.site_review_comments from anon, authenticated;
grant select, insert, update, delete on public.site_review_comments to service_role;

-- site_scheduled_updates: a website change set for a later time ("put version 4 live on
--   20 December at 9:00, and version 3 back on 2 January"). target 'preview' = the preview link,
--   'live' = the live address. Baba's server checks every minute and runs due ones as the person
--   who scheduled them (while they are still an owner or admin). Only Baba's server reads and writes it.
create table if not exists public.site_scheduled_updates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  version int not null check (version > 0),
  target text not null default 'preview' check (target in ('preview', 'live')),
  run_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  note text check (char_length(note) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  done_at timestamptz,
  error text check (char_length(error) <= 500)
);

create index if not exists site_scheduled_updates_due_idx on public.site_scheduled_updates (run_at) where status = 'pending';
create index if not exists site_scheduled_updates_site_idx on public.site_scheduled_updates (site_id, run_at desc);
create index if not exists site_scheduled_updates_workspace_idx on public.site_scheduled_updates (workspace_id);

alter table public.site_scheduled_updates enable row level security;
revoke all on public.site_scheduled_updates from anon, authenticated;
grant select, insert, update, delete on public.site_scheduled_updates to service_role;

-- action_undos: after a person approves a step Baba asked about and it runs, how to put things
--   back (another tool call), when the step can really be reversed: a website version, a memory
--   entry, an n8n workflow, Hostinger DNS records, a site path. Offered for 7 days; owners and
--   admins (and members for their own) undo it from the chat card or the approvals page. Only
--   Baba's server reads and writes it.
create table if not exists public.action_undos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete set null,
  tool_use_id text not null unique,
  tool_name text not null,
  label text not null check (char_length(label) <= 200),
  undo_tool text not null,
  undo_input jsonb not null default '{}'::jsonb,
  status text not null default 'available' check (status in ('available', 'running', 'done', 'failed')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  done_by uuid references auth.users (id) on delete set null,
  done_at timestamptz,
  error text check (char_length(error) <= 500)
);

create index if not exists action_undos_workspace_idx on public.action_undos (workspace_id, created_at desc);
create index if not exists action_undos_conversation_idx on public.action_undos (conversation_id);

alter table public.action_undos enable row level security;
revoke all on public.action_undos from anon, authenticated;
grant select, insert, update, delete on public.action_undos to service_role;
