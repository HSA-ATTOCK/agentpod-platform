/**
 * Sharing a connection with another workspace, on a REAL PostgreSQL (a throwaway one started for this
 * test): the other workspace gets a link with no key of its own, only the invited owner can accept, the
 * link can't be changed or given a key from the other side, it follows the original, and it disappears
 * when the original goes. Skipped when PostgreSQL's programs aren't installed (initdb, pg_ctl, psql).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATION = join(__dirname, "../../supabase/migrations/20270117090000_integration_shares.sql");
const versions = existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").sort().reverse() : [];
const BIN = versions.map((v) => `/usr/lib/postgresql/${v}/bin`).find((b) => existsSync(`${b}/initdb`));
const skip = !BIN ? "PostgreSQL isn't installed here" : false;

let dir = "";
const port = String(54000 + Math.floor(Math.random() * 900));
const asPostgres = (cmd: string, args: string[]) =>
  process.getuid?.() === 0 ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args], { stdio: "pipe" }) : execFileSync(cmd, args, { stdio: "pipe" });
const psqlArgs = (sql: string) => ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql];
const sql = (query: string) => execFileSync(`${BIN}/psql`, psqlArgs(query), { encoding: "utf8" }).trim();
/** The error PostgreSQL gives for a statement, or "" if it worked. */
const fails = (query: string) => {
  try {
    sql(query);
    return "";
  } catch (error) {
    return String((error as { stderr?: Buffer }).stderr ?? error);
  }
};

const A = "11111111-1111-1111-1111-111111111111"; // shares
const B = "22222222-2222-2222-2222-222222222222"; // receives
const C = "33333333-3333-3333-3333-333333333333"; // someone else's
const ALICE = "44444444-4444-4444-4444-444444444444"; // owner of A
const BOB = "55555555-5555-5555-5555-555555555555"; // owner of B, admin of C
const GMAIL = "66666666-6666-6666-6666-666666666666";
const VERCEL = "77777777-7777-7777-7777-777777777777";
const accept = (share: string, ws: string, who: string) => sql(`select public.accept_integration_share('${share}', '${ws}', '${who}')`);
const share = (integration: string, email = "bob@b.test", access = "read") =>
  sql(`insert into public.integration_shares (integration_id, from_workspace_id, to_email, access, shared_by) values ('${integration}', '${A}', '${email}', '${access}', '${ALICE}') returning id`);

before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "baba-pg-"));
  chmodSync(dir, 0o777);
  asPostgres(`${BIN}/initdb`, ["-D", join(dir, "data"), "-A", "trust", "-U", "postgres", "--no-sync"]);
  asPostgres(`${BIN}/pg_ctl`, ["-D", join(dir, "data"), "-o", `-k ${dir} -p ${port} -c listen_addresses='' -c fsync=off`, "-l", join(dir, "log"), "-w", "start"]);
  sql(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema private;
    create table auth.users (id uuid primary key, email text);
    create type public.workspace_role as enum ('owner', 'admin', 'member', 'viewer');
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.workspaces (id uuid primary key);
    create table public.workspace_members (workspace_id uuid references public.workspaces (id) on delete cascade, user_id uuid references auth.users (id) on delete cascade, role public.workspace_role not null, primary key (workspace_id, user_id));
    create table public.integrations (
      id uuid primary key default gen_random_uuid(),
      workspace_id uuid not null references public.workspaces (id) on delete cascade,
      provider text not null,
      status text not null default 'connected',
      connected_by uuid references auth.users (id) on delete set null,
      created_at timestamptz not null default now(),
      account_email text, scopes text[] not null default '{}',
      label text not null default '', is_default boolean not null default false, config jsonb not null default '{}'
    );
    create unique index integrations_unique_account on public.integrations (workspace_id, provider, lower(coalesce(account_email, label)));
    create table public.integration_credentials (
      integration_id uuid primary key references public.integrations (id) on delete cascade,
      workspace_id uuid not null references public.workspaces (id) on delete cascade,
      secret_enc text not null, access_token_enc text, access_token_expires_at timestamptz, updated_at timestamptz not null default now()
    );
    insert into auth.users values ('${ALICE}', 'alice@a.test'), ('${BOB}', 'Bob@B.test');
    insert into public.workspaces values ('${A}'), ('${B}'), ('${C}');
    insert into public.workspace_members values ('${A}', '${ALICE}', 'owner'), ('${B}', '${BOB}', 'owner'), ('${C}', '${BOB}', 'admin');
    insert into public.integrations (id, workspace_id, provider, account_email, label, scopes, config, is_default)
      values ('${GMAIL}', '${A}', 'google', 'alice@gmail.test', 'alice@gmail.test', '{gmail.readonly}', '{"oauth_client":"workspace"}', true),
             ('${VERCEL}', '${A}', 'vercel', null, 'Vercel', '{}', '{"teamId":"t1"}', false);
    insert into public.integration_credentials (integration_id, workspace_id, secret_enc) values ('${GMAIL}', '${A}', 'enc-refresh'), ('${VERCEL}', '${A}', 'enc-token');
  `);
  execFileSync(`${BIN}/psql`, ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-f", MIGRATION], { stdio: "pipe" });
});

after(() => {
  if (skip || !dir) return;
  try {
    asPostgres(`${BIN}/pg_ctl`, ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the migration runs again without errors (safe to re-run)", { skip }, () => {
  execFileSync(`${BIN}/psql`, ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-f", MIGRATION], { stdio: "pipe" });
});

test("only the invited owner can accept, into a workspace they own", { skip }, () => {
  const id = share(GMAIL);
  assert.match(fails(`select public.accept_integration_share('${id}', '${B}', '${ALICE}')`), /different email/, "someone else can't take it");
  assert.match(fails(`select public.accept_integration_share('${id}', '${C}', '${BOB}')`), /Only the owner/, "Bob is only an admin of C");
  sql(`insert into public.workspace_members values ('${A}', '${BOB}', 'owner')`);
  assert.match(fails(`select public.accept_integration_share('${id}', '${A}', '${BOB}')`), /already in that workspace/);
  sql(`delete from public.workspace_members where workspace_id = '${A}' and user_id = '${BOB}'`);
  assert.equal(sql(`select status from public.integration_shares where id = '${id}'`), "pending");
});

test("accepting adds a link with the original's details and no key of its own", { skip }, () => {
  const id = sql(`select id from public.integration_shares where integration_id = '${GMAIL}'`);
  const link = accept(id, B, BOB);
  const row = sql(`select workspace_id, provider, account_email, label, share_access, shared_from, share_id, is_default, config->>'oauth_client' from public.integrations where id = '${link}'`);
  assert.equal(row, `${B}|google|alice@gmail.test|alice@gmail.test|read|${GMAIL}|${id}|t|workspace`);
  assert.equal(sql(`select count(*) from public.integration_credentials where integration_id = '${link}'`), "0", "the key stays with the original");
  assert.equal(sql(`select status || '|' || to_workspace_id || '|' || decided_by from public.integration_shares where id = '${id}'`), `accepted|${B}|${BOB}`);
  assert.match(fails(`select public.accept_integration_share('${id}', '${B}', '${BOB}')`), /no longer waiting/, "a share is accepted once");
});

test("the other workspace can't give the link a key or change it, only its default and access", { skip }, () => {
  const link = sql(`select id from public.integrations where workspace_id = '${B}' and provider = 'google'`);
  assert.match(fails(`insert into public.integration_credentials (integration_id, workspace_id, secret_enc) values ('${link}', '${B}', 'x')`), /shared with your workspace/);
  assert.match(fails(`update public.integration_credentials set integration_id = '${link}' where integration_id = '${GMAIL}'`), /shared with your workspace/);
  assert.match(fails(`update public.integrations set config = '{"x":1}' where id = '${link}'`), /can't be changed here/);
  assert.match(fails(`update public.integrations set status = 'connected', label = 'mine' where id = '${link}'`), /can't be changed here/);
  assert.match(fails(`update public.integrations set shared_from = null, share_id = null, share_access = null where id = '${link}'`), /can't be changed here/);
  sql(`update public.integrations set is_default = false, share_access = 'write' where id = '${link}'`);
  assert.equal(sql(`select share_access from public.integrations where id = '${link}'`), "write");
  assert.match(fails(`update public.integrations set shared_from = '${GMAIL}', share_id = (select id from public.integration_shares limit 1), share_access = 'read' where id = '${VERCEL}'`), /can't be turned into a shared one/);
  assert.match(fails(`update public.integrations set share_access = 'all' where id = '${link}'`), /check/);
});

test("the link follows the original (reconnected, needs reconnecting, new permissions)", { skip }, () => {
  sql(`update public.integrations set status = 'error', scopes = '{gmail.readonly,gmail.send}', config = '{"oauth_client":"platform"}' where id = '${GMAIL}'`);
  assert.equal(
    sql(`select status || '|' || array_to_string(scopes, ',') || '|' || (config->>'oauth_client') from public.integrations where shared_from = '${GMAIL}'`),
    "error|gmail.readonly,gmail.send|platform",
  );
});

test("one connection per workspace services: no second Vercel; a shared one can't be shared on", { skip }, () => {
  sql(`insert into public.integrations (workspace_id, provider, label) values ('${B}', 'vercel', 'Vercel')`);
  const id = share(VERCEL);
  assert.match(fails(`select public.accept_integration_share('${id}', '${B}', '${BOB}')`), /already has its own Vercel connection/);
  sql(`delete from public.integrations where workspace_id = '${B}' and provider = 'vercel'`);
  accept(id, B, BOB);
  const link = sql(`select id from public.integrations where workspace_id = '${B}' and provider = 'vercel'`);
  const again = sql(`insert into public.integration_shares (integration_id, from_workspace_id, to_email, access) values ('${link}', '${B}', 'carol@c.test', 'read') returning id`);
  sql(`insert into auth.users values ('88888888-8888-8888-8888-888888888888', 'carol@c.test'); insert into public.workspace_members values ('${C}', '88888888-8888-8888-8888-888888888888', 'owner')`);
  assert.match(fails(`select public.accept_integration_share('${again}', '${C}', '88888888-8888-8888-8888-888888888888')`), /removed by the workspace that shared it/);
});

test("setup apps and WhatsApp can't be shared", { skip }, () => {
  const app = sql(`insert into public.integrations (workspace_id, provider, label) values ('${A}', 'google_app', 'Google app') returning id`);
  assert.match(fails(`select public.accept_integration_share('${share(app)}', '${B}', '${BOB}')`), /can't be shared/);
  const wa = sql(`insert into public.integrations (workspace_id, provider, label) values ('${A}', 'whatsapp', 'WhatsApp') returning id`);
  assert.match(fails(`select public.accept_integration_share('${share(wa)}', '${B}', '${BOB}')`), /can't be shared/);
});

test("removing the link on the other side ends the share; removing the original removes every link", { skip }, () => {
  const vercelShare = sql(`select share_id from public.integrations where workspace_id = '${B}' and provider = 'vercel'`);
  sql(`delete from public.integrations where workspace_id = '${B}' and provider = 'vercel'`);
  assert.equal(sql(`select status from public.integration_shares where id = '${vercelShare}'`), "stopped");
  assert.equal(sql(`select count(*) from public.integration_credentials where integration_id = '${VERCEL}'`), "1", "the original keeps its key");
  sql(`delete from public.integrations where id = '${GMAIL}'`);
  assert.equal(sql(`select count(*) from public.integrations where shared_from = '${GMAIL}'`), "0");
  assert.equal(sql(`select count(*) from public.integration_shares where integration_id = '${GMAIL}'`), "0");
});

test("only the server can read shares or accept them", { skip }, () => {
  assert.equal(sql("select has_table_privilege('authenticated', 'public.integration_shares', 'select')"), "f");
  assert.equal(sql("select has_table_privilege('anon', 'public.integration_shares', 'select')"), "f");
  assert.equal(sql("select relrowsecurity from pg_class where oid = 'public.integration_shares'::regclass"), "t");
  assert.equal(sql("select has_function_privilege('authenticated', 'public.accept_integration_share(uuid, uuid, uuid)', 'execute')"), "f");
  assert.equal(sql("select has_function_privilege('service_role', 'public.accept_integration_share(uuid, uuid, uuid)', 'execute')"), "t");
});
