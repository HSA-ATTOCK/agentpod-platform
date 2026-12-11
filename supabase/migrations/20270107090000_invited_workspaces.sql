-- Workspaces for invited people need an administrator, like every other new workspace.
--
-- Until now every sign-up got a personal workspace, including people who signed up through a
-- workspace invite (the invite approves their account, so no administrator ever looked at them).
-- And anyone with no workspace left got a fresh one on their next visit (ensure_workspace), so
-- someone invited and then removed kept a workspace of their own that nobody approved.
--
-- Now:
-- - Signing up through a workspace invite (pending, not expired) makes no personal workspace. On the
--   first visit the person joins the workspace that invited them (the newest invite).
-- - Someone with no workspace who has a pending invite joins it on their next visit.
-- - Otherwise a fresh personal workspace is only made for accounts an administrator approved (or
--   open sign-up, or the waitlist, which an administrator chose). People let in only by a workspace
--   invite get a workspace REQUEST instead, which an administrator approves in Admin → Registrations.
-- Workspaces that already exist are not changed. Safe to run again.

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  display_name text := coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(new.email, '@', 1));
  ws_id uuid;
  open_signup boolean;
  invited boolean;
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, display_name);

  -- Signing up through a workspace invite: they join that workspace on their first visit instead
  select exists (
    select 1 from public.workspace_invites i
    where lower(i.email) = lower(new.email) and i.status = 'pending' and i.expires_at > now()
  ) into invited;
  if not invited then
    insert into public.workspaces (name, slug, created_by)
    values (
      display_name || '''s workspace',
      'ws-' || substr(replace(new.id::text, '-', ''), 1, 12),
      new.id
    )
    returning id into ws_id;

    insert into public.workspace_members (workspace_id, user_id, role)
    values (ws_id, new.id, 'owner');
  end if;

  select not coalesce((select s.require_approval from public.platform_settings s where s.id = 1), true) into open_signup;
  insert into public.platform_accounts (user_id, status, reviewed_at)
  values (new.id, case when open_signup then 'approved'::public.account_status else 'pending_approval'::public.account_status end,
          case when open_signup then now() end);

  -- Already confirmed (e.g. Google sign-in): an invite can approve straight away
  if new.email_confirmed_at is not null then
    perform private.approve_invited(new.id, new.email);
  end if;
  return new;
end;
$$;

-- Called by the app when a signed-in person has no workspace. Returns the workspace to open, or
-- null when one has been asked for and is waiting for an administrator.
create or replace function public.ensure_workspace()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  existing uuid;
  inv public.workspace_invites;
  acct public.platform_accounts;
  display_name text;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if not private.mfa_ok() then raise exception 'two-step verification required'; end if;
  select workspace_id into existing from public.workspace_members where user_id = uid limit 1;
  if existing is not null then return existing; end if;

  -- Invited: join the newest invite (it's why they're here)
  select i.* into inv from public.workspace_invites i
  where lower(i.email) = lower((select u.email from auth.users u where u.id = uid))
    and i.status = 'pending' and i.expires_at > now()
  order by i.created_at desc
  limit 1;
  if found then
    insert into public.workspace_members (workspace_id, user_id, role)
    values (inv.workspace_id, uid, inv.role)
    on conflict (workspace_id, user_id) do nothing;
    update public.workspace_invites set status = 'accepted' where id = inv.id;
    return inv.workspace_id;
  end if;

  select coalesce(nullif(full_name, ''), split_part(email, '@', 1)) into display_name from public.profiles where id = uid;
  select * into acct from public.platform_accounts where user_id = uid;
  -- An account an administrator approved (or open sign-up, or the waitlist) gets its personal workspace back
  if acct.is_admin or acct.reviewed_by is not null or acct.status_reason is distinct from 'Invited to a workspace' then
    return private.create_personal_workspace(uid, coalesce(display_name, 'My'));
  end if;

  -- Let in only by a workspace invite: ask an administrator (once)
  if not exists (select 1 from public.workspace_requests r where r.user_id = uid and r.status = 'pending') then
    insert into public.workspace_requests (user_id, name)
    values (uid, left(coalesce(display_name, 'My') || '''s workspace', 80));
  end if;
  return null;
end;
$$;

revoke execute on function public.ensure_workspace() from public, anon;
grant execute on function public.ensure_workspace() to authenticated;
