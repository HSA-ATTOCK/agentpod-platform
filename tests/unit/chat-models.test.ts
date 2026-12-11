import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chatModelLabel, chatModelOf, parseChatModel } from "../../src/lib/baba/chat-models";

test("a picked model and effort from the lists is accepted", () => {
  assert.deepEqual(parseChatModel({ model: "claude-opus-5-5", effort: "high" }), { model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(parseChatModel({ model: "claude-haiku-5-5", effort: "low", extra: 1 }), { model: "claude-haiku-5-5", effort: "low" });
});

test("anything else means Baba's usual setting", () => {
  for (const value of [null, undefined, "claude-opus-5-5", {}, { model: "claude-opus-5-5" }, { model: "gpt-5", effort: "low" }, { model: "claude-sonnet-5-5", effort: "max" }]) {
    assert.equal(parseChatModel(value), null);
  }
});

test("labels read naturally", () => {
  assert.equal(chatModelLabel({ model: "claude-sonnet-5-5", effort: "medium" }), "Sonnet 5.5 · Medium");
});

test("a chat runs on the model of its last message that set one", () => {
  const low = { model: "claude-haiku-5-5", effort: "low" } as const;
  const medium = { model: "claude-haiku-5-5", effort: "medium" } as const;
  // Started on Low, switched to Medium part-way; other messages don't set a model
  assert.deepEqual(chatModelOf([{ type: "user", model: low }, { type: "markdown" }, { type: "user" }, { type: "user", model: medium }, { type: "markdown" }]), medium);
  assert.deepEqual(chatModelOf([{ type: "user", model: low }, { type: "user" }]), low);
  // Switched back to Baba's usual setting
  assert.equal(chatModelOf([{ type: "user", model: low }, { type: "user", model: null }]), null);
  assert.equal(chatModelOf([{ type: "user" }, { type: "markdown" }]), null);
  assert.equal(chatModelOf([]), null);
});

test("while a chat's messages load, the model button uses this device's copy of them too", () => {
  const source = readFileSync(new URL("../../src/components/ask/ask-baba.tsx", import.meta.url), "utf8");
  // shownItems: this device's copy while the real messages load, then the real ones
  assert.match(source, /const chatModel = active \? chatModelOf\(shownItems\) : null;/);
  assert.ok(source.indexOf("const shownItems =") < source.indexOf("const chatModel ="), "shownItems is worked out before chatModel");
});
