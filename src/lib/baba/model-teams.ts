import "server-only";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { isMissingUpdate } from "./agent-models";
import { choiceFor, type AgentPicks } from "./agent-models-core";
import type { ChatModelChoice } from "./chat-models";
import { agentCopyKey, copyFingerprint, copyParams, teamCopyKey, type AgentLike } from "./model-teams-core";
import { babaConfig, getClaude } from "./server";

/**
 * The agent a chat's Claude session starts with, for the chat's models (see agent-models-core):
 * - nothing picked: Baba as the admin set it up;
 * - only Baba's model changes: Baba with that model (a session override, no copy needed);
 * - a specialist's model changes: a copy of the team (model-teams-core), made once and reused.
 * If the copies can't be made, the chat still starts: Baba on its model, the specialists on the
 * admin's models, with a warning on Admin → Errors.
 */

export type SessionAgent = string | { type: "agent_with_overrides"; id: string; model: { id: string; effort: ChatModelChoice["effort"] } };

type Claude = ReturnType<typeof getClaude>;
type CreateParams = Parameters<Claude["beta"]["agents"]["create"]>[0];

const SOURCE_MS = 60_000;
const sources = new Map<string, { at: number; agent: Promise<AgentLike> }>();
/** An agent's current settings (kept a minute: a chat start reads several). */
function source(id: string) {
  const known = sources.get(id);
  if (known && Date.now() - known.at < SOURCE_MS) return known.agent;
  const agent = getClaude().beta.agents.retrieve(id) as unknown as Promise<AgentLike>;
  sources.set(id, { at: Date.now(), agent });
  agent.catch(() => sources.delete(id));
  return agent;
}

// One build per copy at a time on this server
const building = new Map<string, Promise<{ id: string; version: number }>>();

/** The copy stored under `key`, made or brought up to date from `sourceId` on `choice` (team: Baba's copy). */
function ensureCopy(key: string, sourceId: string, choice: ChatModelChoice | null, team?: { id: string; version: number }[]) {
  const running = building.get(key);
  if (running) return running;
  const job = (async () => {
    const db = getSupabaseAdmin();
    const src = await source(sourceId);
    const fingerprint = copyFingerprint(src, choice, team);
    const { data: row, error } = await db.from("agent_team_copies").select("claude_agent_id, fingerprint, version").eq("key", key).maybeSingle();
    if (error) throw new Error(error.message);
    if (row && row.fingerprint === fingerprint) return { id: row.claude_agent_id, version: row.version };
    const params = copyParams(src, choice, key, team?.map((a) => a.id)) as unknown as CreateParams;
    const claude = getClaude();
    const agent = row ? await claude.beta.agents.update(row.claude_agent_id, params as never) : await claude.beta.agents.create(params);
    const saved = await db
      .from("agent_team_copies")
      .upsert({ key, claude_agent_id: agent.id, fingerprint, version: agent.version, updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (saved.error) throw new Error(saved.error.message);
    return { id: agent.id, version: agent.version };
  })();
  building.set(key, job);
  job.finally(() => building.delete(key)).catch(() => {});
  return job;
}

const override = (id: string, choice: ChatModelChoice): SessionAgent => ({ type: "agent_with_overrides", id, model: { id: choice.model, effort: choice.effort } });

/** The agent to start a chat's session with. Never throws for the copies (see above). */
export async function teamAgentFor(chatModel: ChatModelChoice | null, picks: AgentPicks): Promise<SessionAgent> {
  const { agentId } = babaConfig();
  if (!agentId) throw new Error("Baba isn't set up on this server (run npm run baba:setup).");
  if (!isAdminConfigured()) return chatModel ? override(agentId, chatModel) : agentId;
  const db = getSupabaseAdmin();
  const { data: rows } = await db.from("agent_registry").select("key, category, enabled, claude_agent_id, sort").order("sort");
  const babaKey = rows?.find((r) => r.category === "orchestrator")?.key ?? "baba";
  const babaChoice = choiceFor(babaKey, chatModel, picks);
  const specialists = (rows ?? []).filter((r) => r.category === "specialist" && r.enabled && r.claude_agent_id);
  const choices = specialists.map((s) => [s.key, choiceFor(s.key, chatModel, picks)] as [string, ChatModelChoice | null]);
  // The specialists keep the admin's models: Baba's own model is a session override
  if (choices.every(([, c]) => c === null)) return babaChoice ? override(agentId, babaChoice) : agentId;
  try {
    const team = await Promise.all(
      specialists.map(async (s, i) => {
        const choice = choices[i][1];
        if (!choice) return { id: s.claude_agent_id!, version: (await source(s.claude_agent_id!)).version };
        return ensureCopy(agentCopyKey(s.key, choice), s.claude_agent_id!, choice);
      }),
    );
    const baba = await ensureCopy(teamCopyKey(babaChoice, choices), agentId, babaChoice, team);
    return baba.id;
  } catch (error) {
    // Before its database update is run: one note on Admin → System health, not an error per chat
    if (isMissingUpdate(error)) warnMissingUpdateOnce("Models per agent in a chat", "agent_team_copies");
    else console.warn(
      "[baba] a chat's specialists couldn't be put on the models picked for it, so they use the admin's models this time:",
      error instanceof Error ? error.message : error,
      );
    return babaChoice ? override(agentId, babaChoice) : agentId;
  }
}
