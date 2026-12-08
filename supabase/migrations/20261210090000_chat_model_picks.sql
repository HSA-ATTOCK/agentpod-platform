-- The model picked in Ask Baba, kept on the server so it follows you to your other devices.
--
-- Until now a pick lived only in the browser it was made in: picking Opus for a chat on your laptop
-- didn't show on your phone until you sent a message. Two small tables:
--
--   chat_model_picks    a model picked for a chat that has started, waiting for the chat's next
--                       message (which moves the chat to it). The row goes once that message is sent.
--   user_chat_settings  the model you picked for your new chats (one row per person).
--
-- model and effort both empty (null) mean "Baba's usual setting". The browser reads them through
-- Row Level Security; only Baba's server writes them (it checks who may change which chat), so a
-- pick never changes a chat's place in the chat list. Safe to run more than once.

create table if not exists public.chat_model_picks (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  model text check (model is null or length(model) between 1 and 100),
  effort text check (effort is null or effort in ('low', 'medium', 'high')),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check ((model is null) = (effort is null))
);

create index if not exists chat_model_picks_workspace_idx on public.chat_model_picks (workspace_id);

alter table public.chat_model_picks enable row level security;
drop policy if exists "chat_model_picks: members read" on public.chat_model_picks;
create policy "chat_model_picks: members read" on public.chat_model_picks
  for select to authenticated using ((select private.is_workspace_member(workspace_id)));
revoke insert, update, delete on table public.chat_model_picks from anon, authenticated;

create table if not exists public.user_chat_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  model text check (model is null or length(model) between 1 and 100),
  effort text check (effort is null or effort in ('low', 'medium', 'high')),
  updated_at timestamptz not null default now(),
  check ((model is null) = (effort is null))
);

alter table public.user_chat_settings enable row level security;
drop policy if exists "user_chat_settings: own row" on public.user_chat_settings;
create policy "user_chat_settings: own row" on public.user_chat_settings
  for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on table public.user_chat_settings from anon, authenticated;

comment on table public.chat_model_picks is 'A model picked for a started chat, used from its next message (Ask Baba).';
comment on table public.user_chat_settings is 'The model each person picked for their new chats (Ask Baba).';
