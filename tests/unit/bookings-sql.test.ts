/**
 * The bookings migration on a REAL PostgreSQL (a throwaway one started for this test): the tables and the
 * book_slot function that stops double bookings, including many people booking the same time at once.
 * Skipped when PostgreSQL's programs aren't installed (initdb, pg_ctl, psql).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATION = join(__dirname, "../../supabase/migrations/20270111090000_bookings.sql");
const versions = existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").sort().reverse() : [];
const BIN = versions.map((v) => `/usr/lib/postgresql/${v}/bin`).find((b) => existsSync(`${b}/initdb`));
const skip = !BIN ? "PostgreSQL isn't installed here" : false;

let dir = "";
const port = String(54000 + Math.floor(Math.random() * 900));
const asPostgres = (cmd: string, args: string[]) =>
  process.getuid?.() === 0 ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args], { stdio: "pipe" }) : execFileSync(cmd, args, { stdio: "pipe" });
const psqlArgs = (sql: string) => ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql];
const sql = (query: string) => execFileSync(`${BIN}/psql`, psqlArgs(query), { encoding: "utf8" }).trim();
const sqlError = (query: string) => {
  try {
    sql(query);
    return "";
  } catch (e) {
    return String((e as { stderr?: Buffer }).stderr ?? e);
  }
};
/** Runs the query in its own connection without waiting (for the "all at once" test). */
const sqlAsync = (query: string) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(`${BIN}/psql`, psqlArgs(query));
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`psql exited ${code}: ${err.trim()}`))));
  });

/**
 * Runs the queries at truly the same moment: a "gate" connection holds a lock that stops new bookings being
 * written (but not read) for a moment, so every booking checks for room while none is saved yet, then the
 * gate opens. Without book_slot's lock on the page, all of them would see room and all would be saved.
 */
async function atOnce(queries: string[]) {
  const gate = sqlAsync("begin; lock table public.bookings in share mode; select pg_sleep(1.5); commit;");
  for (let i = 0; i < 50 && sql("select count(*) from pg_locks where relation = 'public.bookings'::regclass and mode = 'ShareLock' and granted") !== "1"; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const results = Promise.all(queries.map(sqlAsync));
  await gate;
  return results;
}

const WS = "11111111-1111-1111-1111-111111111111";
const SITE = "22222222-2222-2222-2222-222222222222";
const PAGE = "33333333-3333-3333-3333-333333333333";
const details = (name: string) => `'{"service_name":"Check-up","service_minutes":60,"customer_name":"${name}","customer_email":"${name.toLowerCase()}@example.com","reference":"R${name.slice(0, 5).toUpperCase()}","cancel_token_hash":"h-${name}"}'::jsonb`;
const book = (start: string, end: string, name: string) => `select coalesce(public.book_slot('${PAGE}', '${start}', '${end}', ${details(name)})::text, 'full')`;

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
  sql(`insert into public.booking_pages (id, workspace_id, site_id, time_zone, services, hours) values ('${PAGE}', '${WS}', '${SITE}', 'Europe/London', '[]', '{}')`);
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

test("one booking per time; next to each other is fine", { skip }, () => {
  sql(`update public.booking_pages set capacity = 1, buffer_minutes = 0, enabled = true where id = '${PAGE}'; delete from public.bookings`);
  assert.match(sql(book("2027-01-11T09:00Z", "2027-01-11T10:00Z", "Ann")), /^[0-9a-f-]{36}$/);
  assert.equal(sql(book("2027-01-11T09:00Z", "2027-01-11T10:00Z", "Ben")), "full", "same time");
  assert.equal(sql(book("2027-01-11T09:30Z", "2027-01-11T10:30Z", "Cat")), "full", "overlapping");
  assert.match(sql(book("2027-01-11T10:00Z", "2027-01-11T11:00Z", "Dan")), /^[0-9a-f-]{36}$/, "starts when the last one ends");
  const row = sql(`select workspace_id || '|' || site_id || '|' || status || '|' || customer_name || '|' || reference from public.bookings where customer_name = 'Ann'`);
  assert.equal(row, `${WS}|${SITE}|confirmed|Ann|RANN`);
});

test("the gap between bookings and cancelled bookings", { skip }, () => {
  sql(`update public.booking_pages set capacity = 1, buffer_minutes = 15 where id = '${PAGE}'; delete from public.bookings`);
  sql(book("2027-01-11T09:00Z", "2027-01-11T10:00Z", "Ann"));
  assert.equal(sql(book("2027-01-11T10:00Z", "2027-01-11T11:00Z", "Ben")), "full", "inside the 15-minute gap");
  assert.match(sql(book("2027-01-11T10:15Z", "2027-01-11T11:15Z", "Cat")), /^[0-9a-f-]{36}$/);
  sql(`update public.bookings set status = 'cancelled' where customer_name = 'Ann'`);
  assert.match(sql(book("2027-01-11T08:30Z", "2027-01-11T09:30Z", "Dan")), /^[0-9a-f-]{36}$/, "a cancelled booking frees its time");
});

test("room for two: the busiest moment counts, not every booking the time touches", { skip }, () => {
  sql(`update public.booking_pages set capacity = 2, buffer_minutes = 0 where id = '${PAGE}'; delete from public.bookings`);
  sql(book("2027-01-11T09:00Z", "2027-01-11T10:00Z", "Ann"));
  sql(book("2027-01-11T10:00Z", "2027-01-11T11:00Z", "Ben"));
  assert.match(sql(book("2027-01-11T09:30Z", "2027-01-11T10:30Z", "Cat")), /^[0-9a-f-]{36}$/, "only one other person at any moment");
  assert.equal(sql(book("2027-01-11T09:45Z", "2027-01-11T10:15Z", "Dan")), "full", "Ann and Cat at 09:45, Ben and Cat at 10:00");
  sql(`update public.booking_pages set buffer_minutes = 15 where id = '${PAGE}'; delete from public.bookings`);
  sql(book("2027-01-12T09:00Z", "2027-01-12T10:00Z", "Eve"));
  sql(book("2027-01-12T10:00Z", "2027-01-12T11:00Z", "Fay"));
  assert.equal(sql(book("2027-01-12T09:30Z", "2027-01-12T10:30Z", "Gus")), "full", "both busy from 10:00 to 10:15 with the gap");
  sql(`update public.booking_pages set capacity = 1, buffer_minutes = 0 where id = '${PAGE}'`);
});

test("a page that's switched off takes no bookings", { skip }, () => {
  sql(`update public.booking_pages set enabled = false, buffer_minutes = 0 where id = '${PAGE}'; delete from public.bookings`);
  assert.equal(sql(book("2027-01-12T09:00Z", "2027-01-12T10:00Z", "Ann")), "full");
  sql(`update public.booking_pages set enabled = true where id = '${PAGE}'`);
  assert.equal(sql(`select coalesce(public.book_slot(gen_random_uuid(), '2027-01-12T09:00Z', '2027-01-12T10:00Z', ${details("Eve")})::text, 'none')`), "none", "unknown page");
  assert.match(sqlError(book("2027-01-12T10:00Z", "2027-01-12T09:00Z", "Fay")), /check|end/i, "ends before it starts");
});

test("ten people booking the same time at once: exactly as many as there's room for", { skip }, async () => {
  sql(`update public.booking_pages set capacity = 3, buffer_minutes = 0 where id = '${PAGE}'; delete from public.bookings`);
  const names = Array.from({ length: 10 }, (_, i) => `Person${i}`);
  const results = await atOnce(names.map((n) => book("2027-01-13T09:00Z", "2027-01-13T10:00Z", n)));
  assert.equal(results.filter((r) => r !== "full").length, 3, results.join(","));
  assert.equal(sql(`select count(*) from public.bookings where status = 'confirmed' and starts_at = '2027-01-13T09:00Z'`), "3");
  // And with room for one
  sql(`update public.booking_pages set capacity = 1 where id = '${PAGE}'`);
  const again = await atOnce(names.map((n) => book("2027-01-14T09:00Z", "2027-01-14T10:00Z", `Again${n}`)));
  assert.equal(again.filter((r) => r !== "full").length, 1, again.join(","));
});

test("people can't reach bookings or the function from the browser", { skip }, () => {
  assert.match(sqlError(`set role anon; ${book("2027-01-15T09:00Z", "2027-01-15T10:00Z", "Ann")}`), /permission denied/);
  assert.match(sqlError(`set role authenticated; ${book("2027-01-15T09:00Z", "2027-01-15T10:00Z", "Ann")}`), /permission denied/);
  assert.match(sqlError("set role authenticated; select count(*) from public.bookings"), /permission denied/);
  assert.match(sqlError("set role anon; select count(*) from public.booking_pages"), /permission denied/);
  assert.match(sql(`set role service_role; ${book("2027-01-15T09:00Z", "2027-01-15T10:00Z", "Ann")}`), /^[0-9a-f-]{36}$/);
});

test("deleting the website removes its booking page and bookings", { skip }, () => {
  sql(`insert into public.sites values ('44444444-4444-4444-4444-444444444444', '${WS}', 'Other', 'qrstuvwxyzabcdef')`);
  sql(`insert into public.booking_pages (id, workspace_id, site_id, time_zone, services, hours) values ('55555555-5555-5555-5555-555555555555', '${WS}', '44444444-4444-4444-4444-444444444444', 'UTC', '[]', '{}')`);
  sql(`select public.book_slot('55555555-5555-5555-5555-555555555555', '2027-01-16T09:00Z', '2027-01-16T10:00Z', ${details("Gus")})`);
  sql(`delete from public.sites where id = '44444444-4444-4444-4444-444444444444'`);
  assert.equal(sql(`select count(*) from public.bookings where customer_name = 'Gus'`), "0");
  assert.match(sqlError(`insert into public.booking_pages (workspace_id, site_id, time_zone, services, hours) values ('${WS}', '${SITE}', 'UTC', '[]', '{}')`), /duplicate|unique/i, "one booking page per website");
});
