import assert from "node:assert/strict";
import { test } from "node:test";

type Pause = {
  pauseCapFrom: (env: Record<string, string | undefined>) => number;
  savedCapFrom: (text: unknown) => string;
  countWord: (texts: string[], word: string) => number;
};
const load = async () => (await import("../../tests/smoke/pause.mjs")) as unknown as Pause;

test("pause test: lowers the cap to $0.01 unless SMOKE_PAUSE_CAP says otherwise, never above $0.10", async () => {
  const { pauseCapFrom } = await load();
  assert.equal(pauseCapFrom({}), 0.01);
  assert.equal(pauseCapFrom({ SMOKE_PAUSE_CAP: " 0.05 " }), 0.05);
  assert.equal(pauseCapFrom({ SMOKE_PAUSE_CAP: "0.1" }), 0.1);
  for (const bad of ["0", "0.005", "0.11", "5", "abc", "-1"]) assert.throws(() => pauseCapFrom({ SMOKE_PAUSE_CAP: bad }), /SMOKE_PAUSE_CAP/, bad);
});

test("pause test: only a cap Settings would save is put back, as Settings shows it", async () => {
  const { savedCapFrom } = await load();
  assert.equal(savedCapFrom("5.00"), "5.00");
  assert.equal(savedCapFrom(" 2.5 "), "2.50");
  assert.equal(savedCapFrom("1000"), "1000.00");
  for (const bad of ["", "abc", "5.001", "-1", "0", "1001", "1e3", null, undefined]) assert.throws(() => savedCapFrom(bad), /cap/, String(bad));
});

test("pause test: counts the code word across replies (a repeated reply shows twice)", async () => {
  const { countWord } = await load();
  assert.equal(countWord(["1. Tip", "OSPREY1234"], "OSPREY1234"), 1);
  assert.equal(countWord(["OSPREY1234", "again OSPREY1234"], "OSPREY1234"), 2);
  assert.equal(countWord(["nothing"], "OSPREY1234"), 0);
  assert.equal(countWord(["OSPREY1234\n\nOSPREY1234"], "OSPREY1234"), 2, "twice in one reply");
  assert.equal(countWord([], "OSPREY1234"), 0);
});
