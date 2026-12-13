import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowLinkFromChat, workflowPrefill } from "../../src/lib/workflows/from-chat";

const params = (href: string) => new URL(href, "https://app.test").searchParams;

test("the link carries the request, a name and a cap from what the chat cost", () => {
  const href = workflowLinkFromChat("/workflows", "Write this week's newsletter\nwith the new menu", 230);
  const p = params(href);
  assert.ok(href.startsWith("/workflows?"));
  assert.equal(p.get("from"), "chat");
  assert.equal(p.get("instruction"), "Write this week's newsletter\nwith the new menu");
  assert.equal(p.get("name"), "Write this week's newsletter");
  assert.equal(p.get("cap"), "3.00");
});

test("the prefill opens a weekly Monday 09:00 workflow", () => {
  const d = workflowPrefill(params(workflowLinkFromChat("/workflows", "Check the links", 40)));
  assert.deepEqual(d, { name: "Check the links", instruction: "Check the links", frequency: "weekly", day: 1, time: "09:00", cap: "1.00" });
});

test("the cap is at least $1 and at most $50", () => {
  assert.equal(workflowPrefill(params(workflowLinkFromChat("/workflows", "x", 0)))?.cap, "1.00");
  assert.equal(workflowPrefill(params(workflowLinkFromChat("/workflows", "x", 999_999)))?.cap, "50.00");
});

test("no prefill without from=chat or an instruction; long text is cut", () => {
  assert.equal(workflowPrefill(params("/workflows?instruction=x")), null);
  assert.equal(workflowPrefill(params("/workflows?from=chat&instruction=%20")), null);
  const long = workflowPrefill(params(`/workflows?from=chat&instruction=${"a".repeat(5000)}&name=${"b".repeat(300)}&cap=abc`));
  assert.equal(long?.instruction.length, 4000);
  assert.ok((long?.name.length ?? 0) <= 100);
  assert.equal(long?.cap, "1.00");
});

test("Baba's automatic notes are left out", () => {
  assert.equal(workflowPrefill(params(workflowLinkFromChat("/workflows", "[Sent automatically by Baba's server] carry on", 10)))?.instruction, "carry on");
});

test("the link itself already holds a clean request and a $1–$50 cap", () => {
  assert.equal(params(workflowLinkFromChat("/workflows", "x", 0)).get("cap"), "1.00");
  assert.equal(params(workflowLinkFromChat("/workflows", "x", 999_999)).get("cap"), "50.00");
  assert.equal(params(workflowLinkFromChat("/workflows", "[Sent automatically by Baba's server] go", 0)).get("instruction"), "go");
});
