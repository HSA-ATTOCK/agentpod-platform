-- Usage billing (pay as you go through Stripe): a plan can charge for AI use on top of its price.
--   subscription_plans.usage_markup_percent  margin added to the AI cost (empty = no usage billing on this plan)
--   subscription_plans.included_usage_usd    AI cost included in the plan each billing period (only use above it is charged)
--   workspace_billing.current_period_start   start of the Stripe billing period (from the webhook)
--   workspace_billing.usage_item_id          the subscription's pay-as-you-go item (Stripe si_…)
--   usage_reports                            each amount sent to Stripe: from_cents → to_cents of a period's charge
--
-- Run this once in the Supabase SQL editor. Safe to run again.

alter table public.subscription_plans add column if not exists usage_markup_percent integer
  check (usage_markup_percent is null or usage_markup_percent between 0 and 500);
alter table public.subscription_plans add column if not exists included_usage_usd numeric(10, 2) not null default 0
  check (included_usage_usd >= 0);
alter table public.workspace_billing add column if not exists current_period_start timestamptz;
alter table public.workspace_billing add column if not exists usage_item_id text;

create table if not exists public.usage_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  period_start timestamptz not null,
  period_end timestamptz not null,
  from_cents integer not null check (from_cents >= 0),
  to_cents integer not null check (to_cents > from_cents),
  identifier text not null unique,
  status text not null default 'pending' check (status in ('pending', 'sent')),
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  -- One step from each starting amount: two servers at once can't both send the same increase
  unique (workspace_id, period_start, from_cents)
);
create index if not exists usage_reports_workspace_period on public.usage_reports (workspace_id, period_start desc);

alter table public.usage_reports enable row level security;
drop policy if exists "usage reports: members read" on public.usage_reports;
create policy "usage reports: members read" on public.usage_reports for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));
drop policy if exists "mfa: two-step verified" on public.usage_reports;
create policy "mfa: two-step verified" on public.usage_reports as restrictive for all to authenticated
  using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
-- Only the server (secret key) writes it
revoke insert, update, delete on public.usage_reports from anon, authenticated;
grant select on public.usage_reports to authenticated;
grant select, insert, update, delete on public.usage_reports to service_role;
