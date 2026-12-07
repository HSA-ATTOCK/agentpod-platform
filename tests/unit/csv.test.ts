import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../../src/lib/csv";

test("quotes every value and keeps commas, quotes and new lines inside a cell", () => {
  assert.equal(toCsv([["a", 'say "hi", ok'], ["line1\nline2", 3]]), '﻿"a","say ""hi"", ok"\r\n"line1\nline2","3"');
});

test("text that would run as a spreadsheet formula is made plain text", () => {
  assert.equal(toCsv([["=HYPERLINK(\"http://x\")", "+1", "-2", "@SUM(A1)", "ok"]]), '﻿"\'=HYPERLINK(""http://x"")","\'+1","\'-2","\'@SUM(A1)","ok"');
  // Numbers stay numbers
  assert.equal(toCsv([[-2.5]]), '﻿"-2.5"');
});
