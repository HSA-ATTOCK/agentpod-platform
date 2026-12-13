/**
 * The website visitor counts migration on a REAL PostgreSQL (a throwaway one started for this test):
 * record_site_visit counts each view, and each visitor once a day for the site and once per page.
 * Skipped when PostgreSQL's programs aren't installed (initdb, pg_ctl, psql).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATION = join(__dirname, "../../supabase/migrations/20270114090000_site_visits.sql");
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
const SITE = "22222222-2222-2222-2222-222222222222";
const visit = (day: string, path: string, visitor: string, source = "") => sql(`select public.record_site_visit('${SITE}', '${WS}', '${day}', '${path}', '${visitor}', '${source}')`);
const row = (day: string, kind: string, key: string) => sql(`select views || '/' || visitors from public.site_visit_days where site_id = '${SITE}' and day = '${day}' and kind = '${kind}' and key = '${key}'`);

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
    create table auth.users (id uuid primary key);
    create function private.mfa_ok() returns boolean language sql as 'select true';
    create function private.set_updated_at() returns trigger language plpgsql as 'begin new.updated_at = now(); return new; end';
    create table public.workspaces (id uuid primary key);
    create table public.sites (id uuid primary key, workspace_id uuid not null references public.workspaces (id) on delete cascade, name text, slug text);
    insert into public.workspaces values ('${WS}');
    insert into public.sites values ('${SITE}', '${WS}', 'Smile Dental', 'abcdefghijklmnop');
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

test("views and visitors: one person on two pages, then again; a second person from Google", { skip }, () => {
  const day = "2027-01-14";
  visit(day, "/", "visitor-aaaaaaaa");
  visit(day, "/menu", "visitor-aaaaaaaa");
  visit(day, "/", "visitor-aaaaaaaa");
  visit(day, "/", "visitor-bbbbbbbb", "google.com");
  assert.equal(row(day, "total", ""), "4/2");
  assert.equal(row(day, "page", "/"), "3/2");
  assert.equal(row(day, "page", "/menu"), "1/1");
  assert.equal(row(day, "source", "google.com"), "1/1");
  assert.equal(sql(`select count(*) from public.site_visit_days where kind = 'source' and day = '${day}'`), "1", "no row for visits without a source");
});

test("the same person the next day counts again", { skip }, () => {
  visit("2027-01-15", "/", "visitor-aaaaaaaa");
  assert.equal(row("2027-01-15", "total", ""), "1/1");
});

test("visitors and the people's app can't read or write the counts; only the server can run the function", { skip }, () => {
  assert.equal(sql("select has_table_privilege('anon', 'public.site_visit_days', 'select')"), "f");
  assert.equal(sql("select has_table_privilege('authenticated', 'public.site_visitors', 'insert')"), "f");
  assert.equal(sql("select has_function_privilege('anon', 'public.record_site_visit(uuid, uuid, date, text, text, text)', 'execute')"), "f");
  assert.equal(sql("select has_function_privilege('service_role', 'public.record_site_visit(uuid, uuid, date, text, text, text)', 'execute')"), "t");
});

test("deleting a website deletes its counts", { skip }, () => {
  sql(`delete from public.sites where id = '${SITE}'`);
  assert.equal(sql("select count(*) from public.site_visit_days"), "0");
  assert.equal(sql("select count(*) from public.site_visitors"), "0");
});
