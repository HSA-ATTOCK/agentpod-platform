import assert from "node:assert/strict";
import { test } from "node:test";
import { storedFileKind } from "../../src/lib/baba/client";

test("pictures are saved with a kind the database accepts", () => {
  assert.equal(storedFileKind("screenshot.png"), "other");
  assert.equal(storedFileKind("report.pdf"), "document");
});
