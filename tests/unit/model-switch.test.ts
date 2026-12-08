import assert from "node:assert/strict";
import { test } from "node:test";
import { carryFrom, historyText } from "../../src/lib/baba/model-switch";
import type { ChatItem } from "../../src/types/chat";

test("a chat that never switched model carries nothing over", () => {
  assert.deepEqual(carryFrom(undefined), { earlierCents: 0, earlierSessions: [] });
  assert.deepEqual(carryFrom({ workspace_id: "w", conversation_id: "c" }), { earlierCents: 0, earlierSessions: [] });
});

test("earlier spend and sessions are read from the session's metadata", () => {
  assert.deepEqual(carryFrom({ earlier_cents: "412", earlier_sessions: "sesn_abc123,sesn_def456" }), { earlierCents: 412, earlierSessions: ["sesn_abc123", "sesn_def456"] });
  // Anything odd is ignored rather than trusted
  assert.deepEqual(carryFrom({ earlier_cents: "-5", earlier_sessions: "bad id!,,sesn_ok1234" }), { earlierCents: 0, earlierSessions: ["sesn_ok1234"] });
});

test("the conversation so far is written out oldest first, keeping the newest when long", () => {
  const items: ChatItem[] = [
    { id: "1", type: "user", text: "Build my café a website", attachments: [{ id: "a", name: "menu.pdf", sizeLabel: "1 MB" }] },
    { id: "2", type: "progress", title: "Built it", steps: [{ id: "s", label: "Building", status: "done" }] },
    { id: "3", type: "markdown", text: "Your website is ready." },
    { id: "4", type: "file", file: { id: "f", name: "site.zip", kind: "other", sizeLabel: "2 MB" } },
  ];
  const text = historyText(items);
  assert.ok(text.indexOf("ME: Build my café a website [attached: menu.pdf]") < text.indexOf("BABA: Your website is ready."));
  assert.match(text, /BABA MADE A FILE: site\.zip/);
  const long = Array.from({ length: 30 }, (_, i): ChatItem => ({ id: String(i), type: "markdown", text: `${i}:${"x".repeat(3000)}` }));
  const cut = historyText(long);
  assert.ok(cut.length < 45_000);
  assert.match(cut, /left out/);
  assert.match(cut, /29:x/);
});
