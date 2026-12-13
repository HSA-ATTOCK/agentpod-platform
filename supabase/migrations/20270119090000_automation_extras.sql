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
