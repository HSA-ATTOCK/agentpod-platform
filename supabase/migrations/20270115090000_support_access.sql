-- Baba support (a platform administrator) joins a customer's workspace to use its chats like a
-- member (src/lib/platform/support-access.ts). support_access says who joined that way and until
-- when; Baba's server removes the membership when it runs out (24 hours) or when they leave.
-- conversation_items.by_support marks each chat message a support person wrote. The database sets
-- it on its own, so the workspace's people always see which messages came from Baba support, and
-- nobody (not even an owner) can set it, clear it or fake it from the app.
-- Safe to run again.

create table if not exists public.support_access (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (workspace_id, user_id)
);

create index if not exists support_access_expires_idx on public.support_access (expires_at);
create index if not exists support_access_user_idx on public.support_access (user_id);

alter table public.support_access enable row level security;
drop policy if exists "mfa: two-step verified" on public.support_access;
create policy "mfa: two-step verified" on public.support_access as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
-- No other policy: only Baba's server (service role) reads and writes it
revoke all on public.support_access from anon, authenticated;
grant select, insert, update, delete on public.support_access to service_role;

alter table public.conversation_items add column if not exists by_support boolean not null default false;

create or replace function private.mark_support_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- auth.uid() is null for Baba's own server (its writes are never support messages)
    new.by_support := exists (
      select 1 from public.support_access s
      where s.workspace_id = new.workspace_id
        and s.user_id = (select auth.uid())
        and s.expires_at > now()
    );
  else
    new.by_support := old.by_support;
  end if;
  return new;
end;
$$;

revoke all on function private.mark_support_message() from public, anon, authenticated;

drop trigger if exists conversation_items_mark_support on public.conversation_items;
create trigger conversation_items_mark_support
  before insert or update on public.conversation_items
  for each row execute function private.mark_support_message();
