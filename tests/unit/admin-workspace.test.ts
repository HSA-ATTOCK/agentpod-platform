import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AdminContext } from "../../src/lib/platform/admin";
import { adminConnections, getAdminChat, getAdminWorkspace, listAdminChats } from "../../src/lib/platform/admin-workspace";

/**
 * Admin → Workspaces → open one: the platform admin reads any workspace's chats and data. The pages
 * themselves are behind requirePlatformAdmin (404 for everyone else); these tests cover the loaders.
 */

type Row = Record<string, unknown>;

/** A stand-in for the database: filters by eq / in / is like Postgres would, and notes every table read. */
function fakeDb(tables: Record<string, Row[]>) {
  const read: string[] = [];
  const from = (table: string) => {
    read.push(table);
    let rows = [...(tables[table] ?? [])];
    let single = false;
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] === v)), q),
      in: (col: string, vs: unknown[]) => ((rows = rows.filter((r) => vs.includes(r[col]))), q),
      is: (col: string, v: unknown) => ((rows = rows.filter((r) => (r[col] ?? null) === v)), q),
      ilike: () => q,
      gte: () => q,
      order: (col: string, opts?: { ascending?: boolean }) => ((rows = rows.sort((a, b) => (a[col]! > b[col]! ? 1 : -1) * (opts?.ascending === false ? -1 : 1))), q),
      range: () => q,
      limit: () => q,
      maybeSingle: () => ((single = true), q),
      then: (done: (v: unknown) => void) => done({ data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length }),
    };
    return q;
  };
  return { db: { from }, read };
}

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const data = () => ({
  workspaces: [
    { id: WS_A, name: "Stanza Cleans", slug: "stanza", created_at: "2026-12-01", monthly_limit_usd: 100, task_cap_usd: 5 },
    { id: WS_B, name: "Other Co", slug: "other", created_at: "2026-12-02", monthly_limit_usd: 100, task_cap_usd: 5 },
  ],
  workspace_members: [{ workspace_id: WS_A, user_id: "u1", role: "owner", created_at: "2026-12-01" }],
  profiles: [{ id: "u1", email: "owner@stanza.test", full_name: "Sam" }],
  conversations: [
    { id: CHAT_A, workspace_id: WS_A, title: "Website", created_by: "u1", created_at: "2026-12-10", updated_at: "2026-12-10", cost_cents: 120, cap_cents: 500, paused: false, claude_session_id: "sesn_a" },
    { id: CHAT_B, workspace_id: WS_B, title: "B's secret plans", created_by: "u2", created_at: "2026-12-10", updated_at: "2026-12-10", cost_cents: 1, cap_cents: null, paused: false, claude_session_id: "sesn_b" },
  ],
  conversation_items: [
    { conversation_id: CHAT_A, workspace_id: WS_A, position: 2, data: { id: "i2", type: "markdown", text: "Done" } },
    { conversation_id: CHAT_A, workspace_id: WS_A, position: 1, data: { id: "i1", type: "user", text: "Build it", attachments: [] } },
  ],
  tasks: [
    { id: "t1", workspace_id: WS_A, conversation_id: CHAT_A, request: "Build it", status: "succeeded", cost_cents: 120, started_at: "2026-12-10" },
    { id: "t2", workspace_id: WS_B, conversation_id: CHAT_B, request: "Other", status: "succeeded", cost_cents: 1, started_at: "2026-12-10" },
  ],
  integrations: [{ id: "int1", workspace_id: WS_A, provider: "google", label: "Gmail", account_email: "me@stanza.test", status: "connected", connected_by: "u1", created_at: "2026-12-01", is_default: true, scopes: ["gmail.send"], config: { refresh: "SECRET-CONFIG" } }],
  integration_credentials: [{ integration_id: "int1", workspace_id: WS_A, access_token_enc: "ENC-TOKEN" }],
});

const ctx = (db: unknown) => ({ db, user: { id: "admin", email: "admin@baba.test" } }) as unknown as AdminContext;

test("a chat opens only inside its own workspace, with its messages in order", async () => {
  const { db } = fakeDb(data());
  assert.equal(await getAdminChat(ctx(db), WS_A, CHAT_B), null, "workspace A's page can't show B's chat");
  const chat = await getAdminChat(ctx(db), WS_A, CHAT_A);
  assert.ok(chat);
  assert.equal(chat.title, "Website");
  assert.deepEqual(chat.items.map((i) => i.id), ["i1", "i2"]);
  assert.deepEqual(chat.tasks.map((t) => t.id), ["t1"]);
});

test("bad ids are refused before anything is read", async () => {
  const { db, read } = fakeDb(data());
  assert.equal(await getAdminWorkspace(ctx(db), "not-a-uuid"), null);
  assert.equal(await getAdminChat(ctx(db), WS_A, "x' or 1=1"), null);
  assert.deepEqual(read, []);
});

test("a workspace shows its own members and chats only", async () => {
  const { db } = fakeDb(data());
  const ws = await getAdminWorkspace(ctx(db), WS_A);
  assert.ok(ws);
  assert.equal(ws.name, "Stanza Cleans");
  assert.deepEqual(ws.members.map((m) => m.email), ["owner@stanza.test"]);
  const { chats } = await listAdminChats(ctx(db), WS_A, {});
  assert.deepEqual(chats.map((c) => c.title), ["Website"]);
});

test("connections are listed without their secrets (keys and tokens are never read)", async () => {
  const { db, read } = fakeDb(data());
  const list = await adminConnections(ctx(db), WS_A);
  assert.equal(list[0].accountEmail, "me@stanza.test");
  assert.doesNotMatch(JSON.stringify(list), /SECRET-CONFIG|ENC-TOKEN/);
  assert.ok(!read.includes("integration_credentials"));
  const source = readFileSync(join(process.cwd(), "src/lib/platform/admin-workspace.ts"), "utf8");
  assert.doesNotMatch(source, /integration_credentials/, "the admin viewer never reads stored keys");
});

test("an admin file download is admin-only and always a download (a customer's HTML never opens on the admin's site)", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/admin/files/[fileId]/route.ts"), "utf8");
  assert.match(route, /await adminGate\(\)/);
  assert.match(route, /if \(!gate\.ok\) return gate\.response/);
  assert.match(route, /"Content-Type": "application\/octet-stream"/);
  assert.match(route, /"Content-Disposition": `attachment;/);
  assert.match(route, /"X-Content-Type-Options": "nosniff"/);
  assert.match(route, /recordAdminView\(/, "downloads are recorded in the audit log");
  assert.doesNotMatch(route, /inline/);
});

test("every admin page and admin API route checks for a platform admin itself (not only the layout)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const pages = walk(join(process.cwd(), "src/app/admin")).filter((f) => f.endsWith("page.tsx"));
  const routes = walk(join(process.cwd(), "src/app/api/admin")).filter((f) => f.endsWith("route.ts"));
  assert.ok(pages.some((f) => f.includes("chats")), "the new chat page is checked");
  for (const f of pages) assert.match(readFileSync(f, "utf8"), /await requirePlatformAdmin\(\)|requirePlatformAdmin\(\), /, f);
  for (const f of routes) assert.match(readFileSync(f, "utf8"), /await adminGate\(\)/, f);
});
