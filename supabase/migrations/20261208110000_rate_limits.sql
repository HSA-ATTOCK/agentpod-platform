-- Shared rate limits: every Baba server counts in the same place, so limits hold when more than
-- one server runs (before, each server counted on its own). Only Baba's server (the secret key)
-- can use this; people's own sign-ins can't read, change or call it.
--
-- Counting: one row per key per time window ("bucket"). The limit is checked against a sliding
-- estimate (the current bucket plus the part of the previous one still inside the window), so a
-- burst right at a bucket boundary can't get double the limit.

create unlogged table if not exists public.rate_limit_hits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  expires_at timestamptz not null,
  primary key (key, window_start)
);

alter table public.rate_limit_hits enable row level security;
-- No policies: nobody but the server (which bypasses Row Level Security) can touch it
revoke all on table public.rate_limit_hits from anon, authenticated;

create index if not exists rate_limit_hits_expires_at_idx on public.rate_limit_hits (expires_at);

-- Counts one call for p_key. Returns 0 when allowed, otherwise the seconds to wait.
create or replace function public.rate_limit_hit(p_key text, p_max integer, p_window_seconds integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window interval;
  v_start timestamptz;
  v_now timestamptz := clock_timestamp();
  v_hits integer;
  v_prev integer;
  v_elapsed double precision;
  v_estimate double precision;
begin
  if p_key is null or length(p_key) = 0 or length(p_key) > 300
     or p_max is null or p_max < 1
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 604800 then
    raise exception 'rate_limit_hit: bad arguments';
  end if;

  v_window := make_interval(secs => p_window_seconds);
  v_start := to_timestamp(floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds);

  insert into public.rate_limit_hits as r (key, window_start, hits, expires_at)
  values (p_key, v_start, 1, v_start + 2 * v_window)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;

  select hits into v_prev from public.rate_limit_hits where key = p_key and window_start = v_start - v_window;

  -- Now and then, clear out old buckets (cheap: uses the index)
  if random() < 0.02 then
    delete from public.rate_limit_hits where expires_at < v_now;
  end if;

  v_elapsed := extract(epoch from (v_now - v_start)) / p_window_seconds;
  v_estimate := coalesce(v_prev, 0) * (1 - v_elapsed) + v_hits;
  if v_estimate <= p_max then
    return 0;
  end if;
  -- Wait until the current bucket ends (the earliest the estimate is sure to drop)
  return greatest(1, ceil(extract(epoch from (v_start + v_window - v_now)))::integer);
end;
$$;

revoke all on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;
