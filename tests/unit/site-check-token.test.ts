import assert from "node:assert/strict";
import { test } from "node:test";
import { siteCheckToken, verifySiteCheckToken } from "../../src/lib/sites/site-check-token";

const SECRET = "test-secret-for-site-checks";
const SLUG = "abcdef0123456789ab";
const NOW = Date.parse("2027-01-10T12:00:00Z");

test("a token made by Baba's server is accepted for that site only, for 10 minutes", () => {
  const token = siteCheckToken(SLUG, NOW, SECRET);
  assert.equal(verifySiteCheckToken(SLUG, token, NOW + 60_000, SECRET), true);
  assert.equal(verifySiteCheckToken("bbbbbb0123456789ab", token, NOW, SECRET), false);
  assert.equal(verifySiteCheckToken(SLUG, token, NOW + 11 * 60_000, SECRET), false);
  // One made to last longer (signed for an hour ahead) isn't accepted either
  assert.equal(verifySiteCheckToken(SLUG, siteCheckToken(SLUG, NOW + 3_600_000, SECRET), NOW, SECRET), false);
});

test("made-up, changed or empty tokens are refused", () => {
  const token = siteCheckToken(SLUG, NOW, SECRET);
  assert.equal(verifySiteCheckToken(SLUG, token, NOW, "another-secret"), false);
  const [expires, mac] = token.split(".");
  assert.equal(verifySiteCheckToken(SLUG, `${Number(expires) + 600_000}.${mac}`, NOW, SECRET), false);
  for (const bad of ["", "x", "1.2", ".", `${expires}.`, null, undefined]) assert.equal(verifySiteCheckToken(SLUG, bad, NOW, SECRET), false, String(bad));
});

test("without a server secret nothing is accepted", () => {
  assert.equal(verifySiteCheckToken(SLUG, siteCheckToken(SLUG, NOW, ""), NOW, ""), false);
});

test("the form service deletes the check's test message and tells nobody", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const route = readFileSync(join(__dirname, "..", "..", "src", "app", "api", "forms", "[slug]", "route.ts"), "utf8");
  assert.match(route, /verifySiteCheckToken\(slug, request\.headers\.get\(SITE_CHECK_HEADER\)\)/);
  assert.match(route, /if \(!siteCheck && \(\(await rateLimitedShared/);
  const branch = route.slice(route.indexOf("if (siteCheck) {"), route.indexOf("return done(reference);\n  }") + 30);
  assert.ok(branch.length > 100, "the test branch exists");
  assert.match(branch, /\.insert\(/);
  assert.match(branch, /\.delete\(\)\.eq\("id", saved\.id\)/);
  assert.doesNotMatch(branch, /notifyInApp|sendEmail/);
  // Before anything that notifies or emails
  assert.ok(route.indexOf("if (siteCheck) {") < route.indexOf("notifyInApp("));
  // Only after the spam trap check (a test with the trap filled is still treated as spam)
  assert.ok(route.indexOf("controls._gotcha") < route.indexOf("if (siteCheck) {"));
});
