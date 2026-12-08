import assert from "node:assert/strict";
import { test } from "node:test";
import { chatModelLabel, parseChatModel } from "../../src/lib/baba/chat-models";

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
