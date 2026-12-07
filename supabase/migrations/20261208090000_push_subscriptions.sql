-- Phone and computer notifications (web push). One row per device a person turned notifications on for.
-- Baba's server adds and sends them (it checks who is signed in); people can see and remove their own.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Where the browser's push service accepts messages for this device (unique per device and browser)
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  -- "iPhone · Safari", "Android · Chrome", ... so people can tell their devices apart
  device text not null default '' check (char_length(device) <= 100),
  created_at timestamptz not null default now(),
  last_sent_at timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists "push: own read" on public.push_subscriptions;
create policy "push: own read" on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "push: own remove" on public.push_subscriptions;
create policy "push: own remove" on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
