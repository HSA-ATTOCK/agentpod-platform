-- Replay links: a read-only public page that replays how Baba did a task, step by step
-- (Ask Baba → chat menu → "Share replay link"). For showing clients or for marketing.
--
-- One row per link. The token is the secret part of the address (/replay/<token>); anyone who has
-- it can watch the replay, until the link is stopped (revoked_at). A chat has at most one working
-- link at a time: making a new one stops the old one.
--
-- The replay page shows the chat's messages and the names of its steps only: never files,
-- connection or key boxes, approval details or error text (see src/lib/replay.ts).
--
-- Only Baba's server reads and writes this table (it checks the person may share the chat), so
-- Row Level Security is on with no policies for signed-in users or visitors.
-- Safe to run more than once.

create table if not exists public.conversation_shares (
  id uuid primary key default gen_random_uuid(),
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{32,64}$'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  views integer not null default 0 check (views >= 0),
  last_viewed_at timestamptz
);

-- At most one working link per chat
create unique index if not exists conversation_shares_one_active_idx
  on public.conversation_shares (conversation_id) where revoked_at is null;
create index if not exists conversation_shares_workspace_idx on public.conversation_shares (workspace_id);

alter table public.conversation_shares enable row level security;
revoke all on table public.conversation_shares from anon, authenticated;

comment on table public.conversation_shares is 'Public read-only replay links for Ask Baba chats (/replay/<token>).';
