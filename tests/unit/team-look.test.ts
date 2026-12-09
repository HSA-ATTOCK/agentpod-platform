import assert from "node:assert/strict";
import { test } from "node:test";
import { initials, teamOnTask, teamSummary } from "../../src/lib/chat/team";
import { lookLikeThisPrompt, pickLookImages, LOOK_MAX_BYTES } from "../../src/lib/chat/look-like-this";
import type { ChatItem } from "../../src/types/chat";

test("teamOnTask: specialists since the last message, with what each is doing", () => {
  const items: ChatItem[] = [
    { id: "u1", type: "user", text: "old", attachments: [] },
    { id: "p0", type: "progress", title: "x", steps: [{ id: "old", label: "Writer is working on a sub-task", status: "done", agent: "Writer" }] },
    { id: "u2", type: "user", text: "new", attachments: [] },
    {
      id: "p1",
      type: "progress",
      title: "Working on it",
      steps: [
        { id: "t1", label: "Website Builder is working on a sub-task", status: "running", agent: "Website Builder" },
        { id: "t2", label: "QA Reviewer finished its sub-task", status: "done" },
        { id: "t3", label: "UI/UX Designer is working on a sub-task", status: "failed", agent: "UI/UX Designer" },
        { id: "x", label: "Searching the web", status: "done" },
      ],
    },
  ];
  const team = teamOnTask(items, { t1: { agent: "Website Builder", label: "Writing index.html" } });
  assert.deepEqual(team, [
    { id: "t1", agent: "Website Builder", status: "working", doing: "Writing index.html" },
    { id: "t2", agent: "QA Reviewer", status: "done", doing: "Finished" },
    { id: "t3", agent: "UI/UX Designer", status: "failed", doing: "Stopped" },
  ]);
  assert.equal(teamSummary(team), "1 of 3 working");
  assert.equal(teamSummary(team.slice(1)), "All 2 finished");
  assert.equal(teamOnTask(items.slice(0, 3)).length, 0);
});

test("initials", () => {
  assert.equal(initials("UI/UX Designer"), "UD");
  assert.equal(initials("Writer"), "Wr");
  assert.equal(initials("Marketing & SEO"), "MS");
  assert.equal(initials("   "), "?");
});

test("Make it look like this: prompt and picture checks", () => {
  assert.match(lookLikeThisPrompt(1), /the picture I've attached/);
  assert.match(lookLikeThisPrompt(2), /the pictures I've attached/);
  const png = { name: "a.png", type: "image/png", size: 1000 };
  assert.deepEqual(pickLookImages([png]), { ok: [png], note: null });
  const none = pickLookImages([{ name: "a.pdf", type: "application/pdf", size: 10 }]);
  assert.equal(none.ok.length, 0);
  assert.match(none.note!, /Choose a picture/);
  const mixed = pickLookImages([png, { name: "big.png", type: "image/png", size: LOOK_MAX_BYTES + 1 }, png, png, png]);
  assert.equal(mixed.ok.length, 3);
  assert.match(mixed.note!, /2 files weren't added/);
});
