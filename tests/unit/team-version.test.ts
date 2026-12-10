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

test("every specialist that makes deliverables works to the shared expert standard", async () => {
  const { specialists } = await import("../../baba/team.mjs");
  for (const s of specialists as { key: string; system: string }[]) {
    if (s.key === "qa_reviewer") continue; // reviews, doesn't deliver
    assert.match(s.system, /Your standard: work a top professional/, s.key);
    assert.match(s.system, /no extra deliverables or long extras nobody asked for/, s.key);
  }
});

test("each delivering specialist ends with its own done checklist", async () => {
  const { specialists } = await import("../../baba/team.mjs");
  for (const s of specialists as { key: string; system: string }[]) {
    if (s.key === "qa_reviewer" || s.key === "website_builder") continue; // they have their own long check lists
    assert.match(s.system, /DONE CHECKLIST \(tick every item before you report/, s.key);
  }
});

test("every agent has the detailed playbook for its field", async () => {
  const { specialists, baba } = await import("../../baba/team.mjs");
  const find = (key: string) => (specialists as { key: string; system: string }[]).find((s) => s.key === key)!.system;
  for (const key of ["research_analyst", "writer", "data_analyst", "finance_analyst", "designer", "marketing_seo", "sales_outreach", "customer_support", "legal_drafter", "social_media", "hr_recruiting"]) assert.match(find(key), /PLAYBOOKS/, key);
  assert.match(find("mobile_app_builder"), /ARCHITECTURE:/);
  assert.match(find("website_builder"), /CRAFT \(what makes a site look studio-made/);
  assert.match(find("qa_reviewer"), /Severity: blocker = wrong, broken, unsafe or misleading/);
  assert.match((baba as { system: string }).system, /BRIEFING A SPECIALIST/);
});
