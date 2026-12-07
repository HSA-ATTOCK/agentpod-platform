-- 1) Anyone approved can create another workspace (they become its owner).
-- 2) Invites can be declined.
-- 3) Change log: changes people make to their workspace (settings, members, invites, workflows,
--    memory, documents) are written to audit_logs automatically, so owners and admins can see
--    who changed what (Settings → Change log). Changes made by Baba's server itself (scheduled
--    runs, background jobs) aren't logged here; the app logs the ones that matter itself.

-- ---------------------------------------------------------------------------
-- 1) Create a workspace
-- ---------------------------------------------------------------------------
create or replace function public.create_workspace(workspace_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  clean text := left(btrim(regexp_replace(coalesce(workspace_name, ''), '\s+', ' ', 'g')), 80);
  owned int;
  ws_id uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if not private.mfa_ok() then raise exception 'two-step verification required'; end if;
  if not private.account_approved() then raise exception 'your account is waiting for approval'; end if;
  if char_length(clean) < 2 then raise exception 'workspace name is too short'; end if;
  select count(*) into owned from public.workspace_members where user_id = uid and role = 'owner';
  if owned >= 10 then raise exception 'you already own 10 workspaces, the most allowed'; end if;

  insert into public.workspaces (name, slug, created_by)
  values (clean, 'ws-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), uid)
  returning id into ws_id;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws_id, uid, 'owner');
  return ws_id;
end;
$$;
revoke execute on function public.create_workspace(text) from public, anon;
grant execute on function public.create_workspace(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2) Decline an invite
-- ---------------------------------------------------------------------------
alter table public.workspace_invites drop constraint if exists workspace_invites_status_check;
alter table public.workspace_invites
  add constraint workspace_invites_status_check check (status in ('pending', 'accepted', 'revoked', 'declined'));

create or replace function public.decline_invite(invite_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception 'not signed in'; end if;
  update public.workspace_invites
  set status = 'declined'
  where id = invite_id and status = 'pending'
    and lower(email) = lower((select auth.jwt() ->> 'email'));
  if not found then raise exception 'invite not found'; end if;
end;
$$;
revoke execute on function public.decline_invite(uuid) from public, anon;
grant execute on function public.decline_invite(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3) Change log
-- ---------------------------------------------------------------------------
create or replace function private.log_workspace_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  before_row jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else '{}'::jsonb end;
  after_row jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else '{}'::jsonb end;
  row_data jsonb := case when tg_op = 'DELETE' then before_row else after_row end;
  -- Bookkeeping columns that change on their own (not worth a log line)
  ignored text[] := array['updated_at', 'last_run_slot', 'spend_alert_level', 'spend_alert_month', 'chunk_count', 'char_count'];
  changes jsonb := '{}'::jsonb;
  k text;
  ws uuid;
  label text;
  verb text := case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end;
  short_value jsonb;
begin
  -- Only changes made by a signed-in person (not the server's own background work)
  if uid is null then return null; end if;

  ws := case when tg_table_name = 'workspaces' then (row_data ->> 'id')::uuid else (row_data ->> 'workspace_id')::uuid end;
  label := coalesce(row_data ->> 'name', row_data ->> 'title', row_data ->> 'email', left(row_data ->> 'content', 80), row_data ->> 'user_id');

  for k in select jsonb_object_keys(before_row || after_row) loop
    continue when k = any(ignored) or k in ('id', 'workspace_id', 'created_at', 'created_by');
    continue when tg_op = 'UPDATE' and (before_row -> k) is not distinct from (after_row -> k);
    continue when tg_op <> 'UPDATE' and k not in ('name', 'title', 'role', 'email', 'status', 'category', 'content', 'frequency', 'enabled');
    -- Never copy secrets; keep long text short
    if k ~* '(token|secret|password|hash|key)' then
      short_value := '"[hidden]"'::jsonb;
    elsif jsonb_typeof(coalesce(after_row -> k, before_row -> k)) in ('object', 'array') then
      short_value := '"[changed]"'::jsonb;
    else
      short_value := to_jsonb(left(coalesce(after_row ->> k, ''), 200));
    end if;
    if tg_op = 'UPDATE' then
      changes := changes || jsonb_build_object(k, jsonb_build_object(
        'from', case when short_value in ('"[hidden]"'::jsonb, '"[changed]"'::jsonb) then short_value else to_jsonb(left(coalesce(before_row ->> k, ''), 200)) end,
        'to', short_value));
    else
      changes := changes || jsonb_build_object(k, case when tg_op = 'DELETE' then to_jsonb(left(coalesce(before_row ->> k, ''), 200)) else short_value end);
    end if;
  end loop;

  if tg_op = 'UPDATE' and changes = '{}'::jsonb then return null; end if;

  insert into public.audit_logs (actor_id, actor_email, workspace_id, action, target_type, target_id, details)
  values (
    uid,
    (select auth.jwt() ->> 'email'),
    ws,
    tg_table_name || '.' || verb,
    tg_table_name,
    coalesce(row_data ->> 'id', row_data ->> 'user_id'),
    jsonb_build_object('label', label, 'changes', changes)
  );
  return null;
end;
$$;
revoke execute on function private.log_workspace_change() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['workspaces', 'workspace_members', 'workspace_invites', 'workflows', 'memory_entries', 'knowledge_documents'] loop
    execute format('drop trigger if exists log_change on public.%I', t);
    execute format('create trigger log_change after insert or update or delete on public.%I for each row execute function private.log_workspace_change()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4) Invites list: leave out workspaces you're already in (matched by id, not by name,
--    so an invite to another workspace with the same name still shows)
-- ---------------------------------------------------------------------------
create or replace function public.my_invites()
returns table (id uuid, workspace_name text, role public.workspace_role, invited_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select i.id, w.name, i.role, i.created_at
  from public.workspace_invites i
  join public.workspaces w on w.id = i.workspace_id
  where private.mfa_ok()
    and i.status = 'pending' and i.expires_at > now()
    and lower(i.email) = lower((select auth.jwt() ->> 'email'))
    and not exists (
      select 1 from public.workspace_members m
      where m.workspace_id = i.workspace_id and m.user_id = (select auth.uid())
    );
$$;
revoke execute on function public.my_invites() from public, anon;
grant execute on function public.my_invites() to authenticated;
