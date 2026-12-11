import assert from "node:assert/strict";
import { test } from "node:test";
import { adminTranscript, withoutTokens } from "../../src/lib/platform/admin-transcript";
import type { ChatItem } from "../../src/types/chat";

/** Admin → Workspaces → a chat: the platform admin reads the whole chat, every kind of item, read-only. */

const items: ChatItem[] = [
  { id: "u1", type: "user", text: "Build a site for Stanza Cleans", attachments: [{ id: "a1", name: "logo.png", sizeLabel: "12 KB", upload: { fileId: "file_x", token: "SIGNED-TOKEN", mimeType: "image/png" } }], sentAt: 1765360000000 },
  { id: "p1", type: "progress", title: "Building the website", steps: [{ id: "s1", label: "Write the pages", status: "done", agent: "Website Builder", detail: "12 pages" }, { id: "s2", label: "Check the site", status: "failed", agent: "QA Reviewer" }] },
  { id: "src", type: "sources", sources: [{ id: "x", title: "GOV.UK VAT rates", domain: "gov.uk", url: "https://www.gov.uk/vat-rates" }], totalCount: 3 },
  { id: "ans", type: "answer", blocks: [{ type: "heading", text: "Prices" }, { type: "table", columns: ["Room", "£"], rows: [["Kitchen", "90"]] }] },
  { id: "md", type: "markdown", text: "Done: **12 pages**." },
  { id: "tx", type: "text", text: "Plain reply" },
  { id: "f1", type: "file", file: { id: "file_site", name: "site.zip", kind: "other", sizeLabel: "2 MB", downloadUrl: "/api/baba/files/file_site?conversation=c1" } },
  { id: "ap", type: "approval", action: "send_email", to: "owner@stanza.test", subject: "Your new site", body: "Here it is.", status: "approved", resultText: "Sent" },
  { id: "ta", type: "tool_approval", toolUseId: "tu1", toolName: "vercel_deploy", summary: '{"project":"stanza"}', status: "pending" },
  { id: "dp", type: "deploy_progress", toolUseId: "tu1", progress: { phase: "failed", project: "stanza", production: true, startedAt: 1, updatedAt: 2, lines: ["Build error at line 3"], message: "Build failed" } },
  { id: "er", type: "error", text: "Claude is overloaded" },
  { id: "cr", type: "connect_request", service: "google", reason: "To send the email", status: "connected", account: "me@stanza.test" },
  { id: "kr", type: "key_request", serviceName: "Mailchimp", apiHost: "api.mailchimp.com", headerName: "Authorization", headerPrefix: "Bearer", queryParam: null, instructions: "Paste the key", status: "saved" },
  { id: "vr", type: "vercel_request", mode: "env", reason: "Settings", project: "stanza", variables: [{ key: "STRIPE_KEY", description: "Stripe", secret: true, value: "sk_live_SECRET" }], status: "saved", saved: ["STRIPE_KEY"] },
  { id: "ch", type: "choices", question: "Which logo?", options: [{ title: "Blue" }, { title: "Green" }], chosen: 1 },
  { id: "bp", type: "budget_paused", status: "paused" },
  { id: "ho", type: "handover", direction: "out", otherId: "c2", otherTitle: "Stanza site, part 2", at: 3 },
  { id: "tt", type: "task_time", startedAt: 0, finishedAt: 125_000, outcome: "done" },
];

test("every kind of chat item is shown, in order, with who said it", () => {
  const out = adminTranscript(items);
  assert.deepEqual(out.map((e) => e.id), items.map((i) => i.id));
  const by = (id: string) => out.find((e) => e.id === id)!;
  assert.equal(by("u1").who, "person");
  assert.match(by("u1").text ?? "", /Stanza Cleans/);
  assert.ok(by("u1").lines?.some((l) => l.includes("logo.png")));
  assert.ok(by("p1").lines?.some((l) => /Check the site.*QA Reviewer.*failed/.test(l)));
  assert.ok(by("src").lines?.some((l) => l.includes("https://www.gov.uk/vat-rates")));
  assert.match(by("ans").text ?? "", /\| Kitchen \| 90 \|/);
  assert.equal(by("md").text, "Done: **12 pages**.");
  assert.deepEqual(by("f1").file, { id: "file_site", name: "site.zip" });
  assert.ok(by("ap").lines?.some((l) => l.includes("owner@stanza.test")) && by("ap").lines?.some((l) => l.includes("Here it is.")));
  assert.match(by("ta").label, /vercel_deploy/);
  assert.equal(by("er").tone, "danger");
  assert.ok(by("dp").lines?.some((l) => l.includes("Build failed")));
  assert.ok(by("ch").lines?.some((l) => /Green.*chosen/.test(l)));
  assert.match(by("tt").label, /2 min/);
});

test("secret values never reach the admin page: key values, upload tokens", () => {
  const out = JSON.stringify(adminTranscript(items));
  assert.doesNotMatch(out, /sk_live_SECRET|SIGNED-TOKEN/);
  assert.match(out, /STRIPE_KEY/, "the setting's name is shown");
  const raw = JSON.stringify(withoutTokens(items));
  assert.doesNotMatch(raw, /sk_live_SECRET|SIGNED-TOKEN/);
  assert.match(raw, /logo\.png/);
});
