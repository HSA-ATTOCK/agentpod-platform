/**
 * Baba support joins a customer's workspace to use its chats like a member: the rules for joining,
 * how long it lasts, the notice the owners get, and the links. Plus checks that the server pieces are
 * wired up (only platform admins, audit log, members only, never workspace admin powers).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SUPPORT_HOURS, joinPlan, supportChatLink, supportExpiry, supportNotice } from "../../src/lib/platform/support-access-core";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("access lasts 24 hours from now", () => {
  assert.equal(SUPPORT_HOURS, 24);
  const now = new Date("2027-01-15T10:00:00Z");
  assert.equal(supportExpiry(now).toISOString(), "2027-01-16T10:00:00.000Z");
});

test("joining: a real member is left alone, support access is renewed, otherwise they join as a member", () => {
  assert.equal(joinPlan({ role: "owner", support: false }), "already_member");
  assert.equal(joinPlan({ role: "viewer", support: false }), "already_member");
  assert.equal(joinPlan({ role: "member", support: true }), "renew");
  assert.equal(joinPlan({ role: null, support: true }), "join", "a support row without a membership (removed by the owner) joins again");
  assert.equal(joinPlan({ role: null, support: false }), "join");
});

test("chat links switch to the workspace and open the chat", () => {
  const ws = "11111111-1111-1111-1111-111111111111";
  const chat = "33333333-3333-3333-3333-333333333333";
  assert.equal(supportChatLink(ws, chat), `/ask?ws=${ws}&c=${chat}`);
  assert.equal(supportChatLink(ws), `/ask?ws=${ws}`);
  assert.equal(supportChatLink(ws, "not-an-id"), `/ask?ws=${ws}`, "only real chat ids go in the link");
});

test("the owners' notice says who joined, what they can do, until when, and how to remove them", () => {
  const n = supportNotice({ adminName: "Sam Lee", workspaceName: "Smile Dental", expiresAt: new Date("2027-01-16T10:00:00Z") });
  assert.equal(n.title, "Baba support joined Smile Dental");
  assert.match(n.message, /Sam Lee from Baba support/);
  assert.match(n.message, /see and use your chats/);
  assert.match(n.message, /16 Jan 2027/);
  assert.match(n.message, /marked "Baba support"/);
  assert.match(n.message, /Settings → Team/);
});

test("server: only platform admins, members only (never admin powers), audited, owners told, removed on expiry", () => {
  const server = read("src/lib/platform/support-access.ts");
  assert.match(server, /role: "member"/);
  assert.doesNotMatch(server, /role: "(owner|admin)"/);
  assert.match(server, /action: "admin\.support_joined"/);
  assert.match(server, /action: "admin\.support_left"/);
  assert.match(server, /workspaceId,/, "the join shows in the workspace's own audit log, so its owners can see it");
  assert.match(server, /notifyInApp\(/);
  assert.match(server, /if \(plan === "join"\) await tellOwners\(/, "owners are told every time support joins");
  assert.match(server, /babaNoticeEmail\(/);
  assert.match(server, /export async function pruneSupportAccess/);
  const route = read("src/app/api/admin/workspaces/[id]/support/route.ts");
  assert.match(route, /adminGate\(\)/);
  assert.match(read("src/lib/workflows/scheduler.ts"), /pruneSupportAccess\(\)/);
});

test("chat messages show the support mark from the database, not from the browser", () => {
  const store = read("src/lib/data/chat-store.ts");
  assert.match(store, /select\("data, by_support"\)/);
  // What the browser saves never includes the mark (the database sets it)
  assert.doesNotMatch(store, /by_support: /);
  assert.match(read("src/components/ask/chat-items.tsx"), /Baba support/);
});
