-- People who tried to use Baba during maintenance: when an administrator turns maintenance off,
-- each of them (and only them) gets one "Baba is back" email.
-- Only the server reads and writes this table (with the secret key); signed-in users can't.
-- Safe to run more than once.

create table if not exists public.maintenance_visitors (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  -- When they last ran into maintenance
  last_seen_at timestamptz not null default now(),
  -- When the "we're back" email went out; null = still to send (set back to null on a new visit)
  notified_at timestamptz
);

create index if not exists maintenance_visitors_waiting on public.maintenance_visitors (user_id) where notified_at is null;

alter table public.maintenance_visitors enable row level security;
-- No policies: nobody but the server (service role) can see or change these rows
revoke all on public.maintenance_visitors from anon, authenticated;
