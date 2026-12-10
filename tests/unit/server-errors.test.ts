import assert from "node:assert/strict";
import { test } from "node:test";
import { isIgnoredLog } from "../../src/lib/monitoring/server-errors";

test("bots' made-up server action IDs aren't recorded; an outdated real one still is", () => {
  assert.equal(isIgnoredLog('The Server Reference ID did not match the expected format. Received "y".\nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action'), true);
  assert.equal(isIgnoredLog('Failed to find Server Action "7f3a". This request might be from an older or newer deployment.'), false);
  assert.equal(isIgnoredLog("[sites] upload failed"), false);
});
