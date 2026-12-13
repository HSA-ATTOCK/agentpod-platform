import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeAdminWeek, type AdminWeekInput } from "../../src/lib/platform/admin-weekly-summary";

const since = "2027-01-11T08:00:00.000Z";

function input(over: Partial<AdminWeekInput> = {}): AdminWeekInput {
  return {
    weekOf: "2027-01-18",
    since,
    origin: "https://baba.test",
    errors: [],
    openErrors: 0,
    stuckChats: 0,
    tasks: [],
    previousCents: 0,
    workspaceNames: {},
    newAccounts: 0,
    pendingAccounts: 0,
    pendingWorkspaces: 0,
    waitlistNew: 0,
    ...over,
  };
}

const err = (fingerprint: string, count: number, firstSeen: string, message = `Boom ${fingerprint}`) => ({
  fingerprint,
  source: "server" as const,
  message,
  count,
  first_seen: firstSeen,
  last_seen: "2027-01-17T10:00:00.000Z",
  resolved_at: null,
});

test("a quiet week says so in every section", () => {
  const r = summarizeAdminWeek(input());
  assert.match(r.heading, /week of 18 January/i);
  const titles = r.sections.map((s) => s.title);
  assert.deepEqual(titles, ["Errors", "Stuck chats", "AI spending", "People"]);
  assert.match(r.sections[0].lines.join(" "), /No errors this week/);
  assert.match(r.sections[1].lines.join(" "), /No stuck chats/);
  assert.match(r.sections[2].lines.join(" "), /\$0\.00/);
  assert.match(r.summary, /no errors/i);
});

test("errors: kinds seen, how many are new, still open, and the top five by count", () => {
  const errors = [
    err("a", 3, "2027-01-01T00:00:00.000Z"),
    err("b", 50, "2027-01-12T00:00:00.000Z", "Database said no"),
    err("c", 7, "2027-01-13T00:00:00.000Z"),
    err("d", 1, "2026-12-01T00:00:00.000Z"),
    err("e", 9, "2027-01-15T00:00:00.000Z"),
    err("f", 2, "2027-01-15T00:00:00.000Z"),
  ];
  const r = summarizeAdminWeek(input({ errors, openErrors: 12 }));
  const lines = r.sections[0].lines;
  assert.match(lines[0], /6 kinds of error this week \(4 new\)/);
  assert.match(lines[0], /12 still open/);
  const top = lines.slice(1);
  assert.equal(top.length, 5);
  assert.match(top[0], /Database said no.*50 times/);
  assert.ok(!top.some((l) => l.includes("Boom d")), "the smallest is left out");
  assert.equal(r.sections[0].link.url, "https://baba.test/admin/errors");
  assert.match(r.summary, /6 kinds of error/);
});

test("long error messages are shortened to one line", () => {
  const r = summarizeAdminWeek(input({ errors: [err("x", 1, since, `line one\n${"y".repeat(300)}`)] }));
  const line = r.sections[0].lines[1];
  assert.ok(!line.includes("\n"));
  assert.ok(line.length < 160, line);
});

test("stuck chats point to System health", () => {
  const r = summarizeAdminWeek(input({ stuckChats: 2 }));
  assert.match(r.sections[1].lines[0], /2 chats look stuck/);
  assert.equal(r.sections[1].link.url, "https://baba.test/admin/health");
  assert.match(r.summary, /2 stuck chats/);
});

test("spending: total, change from last week, failed tasks and the top five workspaces", () => {
  const tasks = [
    ...Array.from({ length: 6 }, (_, i) => ({ status: "succeeded", cost_cents: 100 * (i + 1), workspace_id: `w${i}` })),
    { status: "failed", cost_cents: 50, workspace_id: "w5" },
  ];
  const names = { w0: "Zero", w1: "One", w2: "Two", w3: "Three", w4: "Four", w5: "Five" };
  const r = summarizeAdminWeek(input({ tasks, previousCents: 1000, workspaceNames: names }));
  const lines = r.sections[2].lines;
  assert.match(lines[0], /\$21\.50 spent on AI this week/);
  assert.match(lines[0], /up 115% from last week/);
  assert.match(lines[1], /7 tasks, 1 failed/);
  assert.match(lines[2], /Five: \$6\.50/);
  assert.equal(lines.length, 2 + 5);
  assert.ok(!lines.some((l) => l.startsWith("Zero")), "sixth workspace left out");
  assert.equal(r.sections[2].link.url, "https://baba.test/admin/usage");
});

test("spending down from last week, and a workspace without a name", () => {
  const r = summarizeAdminWeek(input({ tasks: [{ status: "succeeded", cost_cents: 500, workspace_id: "gone" }], previousCents: 1000 }));
  assert.match(r.sections[2].lines[0], /down 50% from last week/);
  assert.match(r.sections[2].lines.join(" "), /A deleted workspace: \$5\.00/);
});

test("people: new accounts and what is waiting for an admin", () => {
  const r = summarizeAdminWeek(input({ newAccounts: 4, pendingAccounts: 2, pendingWorkspaces: 1, waitlistNew: 3 }));
  const text = r.sections[3].lines.join(" ");
  assert.match(text, /4 new accounts/);
  assert.match(text, /2 people waiting for approval/);
  assert.match(text, /1 new workspace waiting for approval/);
  assert.match(text, /3 joined the waitlist/);
  assert.equal(r.sections[3].link.url, "https://baba.test/admin/registrations");
});
