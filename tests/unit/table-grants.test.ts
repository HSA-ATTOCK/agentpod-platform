import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

/**
 * Signed-in people may only write some columns of some tables (see the security_hardening
 * migration): costs, statuses and server-managed fields are written by the server alone. A write
 * through the person's own connection that sets any other column fails with "permission denied for
 * table …", which only shows up in production. This test reads the grants from the migrations and
 * checks every insert/update/upsert made through the person's connection (`ctx.supabase`, or the
 * browser's `supabase`) whose values are written out in the code.
 */

const ROOT = process.cwd();
const sql = readdirSync(join(ROOT, "supabase/migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(ROOT, "supabase/migrations", f), "utf8"))
  .join("\n")
  // Leave out comments, so a grant mentioned in one doesn't count
  .replace(/--[^\n]*/g, "");

type Rule = { all: boolean; columns: Set<string> };
// table → action → what signed-in people may write (tables not listed: no column limits)
const rules = new Map<string, Map<string, Rule>>();
const rule = (table: string, action: string) => {
  const forTable = rules.get(table) ?? new Map<string, Rule>();
  rules.set(table, forTable);
  const r = forTable.get(action) ?? { all: true, columns: new Set<string>() };
  forTable.set(action, r);
  return r;
};
for (const m of sql.matchAll(/revoke\s+([a-z ,]+?)\s+on\s+public\.(\w+)\s+from\s+[^;]*authenticated/gi)) {
  for (const action of m[1].split(",").map((a) => a.trim().toLowerCase())) {
    if (action === "all") ["insert", "update"].forEach((a) => (rule(m[2], a).all = false));
    else if (action === "insert" || action === "update") rule(m[2], action).all = false;
  }
}
for (const m of sql.matchAll(/grant\s+(insert|update)\s*\(([^)]*)\)\s*on\s+public\.(\w+)\s+to\s+[^;]*authenticated/gi)) {
  const r = rule(m[3], m[1].toLowerCase());
  m[2].split(",").forEach((c) => r.columns.add(c.trim()));
}

/** The keys of the object literal starting at `text[start]` ("{"), or null if it isn't one. */
function objectKeys(text: string, start: number): string[] | null {
  if (text[start] !== "{") return null;
  const keys: string[] = [];
  // One entry ("name: value", "name" or "...spread") at a time, with nested brackets and strings blanked
  const entry = (raw: string) => {
    const m = raw.match(/^\s*(?:(\w+)|"(\w+)")\s*(?::|$)/);
    if (m && !raw.trim().startsWith("...")) keys.push(m[1] ?? m[2]);
  };
  let depth = 0;
  let current = "";
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      // A quoted key ("name": …) is kept; any other string is left out
      const close = text.indexOf(ch, i + 1);
      if (depth === 1 && !current.trim() && close > i) {
        current += `"${text.slice(i + 1, close)}"`;
        i = close;
      } else quote = ch;
      continue;
    }
    if ("{[(".includes(ch)) {
      depth++;
      if (depth > 1) current += " ";
      continue;
    }
    if ("}])".includes(ch)) {
      depth--;
      if (depth === 0) {
        entry(current);
        return keys;
      }
      continue;
    }
    if (depth === 1 && ch === ",") {
      entry(current);
      current = "";
    } else if (depth === 1) current += ch;
  }
  return null;
}

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx)$/.test(name)) yield path;
  }
}

test("the grants were read from the migrations", () => {
  assert.deepEqual([...rule("tasks", "insert").columns].sort(), ["cap_cents", "conversation_id", "created_by", "request", "workflow_id", "workspace_id"]);
  assert.equal(rule("custom_agents", "insert").columns.size, 0);
  assert.equal(rule("custom_agents", "insert").all, false);
});

test("writes through the person's own connection only set columns they're allowed to", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const file of sourceFiles(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    // In these files `supabase` is the server's own connection whenever it's set up
    const supabaseIsServer = /const supabase = isAdminConfigured\(\) \? \(?getSupabaseAdmin\(\)/.test(text);
    for (const m of text.matchAll(/([\w.()]+)\s*\.from\("(\w+)"\)\s*\.(insert|update|upsert)\(\s*/g)) {
      const client = m[1];
      const userSide = client === "ctx.supabase" || (client === "supabase" && !supabaseIsServer);
      if (!userSide) continue;
      const table = m[2];
      const tableRules = rules.get(table);
      if (!tableRules) continue;
      const keys = objectKeys(text, m.index! + m[0].length);
      const line = text.slice(0, m.index).split("\n").length;
      const where = `${relative(ROOT, file)}:${line} (${m[3]} ${table})`;
      for (const action of m[3] === "upsert" ? ["insert", "update"] : [m[3]]) {
        const r = tableRules.get(action);
        if (!r || r.all) continue;
        if (r.columns.size === 0) {
          problems.push(`${where}: people can't ${action} this table at all; use the server's connection`);
          continue;
        }
        if (!keys) continue; // values built elsewhere: not checked
        checked++;
        const denied = keys.filter((k) => !r.columns.has(k));
        if (denied.length) problems.push(`${where}: not allowed to ${action} ${denied.join(", ")}`);
      }
    }
  }
  assert.ok(checked >= 3, `only ${checked} writes checked: the search has stopped finding them`);
  assert.deepEqual(problems, []);
});
