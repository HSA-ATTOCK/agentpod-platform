import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const DIR = join(process.cwd(), "supabase/migrations");
const files = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

// 20261122171000_private_helpers.sql moved these functions from `public` to `private`.
// A later migration that still calls `public.<name>(…)` fails in Supabase with
// "function public.<name>(uuid) does not exist".
const MOVED = ["is_workspace_member", "has_workspace_role", "handle_new_user", "set_updated_at"];
const MOVED_IN = "20261122171000_private_helpers.sql";

test("migrations call the helpers that moved to the private schema by their new name", () => {
  const start = files.indexOf(MOVED_IN);
  assert.ok(start >= 0, `${MOVED_IN} exists`);
  const problems: string[] = [];
  for (const file of files.slice(start + 1)) {
    const sql = readFileSync(join(DIR, file), "utf8");
    sql.split("\n").forEach((line, i) => {
      if (line.trimStart().startsWith("--")) return;
      for (const name of MOVED) {
        if (new RegExp(`\\bpublic\\.${name}\\s*\\(`).test(line)) problems.push(`${file}:${i + 1} uses public.${name}; it's private.${name}`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

test("migration files are named <14-digit timestamp>_<name>.sql and run in a fixed order", () => {
  for (const file of files) assert.match(file, /^\d{14}_[a-z0-9_]+\.sql$/, file);
  assert.equal(new Set(files.map((f) => f.slice(0, 14))).size, files.length, "two migrations share a timestamp");
});
