import assert from "node:assert/strict";
import { test } from "node:test";
import { isEcho, replyToRead, spokenText, voiceCommand, waitingForOk, VOICE_NOTE } from "../../src/lib/talk";
import type { ChatItem } from "../../src/types/chat";

test("spokenText: markdown becomes plain spoken sentences", () => {
  assert.equal(spokenText("## Done\n\nI've **sent** the [invoice](https://x.test/a) to `Sam`."), "Done. I've sent the invoice to Sam.");
  assert.equal(spokenText("- Milk\n- Eggs\n1. Bread"), "Milk. Eggs. Bread.");
  assert.equal(spokenText("See https://example.com/page now"), "See a link now.");
  assert.equal(spokenText("| a | b |\n|---|---|\n| 1 | 2 |\nThat's the table."), "That's the table.");
});

test("spokenText: code is left in the chat, and long replies are cut at a whole sentence", () => {
  assert.equal(spokenText("Here it is:\n```js\nconsole.log(1)\n```"), "Here it is: I've put the code in the chat.");
  assert.equal(spokenText("```\nonly code\n```"), "I've put it in the chat.");
  const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i + 1}.`).join(" ");
  const spoken = spokenText(long, 100);
  assert.ok(spoken.endsWith("The rest is in the chat."));
  assert.ok(spoken.startsWith("This is sentence number 1. This is sentence number 2."));
  assert.ok(!spoken.includes("number 4."), spoken);
  assert.equal(spokenText(""), "");
});

test("replyToRead: only Baba's messages after your last one", () => {
  const items = [
    { id: "1", type: "user", text: "first", attachments: [] },
    { id: "2", type: "markdown", text: "old reply" },
    { id: "3", type: "user", text: "second", attachments: [] },
    { id: "4", type: "markdown", text: "New reply." },
    { id: "5", type: "error", text: "One thing failed." },
  ] as unknown as ChatItem[];
  assert.equal(replyToRead(items), "New reply.\n\nOne thing failed.");
  assert.equal(replyToRead(items.slice(0, 3)), "");
});

test("waitingForOk: a pending approval after your last message", () => {
  const user = { id: "u", type: "user", text: "go", attachments: [] };
  const pending = { id: "a", type: "tool_approval", toolUseId: "t", toolName: "send", summary: "{}", status: "pending" };
  assert.equal(waitingForOk([user, pending] as unknown as ChatItem[]), true);
  assert.equal(waitingForOk([user, { ...pending, status: "approved" }] as unknown as ChatItem[]), false);
  assert.equal(waitingForOk([pending, user] as unknown as ChatItem[]), false);
});

test("voiceCommand: control phrases, not tasks", () => {
  assert.equal(voiceCommand("Goodbye!"), "end");
  assert.equal(voiceCommand("Thanks, that's all."), "end");
  assert.equal(voiceCommand("stop talk mode"), "end");
  assert.equal(voiceCommand("Stop."), "quiet");
  assert.equal(voiceCommand("be quiet please"), "quiet");
  assert.equal(voiceCommand("Cancel this task"), "stop_task");
  assert.equal(voiceCommand("Stop sending emails to Sam"), null);
  assert.equal(voiceCommand("Write a goodbye email to the team"), null);
});

test("isEcho: Baba hearing its own voice is not an interruption", () => {
  const speaking = "I've sent the invoice to Sam and booked the meeting for Tuesday.";
  assert.equal(isEcho("sent the invoice to Sam", speaking), true);
  assert.equal(isEcho("uh", speaking), true);
  assert.equal(isEcho("wait, actually make it Friday instead", speaking), false);
  assert.ok(VOICE_NOTE.includes("talk mode"));
});
