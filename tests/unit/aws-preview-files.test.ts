import assert from "node:assert/strict";
import { test } from "node:test";
import { staleKeys } from "../../src/lib/sites/aws-preview";

test("a new version removes the old version's pages but keeps its build files for visitors who still have it open", () => {
  const existing = [
    "p/abc/index.html",
    "p/abc/old-page.html",
    "p/abc/old-page.txt",
    "p/abc/_next/static/chunks/old123.js",
    "p/abc/_next/static/css/old456.css",
    "p/abc/_expo/static/js/web/old.js",
    "p/abc/_next/static/chunks/kept.js",
    "p/abc/images/old.png",
  ];
  const keep = new Set(["p/abc/index.html", "p/abc/_next/static/chunks/kept.js"]);
  assert.deepEqual(staleKeys(existing, keep, "abc"), ["p/abc/old-page.html", "p/abc/old-page.txt", "p/abc/images/old.png"]);
});
