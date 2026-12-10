-- Access hardening (access review, 2026-12-30): every row stays in its own workspace, and only
-- current members can change a workspace's data.
-- Safe to run more than once.

-- ---- 1. A task can only point at a chat or workflow of its own workspace ----
-- Before: a member of workspace A could add a task in A pointing at a chat of workspace B, and the
-- server would then write B's progress and cost into it.
drop policy if exists "tasks: contributors create" on public.tasks;
create policy "tasks: contributors create" on public.tasks
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[]))
    and (conversation_id is null or exists (
      select 1 from public.conversations c where c.id = conversation_id and c.workspace_id = tasks.workspace_id))
    and (workflow_id is null or exists (
      select 1 from public.workflows w where w.id = workflow_id and w.workspace_id = tasks.workspace_id))
  );

-- ---- 2. Chat items stay in their chat's workspace; only current members change them ----
-- Before: the creator of a chat could move its items into another workspace (workspace_id), and
-- someone removed from the workspace could still rewrite their old chats.
drop policy if exists "items: creator or admin update" on public.conversation_items;
create policy "items: creator or admin update" on public.conversation_items
  for update to authenticated
  using (exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and c.workspace_id = conversation_items.workspace_id
      and (
        (c.created_by = (select auth.uid()) and (select private.has_workspace_role(c.workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
        or (select private.has_workspace_role(c.workspace_id, array['owner', 'admin']::public.workspace_role[]))
      )
  ))
  with check (exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and c.workspace_id = conversation_items.workspace_id
      and (
        (c.created_by = (select auth.uid()) and (select private.has_workspace_role(c.workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
        or (select private.has_workspace_role(c.workspace_id, array['owner', 'admin']::public.workspace_role[]))
      )
  ));

-- ---- 3. "Creator" rights end when someone leaves the workspace ----
drop policy if exists "conversations: creator or admin update" on public.conversations;
create policy "conversations: creator or admin update" on public.conversations
  for update to authenticated
  using (
    (created_by = (select auth.uid()) and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
    or (select private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  )
  with check ((select private.is_workspace_member(workspace_id)));
drop policy if exists "conversations: creator or admin delete" on public.conversations;
create policy "conversations: creator or admin delete" on public.conversations
  for delete to authenticated
  using (
    (created_by = (select auth.uid()) and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
    or (select private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  );

drop policy if exists "workflows: creator or admin update" on public.workflows;
create policy "workflows: creator or admin update" on public.workflows
  for update to authenticated
  using (
    (created_by = (select auth.uid()) and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
    or (select private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  )
  with check ((select private.is_workspace_member(workspace_id)));
drop policy if exists "workflows: creator or admin delete" on public.workflows;
create policy "workflows: creator or admin delete" on public.workflows
  for delete to authenticated
  using (
    (created_by = (select auth.uid()) and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
    or (select private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  );

drop policy if exists "knowledge: creator or admin delete" on public.knowledge_documents;
create policy "knowledge: creator or admin delete" on public.knowledge_documents
  for delete to authenticated
  using (
    (created_by = (select auth.uid()) and (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[])))
    or (select private.has_workspace_role(workspace_id, array['owner', 'admin']::public.workspace_role[]))
  );

-- ---- 4. Nobody can sign rows in someone else's name; chunks stay with their document ----
drop policy if exists "memory: contributors write" on public.memory_entries;
create policy "memory: contributors write" on public.memory_entries
  for insert to authenticated
  with check (
    (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[]))
    and coalesce(created_by, (select auth.uid())) = (select auth.uid())
  );
drop policy if exists "knowledge: contributors add" on public.knowledge_documents;
create policy "knowledge: contributors add" on public.knowledge_documents
  for insert to authenticated
  with check (
    (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[]))
    and coalesce(created_by, (select auth.uid())) = (select auth.uid())
  );
drop policy if exists "chunks: contributors add" on public.knowledge_chunks;
create policy "chunks: contributors add" on public.knowledge_chunks
  for insert to authenticated
  with check (
    (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[]))
    and exists (select 1 from public.knowledge_documents d where d.id = document_id and d.workspace_id = knowledge_chunks.workspace_id)
  );

-- ---- 5. Owners and admins change only a workspace's settings, not its bookkeeping ----
-- (who made it, its address, and the spending-alert markers stay with the server)
revoke update on public.workspaces from authenticated, anon;
grant update (name, industry, company_size, timezone, logo_url, task_cap_usd, monthly_limit_usd, quality, business_context)
  on public.workspaces to authenticated;

-- ---- 6. Approved, two-step-verified sessions only, like the other tables ----
do $$
declare t text;
begin
  foreach t in array array['trusted_actions', 'vercel_deploys', 'chat_model_picks', 'user_chat_settings', 'push_subscriptions', 'message_feedback', 'workspace_requests']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "mfa: two-step verified" on public.%I', t);
      execute format('create policy "mfa: two-step verified" on public.%I as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()))', t);
    end if;
  end loop;
end $$;
