import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceKind, fileNameOf, pickMessage, readChoices } from "../../src/lib/chat/choices";
import { itemToPlainText } from "../../src/lib/chat/plain-text";

test("choiceKind: pictures, svg and html only", () => {
  assert.equal(choiceKind("logo-1.PNG"), "image");
  assert.equal(choiceKind("a.jpeg"), "image");
  assert.equal(choiceKind("logo.svg"), "svg");
  assert.equal(choiceKind("home-2.html"), "html");
  assert.equal(choiceKind("report.pdf"), null);
  assert.equal(choiceKind("noext"), null);
});

test("fileNameOf keeps only the name", () => {
  assert.equal(fileNameOf("/mnt/session/outputs/logos/logo-1.svg"), "logo-1.svg");
  assert.equal(fileNameOf("logo-1.svg"), "logo-1.svg");
});

test("readChoices: a good call", () => {
  const r = readChoices({
    question: "  Which logo do you like best? ",
    options: [
      { title: "Bold", description: "Thick letters", file: "/mnt/session/outputs/logo-1.svg" },
      { title: "Soft", file: "/mnt/session/outputs/logo-2.png" },
      { title: "Tagline", text: "Fresh bread, every morning" },
    ],
  });
  assert.ok(r.ok);
  assert.equal(r.question, "Which logo do you like best?");
  assert.deepEqual(r.options[0], { title: "Bold", description: "Thick letters", text: undefined, fileName: "logo-1.svg", kind: "svg" });
  assert.equal(r.options[1].kind, "image");
  assert.equal(r.options[2].fileName, undefined);
  assert.equal(r.options[2].text, "Fresh bread, every morning");
});

test("readChoices: problems go back to Baba", () => {
  const few = readChoices({ question: "q", options: [{ title: "Only", text: "x" }] });
  assert.ok(!few.ok && /2 to 4/.test(few.error));
  const many = readChoices({ question: "q", options: Array.from({ length: 5 }, (_, i) => ({ title: `${i}`, text: "x" })) });
  assert.ok(!many.ok);
  const bad = readChoices({ question: "q", options: [{ title: "A", file: "/mnt/session/outputs/a.pdf" }, { title: "B" }] });
  assert.ok(!bad.ok && /a\.pdf/.test(bad.error) && /needs a file or a text/.test(bad.error));
  const missingQuestion = readChoices({ options: [{ title: "A", text: "a" }, { title: "B", text: "b" }] });
  assert.ok(missingQuestion.ok && missingQuestion.question === "Which one do you like best?");
  assert.ok(!readChoices({}).ok);
});

test("readChoices: long titles are cut and blank titles numbered", () => {
  const r = readChoices({ question: "q", options: [{ title: "x".repeat(100), text: "a" }, { title: "  ", text: "b" }] });
  assert.ok(r.ok);
  assert.equal(r.options[0].title.length, 60);
  assert.equal(r.options[1].title, "Option 2");
});

test("pickMessage and plain text", () => {
  assert.equal(pickMessage(1, { title: "Soft" }), 'I pick option 2: "Soft". Carry on with that one.');
  const text = itemToPlainText({ id: "c", type: "choices", question: "Which?", options: [{ title: "A", description: "first" }, { title: "B", text: "tag" }], chosen: 1 });
  assert.equal(text, "Which?\n1. A: first\n2. B (tag) [picked]");
});
