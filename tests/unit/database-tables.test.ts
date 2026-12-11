import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import type { AdminContext } from "../../src/lib/platform/admin";
import { healthChecks } from "../../src/lib/platform/admin-data";
import { checkTables, isMissingTableError, missingByMigration, recentTableCheck, REQUIRED_TABLES, type TableReader } from "../../src/lib/platform/database-tables";

/**
 * Deploys don't run database migrations (each is run by hand in the Supabase SQL editor), so a
 * forgotten one used to show up only as errors: on 2026-12-11 the scheduler logged "Could not find
 * the table 'public.monthly_reports' in the schema cache" every 5 minutes. Admin → System health now
 * asks the database for every table the app needs and names the missing ones with their migration.
 */

// ---------------------------------------------------------------------------
// The list of tables stays in step with supabase/migrations
// ---------------------------------------------------------------------------

/** "public.x", "x" or "\"x\"" → "x"; null for a table in another schema (PostgREST doesn't serve those). */
function publicName(raw: string): string | null {
  const parts = raw.replace(/"/g, "").split(".");
  if (parts.length > 1 && parts[0].toLowerCase() !== "public") return null;
  return parts[parts.length - 1].toLowerCase();
}

/** Every public table the migrations leave behind → the last migration that creates it. */
function tablesFromMigrations(migrations: { file: string; sql: string }[]): Map<string, string> {
  const tables = new Map<string, string>();
  const statement =
    /\bcreate\s+(?:(temp|temporary)\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([\w."]+)|\bdrop\s+table\s+(?:if\s+exists\s+)?([\w."]+(?:\s*,\s*[\w."]+)*)|\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)\s+rename\s+to\s+([\w"]+)/gi;
  for (const { file, sql } of migrations) {
    // Leave out comments, so a table only mentioned in one doesn't count
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
    // In the order they're written: a table dropped and created again ends up created
    for (const m of code.matchAll(statement)) {
      const [, temporary, created, dropped, renamedFrom, renamedTo] = m;
      if (created && !temporary) {
        const name = publicName(created);
        if (name) tables.set(name, file);
      } else if (dropped) {
        for (const raw of dropped.split(",")) {
          const name = publicName(raw.trim());
          if (name) tables.delete(name);
        }
      } else if (renamedFrom) {
        const from = publicName(renamedFrom);
        if (from && tables.delete(from)) tables.set(publicName(renamedTo)!, file);
      }
    }
  }
  return tables;
}

const DIR = join(process.cwd(), "supabase/migrations");
const migrations = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((file) => ({ file, sql: readFileSync(join(DIR, file), "utf8") }));

test("REQUIRED_TABLES lists every table the migrations create, with the migration that creates it", () => {
  const expected = tablesFromMigrations(migrations);
  assert.ok(expected.size > 40, `found only ${expected.size} tables in supabase/migrations`);
  const entry = (table: string, file: string) => `${table}: "${file}"`;
  const listed = Object.entries(REQUIRED_TABLES);
  // A table a migration creates but the list leaves out would never be checked
  const add = [...expected].filter(([table]) => !(table in REQUIRED_TABLES)).map(([t, f]) => entry(t, f));
  // A table no migration creates would always show as missing
  const remove = listed.filter(([table]) => !expected.has(table)).map(([t, f]) => entry(t, f));
  // The migration named must be the one to run: the last one that creates the table
  const fix = listed.filter(([table, file]) => expected.has(table) && expected.get(table) !== file).map(([t]) => entry(t, expected.get(t)!));
  assert.deepEqual(
    { add, remove, fix },
    { add: [], remove: [], fix: [] },
    "Update REQUIRED_TABLES in src/lib/platform/database-tables.ts to match supabase/migrations",
  );
});

test("the migrations reader follows how tables are created, dropped and renamed", () => {
  const read = (...sql: string[]) => Object.fromEntries(tablesFromMigrations(sql.map((s, i) => ({ file: `${i + 1}.sql`, sql: s }))));
  assert.deepEqual(read("create table public.a (id int);\ncreate table if not exists public.b (id int);"), { a: "1.sql", b: "1.sql" });
  assert.deepEqual(read("CREATE UNLOGGED TABLE IF NOT EXISTS public.hits (k text);"), { hits: "1.sql" });
  // The last migration that creates it is the one that gives it today's shape
  assert.deepEqual(read("create table public.creds (id int);", "drop table if exists public.creds;\ncreate table public.creds (id uuid);"), { creds: "2.sql" });
  assert.deepEqual(read("create table public.old (id int);", "drop table public.old;"), {});
  assert.deepEqual(read("create table public.a (id int);", "alter table public.a rename to b;"), { b: "2.sql" });
  assert.deepEqual(read("create table public.a (id int);", "alter table public.a rename column id to key;"), { a: "1.sql" });
  // Not counted: other schemas, temporary tables, comments
  assert.deepEqual(read("create table private.secrets (id int);\ncreate temp table scratch (id int);\n-- create table public.ghost (id int);\n/* create table public.ghost2 () */"), {});
  assert.deepEqual(read('create table "quoted" (id int);'), { quoted: "1.sql" });
});

test("the tables from the 2026-12-11 deploy are on the list, with their migrations", () => {
  assert.equal(REQUIRED_TABLES.monthly_reports, "20270108090000_monthly_reports.sql");
  assert.equal(REQUIRED_TABLES.social_posts, "20270109090000_social_posts.sql");
  assert.equal(REQUIRED_TABLES.whatsapp_messages, "20270110090000_whatsapp_messages.sql");
  assert.equal(REQUIRED_TABLES.booking_pages, "20270111090000_bookings.sql");
  assert.equal(REQUIRED_TABLES.bookings, "20270111090000_bookings.sql");
  // Dropped and created again with a new shape by a later migration
  assert.equal(REQUIRED_TABLES.integration_credentials, "20261123160000_multi_connections.sql");
  // Only the server's database functions use it, but they fail without it all the same
  assert.equal(REQUIRED_TABLES.rate_limit_hits, "20261208110000_rate_limits.sql");
});

// ---------------------------------------------------------------------------
// Telling a missing table from other errors
// ---------------------------------------------------------------------------

test("a missing table is told apart from other database errors", () => {
  // PostgREST: the table isn't in its schema cache
  assert.equal(isMissingTableError({ code: "PGRST205", message: "Could not find the table 'public.monthly_reports' in the schema cache" }), true);
  // Postgres: the table is gone but PostgREST's cache hadn't caught up
  assert.equal(isMissingTableError({ code: "42P01", message: 'relation "public.monthly_reports" does not exist' }), true);
  // No code (a body that wasn't JSON): the words still say so
  assert.equal(isMissingTableError({ message: "Could not find the table 'public.bookings' in the schema cache" }), true);
  assert.equal(isMissingTableError({ message: 'relation "public.bookings" does not exist' }), true);

  assert.equal(isMissingTableError(null), false);
  assert.equal(isMissingTableError(undefined), false);
  // The table is there: these are other problems
  assert.equal(isMissingTableError({ code: "42703", message: "column bookings.nope does not exist" }), false);
  assert.equal(isMissingTableError({ code: "42501", message: "permission denied for table bookings" }), false);
  assert.equal(isMissingTableError({ code: "", message: "TypeError: fetch failed" }), false);
  assert.equal(isMissingTableError({ code: "PGRST202", message: "Could not find the function public.book_slot in the schema cache" }), false);
});

// ---------------------------------------------------------------------------
// Asking the database
// ---------------------------------------------------------------------------

type DbError = { code?: string; message: string };

/** A stand-in database: answers each table with its error (none: it's there) and notes what was asked. */
function fakeDb(errors: Record<string, DbError | Error> = {}, { settingsError = null as DbError | null } = {}) {
  const asked: { table: string; columns?: string; limit?: number }[] = [];
  let open = 0;
  let mostAtOnce = 0;
  const from = (table: string) => {
    const call: { table: string; columns?: string; limit?: number } = { table };
    asked.push(call);
    const answer = async () => {
      open++;
      mostAtOnce = Math.max(mostAtOnce, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      if (table === "platform_settings" && call.limit === undefined) return { data: settingsError ? null : { id: 1 }, error: settingsError };
      const error = errors[table];
      if (error instanceof Error) throw error;
      return { data: error ? null : [], error: error ?? null };
    };
    const q = {
      select: (columns?: string) => ((call.columns = columns), q),
      eq: () => q,
      single: () => q,
      limit: (n: number) => ((call.limit = n), q),
      then: <T>(resolve: (v: Awaited<ReturnType<typeof answer>>) => T, reject?: (e: unknown) => T) => answer().then(resolve, reject),
    };
    return q;
  };
  return { db: { from }, asked, mostAtOnce: () => mostAtOnce };
}

const PGRST205 = (table: string): DbError => ({ code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` });

test("every table on the list is asked for, without reading any rows", async () => {
  const { db, asked } = fakeDb();
  const result = await checkTables(db as TableReader);
  assert.deepEqual(result, { checked: Object.keys(REQUIRED_TABLES).length, missing: [], failed: [] });
  assert.deepEqual(asked.map((a) => a.table).sort(), Object.keys(REQUIRED_TABLES).sort());
  for (const a of asked) assert.equal(a.limit, 0, `${a.table} is read with limit(0)`);
});

test("missing tables come back with the migration that creates each; other errors are kept apart", async () => {
  const tables = { profiles: "1_initial.sql", monthly_reports: "8_monthly.sql", bookings: "11_bookings.sql", booking_pages: "11_bookings.sql", hits: "5_rate.sql", other: "2_other.sql" };
  const { db } = fakeDb({
    monthly_reports: PGRST205("monthly_reports"),
    bookings: { code: "42P01", message: 'relation "public.bookings" does not exist' },
    booking_pages: PGRST205("booking_pages"),
    hits: { code: "42501", message: "permission denied for table hits" },
    other: new Error("socket hang up"),
  });
  const result = await checkTables(db as TableReader, tables);
  assert.equal(result.checked, 6);
  assert.deepEqual(result.missing, [
    { table: "monthly_reports", migration: "8_monthly.sql" },
    { table: "bookings", migration: "11_bookings.sql" },
    { table: "booking_pages", migration: "11_bookings.sql" },
  ]);
  // The table is there (or we couldn't tell): not reported as a migration to run
  assert.deepEqual(result.failed, [
    { table: "hits", error: "permission denied for table hits" },
    { table: "other", error: "socket hang up" },
  ]);
});

test("missing tables are grouped by migration, in the order the migrations run", () => {
  assert.deepEqual(
    missingByMigration([
      { table: "whatsapp_messages", migration: "20270110090000_whatsapp_messages.sql" },
      { table: "bookings", migration: "20270111090000_bookings.sql" },
      { table: "monthly_reports", migration: "20270108090000_monthly_reports.sql" },
      { table: "booking_pages", migration: "20270111090000_bookings.sql" },
    ]),
    [
      { migration: "20270108090000_monthly_reports.sql", tables: ["monthly_reports"] },
      { migration: "20270110090000_whatsapp_messages.sql", tables: ["whatsapp_messages"] },
      { migration: "20270111090000_bookings.sql", tables: ["booking_pages", "bookings"] },
    ],
  );
  assert.deepEqual(missingByMigration([]), []);
});

test("the database is asked a few tables at a time, not all at once", async () => {
  const { db, mostAtOnce } = fakeDb();
  await checkTables(db as TableReader);
  assert.ok(mostAtOnce() > 1, "tables are checked in parallel");
  assert.ok(mostAtOnce() <= 10, `at most 10 at once (was ${mostAtOnce()})`);
});

test("/api/health reuses a check made in the last minute, so a busy endpoint can't flood the database", async () => {
  const first = fakeDb({ monthly_reports: PGRST205("monthly_reports") });
  const a = await recentTableCheck(first.db as TableReader);
  const asked = first.asked.length;
  assert.ok(asked > 0);
  const b = await recentTableCheck(first.db as TableReader);
  assert.equal(first.asked.length, asked, "the second call didn't ask again");
  assert.deepEqual(b, a);
  // Older than allowed: asked again
  const c = await recentTableCheck(first.db as TableReader, 0);
  assert.equal(first.asked.length, asked * 2);
  assert.deepEqual(c, a);
  assert.notEqual(c, a, "a fresh answer");
});

// ---------------------------------------------------------------------------
// A real Supabase client against a stand-in PostgREST
// ---------------------------------------------------------------------------

/**
 * Answers like PostgREST: a table that isn't there is a 404 with a PGRST205 body. Node leaves the body
 * out of a HEAD answer, and the Supabase client turns a bodiless 404 into success (status 204, no
 * error), so a `head: true` count would report every missing table as present. The check must GET.
 */
let server: Server;
let url = "";
const requests: { method: string; url: string }[] = [];
const GONE = new Set(["monthly_reports", "social_posts"]);
before(async () => {
  server = createServer((req, res) => {
    requests.push({ method: req.method ?? "", url: req.url ?? "" });
    const table = new URL(req.url ?? "/", "http://x").pathname.replace(/^\/rest\/v1\//, "");
    if (GONE.has(table)) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "PGRST205", details: null, hint: null, message: `Could not find the table 'public.${table}' in the schema cache` }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json", "Content-Range": "*/0" });
    res.end("[]");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());

test("with the real Supabase client, a missing table is found (GET with limit=0, never HEAD)", async () => {
  requests.length = 0;
  const client = createClient(url, "sb_secret_test", { auth: { persistSession: false, autoRefreshToken: false } });
  const tables = { profiles: "1_initial.sql", monthly_reports: "8_monthly.sql", social_posts: "9_social.sql" };
  const result = await checkTables(client as unknown as TableReader, tables);
  assert.deepEqual(result, {
    checked: 3,
    missing: [
      { table: "monthly_reports", migration: "8_monthly.sql" },
      { table: "social_posts", migration: "9_social.sql" },
    ],
    failed: [],
  });
  assert.equal(requests.length, 3);
  for (const r of requests) {
    assert.equal(r.method, "GET", `${r.url} must be a GET: a HEAD answer has no body to say the table is missing`);
    assert.match(r.url, /[?&]limit=0(&|$)/, `${r.url} reads no rows`);
  }
});

test("GET /api/health?tables=1 names the migrations not run, without changing the status the load balancer sees", async () => {
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  try {
    const { GET } = await import("../../src/app/api/health/route");
    const { NextRequest } = await import("next/server");

    // The load balancer's check: one query, nothing about tables
    requests.length = 0;
    const plain = await GET(new NextRequest("http://localhost/api/health"));
    assert.equal(plain.status, 200);
    const plainBody = await plain.json();
    assert.equal(plainBody.status, "ok");
    assert.equal("tables" in plainBody, false);
    assert.equal(requests.length, 1);

    const response = await GET(new NextRequest("http://localhost/api/health?tables=1"));
    assert.equal(response.status, 200, "a missing table doesn't make the app unhealthy");
    const body = await response.json();
    assert.equal(body.status, "ok");
    assert.deepEqual(body.tables, {
      missing: [
        { migration: "20270108090000_monthly_reports.sql", tables: ["monthly_reports"] },
        { migration: "20270109090000_social_posts.sql", tables: ["social_posts"] },
      ],
      unchecked: 0,
    });
    assert.equal(requests.length, 2 + Object.keys(REQUIRED_TABLES).length);

    // Again within the minute: the same answer, from the last check
    const again = await (await GET(new NextRequest("http://localhost/api/health?tables=1"))).json();
    assert.deepEqual(again.tables, body.tables);
    assert.equal(requests.length, 3 + Object.keys(REQUIRED_TABLES).length);
  } finally {
    process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
    process.env.SUPABASE_SECRET_KEY = saved.key;
  }
});

// ---------------------------------------------------------------------------
// The deploy workflow warns straight away
// ---------------------------------------------------------------------------

/** Runs scripts/deploy-check-tables.mjs with `input` on stdin: what it prints, its job summary and exit code. */
function deployCheck(input: string) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-check-"));
  const summaryFile = join(dir, "summary.md");
  writeFileSync(summaryFile, "");
  const run = spawnSync(process.execPath, ["scripts/deploy-check-tables.mjs"], { input, encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summaryFile } });
  const summary = readFileSync(summaryFile, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { out: run.stdout, err: run.stderr, summary, status: run.status };
}

test("the deploy warns about each migration not run, in order, without failing", () => {
  const { out, summary, status } = deployCheck(
    JSON.stringify({
      status: "ok",
      tables: {
        missing: [
          { migration: "20270108090000_monthly_reports.sql", tables: ["monthly_reports"] },
          { migration: "20270111090000_bookings.sql", tables: ["booking_pages", "bookings"] },
        ],
        unchecked: 0,
      },
    }),
  );
  assert.equal(status, 0);
  assert.match(
    out,
    /^::warning title=Database migrations not run::.*supabase\/migrations\/20270108090000_monthly_reports\.sql \(monthly_reports\); supabase\/migrations\/20270111090000_bookings\.sql \(booking_pages, bookings\)$/m,
  );
  assert.match(summary, /1\. `supabase\/migrations\/20270108090000_monthly_reports\.sql`: `monthly_reports`\n1\. `supabase\/migrations\/20270111090000_bookings\.sql`: `booking_pages`, `bookings`/);
});

test("the deploy says all's well when nothing is missing, and notes what it couldn't check", () => {
  const ok = deployCheck(JSON.stringify({ status: "ok", tables: { missing: [], unchecked: 0 } }));
  assert.equal(ok.status, 0);
  assert.doesNotMatch(ok.out, /::warning/);
  assert.match(ok.out, /every table this version needs is there/);
  assert.equal(ok.summary, "");

  const some = deployCheck(JSON.stringify({ status: "ok", tables: { missing: [], unchecked: 2 } }));
  assert.match(some.out, /::notice title=Some database tables not checked::Couldn't check 2 tables/);

  // An older version (no `tables`), no secret key on the server (null), or no answer at all
  for (const input of [JSON.stringify({ status: "ok" }), JSON.stringify({ status: "ok", tables: null }), "", "<html>Bad gateway</html>"]) {
    const r = deployCheck(input);
    assert.equal(r.status, 0, input);
    assert.match(r.out, /::notice title=Database tables not checked::/, input);
  }
});

test("nothing in the site's answer can become a workflow command", () => {
  const { out, status } = deployCheck(
    JSON.stringify({
      tables: {
        missing: [
          { migration: "20270108090000_x.sql\n::add-mask::secret", tables: ["x"] },
          { migration: "20270109090000_y.sql", tables: ["y\n::stop-commands::z"] },
          { migration: "20270110090000_z.sql", tables: ["z"] },
        ],
        unchecked: "1\n::error::boom",
      },
    }),
  );
  assert.equal(status, 0);
  const commands = out.split("\n").filter((line) => line.startsWith("::"));
  assert.deepEqual(
    commands.map((c) => c.slice(0, c.indexOf("::", 2) + 2)),
    ["::warning title=Database migrations not run::"],
  );
  assert.match(commands[0], /20270110090000_z\.sql \(z\)$/);
});

test("the deploy workflow runs the check once the new version answers", () => {
  const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy.yml"), "utf8");
  assert.match(workflow, /if \[ "\$LIVE" = "\$TAG" \]; then[\s\S]*?\/api\/health\?tables=1" \|\| true; \} \| node scripts\/deploy-check-tables\.mjs \|\| true\s+exit 0/);
});

// ---------------------------------------------------------------------------
// Admin → System health
// ---------------------------------------------------------------------------

const adminCtx = (db: unknown) => ({ db, user: { id: "admin", email: "admin@baba.test" } }) as unknown as AdminContext;

test("System health names each missing table and the migration to run, in order", async () => {
  const { db } = fakeDb({
    monthly_reports: PGRST205("monthly_reports"),
    booking_pages: PGRST205("booking_pages"),
    bookings: PGRST205("bookings"),
    whatsapp_messages: PGRST205("whatsapp_messages"),
    social_posts: PGRST205("social_posts"),
  });
  const checks = await healthChecks(adminCtx(db));
  const names = checks.map((c) => c.name);
  assert.equal(names.indexOf("Database tables"), names.indexOf("Database") + 1, "right after the Database check");
  const tables = checks.find((c) => c.name === "Database tables")!;
  assert.equal(tables.ok, false);
  assert.match(tables.detail, /5 of \d+ tables/);
  assert.match(tables.detail, /Supabase SQL editor/);
  assert.deepEqual(tables.items, [
    "20270108090000_monthly_reports.sql: monthly_reports",
    "20270109090000_social_posts.sql: social_posts",
    "20270110090000_whatsapp_messages.sql: whatsapp_messages",
    "20270111090000_bookings.sql: booking_pages, bookings",
  ]);
});

test("System health says so when every table is there", async () => {
  const { db } = fakeDb();
  const tables = (await healthChecks(adminCtx(db))).find((c) => c.name === "Database tables")!;
  assert.equal(tables.ok, true);
  assert.equal(tables.detail, `All ${Object.keys(REQUIRED_TABLES).length} tables are there`);
  assert.equal(tables.items, undefined);
});

test("System health says when some tables couldn't be checked, without calling them missing", async () => {
  const { db } = fakeDb({ bookings: { code: "42501", message: "permission denied for table bookings" } });
  const tables = (await healthChecks(adminCtx(db))).find((c) => c.name === "Database tables")!;
  assert.equal(tables.ok, false);
  assert.match(tables.detail, /Couldn't check 1 table: bookings \(permission denied for table bookings\)/);
  assert.equal(tables.items, undefined);
});

test("System health doesn't check the tables when the database doesn't answer", async () => {
  const { db, asked } = fakeDb({}, { settingsError: { message: "connection refused" } });
  const checks = await healthChecks(adminCtx(db));
  assert.equal(checks.find((c) => c.name === "Database")!.ok, false);
  const tables = checks.find((c) => c.name === "Database tables")!;
  assert.equal(tables.ok, false);
  assert.match(tables.detail, /database didn't answer/);
  assert.deepEqual(
    asked.map((a) => a.table),
    ["platform_settings"],
  );
});
