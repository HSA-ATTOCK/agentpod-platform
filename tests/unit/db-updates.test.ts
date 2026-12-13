import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DATABASE_UPDATES, isMissingTable, missingDatabaseUpdates, warnMissingUpdateOnce } from "../../src/lib/platform/db-updates";

const root = join(__dirname, "..", "..");

test("every table a database update creates is listed with the update that creates it", () => {
  const dir = join(root, "supabase", "migrations");
  const seen = new Set<string>();
  const expected: { file: string; tables: string[] }[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const tables: string[] = [];
    for (const m of readFileSync(join(dir, file), "utf8").matchAll(/create table(?: if not exists)? (?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
      const table = m[1].toLowerCase();
      if (!seen.has(table) && !tables.includes(table)) tables.push(table);
    }
    tables.forEach((t) => seen.add(t));
    if (tables.length) expected.push({ file, tables });
  }
  assert.deepEqual(
    DATABASE_UPDATES.map((u) => ({ file: u.file, tables: u.tables })),
    expected,
  );
});

test("a missing table is recognised however Supabase reports it", () => {
  assert.equal(isMissingTable({ code: "PGRST205", message: "Could not find the table 'public.monthly_reports' in the schema cache" }), true);
  assert.equal(isMissingTable({ code: "42P01", message: 'relation "public.bookings" does not exist' }), true);
  assert.equal(isMissingTable({ code: "PGRST205", message: "" }), true);
  // allRows wraps the error in its own message (the error in Admin → Errors)
  assert.equal(isMissingTable(new Error("Couldn't read all rows: Could not find the table 'public.monthly_reports' in the schema cache")), true);
  assert.equal(isMissingTable({ code: "42501", message: "permission denied for table bookings" }), false);
  assert.equal(isMissingTable(new Error("fetch failed")), false);
  assert.equal(isMissingTable(null), false);
});

test("lists the updates whose tables are missing, in the order to run them", async () => {
  const missingTables = new Set(["monthly_reports", "bookings", "booking_pages"]);
  const asked: string[] = [];
  const missing = await missingDatabaseUpdates(async (table) => {
    asked.push(table);
    if (table === "social_posts") return { error: { code: "XX000", message: "timeout" } }; // unknown: not reported as missing
    return { error: missingTables.has(table) ? { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` } : null };
  });
  assert.deepEqual(
    missing.map((u) => u.file),
    ["20270108090000_monthly_reports.sql", "20270111090000_bookings.sql"],
  );
  assert.deepEqual(missing[1].missingTables, ["booking_pages", "bookings"]);
  assert.equal(asked.length, DATABASE_UPDATES.reduce((n, u) => n + u.tables.length, 0));
});

test("a feature waiting for its database update warns once per server start, not every few minutes", () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  try {
    for (let i = 0; i < 5; i++) warnMissingUpdateOnce("Monthly reports", "monthly_reports");
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Monthly reports/);
  assert.match(warnings[0], /20270108090000_monthly_reports\.sql/);
  assert.match(warnings[0], /SQL Editor/);
});

test("the monthly report check waits quietly for its database update", () => {
  const source = readFileSync(join(root, "src", "lib", "briefing", "monthly.ts"), "utf8");
  assert.match(source, /isMissingTable\(/);
  assert.match(source, /warnMissingUpdateOnce\("Monthly reports", "monthly_reports"\)/);
});

test("Admin → System health lists the database updates that haven't been run", () => {
  const source = readFileSync(join(root, "src", "lib", "platform", "admin-data.ts"), "utf8");
  assert.match(source, /missingDatabaseUpdates\(/);
  assert.match(source, /name: "Database updates"/);
});
