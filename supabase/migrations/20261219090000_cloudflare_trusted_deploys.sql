-- Trusted actions for Cloudflare: an owner or admin can now say "Always allow putting this website on
-- Cloudflare" on the approval card, the same as for a Vercel project. A new kind of trust:
--
--   cloudflare_deploy  deploys of one Baba website on Cloudflare (by its Cloudflare site name),
--                      for an hour, a day, or until removed
--
-- Until this is run, everything works as before; only that new choice fails with a message.
-- Safe to run more than once.

do $$
declare
  c record;
begin
  -- The two checks on "kind" (their names were made by Postgres when the table was created)
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.trusted_actions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.trusted_actions drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.trusted_actions
  add constraint trusted_actions_kind_check check (kind in ('vercel_deploy', 'cloudflare_deploy', 'dns'));

-- Deploys may be trusted until removed; DNS changes always end
alter table public.trusted_actions
  add constraint trusted_actions_expiry_check check (kind in ('vercel_deploy', 'cloudflare_deploy') or expires_at is not null);
