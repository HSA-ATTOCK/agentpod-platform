import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLesson, LESSON_MAX, lessonRequest, lessonsForPrompt, parseLesson } from "../../src/lib/feedback/lesson";

test("parseLesson: reads the lesson, who it's for and the category", () => {
  const answer = "LESSON: Always include the order number when replying to suppliers.\nSCOPE: workspace\nCATEGORY: policy";
  assert.deepEqual(parseLesson(answer), { lesson: "Always include the order number when replying to suppliers.", scope: "workspace", category: "policy" });
});

test("parseLesson: everyone, lower-case labels, quotes and extra text around it", () => {
  const answer = 'Here you go:\nlesson: "Check every price against the menu before answering."\nscope: Everyone\ncategory: nonsense\nThanks!';
  assert.deepEqual(parseLesson(answer), { lesson: "Check every price against the menu before answering.", scope: "everyone", category: "style" });
});

test("parseLesson: no lesson line means no suggestion; a missing scope means this workspace", () => {
  assert.equal(parseLesson("I can't help with that."), null);
  assert.equal(parseLesson("LESSON:   \nSCOPE: everyone"), null);
  assert.equal(parseLesson("LESSON: Keep replies under 100 words.")?.scope, "workspace");
});

test("cleanLesson: one line, no wrapping quotes, capped", () => {
  assert.equal(cleanLesson('  “Be\n  brief.”  '), "Be brief.");
  assert.equal(cleanLesson("x".repeat(LESSON_MAX + 20)).length, LESSON_MAX);
  assert.equal(cleanLesson(42), "");
});

test("lessonRequest: marks every part as data and says what the rating was", () => {
  const text = lessonRequest({ rating: "down", note: "Wrong price", request: "Price list?", message: "Coffee is $9" });
  assert.match(text, /<rating>disliked/);
  assert.match(text, /<their_note>\nWrong price\n<\/their_note>/);
  assert.match(text, /<what_they_asked>\nPrice list\?\n/);
  assert.match(text, /<baba_message>\nCoffee is \$9\n/);
  assert.match(lessonRequest({ rating: "up", note: "", request: "", message: "" }), /liked.*\n[\s\S]*\(no note\)/);
});

test("lessonsForPrompt: one bullet each, stops before getting too long", () => {
  assert.equal(lessonsForPrompt(["Be brief.", "Cite sources."]), "- Be brief.\n- Cite sources.");
  assert.equal(lessonsForPrompt([]), "");
  const many = lessonsForPrompt(Array.from({ length: 50 }, (_, i) => `${i} ${"y".repeat(200)}`));
  assert.ok(many.length <= 3000);
  assert.ok(many.split("\n").length < 50);
});
