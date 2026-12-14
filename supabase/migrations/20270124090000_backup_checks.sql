-- Admin → System health → Backups: each run of the backup check (what it found and how many rows each
-- main table had, to spot lost data next time), and each restore test a platform administrator noted.
--   kind  'check' (the one-click check) or 'restore_drill' ("I tested a restore")
--
-- Run this once in the Supabase SQL editor. Safe to run again.

create table if not exists public.backup_checks (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'check' check (kind in ('check', 'restore_drill')),
  ok boolean,
  results jsonb not null default '[]'::jsonb,
  counts jsonb,
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists backup_checks_kind_created on public.backup_checks (kind, created_at desc);

alter table public.backup_checks enable row level security;
-- No policies: only the server (secret key) reads and writes it
revoke all on public.backup_checks from anon, authenticated;
grant select, insert, update, delete on public.backup_checks to service_role;
