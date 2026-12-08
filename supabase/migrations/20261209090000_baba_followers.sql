-- Which Baba server is following each running task.
--
-- A task keeps running on Claude's side when you close the app. One Baba server "follows" it:
-- it runs the connected tools Baba asks for, records the cost and outcome, and sends the
-- email / phone notifications (approval needed, paused at the cap, done, failed). This table
-- makes sure only ONE server does that per conversation when more than one is running (so a
-- tool never runs twice and you never get the same notification twice). A server holds a
-- short lease and renews it while it follows; if the server stops, the lease runs out and
-- another server picks the task up within a minute or two.
--
-- Only Baba's server (the secret key) can use this.

create table if not exists public.baba_followers (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  holder text not null,
  lease_until timestamptz not null
);

alter table public.baba_followers enable row level security;
-- No policies: nobody but the server (which bypasses Row Level Security) can touch it
revoke all on table public.baba_followers from anon, authenticated;

-- Takes (or renews) the lease for p_holder. With p_force it takes it over from another server
-- (a new message was sent through this server). Returns true when p_holder now holds it.
create or replace function public.claim_baba_follower(p_conversation uuid, p_holder text, p_seconds integer, p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_conversation is null or p_holder is null or length(p_holder) = 0 or length(p_holder) > 100
     or p_seconds is null or p_seconds < 5 or p_seconds > 3600 then
    raise exception 'claim_baba_follower: bad arguments';
  end if;

  insert into public.baba_followers as f (conversation_id, holder, lease_until)
  values (p_conversation, p_holder, clock_timestamp() + make_interval(secs => p_seconds))
  on conflict (conversation_id) do update
    set holder = excluded.holder, lease_until = excluded.lease_until
    where p_force or f.holder = excluded.holder or f.lease_until < clock_timestamp();
  return found;
end;
$$;

-- Lets go of the lease (only if p_holder still holds it).
create or replace function public.release_baba_follower(p_conversation uuid, p_holder text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.baba_followers where conversation_id = p_conversation and holder = p_holder;
$$;

revoke all on function public.claim_baba_follower(uuid, text, integer, boolean) from public, anon, authenticated;
revoke all on function public.release_baba_follower(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_baba_follower(uuid, text, integer, boolean) to service_role;
grant execute on function public.release_baba_follower(uuid, text) to service_role;
