-- Likes and dislikes on Baba's messages (the thumbs under each reply in Ask Baba).
--
-- One row per person per message. The person can add a note ("what was wrong?" / "what did you
-- like?"). A copy of the message and of what they asked is kept with it, so the platform admin can
-- read it on Admin → Feedback without opening the workspace's chats.
--
-- On Admin → Feedback the platform admin marks feedback as fixed, with a note on what was done, and
-- can tell the person it's fixed (a notification). Changing the rating or the note opens it again.
--
-- People read their own rows through Row Level Security (to show their thumbs after a reload);
-- only Baba's server writes (it checks the chat and message belong to the person's workspace).
-- Safe to run more than once.

create table if not exists public.message_feedback (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  -- The chat item's id (conversation_items.client_id)
  item_id text not null check (length(item_id) between 1 and 100),
  user_id uuid not null references auth.users (id) on delete cascade,
  rating text not null check (rating in ('up', 'down')),
  note text not null default '' check (length(note) <= 2000),
  -- Copies at the time of rating: Baba's message as plain text, and what the person had asked
  message text not null default '' check (length(message) <= 4000),
  request text not null default '' check (length(request) <= 2000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  -- What the platform admin did about it
  admin_note text not null default '' check (length(admin_note) <= 2000),
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, conversation_id, item_id)
);

create index if not exists message_feedback_admin_idx on public.message_feedback (status, rating, updated_at desc);
create index if not exists message_feedback_conversation_idx on public.message_feedback (conversation_id, user_id);
create index if not exists message_feedback_workspace_idx on public.message_feedback (workspace_id);

alter table public.message_feedback enable row level security;
drop policy if exists "message_feedback: own read" on public.message_feedback;
create policy "message_feedback: own read" on public.message_feedback
  for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on table public.message_feedback from anon, authenticated;

comment on table public.message_feedback is 'Likes and dislikes on Baba''s messages, with the person''s note (Admin → Feedback).';
