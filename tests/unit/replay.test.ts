import assert from "node:assert/strict";
import { test } from "node:test";
import { answerToMarkdown, formatDuration, newShareToken, replayDelay, replayItems, scrub, SHARE_TOKEN } from "../../src/lib/replay";
import type { ChatItem } from "../../src/types/chat";

test("scrub hides paths on the agent's computer and the app's download links", () => {
  assert.equal(scrub("Saved /mnt/session/outputs/report.pdf for you"), "Saved report.pdf for you");
  assert.equal(scrub("See /tmp/baba-work/site/index.html."), "See index.html.");
  assert.equal(scrub("[Download the report](/api/baba/files/file_1?conversation=x)"), "Download the report");
  assert.equal(scrub("[Site](https://example.com/a)"), "[Site](https://example.com/a)");
});

test("answerToMarkdown", () => {
  const md = answerToMarkdown([
    { type: "heading", text: "Plan" },
    { type: "paragraph", text: "Hello" },
    { type: "list", items: [{ lead: "One:", text: "first" }, { text: "second" }] },
    { type: "table", columns: ["A", "B"], rows: [["1", "x|y"]] },
  ]);
  assert.equal(md, "### Plan\n\nHello\n\n- **One:** first\n- second\n\n| A | B |\n| --- | --- |\n| 1 | x\\|y |");
});

test("replayItems keeps the conversation and leaves private things out", () => {
  const items: ChatItem[] = [
    { id: "u", type: "user", text: "Build my site", attachments: [{ id: "f", name: "logo.png", size: 1, type: "image/png" } as never] },
    { id: "p", type: "progress", title: "Working on it", steps: [{ id: "s", label: "Writing /mnt/session/outputs/index.html", status: "done", agent: "Website Builder", detail: "secret detail" }] },
    { id: "k", type: "key_request", serviceName: "Stripe", apiHost: "api.stripe.com", headerName: "Authorization", headerPrefix: "Bearer", queryParam: null, instructions: "paste", status: "saved" },
    { id: "c", type: "cloudflare_request", reason: "deploy", status: "saved" },
    { id: "a", type: "approval", action: "send_email", to: "boss@example.com", subject: "Private", body: "Secret body", status: "approved" },
    { id: "e", type: "error", text: "Internal error at line 4" },
    { id: "f1", type: "file", file: { id: "file_1", name: "report.pdf", kind: "document", sizeLabel: "1 KB", downloadUrl: "/api/baba/files/file_1" } },
    { id: "f2", type: "file", file: { id: "file_2", name: "data.xlsx", kind: "spreadsheet", sizeLabel: "1 KB" } },
    { id: "m", type: "markdown", text: "Done! [Get it](/api/baba/files/file_1?conversation=x)" },
    { id: "s", type: "sources", totalCount: 2, sources: [{ id: "1", title: "Good", domain: "a.com", url: "https://a.com" }, { id: "2", title: "Bad", domain: "x", url: "javascript:alert(1)" }] },
    { id: "ch", type: "choices", question: "Which?", options: [{ title: "A", file: { id: "f", name: "a.svg", kind: "svg" } }, { title: "B" }], chosen: 0 },
    { id: "t", type: "task_time", startedAt: 0, finishedAt: 125_000, outcome: "done" },
    { id: "b", type: "budget_paused", status: "resumed" },
  ];
  const out = replayItems(items);
  const json = JSON.stringify(out);
  for (const secret of ["boss@example.com", "Secret body", "Private", "api.stripe.com", "Internal error", "secret detail", "/api/baba/files", "file_1", "/mnt/", "javascript:", "a.svg"]) {
    assert.ok(!json.includes(secret), `leaked ${secret}`);
  }
  assert.deepEqual(out.map((i) => i.kind), ["user", "steps", "note", "note", "files", "reply", "sources", "choices", "time"]);
  assert.deepEqual(out[0], { id: "u", kind: "user", text: "Build my site", files: 1 });
  assert.deepEqual(out[1], { id: "p", kind: "steps", title: "Working on it", steps: [{ label: "Writing index.html", agent: "Website Builder", status: "done" }] });
  assert.deepEqual(out[4], { id: "f1", kind: "files", names: ["report.pdf", "data.xlsx"] });
  assert.equal((out[5] as { text: string }).text, "Done! Get it");
  assert.equal((out[7] as { chosen?: number }).chosen, 0);
  assert.deepEqual(out[8], { id: "t", kind: "time", seconds: 125 });
});

test("replayItems merges repeated identical notes", () => {
  const out = replayItems([
    { id: "1", type: "cloudflare_request", reason: "", status: "saved" },
    { id: "2", type: "hostinger_request", reason: "", status: "saved" },
  ]);
  assert.equal(out.length, 1);
});

test("timing, durations and tokens", () => {
  assert.ok(replayDelay({ id: "r", kind: "reply", text: "x".repeat(2000) }) <= 1200 + 3500);
  assert.ok(replayDelay({ id: "s", kind: "steps", title: "", steps: [] }) >= 500);
  assert.equal(formatDuration(42), "42 s");
  assert.equal(formatDuration(125), "2 min 5 s");
  assert.equal(formatDuration(3900), "1 h 5 min");
  const a = newShareToken();
  const b = newShareToken();
  assert.match(a, SHARE_TOKEN);
  assert.equal(a.length, 32);
  assert.notEqual(a, b);
  assert.ok(!SHARE_TOKEN.test("short"));
  assert.ok(!SHARE_TOKEN.test("../../etc/passwd/aaaaaaaaaaaaaaaaaaaaaaaaaa"));
});
