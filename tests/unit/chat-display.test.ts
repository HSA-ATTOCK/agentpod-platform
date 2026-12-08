/** How the chat shows a task's work: plain step names, repeated steps grouped, dropped connections hidden. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isConnectionError, isConnectionNoise, BabaRequestError } from "../../src/lib/baba/client";
import { describeCommand } from "../../src/lib/baba/translate";
import { groupSteps, latestByName } from "../../src/lib/chat/steps";

test("shell commands get plain names instead of 'Running code'", () => {
  assert.equal(describeCommand("cd /tmp/baba-work/site && npm ci && npm run build"), "Installing packages");
  assert.equal(describeCommand("cd site && npm run build 2>&1 | tail -20"), "Building the project");
  assert.equal(describeCommand("npx lighthouse http://localhost:3000 --output json"), "Checking speed and accessibility");
  assert.equal(describeCommand("node shoot.mjs # puppeteer screenshots"), "Testing it in a browser");
  assert.equal(describeCommand("unzip -o import.zip -d /tmp/baba-work/site-import"), "Unpacking files");
  assert.equal(describeCommand("cd out && zip -r ../wmet-site.zip ."), "Packing the files");
  assert.equal(describeCommand("ls -la /tmp/baba-work"), "Looking through files");
  assert.equal(describeCommand("mkdir -p /tmp/baba-work/projects/wmet"), "Organising files");
  assert.equal(describeCommand("echo hi"), "Running code");
});

test("identical steps in a row are shown once with a count", () => {
  const rows = groupSteps([
    { id: "1", label: "Running code", status: "done" },
    { id: "2", label: "Running code", status: "done", detail: "$ ls" },
    { id: "3", label: "Writing NOTES.md", status: "done" },
    { id: "4", label: "Running code", status: "done" },
    { id: "5", label: "Running code", status: "running" },
  ]);
  assert.deepEqual(rows.map((r) => [r.step.label, r.step.status, r.count]), [
    ["Running code", "done", 2],
    ["Writing NOTES.md", "done", 1],
    ["Running code", "done", 1],
    ["Running code", "running", 1],
  ]);
  assert.deepEqual(rows[0].details, ["$ ls"]);
});

test("a file saved again under the same name is listed once (the newest)", () => {
  const files = latestByName([{ name: "site.zip", v: 1 }, { name: "source.zip", v: 1 }, { name: "site.zip", v: 2 }]);
  assert.deepEqual(files, [{ name: "source.zip", v: 1 }, { name: "site.zip", v: 2 }]);
});

test("a dropped connection is told apart from a real error", () => {
  assert.equal(isConnectionError(new TypeError("Load failed")), true);
  assert.equal(isConnectionError(new TypeError("Failed to fetch")), true);
  assert.equal(isConnectionError(new BabaRequestError("Bad gateway", 502)), true);
  assert.equal(isConnectionError(new BabaRequestError("Please sign in again.", 401)), false);
  assert.equal(isConnectionError(new BabaRequestError("This workspace has reached its monthly spending limit", 402)), false);
  assert.equal(isConnectionNoise("Load failed"), true);
  assert.equal(isConnectionNoise("Lost the connection to Baba. It may still be working; try sending a short follow-up in a minute."), true);
  assert.equal(isConnectionNoise("Baba's AI account has run out of credit"), false);
});

test("chat names keep the whole first line", async () => {
  const { titleFrom, TITLE_MAX } = await import("../../src/lib/chat/title");
  const line = "Project: Premium website redesign — what your dot it should look like for our bakery";
  assert.equal(titleFrom(`${line}\nMore details on the next line`), line);
  assert.equal(titleFrom("## **Plan** the launch"), "Plan the launch");
  assert.equal(titleFrom("\n\n  - first   item  "), "first item");
  assert.equal(titleFrom("", [{ name: "brief.pdf" }]), "brief.pdf");
  assert.equal(titleFrom(""), "New chat");
  const long = titleFrom("word ".repeat(60));
  assert.ok(long.length <= TITLE_MAX && long.endsWith("…") && !long.includes("wor…"), long);
});
