/**
 * The "Baba support joins a workspace" migration on a REAL PostgreSQL (a throwaway one started for
 * this test): messages a support person writes are marked by the database itself (by_support), the
 * people's app can't set or change that mark, and the support list itself is server-only.
 * Skipped when PostgreSQL's programs aren't installed (initdb, pg_ctl, psql).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATION = join(__dirname, "../../supabase/migrations/20270115090000_support_access.sql");
const versions = existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").sort().reverse() : [];
const BIN = versions.map((v) => `/usr/lib/postgresql/${v}/bin`).find((b) => existsSync(`${b}/initdb`));
const skip = !BIN ? "PostgreSQL isn't installed here" : false;

let dir = "";
const port = String(54000 + Math.floor(Math.random() * 900));
const asPostgres = (cmd: string, args: string[]) =>
  process.getuid?.() === 0 ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args], { stdio: "pipe" }) : execFileSync(cmd, args, { stdio: "pipe" });
const psqlArgs = (sql: string) => ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql];
const sql = (query: string) => execFileSync(`${BIN}/psql`, psqlArgs(query), { encoding: "utf8" }).trim();
const WS = "11111111-1111-1111-1111-111111111111";
const OTHER_WS = "11111111-1111-1111-1111-222222222222";
const CHAT = "33333333-3333-3333-3333-333333333333";
const OWNER = "44444444-4444-4444-4444-444444444444";
const ADMIN = "55555555-5555-5555-5555-555555555555";

/** Runs a statement as a signed-in person through the people's app (role authenticated, auth.uid() = who). */
const as = (who: string, query: string) => sql(`set role authenticated; select set_config('request.jwt.claim.sub', '${who}', false); ${query}`);
const mark = (clientId: string) => sql(`select by_support from public.conversation_items where client_id = '${clientId}'`);

before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "baba-pg-"));
  chmodSync(dir, 0o777);
  asPostgres(`${BIN}/initdb`, ["-D", join(dir, "data"), "-A", "trust", "-U", "postgres", "--no-sync"]);
  asPostgres(`${BIN}/pg_ctl`, ["-D", join(dir, "data"), "-o", `-k ${dir} -p ${port} -c listen_addresses='' -c fsync=off`, "-l", join(dir, "log"), "-w", "start"]);
  // What the migration expects from Supabase and the earlier migrations, in its simplest form
  sql(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema private;
    grant usage on schema public to authenticated;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    create table auth.users (id uuid primary key);
    create function private.mfa_ok() returns boolean language sql as 'select true';
    create table public.workspaces (id uuid primary key);
    create table public.conversations (id uuid primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade);
    create table public.conversation_items (
      id uuid primary key default gen_random_uuid(),
      conversation_id uuid not null references public.conversations (id) on delete cascade,
      workspace_id uuid not null references public.workspaces (id) on delete cascade,
      client_id text not null, type text not null, data jsonb not null,
      unique (conversation_id, client_id)
    );
    grant select, insert, update on public.conversation_items to authenticated;
    insert into auth.users values ('${OWNER}'), ('${ADMIN}');
    -- Like Supabase: new tables in public are open to the app's roles until a migration says otherwise
    alter default privileges in schema public grant all on tables to anon, authenticated;
    insert into public.workspaces values ('${WS}'), ('${OTHER_WS}');
    insert into public.conversations values ('${CHAT}', '${WS}');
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

const insertItem = (who: string, clientId: string, extra = "") =>
  as(who, `insert into public.conversation_items (conversation_id, workspace_id, client_id, type, data${extra ? ", by_support" : ""}) values ('${CHAT}', '${WS}', '${clientId}', 'user', '{}'${extra ? `, ${extra}` : ""})`);

test("the migration runs again without errors (safe to re-run)", { skip }, () => {
  execFileSync(`${BIN}/psql`, ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-f", MIGRATION], { stdio: "pipe" });
});

test("a message from someone with support access is marked; the owner's isn't", { skip }, () => {
  sql(`insert into public.support_access (workspace_id, user_id, expires_at) values ('${WS}', '${ADMIN}', now() + interval '1 day')`);
  insertItem(ADMIN, "m-admin");
  insertItem(OWNER, "m-owner");
  assert.equal(mark("m-admin"), "t");
  assert.equal(mark("m-owner"), "f");
});

test("the people's app can't set the mark itself, or change it afterwards", { skip }, () => {
  insertItem(OWNER, "m-fake", "true");
  assert.equal(mark("m-fake"), "f", "an owner can't make a message look like support wrote it");
  as(OWNER, `update public.conversation_items set by_support = false, data = '{"x":1}' where client_id = 'm-admin'`);
  assert.equal(mark("m-admin"), "t", "and can't hide that support wrote one");
});

test("support access for another workspace, or expired access, doesn't mark messages", { skip }, () => {
  sql(`delete from public.support_access`);
  sql(`insert into public.support_access (workspace_id, user_id, expires_at) values ('${OTHER_WS}', '${ADMIN}', now() + interval '1 day')`);
  insertItem(ADMIN, "m-elsewhere");
  assert.equal(mark("m-elsewhere"), "f");
  sql(`insert into public.support_access (workspace_id, user_id, expires_at) values ('${WS}', '${ADMIN}', now() - interval '1 minute')`);
  insertItem(ADMIN, "m-expired");
  assert.equal(mark("m-expired"), "f");
});

test("only the server can read or change the support list", { skip }, () => {
  assert.equal(sql("select has_table_privilege('anon', 'public.support_access', 'select')"), "f");
  assert.equal(sql("select has_table_privilege('authenticated', 'public.support_access', 'select')"), "f");
  assert.equal(sql("select has_table_privilege('authenticated', 'public.support_access', 'insert')"), "f");
  assert.equal(sql("select relrowsecurity from pg_class where oid = 'public.support_access'::regclass"), "t");
});

test("deleting a workspace or an account removes its support rows", { skip }, () => {
  sql(`delete from public.workspaces where id = '${OTHER_WS}'`);
  assert.equal(sql(`select count(*) from public.support_access where workspace_id = '${OTHER_WS}'`), "0");
  sql(`delete from public.conversations; delete from auth.users where id = '${ADMIN}'`);
  assert.equal(sql("select count(*) from public.support_access"), "0");
});
