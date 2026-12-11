-- Online booking for websites Baba builds: one booking page per website (services, opening hours,
-- rules, an optional Google or Microsoft calendar) and the bookings customers make on it.
-- Customers book on Baba's own address (/book/<site slug>), so these are only read and written by
-- Baba's server; people see them through Baba (Websites page and chat).
-- book_slot is the only way bookings are made: it stops two customers getting the same time (more
-- than the page's capacity), even when they press "Book" at the same moment.
-- Deleting the website (or the workspace) removes its booking page and bookings.

create table if not exists public.booking_pages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  site_id uuid not null unique references public.sites (id) on delete cascade,
  enabled boolean not null default true,
  time_zone text not null,
  -- [{ id, name, minutes, price, description }]
  services jsonb not null default '[]',
  -- { "mon": [["09:00", "17:00"]], ... } in the business's own time
  hours jsonb not null default '{}',
  -- ["2027-12-25", ...]
  closed_dates jsonb not null default '[]',
  min_notice_minutes int not null default 120 check (min_notice_minutes between 0 and 43200),
  max_days_ahead int not null default 60 check (max_days_ahead between 1 and 365),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 240),
  step_minutes int not null default 30 check (step_minutes between 5 and 120),
  -- How many customers can be booked at the same time
  capacity int not null default 1 check (capacity between 1 and 50),
  clock text not null default '24h' check (clock in ('12h', '24h')),
  calendar_provider text check (calendar_provider in ('google', 'microsoft')),
  calendar_account text,
  contact_email text,
  contact_phone text,
  confirmation_note text,
  -- When the managers were last told the calendar couldn't be read (at most every 6 hours)
  calendar_warned_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists booking_pages_workspace_idx on public.booking_pages (workspace_id);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  page_id uuid not null references public.booking_pages (id) on delete cascade,
  -- Short code the customer sees (e.g. K7Q2MX)
  reference text not null,
  service_name text not null,
  service_minutes int not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  customer_name text not null,
  customer_email text not null,
  customer_phone text,
  note text,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  cancelled_by text check (cancelled_by in ('customer', 'business')),
  cancelled_at timestamptz,
  -- sha256 of the secret in the customer's cancel link (the link itself is never stored)
  cancel_token_hash text not null unique,
  -- The event added to the business's calendar, if any
  calendar_provider text,
  -- The calendar account the event went into (null: the workspace's default account)
  calendar_account text,
  calendar_event_id text,
  calendar_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index if not exists bookings_page_time_idx on public.bookings (page_id, starts_at) where status = 'confirmed';
create index if not exists bookings_workspace_idx on public.bookings (workspace_id, starts_at desc);
create index if not exists bookings_site_idx on public.bookings (site_id, starts_at desc);
create index if not exists bookings_email_idx on public.bookings (page_id, customer_email, created_at desc);

drop trigger if exists booking_pages_updated_at on public.booking_pages;
create trigger booking_pages_updated_at before update on public.booking_pages
  for each row execute function private.set_updated_at();
drop trigger if exists bookings_updated_at on public.bookings;
create trigger bookings_updated_at before update on public.bookings
  for each row execute function private.set_updated_at();

alter table public.booking_pages enable row level security;
alter table public.bookings enable row level security;

drop policy if exists "mfa: two-step verified" on public.booking_pages;
create policy "mfa: two-step verified" on public.booking_pages as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
drop policy if exists "mfa: two-step verified" on public.bookings;
create policy "mfa: two-step verified" on public.bookings as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

-- No policies for people: nothing is readable or writable from the browser
revoke all on public.booking_pages from anon, authenticated;
revoke all on public.bookings from anon, authenticated;

-- Books a time if there's room. Returns the new booking's id, or null when the time is taken (or the
-- page is switched off or unknown). The page row is locked first, so bookings for one page are made one
-- at a time and two customers can never both get the last place. A booking counts against a time when it
-- overlaps it, including the page's gap between bookings (the same rule the booking page uses).
create or replace function public.book_slot(p_page_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_details jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  page record;
  gap interval;
  taken int;
  new_id uuid;
begin
  select id, workspace_id, site_id, enabled, capacity, buffer_minutes
    into page
    from public.booking_pages
    where id = p_page_id
    for update;
  if not found or not page.enabled then
    return null;
  end if;
  gap := make_interval(mins => page.buffer_minutes);
  -- The most bookings at any one moment of the new time. Each booking keeps its place until its
  -- end plus the gap; at the same moment, one ending frees its place before the next takes it.
  -- (src/lib/bookings/slots.ts peakBookings counts the same way.)
  select coalesce(max(running), 0) into taken
    from (
      select sum(change) over (order by moment, change rows unbounded preceding) as running
        from (
          select greatest(b.starts_at, p_starts_at) as moment, 1 as change
            from public.bookings b
            where b.page_id = p_page_id and b.status = 'confirmed'
              and b.starts_at < p_ends_at + gap and b.ends_at + gap > p_starts_at
          union all
          select least(b.ends_at, p_ends_at) + gap, -1
            from public.bookings b
            where b.page_id = p_page_id and b.status = 'confirmed'
              and b.starts_at < p_ends_at + gap and b.ends_at + gap > p_starts_at
        ) points
    ) moments;
  if taken >= page.capacity then
    return null;
  end if;
  insert into public.bookings (
    workspace_id, site_id, page_id, reference, service_name, service_minutes, starts_at, ends_at,
    customer_name, customer_email, customer_phone, note, cancel_token_hash
  ) values (
    page.workspace_id, page.site_id, page.id,
    p_details ->> 'reference', p_details ->> 'service_name', (p_details ->> 'service_minutes')::int,
    p_starts_at, p_ends_at,
    p_details ->> 'customer_name', p_details ->> 'customer_email', p_details ->> 'customer_phone', p_details ->> 'note',
    p_details ->> 'cancel_token_hash'
  )
  returning id into new_id;
  return new_id;
end;
$$;

revoke execute on function public.book_slot(uuid, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.book_slot(uuid, timestamptz, timestamptz, jsonb) to service_role;
