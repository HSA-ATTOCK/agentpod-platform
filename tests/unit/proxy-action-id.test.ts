import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SERVER_ACTION_ID } from "../../src/proxy";

test("server action IDs: Next.js's real format passes, bots' made-up ones are refused", () => {
  assert.ok(SERVER_ACTION_ID.test("8018f98f6f64835c12ba0ac650a4aa284c211b955c"));
  for (const bad of ["y", "x", "", "8018f98f6f64835c12ba0ac650a4aa284c211b955", "8018f98f6f64835c12ba0ac650a4aa284c211b955cz", "../../etc/passwd"]) {
    assert.equal(SERVER_ACTION_ID.test(bad), false, bad);
  }
});

test("Next.js still uses 42-character IDs (so the proxy never refuses a real one)", () => {
  const info = readFileSync(new URL("../../node_modules/next/dist/shared/lib/server-reference-info.js", import.meta.url), "utf8");
  assert.match(info, /SERVER_REFERENCE_ID_LENGTH = 42;/);
});
