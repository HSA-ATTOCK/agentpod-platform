import assert from "node:assert/strict";
import { test } from "node:test";
import { openPausedCard } from "../../src/lib/chat/paused";
import type { ChatItem } from "../../src/types/chat";

const user = (id: string): ChatItem => ({ id, type: "user", text: "hi", attachments: [] });
const card = (id: string, status: "paused" | "resumed"): ChatItem => ({ id, type: "budget_paused", status });
const reply = (id: string): ChatItem => ({ id, type: "markdown", text: "ok" });

test("a chat paused while the app was closed has no Continue card yet (so one is added)", () => {
  assert.equal(openPausedCard([user("u1"), reply("r1")]), undefined);
});

test("an open Continue card after the latest message is found (no second card)", () => {
  assert.equal(openPausedCard([user("u1"), reply("r1"), card("c1", "paused")])?.id, "c1");
  assert.equal(openPausedCard([user("u1"), card("c1", "resumed"), reply("r2"), card("c2", "paused")])?.id, "c2");
});

test("a card that was already continued, or one from an earlier message, doesn't count", () => {
  assert.equal(openPausedCard([user("u1"), card("c1", "resumed"), reply("r2")]), undefined);
  assert.equal(openPausedCard([user("u1"), card("c1", "paused"), user("u2"), reply("r2")]), undefined);
});
