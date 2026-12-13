import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { choiceFor, currentTeamKey, parseAgentPicks, teamKey } from "../../src/lib/baba/agent-models-core";
import { copyFingerprint, copyParams, teamCopyKey } from "../../src/lib/baba/model-teams-core";

// Models per chat: a model picked for one agent in a chat > the chat's model (the picker under the
// message box) > the admin's model in Admin → Agents. Picks stay with that chat.

const sonnetHigh = { model: "claude-sonnet-5-5", effort: "high" } as const;
const opusLow = { model: "claude-opus-5-5", effort: "low" } as const;

test("which model an agent uses in a chat", () => {
  const picks = { "website-builder": opusLow };
  assert.deepEqual(choiceFor("website-builder", sonnetHigh, picks), opusLow, "the agent's own pick wins");
  assert.deepEqual(choiceFor("qa-reviewer", sonnetHigh, picks), sonnetHigh, "then the chat's model, for every agent");
  assert.equal(choiceFor("qa-reviewer", null, picks), null, "then the admin's model (null)");
});

test("picks from the browser are checked: unknown models, efforts and agent names are dropped", () => {
  assert.deepEqual(
    parseAgentPicks({ "website-builder": opusLow, qa: { model: "gpt-5", effort: "low" }, "Bad Key!": opusLow, ux: { model: "claude-haiku-5-5", effort: "max" }, x: "y" }),
    { "website-builder": opusLow },
  );
  assert.deepEqual(parseAgentPicks(null), {});
  assert.deepEqual(parseAgentPicks([opusLow]), {});
});

test("a chat moves to a new team only when its models really changed", () => {
  const key = teamKey(sonnetHigh, { "website-builder": opusLow });
  assert.equal(key, teamKey(sonnetHigh, { "website-builder": { ...opusLow } }), "same picks, same key");
  assert.notEqual(key, teamKey(sonnetHigh, {}));
  assert.notEqual(teamKey(null, {}), teamKey(sonnetHigh, {}));
  // Order of the picks doesn't matter
  assert.equal(teamKey(null, { a: opusLow, b: sonnetHigh }), teamKey(null, { b: sonnetHigh, a: opusLow }));
  // Chats started before this change: no pick = nothing to change; a pick = its specialists still ran on
  // the admin's models, so the chat moves once to a team where they follow the chat's model
  assert.equal(currentTeamKey(null, null), teamKey(null, {}));
  assert.notEqual(currentTeamKey(null, sonnetHigh), teamKey(sonnetHigh, {}));
  assert.equal(currentTeamKey(key, sonnetHigh), key, "a saved key is used as it is");
});

const source = {
  id: "agent_src",
  version: 7,
  name: "Website Builder",
  description: "Builds websites",
  system: "You build websites.",
  tools: [{ type: "agent_toolset_20260401" }],
  skills: [{ type: "custom", skill_id: "skill_1", version: "3" }],
  mcp_servers: [],
  metadata: { baba_default_model: "claude-haiku-5-5" },
  multiagent: null,
  model: { id: "claude-haiku-5-5", effort: "low" },
};

test("a copy of an agent: same name, instructions, tools and skills, on the chat's model", () => {
  const params = copyParams(source, sonnetHigh, "agent:website-builder:claude-sonnet-5-5:high");
  assert.equal(params.name, "Website Builder", "same name, so costs and the team view show it as usual");
  assert.equal(params.system, source.system);
  assert.deepEqual(params.tools, source.tools);
  assert.deepEqual(params.skills, source.skills);
  assert.deepEqual(params.model, { id: "claude-sonnet-5-5", effort: "high" });
  assert.equal(params.metadata.baba_copy_of, "agent_src");
  assert.deepEqual(Object.keys(params.metadata).sort(), ["baba_copy_key", "baba_copy_of"], "copies don't look like Baba's own agents");
  assert.equal("multiagent" in params, false);
});

test("Baba's copy points at the copied specialists, keeping itself", () => {
  const baba = { ...source, id: "agent_baba", name: "Baba", multiagent: { type: "multiagent_20261001" } };
  const params = copyParams(baba, null, "team:x", ["agent_c1", "agent_orig2"]);
  assert.deepEqual(params.model, baba.model, "no pick for Baba: its own model");
  assert.deepEqual(params.multiagent, {
    type: "multiagent_20261001",
    subagents: { type: "enabled", predefined_agents: ["agent_c1", "agent_orig2", { type: "self" }], inline_agents: { type: "disabled" } },
    workflows: { type: "disabled" },
  });
});

test("a copy is updated when its agent changes (new instructions, a new model) and reused otherwise", () => {
  const a = copyFingerprint(source, sonnetHigh);
  assert.equal(a, copyFingerprint({ ...source }, sonnetHigh));
  assert.notEqual(a, copyFingerprint({ ...source, version: 8 }, sonnetHigh));
  assert.notEqual(a, copyFingerprint(source, opusLow));
  assert.notEqual(copyFingerprint(source, null, [{ id: "c", version: 1 }]), copyFingerprint(source, null, [{ id: "c", version: 2 }]));
  // One team copy per combination of models, whatever the order
  assert.equal(teamCopyKey(null, [["b", sonnetHigh], ["a", null]]), teamCopyKey(null, [["a", null], ["b", sonnetHigh]]));
  assert.notEqual(teamCopyKey(null, [["a", null]]), teamCopyKey(opusLow, [["a", null]]));
  assert.ok(teamCopyKey(opusLow, [["a", sonnetHigh]]).length <= 80);
});

test("chats start and switch on the chat's team, and a new pick for one agent moves the chat on by itself", () => {
  const root = join(__dirname, "..", "..");
  const route = readFileSync(join(root, "src", "app", "api", "baba", "chat", "route.ts"), "utf8");
  const switcher = readFileSync(join(root, "src", "lib", "baba", "model-switch.ts"), "utf8");
  assert.doesNotMatch(route + switcher, /agent_with_overrides/, "no path left that only changes Baba's own model");
  assert.match(route, /const agent = await teamAgentFor\(picked, team\.picks\);/);
  assert.match(route, /agent: \(\) => teamAgentFor\(picked, team\.picks\)/);
  assert.match(switcher, /const agent = await input\.agent\(\);/);
  // The server notices changed picks, and a change that can't happen now never blocks the message
  assert.match(route, /currentTeamKey\(team\.teamKey, chatModel\) !== teamKey\(chatModel, team\.picks\)/);
  assert.match(route, /await switchTo\(\)\.catch\(/);
  assert.match(route, /saveChatTeam\(conversation\.id, picked, teamKey\(picked, team\.picks\)\)/);
  assert.match(route, /if \(teamSwitch === undefined\) await clearChatPick/);
});
