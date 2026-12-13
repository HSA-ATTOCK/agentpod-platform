-- Models per chat, for Baba and each specialist (src/lib/baba/agent-models.ts):
-- conversations.agent_models  models picked in this chat for single agents, e.g.
--                             {"website-builder": {"model": "claude-opus-5-5", "effort": "high"}}
-- conversations.chat_model    the chat's model (picked under the message box) when its team was set up
-- conversations.team_key      which models the chat's current Claude session runs on; when the picks no
--                             longer match it, the chat carries on in a new session on the new models
-- agent_team_copies           copies of Baba's agents on other models (src/lib/baba/model-teams.ts),
--                             made once per model and reused. Only Baba's server uses it.
-- Before this is run, chats work as before (Baba on the chat's model, specialists on the admin's).
-- Safe to run again.

alter table public.conversations add column if not exists agent_models jsonb not null default '{}'::jsonb;
alter table public.conversations add column if not exists chat_model jsonb;
alter table public.conversations add column if not exists team_key text;

create table if not exists public.agent_team_copies (
  key text primary key,
  claude_agent_id text not null,
  fingerprint text not null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.agent_team_copies enable row level security;
-- No policy: only Baba's server (service role) reads and writes it
revoke all on public.agent_team_copies from anon, authenticated;
grant select, insert, update, delete on public.agent_team_copies to service_role;
