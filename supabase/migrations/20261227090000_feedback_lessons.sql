-- Baba learns from feedback (Admin → Feedback → Teach Baba).
--
-- From a like or dislike, Claude suggests a short lesson ("Always include the order number when
-- replying to suppliers"). The platform admin edits it and chooses where it goes:
--   * workspace: a Memory entry in that person's workspace (source 'feedback'), so Baba uses it in
--     that workspace's new chats and the workspace can see, edit or delete it on the Memory page;
--   * everyone: a Baba-wide lesson (baba_lessons), added to every workspace's new chats.
--
-- Run after 20261226090000_message_feedback.sql. Safe to run more than once.

-- Memory entries can now come from feedback, as well as from people ('user') and Baba ('baba')
alter table public.memory_entries drop constraint if exists memory_entries_source_check;
alter table public.memory_entries
  add constraint memory_entries_source_check check (source in ('user', 'baba', 'feedback'));

-- Baba-wide lessons. Only Baba's server reads and writes them (no policies for signed-in people).
create table if not exists public.baba_lessons (
  id uuid primary key default gen_random_uuid(),
  content text not null check (length(content) between 1 and 500),
  enabled boolean not null default true,
  feedback_id uuid references public.message_feedback (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists baba_lessons_enabled_idx on public.baba_lessons (enabled, created_at);
alter table public.baba_lessons enable row level security;
revoke all on table public.baba_lessons from anon, authenticated;
comment on table public.baba_lessons is 'Lessons from feedback that apply to every workspace (Admin → Feedback → Lessons).';

-- What was learned from a piece of feedback, so the person can see it and the admin can undo it
alter table public.message_feedback add column if not exists lesson text not null default '' check (length(lesson) <= 500);
alter table public.message_feedback add column if not exists lesson_scope text check (lesson_scope in ('workspace', 'everyone'));
-- The memory_entries row (workspace) or baba_lessons row (everyone) made from it
alter table public.message_feedback add column if not exists lesson_ref uuid;
