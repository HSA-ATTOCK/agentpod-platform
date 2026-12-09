import assert from "node:assert/strict";
import { test } from "node:test";
import { dismiss, failedDeploys, noticeView, parseDismissed, visibleNotices, type Notice } from "../../src/lib/notices";

const notice = (over: Partial<Notice>): Notice => ({ id: "n", kind: "form_messages", keys: ["a", "b"], at: "2026-12-01T10:00:00Z", ...over });

test("noticeView words each kind with a one-tap action", () => {
  const replies = noticeView(notice({ kind: "heyreach_replies" }), 2);
  assert.equal(replies.title, "2 HeyReach replies came in. Draft answers?");
  assert.match(replies.action.prompt!, /don't send anything/);
  assert.equal(noticeView(notice({ kind: "heyreach_replies" }), 1).title, "1 HeyReach reply came in. Draft answers?");
  const deploy = noticeView(notice({ kind: "deploy_failed", subject: "cafe-site" }), 1);
  assert.equal(deploy.title, 'The Vercel deploy of "cafe-site" failed. Retry?');
  assert.equal(deploy.action.label, "Retry");
  assert.match(deploy.action.prompt!, /cafe-site/);
  const forms = noticeView(notice({ subject: "café", href: "/sites/1#messages" }), 3);
  assert.equal(forms.title, '3 new form messages on your website "café".');
  assert.equal(noticeView(notice({}), 1).title, "1 new form message on your website.");
  assert.deepEqual(forms.action, { label: "Read them", href: "/sites/1#messages" });
  assert.equal(noticeView(notice({ kind: "approvals" }), 1).title, "1 action is waiting for your OK.");
  assert.equal(noticeView(notice({ kind: "approvals" }), 2).title, "2 actions are waiting for your OK.");
  assert.match(noticeView(notice({ kind: "task_failed", subject: "Build a site", href: "/ask?c=1" }), 1).title, /"Build a site"/);
});

test("dismissing hides a notice until something new happens", () => {
  const n = notice({});
  let dismissed = dismiss({}, n);
  assert.deepEqual(visibleNotices([n], dismissed), []);
  const newer = notice({ keys: ["a", "b", "c"] });
  assert.deepEqual(visibleNotices([newer], dismissed).map((v) => v.count), [1]);
  dismissed = dismiss(dismissed, newer);
  assert.deepEqual(dismissed.n, ["a", "b", "c"]);
});

test("visibleNotices: newest first, with counts", () => {
  const old = notice({ id: "old", at: "2026-12-01T00:00:00Z" });
  const recent = notice({ id: "recent", keys: ["x"], at: "2026-12-02T00:00:00Z" });
  const v = visibleNotices([old, recent], {});
  assert.deepEqual(v.map((x) => [x.notice.id, x.count]), [["recent", 1], ["old", 2]]);
});

test("parseDismissed ignores junk", () => {
  assert.deepEqual(parseDismissed(null), {});
  assert.deepEqual(parseDismissed("not json"), {});
  assert.deepEqual(parseDismissed("[1,2]"), {});
  assert.deepEqual(parseDismissed('{"a":["x",1],"b":"y"}'), { a: ["x"] });
});

test("failedDeploys: only projects whose newest deploy failed", () => {
  const rows = [
    { project: "a", status: "failed", created_at: "2026-12-01T10:00:00Z" },
    { project: "a", status: "ready", created_at: "2026-12-01T11:00:00Z" },
    { project: "b", status: "ready", created_at: "2026-12-01T10:00:00Z" },
    { project: "b", status: "timeout", created_at: "2026-12-01T12:00:00Z" },
    { project: "c", status: "building", created_at: "2026-12-01T12:00:00Z" },
  ];
  assert.deepEqual(failedDeploys(rows).map((r) => r.project), ["b"]);
});
