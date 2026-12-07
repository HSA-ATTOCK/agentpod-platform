import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanProps, isClientEvent, routePattern } from "../../src/lib/insights/route-pattern";
import { parseSentryDsn, sentryEnvelope } from "../../src/lib/monitoring/sentry";

test("page addresses become patterns: no ids, no query, nothing typed", () => {
  assert.equal(routePattern("/ask?c=3f2a1b4c-1111-4222-8333-444455556666&m=abc"), "/ask");
  assert.equal(routePattern("/workflows/3f2a1b4c-1111-4222-8333-444455556666/runs"), "/workflows/[id]/runs");
  assert.equal(routePattern("/sites/12345"), "/sites/[id]");
  assert.equal(routePattern("/share/abcdefghijklmnopqrstuvwxyz012345"), "/share/[id]");
  assert.equal(routePattern("/search/john%40example.com"), "/search/[x]");
  assert.equal(routePattern("/"), "/");
  assert.equal(routePattern("/a/b/c/d/e/f/g/h"), "/a/b/c/d/e/f");
});

test("only known browser events and true/false flags are accepted", () => {
  assert.equal(isClientEvent("page_view"), true);
  assert.equal(isClientEvent("task_finished"), false);
  assert.equal(isClientEvent(42), false);
  assert.deepEqual(cleanProps({ standalone: true, mobile: false, email: "a@b.c", extra: 1 }), { standalone: true, mobile: false });
  assert.deepEqual(cleanProps("nope"), {});
});

test("Sentry DSN: works out where to send, refuses anything else", () => {
  const t = parseSentryDsn("https://abc123@o42.ingest.sentry.io/4507");
  assert.ok(t);
  assert.equal(t.url, "https://o42.ingest.sentry.io/api/4507/envelope/");
  assert.match(t.auth, /sentry_key=abc123/);
  assert.equal(parseSentryDsn("https://sentry.example.com/4507"), null); // no key
  assert.equal(parseSentryDsn("http://abc@sentry.example.com/4507"), null); // not https
  assert.equal(parseSentryDsn("not a url"), null);
  assert.equal(parseSentryDsn(undefined), null);
  const self = parseSentryDsn("https://k@sentry.example.com/sub/7");
  assert.equal(self?.url, "https://sentry.example.com/sub/api/7/envelope/");
});

test("Sentry envelope: three JSON lines with the error, no email", () => {
  const t = parseSentryDsn("https://abc@o1.ingest.sentry.io/9")!;
  const body = sentryEnvelope(t, { eventId: "a".repeat(32), fingerprint: "server|x", source: "server", message: "Boom", route: "/api/x", userId: "u1" }, new Date(0));
  const lines = body.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].event_id, "a".repeat(32));
  assert.equal(lines[1].type, "event");
  assert.equal(lines[2].message.formatted, "Boom");
  assert.deepEqual(lines[2].fingerprint, ["server|x"]);
  assert.deepEqual(lines[2].user, { id: "u1" });
  assert.doesNotMatch(body, /email/);
});
