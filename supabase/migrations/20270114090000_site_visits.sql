-- Visitor counts for websites Baba made (no cookies; see src/lib/sites/visits-core.ts).
-- site_visit_days: per website and day, the total, each page and each site visitors came from.
-- site_visitors: who was already counted today (a daily-changing hash, never an internet address),
-- kept for two days only. Only Baba's server reads and writes these (the website's page shows them).
-- Safe to run again.

create table if not exists public.site_visit_days (
  site_id uuid not null references public.sites (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  -- total (key ''), page (key = the page, e.g. /menu) or source (key = the other site, e.g. google.com)
  kind text not null check (kind in ('total', 'page', 'source')),
  key text not null default '' check (char_length(key) <= 200),
  views integer not null default 0 check (views >= 0),
  visitors integer not null default 0 check (visitors >= 0),
  primary key (site_id, day, kind, key)
);

create index if not exists site_visit_days_workspace_day_idx on public.site_visit_days (workspace_id, day);

create table if not exists public.site_visitors (
  site_id uuid not null references public.sites (id) on delete cascade,
  day date not null,
  visitor text not null check (char_length(visitor) between 8 and 64),
  -- '' for the website, or the page
  key text not null default '' check (char_length(key) <= 200),
  primary key (site_id, day, visitor, key)
);

create index if not exists site_visitors_day_idx on public.site_visitors (day);

alter table public.site_visit_days enable row level security;
alter table public.site_visitors enable row level security;
drop policy if exists "mfa: two-step verified" on public.site_visit_days;
create policy "mfa: two-step verified" on public.site_visit_days as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
drop policy if exists "mfa: two-step verified" on public.site_visitors;
create policy "mfa: two-step verified" on public.site_visitors as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
revoke all on public.site_visit_days from anon, authenticated;
revoke all on public.site_visitors from anon, authenticated;

-- One page view: counts the view, and the visitor once a day for the website and once for the page.
create or replace function public.record_site_visit(p_site uuid, p_workspace uuid, p_day date, p_path text, p_visitor text, p_source text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_site integer;
  new_page integer;
begin
  insert into public.site_visitors (site_id, day, visitor, key) values (p_site, p_day, p_visitor, '') on conflict do nothing;
  get diagnostics new_site = row_count;
  insert into public.site_visitors (site_id, day, visitor, key) values (p_site, p_day, p_visitor, p_path) on conflict do nothing;
  get diagnostics new_page = row_count;

  insert into public.site_visit_days as d (site_id, workspace_id, day, kind, key, views, visitors)
  values (p_site, p_workspace, p_day, 'total', '', 1, new_site)
  on conflict (site_id, day, kind, key) do update set views = d.views + 1, visitors = d.visitors + excluded.visitors;

  insert into public.site_visit_days as d (site_id, workspace_id, day, kind, key, views, visitors)
  values (p_site, p_workspace, p_day, 'page', p_path, 1, new_page)
  on conflict (site_id, day, kind, key) do update set views = d.views + 1, visitors = d.visitors + excluded.visitors;

  if coalesce(p_source, '') <> '' then
    insert into public.site_visit_days as d (site_id, workspace_id, day, kind, key, views, visitors)
    values (p_site, p_workspace, p_day, 'source', p_source, 1, new_site)
    on conflict (site_id, day, kind, key) do update set views = d.views + 1, visitors = d.visitors + excluded.visitors;
  end if;
end;
$$;

revoke all on function public.record_site_visit(uuid, uuid, date, text, text, text) from public, anon, authenticated;
grant execute on function public.record_site_visit(uuid, uuid, date, text, text, text) to service_role;
