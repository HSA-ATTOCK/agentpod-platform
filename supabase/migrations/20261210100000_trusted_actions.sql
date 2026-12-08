-- Trusted actions: steps Baba may do without asking each time.
--
-- Baba asks before changing anything outside the app. For steps you repeat a lot, an owner or
-- admin can say "Always allow redeploying this project" or "Allow DNS changes for this domain for
-- an hour" on the approval card. Only two kinds of step can be trusted, each for ONE named thing:
--
--   vercel_deploy  deploys of one Vercel project (for an hour, a day, or until removed)
--   dns            DNS changes for one domain at Hostinger (for an hour or a day only)
--
-- Sending emails, payments, deleting things and everything else always ask. Nothing is trusted
-- until someone chooses to; Settings → AI & spending lists what is and removes it. Creating,
-- removing and every use is in the workspace's change log (audit_logs).
--
-- Members read the list through Row Level Security; only Baba's server writes it (it checks the
-- person is an owner or admin). Safe to run more than once.

create table if not exists public.trusted_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('vercel_deploy', 'dns')),
  -- The project name or domain, lower case
  target text not null check (length(target) between 1 and 253),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- Null: until removed (deploys only)
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  last_used_at timestamptz,
  use_count integer not null default 0,
  check (kind = 'vercel_deploy' or expires_at is not null)
);

create index if not exists trusted_actions_lookup_idx
  on public.trusted_actions (workspace_id, kind, target)
  where revoked_at is null;

alter table public.trusted_actions enable row level security;
drop policy if exists "trusted_actions: members read" on public.trusted_actions;
create policy "trusted_actions: members read" on public.trusted_actions
  for select to authenticated using ((select private.is_workspace_member(workspace_id)));
revoke insert, update, delete on table public.trusted_actions from anon, authenticated;

comment on table public.trusted_actions is 'Steps Baba may do without asking each time (Settings → AI & spending → Trusted actions).';
