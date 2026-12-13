import { createHash } from "node:crypto";
import type { ChatModelChoice } from "./chat-models";

/**
 * Copies of Baba's agents on other models (server only; see lib/baba/model-teams). Claude fixes each
 * specialist's model on the agent itself, and a session can only change Baba's own model, so a chat
 * whose specialists use other models runs on a copy of the team: each specialist copied with the
 * model, and a copy of Baba whose team is those copies. Copies keep the agents' names, instructions,
 * tools and skills, are made once per model and reused, and are brought up to date when the agent changes.
 */

export type AgentLike = {
  id: string;
  version: number;
  name: string;
  description?: string | null;
  system?: string | null;
  tools?: unknown[];
  skills?: unknown[];
  mcp_servers?: unknown[];
  multiagent?: unknown;
  model: { id: string; effort?: string | null } | string;
};

const short = (c: ChatModelChoice | null) => (c ? `${c.model}:${c.effort}` : "admin");
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

/** The key of a specialist's copy on a model. */
export const agentCopyKey = (agentKey: string, choice: ChatModelChoice) => `agent:${agentKey}:${short(choice)}`;

/** The key of Baba's copy for one combination of models (Baba's and each specialist's). */
export function teamCopyKey(babaChoice: ChatModelChoice | null, specialists: [string, ChatModelChoice | null][]) {
  const each = [...specialists].sort(([a], [b]) => a.localeCompare(b)).map(([key, c]) => `${key}=${short(c)}`);
  return `team:${short(babaChoice)}:${hash(each.join(","))}`;
}

/** What a copy was made from: when this changes, the copy is brought up to date. */
export function copyFingerprint(source: { id: string; version: number }, choice: ChatModelChoice | null, team?: { id: string; version: number }[]) {
  return hash(JSON.stringify([source.id, source.version, short(choice), (team ?? []).map((a) => `${a.id}@${a.version}`)]));
}

/** Baba's team, as baba/team.mjs builds it (babaMultiagent), pointing at the given agents. */
export function teamBlock(agentIds: string[]) {
  return {
    type: "multiagent_20261001",
    subagents: { type: "enabled", predefined_agents: [...agentIds, { type: "self" }], inline_agents: { type: "disabled" } },
    workflows: { type: "disabled" },
  };
}

/** The settings to create (or update) a copy with. team: for Baba's copy, its specialists. */
export function copyParams(source: AgentLike, choice: ChatModelChoice | null, key: string, team?: string[]) {
  const model = choice ? { id: choice.model, effort: choice.effort } : source.model;
  return {
    name: source.name,
    description: source.description ?? null,
    system: source.system ?? null,
    tools: source.tools ?? [],
    skills: source.skills ?? [],
    mcp_servers: source.mcp_servers ?? [],
    model,
    metadata: { baba_copy_of: source.id, baba_copy_key: key.slice(0, 500) },
    ...(team ? { multiagent: teamBlock(team) } : {}),
  };
}
