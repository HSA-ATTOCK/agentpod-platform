import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceTools } from "../../baba/workspace-tools.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The server's lists, read as text (importing the server file needs the whole app)
const server = readFileSync(join(process.cwd(), "src/lib/workspace-tools/tools.ts"), "utf8");
const block = (start: RegExp) => server.slice(server.search(start)).split(/\n(\]\);|\};)\n/)[0];
const WORKSPACE_TOOL_NAMES = [...block(/export const WORKSPACE_TOOL_NAMES/).matchAll(/^\s+"([a-z_]+)",$/gm)].map((m) => m[1]);
const WORKSPACE_LABELS = Object.fromEntries([...block(/export const WORKSPACE_LABELS/).matchAll(/^\s+([a-z_]+): "/gm)].map((m) => [m[1], true]));

type Tool = { name: string; description: unknown; input_schema: { properties: unknown; required: string[] } };

test("every workspace tool is well formed: a real description, an object schema, known required fields", () => {
  for (const t of workspaceTools as Tool[]) {
    assert.equal(typeof t.description, "string", t.name);
    assert.ok((t.description as string).length >= 40, `${t.name}: description too short ("${String(t.description)}")`);
    assert.ok(t.input_schema.properties && typeof t.input_schema.properties === "object" && !Array.isArray(t.input_schema.properties), `${t.name}: properties must be an object`);
    for (const key of t.input_schema.required) assert.ok(key in (t.input_schema.properties as object), `${t.name}: required "${key}" isn't a property`);
  }
});

test("Baba's workspace tools and the server's list match, with a label each", () => {
  const names = (workspaceTools as Tool[]).map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "duplicate tool names");
  assert.deepEqual([...names].sort(), [...WORKSPACE_TOOL_NAMES].sort());
  assert.ok(names.length > 20);
  for (const name of names) assert.ok(WORKSPACE_LABELS[name], `${name}: no label`);
});
