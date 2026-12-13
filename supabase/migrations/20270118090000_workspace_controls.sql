-- More workspace controls (January 2027). Only Baba's server (service role) reads and writes these
-- tables; the app's API routes check who may change what. Safe to run again.
--
-- workspace_controls: per-workspace settings set by an owner or admin
--   auto_topup_usd  automatic top-up allowance per chat per month (0 = off; Settings → AI & spending)
--   retention_days  delete chats with no activity for this many days (null = keep everything)
-- chat_cap_raises: every raise of a chat's spending cap (Continue, or automatic), so the automatic
--   allowance can be counted per chat per month and admins can see who raised what.

create table if not exists public.workspace_controls (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  auto_topup_usd numeric(10, 2) not null default 0 check (auto_topup_usd >= 0 and auto_topup_usd <= 1000),
  retention_days integer check (retention_days is null or retention_days between 30 and 3650),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

create table if not exists public.chat_cap_raises (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  cents integer not null check (cents > 0),
  automatic boolean not null default false,
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists chat_cap_raises_conversation_idx on public.chat_cap_raises (conversation_id, created_at desc);
create index if not exists chat_cap_raises_workspace_idx on public.chat_cap_raises (workspace_id, created_at desc);

alter table public.workspace_controls enable row level security;
alter table public.chat_cap_raises enable row level security;
-- No policies: only Baba's server (service role) reads and writes them
revoke all on public.workspace_controls from anon, authenticated;
revoke all on public.chat_cap_raises from anon, authenticated;
grant select, insert, update, delete on public.workspace_controls to service_role;
grant select, insert, update, delete on public.chat_cap_raises to service_role;

-- task_templates: requests saved from a chat so anyone in the workspace can start them again
--   (Ask Baba → a new chat → "Your team's templates"). Members read them; members who can give tasks
--   add them; the person who saved one, or an owner or admin, removes it. Checked by the app's API.
create table if not exists public.task_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists task_templates_workspace_idx on public.task_templates (workspace_id, created_at desc);

alter table public.task_templates enable row level security;
revoke all on public.task_templates from anon, authenticated;
grant select, insert, update, delete on public.task_templates to service_role;

-- message_comments: notes teammates leave on one of Baba's replies (or a file it made) in a chat.
--   The ones not sent yet go to Baba with the next message in that chat (sent_at is then set).
--   item_id is the chat item's id (conversation_items.client_id). Checked by the app's API.
create table if not exists public.message_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  item_id text not null check (char_length(item_id) between 1 and 200),
  excerpt text not null default '' check (char_length(excerpt) <= 200),
  body text not null check (char_length(body) between 1 and 2000),
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists message_comments_conversation_idx on public.message_comments (conversation_id, created_at);

alter table public.message_comments enable row level security;
revoke all on public.message_comments from anon, authenticated;
grant select, insert, update, delete on public.message_comments to service_role;
