import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { teamVersion } from "../../baba/team-version.mjs";

test("the app's copy of the team version matches baba/ (run npm run team:version after changing it)", () => {
  const saved = JSON.parse(readFileSync(new URL("../../src/generated/team-version.json", import.meta.url), "utf8"));
  assert.equal(saved.version, teamVersion());
  assert.match(saved.version, /^[0-9a-f]{16}$/);
});

test("agents are told to check for files without a failing step, and the QA tools check never fails", async () => {
  const { specialists } = await import("../../baba/team.mjs");
  const builder = specialists.find((s: { key: string }) => s.key === "website_builder") as { system: string } | undefined;
  assert.ok(builder);
  assert.match(builder.system, /test -e PATH && echo yes \|\| echo no/);
  assert.match(builder.system, /echo QA-READY \|\| echo QA-MISSING/);
});
