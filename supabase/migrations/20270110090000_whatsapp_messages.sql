-- WhatsApp Business messages: what customers sent to the workspace's WhatsApp number (from Meta's
-- signed webhook) and what Baba sent from it (each one approved by a person in the chat first).
-- Only Baba's server reads and writes these; people see them through Baba in the chat.
-- Disconnecting WhatsApp keeps the history; deleting the workspace removes it.

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  integration_id uuid references public.integrations (id) on delete set null,
  -- WhatsApp's own id for the message (wamid…): a message Meta sends twice is saved once
  wa_message_id text not null,
  direction text not null check (direction in ('in', 'out')),
  -- The customer's number, digits only with the country code
  contact_wa_id text not null,
  contact_name text,
  type text not null default 'text',
  body text not null default '',
  status text not null default 'received' check (status in ('received', 'sent', 'delivered', 'read', 'failed')),
  -- Why a message didn't arrive, in plain words
  error text,
  sent_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, wa_message_id)
);

create index if not exists whatsapp_messages_contact_idx on public.whatsapp_messages (workspace_id, contact_wa_id, created_at desc);
create index if not exists whatsapp_messages_recent_idx on public.whatsapp_messages (workspace_id, created_at desc);

alter table public.whatsapp_messages enable row level security;

drop policy if exists "mfa: two-step verified" on public.whatsapp_messages;
create policy "mfa: two-step verified" on public.whatsapp_messages as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

-- No policies for people: nothing is readable or writable from the browser
revoke all on public.whatsapp_messages from anon, authenticated;
