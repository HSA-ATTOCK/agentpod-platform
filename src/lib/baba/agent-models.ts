import "server-only";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { CHAT_MODELS, chatModelLabel, parseChatModel, type ChatModelChoice } from "./chat-models";
import { parseAgentPicks, type AgentPicks } from "./agent-models-core";

/**
 * Models per chat for Baba and each specialist (see agent-models-core for the rules). The picks are
 * kept on the chat (conversations.agent_models); the chat route compares them with the models the
 * chat's Claude session runs on (team_key) and carries the chat on in a new session when they changed.
 * Before supabase/migrations/20270116090000_chat_agent_models.sql is run, chats work as before.
 */

const UPDATE = "20270116090000_chat_agent_models.sql";

/** A missing column or table: the database update hasn't been run yet. */
export function isMissingUpdate(error: unknown) {
  if (!error) return false;
  const e = error as { code?: string; message?: string };
  return isMissingTable(error) || e.code === "42703" || e.code === "PGRST204" || /column .* does not exist|Could not find the '.*' column/i.test(e.message ?? "");
}

function warnMissing() {
  warnMissingUpdateOnce("Models per agent in a chat", "agent_team_copies");
}

export type ChatTeam = { available: boolean; picks: AgentPicks; chatModel: ChatModelChoice | null; teamKey: string | null };

/** A chat's picks and the models its session runs on. Never throws (unavailable on errors). */
export async function readChatTeam(conversationId: string): Promise<ChatTeam> {
  const none: ChatTeam = { available: false, picks: {}, chatModel: null, teamKey: null };
  if (!isAdminConfigured()) return none;
  const { data, error } = await getSupabaseAdmin().from("conversations").select("agent_models, chat_model, team_key").eq("id", conversationId).maybeSingle();
  if (error) {
    if (isMissingUpdate(error)) warnMissing();
    else console.error("[agent-models] read", error.message);
    return none;
  }
  return { available: true, picks: parseAgentPicks(data?.agent_models), chatModel: parseChatModel(data?.chat_model), teamKey: data?.team_key ?? null };
}

/** Saves which models the chat's (new) session runs on. Never throws. */
export async function saveChatTeam(conversationId: string, chatModel: ChatModelChoice | null, teamKey: string) {
  if (!isAdminConfigured()) return;
  const { error } = await getSupabaseAdmin().from("conversations").update({ chat_model: chatModel, team_key: teamKey }).eq("id", conversationId);
  if (error && !isMissingUpdate(error)) console.error("[agent-models] save team", error.message);
}

/** The agents whose model can be picked in a chat: Baba first, then the enabled specialists. */
export async function chatAgents() {
  const db = getSupabaseAdmin();
  const { data } = await db.from("agent_registry").select("key, name, category, enabled, model, effort, sort").in("category", ["orchestrator", "specialist"]).order("sort");
  return (data ?? [])
    .filter((a) => a.category === "orchestrator" || a.enabled)
    .sort((a, b) => Number(b.category === "orchestrator") - Number(a.category === "orchestrator") || a.sort - b.sort)
    .map((a) => {
      const admin = a.model && CHAT_MODELS.some((m) => m.id === a.model) ? chatModelLabel({ model: a.model, effort: a.effort ?? "medium" } as ChatModelChoice) : null;
      return { key: a.key, name: a.name, admin };
    });
}

export type SaveAgentPickResult = { ok: true; picks: AgentPicks } | { ok: false; status: number; error: string };

/** Sets (or, with null, removes) the model of one agent in a chat. The caller has checked the person may use the chat. */
export async function saveAgentPick(conversationId: string, agentKey: string, pick: ChatModelChoice | null): Promise<SaveAgentPickResult> {
  if (!isAdminConfigured()) return { ok: false, status: 501, error: "Models per agent need Baba's server key (SUPABASE_SECRET_KEY)." };
  const agents = await chatAgents();
  if (!agents.some((a) => a.key === agentKey)) return { ok: false, status: 400, error: "That agent isn't on Baba's team." };
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("conversations").select("agent_models").eq("id", conversationId).maybeSingle();
  if (error) {
    if (isMissingUpdate(error)) {
      warnMissing();
      return { ok: false, status: 501, error: `Models per agent can't be saved yet: the database update ${UPDATE} hasn't been run.` };
    }
    return { ok: false, status: 500, error: "Couldn't save the model. Please try again." };
  }
  const picks = parseAgentPicks(data?.agent_models);
  if (pick) picks[agentKey] = pick;
  else delete picks[agentKey];
  const saved = await db.from("conversations").update({ agent_models: picks }).eq("id", conversationId);
  if (saved.error) return { ok: false, status: 500, error: "Couldn't save the model. Please try again." };
  return { ok: true, picks };
}
