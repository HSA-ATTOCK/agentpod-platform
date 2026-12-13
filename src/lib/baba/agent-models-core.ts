import { parseChatModel, type ChatModelChoice } from "./chat-models";

/**
 * Models per chat, for Baba and each specialist (used on both the browser and the server):
 * 1. a model picked for one agent in this chat ("Website Builder: Opus 5.5 · High");
 * 2. else the chat's model, picked under the message box, for every agent;
 * 3. else the admin's model in Admin → Agents (null here).
 * Picks stay with their chat (conversations.agent_models, see lib/baba/agent-models).
 */

/** Models picked for single agents in a chat, by agent key ("website-builder"). */
export type AgentPicks = Record<string, ChatModelChoice>;

const AGENT_KEY = /^[a-z0-9][a-z0-9_-]{0,40}$/;

/** Picks as stored or sent by the browser, checked: anything that isn't a known model and effort is dropped. */
export function parseAgentPicks(value: unknown): AgentPicks {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: AgentPicks = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const choice = AGENT_KEY.test(key) ? parseChatModel(raw) : null;
    if (choice) out[key] = choice;
  }
  return out;
}

/** The model an agent uses in a chat; null: the admin's model. */
export function choiceFor(agentKey: string, chatModel: ChatModelChoice | null, picks: AgentPicks): ChatModelChoice | null {
  return picks[agentKey] ?? chatModel ?? null;
}

const short = (c: ChatModelChoice | null) => (c ? `${c.model}:${c.effort}` : null);

/** Names a chat's models; when it changes, the chat carries on with a team on the new models. */
export function teamKey(chatModel: ChatModelChoice | null, picks: AgentPicks) {
  const each = Object.keys(picks)
    .sort()
    .map((key) => [key, short(picks[key])]);
  return JSON.stringify({ all: short(chatModel), each });
}

/**
 * The key of the team a chat runs on now. Chats started before models per agent (no saved key) ran
 * Baba on the chat's model and the specialists on the admin's models.
 */
export function currentTeamKey(saved: string | null, chatModel: ChatModelChoice | null) {
  if (saved) return saved;
  return chatModel ? JSON.stringify({ legacy: short(chatModel) }) : teamKey(null, {});
}
