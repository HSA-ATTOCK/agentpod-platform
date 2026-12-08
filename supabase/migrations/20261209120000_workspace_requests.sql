-- New workspaces need the platform administrator's approval.
--
-- Until now any approved person could create up to 10 workspaces straight away (the workspace
-- switcher → New workspace). Now that makes a REQUEST, which a platform administrator approves or
-- declines in Admin → Registrations. The person gets an email and a bell notification either way;
-- the administrators get one when a request arrives. Platform administrators themselves still
-- create workspaces straight away. The personal workspace made at sign-up is unchanged (the
-- account itself is already approved by an administrator).

create table if not exists public.workspace_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  reason text check (char_length(reason) <= 500),
  workspace_id uuid references public.workspaces (id) on delete set null,
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  admins_notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists workspace_requests_status_idx on public.workspace_requests (status, created_at);
create index if not exists workspace_requests_user_idx on public.workspace_requests (user_id);
create index if not exists workspace_requests_workspace_idx on public.workspace_requests (workspace_id);
create index if not exists workspace_requests_decided_by_idx on public.workspace_requests (decided_by);

alter table public.workspace_requests enable row level security;
-- People see their own requests (to show "waiting for approval"). Nobody changes them through the
-- API: requests are made with request_workspace() and decided by the server for an administrator.
drop policy if exists "workspace requests: read own" on public.workspace_requests;
create policy "workspace requests: read own" on public.workspace_requests
  for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on table public.workspace_requests from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Asking for a new workspace
-- Returns {"status": "created", "workspace_id": …} for platform administrators, otherwise
-- {"status": "pending", "request_id": …, "new": true|false} (false = the same request was
-- already waiting).
-- ---------------------------------------------------------------------------
create or replace function public.request_workspace(workspace_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  clean text := left(btrim(regexp_replace(coalesce(workspace_name, ''), '\s+', ' ', 'g')), 80);
  owned int;
  waiting int;
  existing uuid;
  ws_id uuid;
  req_id uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if not private.mfa_ok() then raise exception 'two-step verification required'; end if;
  if not private.account_approved() then raise exception 'your account is waiting for approval'; end if;
  if char_length(clean) < 2 then raise exception 'workspace name is too short'; end if;
  select count(*) into owned from public.workspace_members where user_id = uid and role = 'owner';
  if owned >= 10 then raise exception 'you already own 10 workspaces, the most allowed'; end if;

  -- Platform administrators don't need anyone's approval
  if exists (select 1 from public.platform_accounts a where a.user_id = uid and a.is_admin and a.status = 'approved') then
    insert into public.workspaces (name, slug, created_by)
    values (clean, 'ws-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), uid)
    returning id into ws_id;
    insert into public.workspace_members (workspace_id, user_id, role) values (ws_id, uid, 'owner');
    return jsonb_build_object('status', 'created', 'workspace_id', ws_id);
  end if;

  -- The same name asked for again: it's still waiting
  select r.id into existing from public.workspace_requests r
  where r.user_id = uid and r.status = 'pending' and lower(r.name) = lower(clean)
  limit 1;
  if existing is not null then
    return jsonb_build_object('status', 'pending', 'request_id', existing, 'new', false);
  end if;

  select count(*) into waiting from public.workspace_requests r where r.user_id = uid and r.status = 'pending';
  if waiting >= 3 then raise exception 'you already have 3 workspace requests waiting for approval'; end if;
  if owned + waiting >= 10 then raise exception 'you already own 10 workspaces, the most allowed'; end if;

  insert into public.workspace_requests (user_id, name) values (uid, clean) returning id into req_id;
  return jsonb_build_object('status', 'pending', 'request_id', req_id, 'new', true);
end;
$$;
revoke execute on function public.request_workspace(text) from public, anon;
grant execute on function public.request_workspace(text) to authenticated;

-- The old direct route now only works for platform administrators (an older app version calling
-- it can't skip the approval).
create or replace function public.create_workspace(workspace_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb := public.request_workspace(workspace_name);
begin
  if result ->> 'status' <> 'created' then
    raise exception 'new workspaces need approval from Baba''s administrator; your request has been sent';
  end if;
  return (result ->> 'workspace_id')::uuid;
end;
$$;
revoke execute on function public.create_workspace(text) from public, anon;
grant execute on function public.create_workspace(text) to authenticated;

-- ---------------------------------------------------------------------------
-- An administrator's decision (called by Baba's server after checking the caller is a platform
-- administrator). Approving creates the workspace with the requester as owner. Returns the new
-- workspace's id, or null when declined. Each request can be decided once.
-- ---------------------------------------------------------------------------
create or replace function public.decide_workspace_request(p_request uuid, p_admin uuid, p_approve boolean, p_reason text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  req public.workspace_requests;
  owned int;
  ws_id uuid;
begin
  select * into req from public.workspace_requests where id = p_request for update;
  if not found then raise exception 'request not found'; end if;
  if req.status <> 'pending' then raise exception 'this request was already %', req.status; end if;

  if p_approve then
    if not exists (select 1 from public.platform_accounts a where a.user_id = req.user_id and a.status = 'approved') then
      raise exception 'the person''s account is no longer approved';
    end if;
    select count(*) into owned from public.workspace_members where user_id = req.user_id and role = 'owner';
    if owned >= 10 then raise exception 'they already own 10 workspaces, the most allowed'; end if;
    insert into public.workspaces (name, slug, created_by)
    values (req.name, 'ws-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), req.user_id)
    returning id into ws_id;
    insert into public.workspace_members (workspace_id, user_id, role) values (ws_id, req.user_id, 'owner');
  end if;

  update public.workspace_requests
  set status = case when p_approve then 'approved' else 'declined' end,
      reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 500),
      workspace_id = ws_id,
      decided_by = p_admin,
      decided_at = now()
  where id = p_request;
  return ws_id;
end;
$$;
revoke execute on function public.decide_workspace_request(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.decide_workspace_request(uuid, uuid, boolean, text) to service_role;
