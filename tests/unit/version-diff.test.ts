import { test } from "node:test";
import assert from "node:assert/strict";
import { compareFileLists, isTextPath, lineDiff, pageFiles, summarizeComparison } from "../../src/lib/sites/version-diff";

test("files added, removed, changed and unchanged", () => {
  const older = new Map([
    ["index.html", "h1"],
    ["about.html", "h2"],
    ["old.css", "h3"],
    ["logo.png", "h4"],
  ]);
  const newer = new Map([
    ["index.html", "h1"],
    ["about.html", "CHANGED"],
    ["logo.png", "h4"],
    ["contact.html", "h5"],
  ]);
  const r = compareFileLists(older, newer);
  assert.deepEqual(r.added, ["contact.html"]);
  assert.deepEqual(r.removed, ["old.css"]);
  assert.deepEqual(r.changed, ["about.html"]);
  assert.equal(r.same, 2);
});

test("text files are the ones whose lines can be compared", () => {
  for (const p of ["index.html", "a/b.css", "app.js", "data.json", "icon.svg", "notes.txt", "README.md", "x.mjs", "site.webmanifest", "robots.txt", "sitemap.xml"]) assert.ok(isTextPath(p), p);
  for (const p of ["logo.png", "photo.jpg", "font.woff2", "clip.mp4", "doc.pdf"]) assert.ok(!isTextPath(p), p);
});

test("line diff marks added and removed lines and keeps 3 lines of context", () => {
  const a = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
  const bLines = a.split("\n");
  bLines[9] = "line 10 changed";
  bLines.splice(15, 0, "brand new line");
  const r = lineDiff(a, bLines.join("\n"));
  assert.equal(r.tooBig, false);
  assert.equal(r.added, 2);
  assert.equal(r.removed, 1);
  const kinds = r.lines.map((l) => l.kind);
  assert.ok(kinds.includes("gap"), "unchanged stretches are folded away");
  const del = r.lines.find((l) => l.kind === "del")!;
  assert.equal(del.text, "line 10");
  assert.equal(del.oldNo, 10);
  const add = r.lines.filter((l) => l.kind === "add").map((l) => l.text);
  assert.deepEqual(add, ["line 10 changed", "brand new line"]);
  // 3 lines of context before the first change
  const firstChange = r.lines.findIndex((l) => l.kind !== "same" && l.kind !== "gap");
  assert.deepEqual(
    r.lines.slice(firstChange - 3, firstChange).map((l) => l.text),
    ["line 7", "line 8", "line 9"],
  );
  assert.equal(r.lines[0].kind, "gap");
});

test("identical text has no changes; Windows line endings don't count as changes", () => {
  const r = lineDiff("a\nb\nc", "a\r\nb\r\nc");
  assert.equal(r.added + r.removed, 0);
  assert.equal(r.lines.length, 0);
});

test("files that are too long to compare say so instead of hanging", () => {
  const lines = Array.from({ length: 6000 }, (_, i) => `x${i}`);
  const r = lineDiff(lines.join("\n"), [...lines].reverse().join("\n"));
  assert.equal(r.tooBig, true);
  // A small change in a long file is still shown (the same start and end are skipped first)
  const small = lineDiff(lines.join("\n"), [...lines.slice(0, 3000), "inserted", ...lines.slice(3000)].join("\n"));
  assert.equal(small.tooBig, false);
  assert.equal(small.added, 1);
});

test("removed lines come before the lines that replace them", () => {
  const r = lineDiff("a\nold\nc", "a\nnew\nc");
  assert.deepEqual(
    r.lines.filter((l) => l.kind !== "same").map((l) => `${l.kind}:${l.text}`),
    ["del:old", "add:new"],
  );
});

test("one-line (minified) files are split so the diff is readable", () => {
  const a = "body{color:red}.a{margin:0}.b{padding:1px}";
  const b = "body{color:blue}.a{margin:0}.b{padding:1px}";
  const r = lineDiff(a, b, { splitLong: true });
  assert.equal(r.removed, 1);
  assert.equal(r.lines.find((l) => l.kind === "del")!.text, "body{color:red}");
});

test("pages that can be shown side by side: html pages in either version, home first", () => {
  assert.deepEqual(pageFiles(["about.html", "css/site.css", "index.html"], ["index.html", "contact/index.html", "about.html"]), [
    "index.html",
    "about.html",
    "contact/index.html",
  ]);
});

test("summary sentence", () => {
  assert.equal(summarizeComparison({ added: ["a"], removed: [], changed: ["b", "c"], same: 4 }), "2 files changed, 1 added, 4 the same.");
  assert.equal(summarizeComparison({ added: [], removed: [], changed: [], same: 3 }), "No differences: every file is the same.");
  assert.equal(summarizeComparison({ added: [], removed: ["x"], changed: [], same: 0 }), "1 removed.");
});
