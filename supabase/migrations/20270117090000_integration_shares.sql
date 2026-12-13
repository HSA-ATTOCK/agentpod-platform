-- Sharing a connection (Gmail, HubSpot, Vercel, an API key…) with another workspace, by its owner's email.
--
-- A share is a live link, never a copy of the secret: the other workspace gets its own row in
-- `integrations` that points at the original (`shared_from`) and has NO row in `integration_credentials`.
-- The server reads the original's key or login when the other workspace uses it, and only for what the
-- share allows (`share_access`: 'read' or 'write'). Stopping the share, or removing the original,
-- removes the link at once. Safe to run more than once.

create table if not exists public.integration_shares (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid not null references public.integrations (id) on delete cascade,
  from_workspace_id uuid not null references public.workspaces (id) on delete cascade,
  to_email text not null check (to_email = lower(to_email) and length(to_email) between 3 and 320),
  access text not null check (access in ('read', 'write')),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'stopped')),
  to_workspace_id uuid references public.workspaces (id) on delete cascade,
  shared_by uuid references auth.users (id) on delete set null,
  decided_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
-- One open share per connection and email
create unique index if not exists integration_shares_open
  on public.integration_shares (integration_id, to_email) where status in ('pending', 'accepted');
create index if not exists integration_shares_to_email_idx on public.integration_shares (to_email) where status = 'pending';
create index if not exists integration_shares_from_idx on public.integration_shares (from_workspace_id);
create index if not exists integration_shares_to_idx on public.integration_shares (to_workspace_id);
create index if not exists integration_shares_shared_by_idx on public.integration_shares (shared_by);
create index if not exists integration_shares_decided_by_idx on public.integration_shares (decided_by);

-- Server only: who shared what with whom is read through the app's own checks
alter table public.integration_shares enable row level security;
revoke all on public.integration_shares from anon, authenticated;
grant all on public.integration_shares to service_role;

alter table public.integrations
  add column if not exists shared_from uuid references public.integrations (id) on delete cascade,
  add column if not exists share_id uuid references public.integration_shares (id) on delete cascade,
  add column if not exists share_access text check (share_access in ('read', 'write'));
create index if not exists integrations_shared_from_idx on public.integrations (shared_from);
create index if not exists integrations_share_id_idx on public.integrations (share_id);
do $$ begin
  alter table public.integrations add constraint integrations_share_complete
    check ((shared_from is null) = (share_id is null) and (shared_from is null) = (share_access is null));
exception when duplicate_object then null; end $$;

-- A shared connection never has a key of its own: its key stays with the original
create or replace function private.guard_shared_credentials()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.integrations i where i.id = new.integration_id and i.shared_from is not null) then
    raise exception 'This connection was shared with your workspace by another workspace. Remove it on the Integrations page to connect your own.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists integration_credentials_not_shared on public.integration_credentials;
create trigger integration_credentials_not_shared before insert or update on public.integration_credentials
  for each row execute function private.guard_shared_credentials();

-- The other workspace can't change a shared connection (only which one is its default, and the sharer can
-- change the access). Its details follow the original (see below).
create or replace function private.guard_shared_integration()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.shared_from is not null and pg_trigger_depth() < 2 and (
    new.config is distinct from old.config or new.provider is distinct from old.provider
    or new.workspace_id is distinct from old.workspace_id or new.shared_from is distinct from old.shared_from
    or new.share_id is distinct from old.share_id or new.label is distinct from old.label
    or new.account_email is distinct from old.account_email or new.scopes is distinct from old.scopes
    or new.status is distinct from old.status
  ) then
    raise exception 'This connection was shared with your workspace by another workspace, so it can''t be changed here. Remove it on the Integrations page to connect your own.'
      using errcode = 'P0001';
  end if;
  -- A connection that's already shared with you can't be turned into an original, nor an original into a link
  if old.shared_from is null and new.shared_from is not null then
    raise exception 'A connection can''t be turned into a shared one.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists integrations_guard_shared on public.integrations;
create trigger integrations_guard_shared before update on public.integrations
  for each row execute function private.guard_shared_integration();

-- Shared copies follow the original's name, account, permissions and status (reconnected, needs reconnecting…)
create or replace function private.sync_shared_integrations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare r record;
begin
  if (new.config, new.status, new.label, new.account_email, new.scopes)
     is not distinct from (old.config, old.status, old.label, old.account_email, old.scopes) then
    return null;
  end if;
  for r in select id from public.integrations where shared_from = new.id loop
    begin
      update public.integrations
        set config = new.config, status = new.status, label = new.label, account_email = new.account_email, scopes = new.scopes
        where id = r.id;
    exception when unique_violation then
      -- The other workspace already has a connection with the new name: keep the old name there
      update public.integrations set config = new.config, status = new.status, scopes = new.scopes where id = r.id;
    end;
  end loop;
  return null;
end;
$$;
drop trigger if exists integrations_sync_shared on public.integrations;
create trigger integrations_sync_shared after update on public.integrations
  for each row when (new.shared_from is null) execute function private.sync_shared_integrations();

-- The other workspace removed the shared connection: the share is over
create or replace function private.end_share_on_remove()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.share_id is not null then
    update public.integration_shares set status = 'stopped', decided_at = coalesce(decided_at, now())
      where id = old.share_id and status = 'accepted';
  end if;
  return null;
end;
$$;
drop trigger if exists integrations_end_share on public.integrations;
create trigger integrations_end_share after delete on public.integrations
  for each row execute function private.end_share_on_remove();

-- Accepting a share, in one step: checks the person is the invited owner, then adds the link.
-- Called by the server only (after its own checks), with the person's id.
create or replace function public.accept_integration_share(p_share uuid, p_workspace uuid, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.integration_shares%rowtype;
  src public.integrations%rowtype;
  new_id uuid;
begin
  select * into s from public.integration_shares where id = p_share for update;
  if not found or s.status <> 'pending' then
    raise exception 'This share is no longer waiting for an answer.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and lower(u.email) = s.to_email) then
    raise exception 'This share was sent to a different email address.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.workspace_members m where m.workspace_id = p_workspace and m.user_id = p_user and m.role = 'owner') then
    raise exception 'Only the owner of a workspace can accept a shared connection for it.' using errcode = 'P0001';
  end if;
  if p_workspace = s.from_workspace_id then
    raise exception 'This connection is already in that workspace.' using errcode = 'P0001';
  end if;
  select * into src from public.integrations where id = s.integration_id;
  if not found or src.shared_from is not null then
    raise exception 'This connection was removed by the workspace that shared it.' using errcode = 'P0001';
  end if;
  if src.provider = 'whatsapp' or src.provider like '%\_app' then
    raise exception 'This kind of connection can''t be shared.' using errcode = 'P0001';
  end if;
  -- Services with one connection per workspace
  if src.provider in ('vercel', 'cloudflare', 'hostinger', 'heyreach', 'heyreach_org')
     and exists (select 1 from public.integrations i where i.workspace_id = p_workspace and i.provider = src.provider) then
    raise exception 'That workspace already has its own % connection. Remove it first, then accept again.', initcap(replace(src.provider, '_', ' '))
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.integrations i where i.workspace_id = p_workspace and i.provider = src.provider
             and lower(coalesce(i.account_email, i.label)) = lower(coalesce(src.account_email, src.label))) then
    raise exception 'That workspace already has this connection.' using errcode = 'P0001';
  end if;

  insert into public.integrations (workspace_id, provider, status, connected_by, label, account_email, scopes, config, is_default, shared_from, share_id, share_access)
  values (
    p_workspace, src.provider, src.status, p_user, src.label, src.account_email, src.scopes, src.config,
    not exists (select 1 from public.integrations i where i.workspace_id = p_workspace and i.provider = src.provider),
    src.id, s.id, s.access
  )
  returning id into new_id;

  update public.integration_shares
    set status = 'accepted', to_workspace_id = p_workspace, decided_by = p_user, decided_at = now()
    where id = s.id;
  return new_id;
end;
$$;
revoke all on function public.accept_integration_share(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.accept_integration_share(uuid, uuid, uuid) to service_role;
