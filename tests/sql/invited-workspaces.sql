-- Invited people join the inviting workspace instead of getting a personal one; removed later,
-- they get a workspace REQUEST for an administrator, not a workspace. Everyone else is unchanged.
\set ON_ERROR_STOP 1
create temp table r (k text primary key, v text);
grant all on r to authenticated;
create function pg_temp.act_as(uid uuid, mail text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid::text, false),
         set_config('request.jwt.claims', json_build_object('sub', uid, 'email', mail, 'aal', 'aal1')::text, false);
$$;
create function pg_temp.ws_count(uid uuid) returns int language sql as $$ select count(*)::int from public.workspace_members where user_id = uid $$;

-- A platform administrator, and a workspace owner the administrator approved
insert into auth.users (id, email, email_confirmed_at) values
  ('a1000000-0000-4000-8000-000000000000', 'e2e-admin@baba.test', now()),
  ('a2000000-0000-4000-8000-000000000000', 'e2e-owner@baba.test', now());
update public.platform_accounts set status = 'approved', is_admin = true, reviewed_at = now() where user_id = 'a1000000-0000-4000-8000-000000000000';
update public.platform_accounts set status = 'approved', reviewed_by = 'a1000000-0000-4000-8000-000000000000', reviewed_at = now()
  where user_id = 'a2000000-0000-4000-8000-000000000000';
-- The owner invites someone
insert into public.workspace_invites (workspace_id, email, invited_by)
select workspace_id, 'e2e-invited@baba.test', user_id from public.workspace_members where user_id = 'a2000000-0000-4000-8000-000000000000';

-- 1. The invited person signs up: approved by the invite, and NO personal workspace
insert into auth.users (id, email, email_confirmed_at) values ('b1000000-0000-4000-8000-000000000000', 'e2e-invited@baba.test', now());
do $$ begin
  assert (select status::text from public.platform_accounts where user_id = 'b1000000-0000-4000-8000-000000000000') = 'approved', 'invite approves the account';
  assert pg_temp.ws_count('b1000000-0000-4000-8000-000000000000') = 0, 'invited sign-up must not get a personal workspace';
end $$;

-- 2. First visit: they're put in the workspace that invited them
select pg_temp.act_as('b1000000-0000-4000-8000-000000000000', 'e2e-invited@baba.test');
set role authenticated;
insert into pg_temp.r values ('joined', (public.ensure_workspace())::text);
reset role;
do $$ begin
  assert (select workspace_id from public.workspace_members where user_id = 'a2000000-0000-4000-8000-000000000000') = (select v from pg_temp.r where k = 'joined')::uuid, 'joins the inviting workspace';
  assert pg_temp.ws_count('b1000000-0000-4000-8000-000000000000') = 1, 'one workspace';
  assert (select status from public.workspace_invites where email = 'e2e-invited@baba.test') = 'accepted', 'invite accepted';
  assert (select role::text from public.workspace_members where user_id = 'b1000000-0000-4000-8000-000000000000') = 'member', 'with the invited role';
end $$;

-- 3. The owner removes them. On their next visit they get a request for an administrator, not a workspace
delete from public.workspace_members where user_id = 'b1000000-0000-4000-8000-000000000000';
set role authenticated;
insert into pg_temp.r values ('got_none', (public.ensure_workspace() is null)::text);
insert into pg_temp.r values ('still_none', (public.ensure_workspace() is null)::text);
reset role;
do $$ begin
  assert (select v from pg_temp.r where k = 'got_none')::boolean and (select v from pg_temp.r where k = 'still_none')::boolean, 'no workspace without approval';
  assert pg_temp.ws_count('b1000000-0000-4000-8000-000000000000') = 0, 'still no workspace';
  assert (select count(*) from public.workspace_requests where user_id = 'b1000000-0000-4000-8000-000000000000' and status = 'pending') = 1,
    'exactly one waiting request';
end $$;

-- 4. An administrator approves the request: now they have one
select public.decide_workspace_request((select id from public.workspace_requests where user_id = 'b1000000-0000-4000-8000-000000000000'),
  'a1000000-0000-4000-8000-000000000000', true);
do $$ begin
  assert pg_temp.ws_count('b1000000-0000-4000-8000-000000000000') = 1, 'approved request gives a workspace';
end $$;

-- 5. Invited again while they have no workspace: the next visit joins it (no request needed)
delete from public.workspace_members where user_id = 'b1000000-0000-4000-8000-000000000000';
insert into public.workspace_invites (workspace_id, email, invited_by)
select workspace_id, 'e2e-invited@baba.test', user_id from public.workspace_members where user_id = 'a2000000-0000-4000-8000-000000000000';
set role authenticated;
insert into pg_temp.r values ('rejoined', (public.ensure_workspace() is not null)::text);
reset role;
do $$ begin assert (select v from pg_temp.r where k = 'rejoined')::boolean, 'a new invite is joined on the next visit'; end $$;

-- 6. Someone the administrator approved still gets a personal workspace back if they lose theirs
insert into auth.users (id, email, email_confirmed_at) values ('c1000000-0000-4000-8000-000000000000', 'e2e-normal@baba.test', now());
update public.platform_accounts set status = 'approved', reviewed_by = 'a1000000-0000-4000-8000-000000000000', reviewed_at = now()
  where user_id = 'c1000000-0000-4000-8000-000000000000';
do $$ begin assert pg_temp.ws_count('c1000000-0000-4000-8000-000000000000') = 1, 'normal sign-up gets a personal workspace'; end $$;
delete from public.workspaces where id in (select workspace_id from public.workspace_members where user_id = 'c1000000-0000-4000-8000-000000000000');
select pg_temp.act_as('c1000000-0000-4000-8000-000000000000', 'e2e-normal@baba.test');
set role authenticated;
insert into pg_temp.r values ('normal_back', (public.ensure_workspace() is not null)::text);
reset role;
do $$ begin
  assert (select v from pg_temp.r where k = 'normal_back')::boolean, 'administrator-approved account gets a fresh personal workspace';
  assert (select role::text from public.workspace_members where user_id = 'c1000000-0000-4000-8000-000000000000') = 'owner', 'as owner';
end $$;

-- 7. Invited from the waitlist (an administrator chose them): personal workspace as before
insert into public.waitlist_entries (email, status, invited_at) values ('e2e-waitlist@baba.test', 'invited', now());
insert into auth.users (id, email, email_confirmed_at) values ('d1000000-0000-4000-8000-000000000000', 'e2e-waitlist@baba.test', now());
do $$ begin
  assert (select status::text from public.platform_accounts where user_id = 'd1000000-0000-4000-8000-000000000000') = 'approved', 'waitlist invite approves';
  assert pg_temp.ws_count('d1000000-0000-4000-8000-000000000000') = 1, 'waitlist sign-up gets a personal workspace';
end $$;

-- 8. A platform administrator without a workspace gets one straight away
delete from public.workspaces where id in (select workspace_id from public.workspace_members where user_id = 'a1000000-0000-4000-8000-000000000000');
select pg_temp.act_as('a1000000-0000-4000-8000-000000000000', 'e2e-admin@baba.test');
set role authenticated;
insert into pg_temp.r values ('admin_back', (public.ensure_workspace() is not null)::text);
reset role;
do $$ begin assert (select v from pg_temp.r where k = 'admin_back')::boolean, 'platform administrator gets a workspace'; end $$;

-- 9. An expired invite doesn't count: that sign-up waits for approval with a personal workspace, as before
insert into public.workspace_invites (workspace_id, email, invited_by, expires_at)
select workspace_id, 'e2e-expired@baba.test', user_id, now() - interval '1 day' from public.workspace_members where user_id = 'a2000000-0000-4000-8000-000000000000';
insert into auth.users (id, email, email_confirmed_at) values ('e1000000-0000-4000-8000-000000000000', 'e2e-expired@baba.test', now());
do $$ begin
  assert (select status::text from public.platform_accounts where user_id = 'e1000000-0000-4000-8000-000000000000') = 'pending_approval', 'expired invite: waits';
  assert pg_temp.ws_count('e1000000-0000-4000-8000-000000000000') = 1, 'expired invite: personal workspace as before';
end $$;

-- 10. Signing up by email (confirmed later) with an invite: no personal workspace either
insert into public.workspace_invites (workspace_id, email, invited_by)
select workspace_id, 'e2e-later@baba.test', user_id from public.workspace_members where user_id = 'a2000000-0000-4000-8000-000000000000';
insert into auth.users (id, email) values ('f1000000-0000-4000-8000-000000000000', 'e2e-later@baba.test');
do $$ begin assert pg_temp.ws_count('f1000000-0000-4000-8000-000000000000') = 0, 'unconfirmed invited sign-up: no personal workspace'; end $$;

\echo 'invited-workspaces: ALL PASSED'
