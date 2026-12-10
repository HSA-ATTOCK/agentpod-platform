import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { backOnlineEmail } from "../../src/lib/email/templates";

test("the 'Baba is back' email goes to that one person, with a link back to Baba", () => {
  const email = backOnlineEmail({ to: "e2e-visitor@baba.test", url: "https://baba.example.test/ask" });
  assert.equal(email.to, "e2e-visitor@baba.test");
  assert.equal(email.subject, "Baba is back");
  assert.match(email.html, /href="https:\/\/baba\.example\.test\/ask"/);
  assert.match(email.html, /tried to use Baba during maintenance/);
  assert.match(email.text, /Open Baba: https:\/\/baba\.example\.test\/ask/);
});

test("only maintenance ending (not starting, not other saves) sends the emails", () => {
  const admin = readFileSync(new URL("../../src/lib/platform/admin.ts", import.meta.url), "utf8");
  assert.match(admin, /if \(before\?\.maintenance_mode && !input\.maintenanceMode\) after\(\(\) => emailMaintenanceVisitors\(\)\)/);
});
