import assert from "node:assert/strict";
import { test } from "node:test";
import { openPausedCard, settlePausedCard } from "../../src/lib/chat/paused";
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

test("a task that ended (not at the cap) closes the Continue card still open after the latest message", () => {
  const items = [user("u1"), reply("r1"), card("c1", "paused"), reply("r2")];
  const settled = settlePausedCard(items);
  assert.deepEqual(settled.find((i) => i.id === "c1"), card("c1", "resumed"));
  assert.equal(openPausedCard(settled), undefined);
  // nothing else changes
  assert.deepEqual(settled.filter((i) => i.id !== "c1"), items.filter((i) => i.id !== "c1"));
});

test("settling leaves a chat without an open card exactly as it was", () => {
  const items = [user("u1"), card("c0", "paused"), user("u2"), reply("r2")];
  assert.equal(settlePausedCard(items), items);
});
