-- Daily checks of every website's links (preview, live address, own domain, Vercel and Cloudflare).
-- One row per link: the last result, so owners are told when a site breaks and when it's fixed,
-- not every day. Only Baba's server reads and writes it (the website's page shows it).
-- Safe to run again.

create table if not exists public.site_link_checks (
  site_id uuid not null references public.sites (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null check (char_length(url) between 8 and 500),
  -- preview, live, domain, vercel or cloudflare
  kind text not null check (kind in ('preview', 'live', 'domain', 'vercel', 'cloudflare')),
  checked_at timestamptz,
  -- A server checking it now (so two servers don't check the same link at once)
  claimed_at timestamptz,
  -- ok: nothing to fix; broken: visitors can't use the site
  ok boolean,
  broken boolean,
  summary text check (summary is null or char_length(summary) <= 4000),
  primary key (site_id, url)
);

create index if not exists site_link_checks_workspace_idx on public.site_link_checks (workspace_id);
create index if not exists site_link_checks_checked_idx on public.site_link_checks (checked_at nulls first);

alter table public.site_link_checks enable row level security;
drop policy if exists "mfa: two-step verified" on public.site_link_checks;
create policy "mfa: two-step verified" on public.site_link_checks as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
revoke all on public.site_link_checks from anon, authenticated;
