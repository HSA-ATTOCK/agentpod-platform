-- File rows stay in their own workspace (access review, 2027-01-06).
-- Before: a member of workspace A could add a file row in A pointing at a chat or task of workspace B
-- (the rule only checked the file's own workspace), and Baba's file list then showed B's chat title.
-- Baba's server writes file rows for chats; this rule is for anything written with a member's own sign-in.
-- Safe to run more than once.

drop policy if exists "files: contributors create" on public.files;
create policy "files: contributors create" on public.files
  for insert to authenticated
  with check (
    (select private.has_workspace_role(workspace_id, array['owner', 'admin', 'member']::public.workspace_role[]))
    and (conversation_id is null or exists (
      select 1 from public.conversations c where c.id = conversation_id and c.workspace_id = files.workspace_id))
    and (task_id is null or exists (
      select 1 from public.tasks t where t.id = task_id and t.workspace_id = files.workspace_id))
  );
