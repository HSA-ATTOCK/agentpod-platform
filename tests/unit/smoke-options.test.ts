import assert from "node:assert/strict";
import { test } from "node:test";

type Pick = { model: string; effort: string };
const load = async () => (await import("../../tests/smoke/smoke.mjs")) as unknown as { secondModelFrom: (env: Record<string, string | undefined>) => Pick };

test("smoke: the part-way model switch is Sonnet 5.5 · Low unless SMOKE_SECOND_MODEL says otherwise", async () => {
  const { secondModelFrom } = await load();
  assert.deepEqual(secondModelFrom({}), { model: "Sonnet 5.5", effort: "Low" });
  // Testing on the cheapest model only: switch effort instead of model
  assert.deepEqual(secondModelFrom({ SMOKE_SECOND_MODEL: "Haiku 5.5 · Medium" }), { model: "Haiku 5.5", effort: "Medium" });
  assert.deepEqual(secondModelFrom({ SMOKE_SECOND_MODEL: " Opus 5.5·High " }), { model: "Opus 5.5", effort: "High" });
});

test("smoke: a second model that isn't in the picker, or is the same as the first, is refused before anything runs", async () => {
  const { secondModelFrom } = await load();
  for (const bad of ["GPT 5 · Low", "Haiku 5.5 · Max", "Haiku 5.5", "Haiku 5.5 · Low"]) {
    assert.throws(() => secondModelFrom({ SMOKE_SECOND_MODEL: bad }), /SMOKE_SECOND_MODEL/, bad);
  }
});
