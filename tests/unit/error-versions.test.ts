import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { errorVersion, olderVersionFingerprints } from "../../src/lib/insights/versions";

const app = (version: string) => ({ App: `https://baba.smartbaba.com · version ${version} · production` });

test("an error's version comes from its App detail", () => {
  assert.equal(errorVersion(app("e927f217eeed")), "e927f217eeed");
  assert.equal(errorVersion(app("dev")), "dev");
  assert.equal(errorVersion({ App: "https://x.test" }), null);
  assert.equal(errorVersion({}), null);
  assert.equal(errorVersion(null), null);
});

test("only open errors last seen on another version are picked", () => {
  const rows = [
    { fingerprint: "old", resolved_at: null, last_details: app("e927f217eeed") },
    { fingerprint: "now", resolved_at: null, last_details: app("7e57ec7aaaaa") },
    { fingerprint: "old-resolved", resolved_at: "2026-12-10T00:00:00Z", last_details: app("e927f217eeed") },
    { fingerprint: "unknown", resolved_at: null, last_details: {} },
    { fingerprint: "local", resolved_at: null, last_details: app("dev") },
  ];
  assert.deepEqual(olderVersionFingerprints(rows, "7e57ec7aaaaa"), ["old", "local"]);
});

test("nothing is picked when the running version isn't known", () => {
  const rows = [{ fingerprint: "old", resolved_at: null, last_details: app("e927f217eeed") }];
  assert.deepEqual(olderVersionFingerprints(rows, undefined), []);
  assert.deepEqual(olderVersionFingerprints(rows, "dev"), []);
  assert.deepEqual(olderVersionFingerprints(rows, ""), []);
});

test("the button's action is admin-only and can't resolve an error that came back meanwhile", () => {
  const route = readFileSync("src/app/api/admin/errors/route.ts", "utf8");
  assert.match(route, /adminGate\(\)/);
  assert.match(route, /"resolve-older"/);
  const lib = readFileSync("src/lib/insights/admin.ts", "utf8");
  const fn = lib.slice(lib.indexOf("export async function resolveOlderVersionErrors"));
  assert.match(fn, /olderVersionFingerprints\(/);
  assert.match(fn, /\.is\("resolved_at", null\)/);
  assert.match(fn, /\.lte\("last_seen", startedAt\)/, "an error seen again after the list was read stays open");
  const page = readFileSync("src/app/admin/errors/page.tsx", "utf8");
  assert.match(page, /ResolveOlderButton/);
});
