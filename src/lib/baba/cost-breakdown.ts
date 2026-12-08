import "server-only";
import { sessionCarry } from "./model-switch";
import { getClaude } from "./server";

/**
 * Where a chat's money went: by agent (Baba, the Website Builder, the QA Reviewer…) and by
 * sub-task. Claude reports each agent thread's own cost (session threads), so this asks Claude for
 * the threads of every session the chat used (a chat that changed model has several, see
 * lib/baba/model-switch) and what Baba asked each specialist to do.
 *
 * Claude rounds each thread's cost to the cent and the session's total also includes its running
 * time, so the per-agent figures don't add up exactly: the rest is shown as one line ("Running time
 * and rounding"). The chat's own total stays the authority.
 */

export type CostAgent = {
  name: string;
  /** Models it ran on, e.g. ["Sonnet 5.5"] */
  models: string[];
  cents: number;
  /** How many sub-tasks (threads) it ran; Baba's own thread counts once per session. */
  runs: number;
  isBaba: boolean;
};

export type CostStep = {
  threadId: string;
  agent: string;
  model: string;
  cents: number;
  /** What Baba asked it to do (first line), when known. */
  task: string | null;
  startedAt: string;
  /** Still working: its cost so far isn't final. */
  running: boolean;
};

export type CostBreakdown = {
  /** The chat's total, in cents (what the chat shows as "Cost so far"). */
  totalCents: number;
  agents: CostAgent[];
  /** The specialists' sub-tasks, most expensive first (at most 30). */
  steps: CostStep[];
  /** Running time, rounding, and sessions too old to list. */
  otherCents: number;
  /** How many Claude sessions the chat has used (more than 1 after a model change). */
  sessions: number;
  /** Some figures aren't final yet (an agent is still working). */
  partial: boolean;
};

const MODEL_NAMES: Record<string, string> = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
};

/** "claude-sonnet-5-5" → "Sonnet 5.5" (and a readable name for models not listed). */
export function modelName(id: string) {
  if (MODEL_NAMES[id]) return MODEL_NAMES[id];
  const parts = id.replace(/^claude-/, "").split("-");
  const family = parts.shift() ?? id;
  const version = parts.filter((p) => /^\d+$/.test(p)).join(".");
  return `${family.charAt(0).toUpperCase()}${family.slice(1)}${version ? ` ${version}` : ""}`;
}

const cents = (amount: string | null | undefined) => {
  const n = Number(amount ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

type ThreadLike = {
  id: string;
  parent_thread_id: string | null;
  created_at: string;
  status: string;
  agent: { type: string; name?: string; model: string | { id: string } };
  usage: { list_cost?: { amount: string } | null } | null;
};

type SentLike = { to_session_thread_id: string; to_agent_name?: string | null; content: { type: string; text?: string }[] };

/** The first line of what Baba asked a specialist to do. */
function taskLine(event: SentLike | undefined) {
  const text = event?.content.find((c) => c.type === "text" && c.text?.trim())?.text ?? "";
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** Groups threads into agents and sub-tasks. Pure, for tests. */
export function summarise(input: { totalCents: number; sessions: { threads: ThreadLike[]; sent: SentLike[] }[] }): CostBreakdown {
  const agents = new Map<string, CostAgent>();
  const steps: CostStep[] = [];
  let listed = 0;
  let partial = false;
  for (const session of input.sessions) {
    const firstMessage = new Map<string, SentLike>();
    for (const event of session.sent) if (!firstMessage.has(event.to_session_thread_id)) firstMessage.set(event.to_session_thread_id, event);
    for (const thread of session.threads) {
      const isBaba = thread.parent_thread_id === null;
      const model = modelName(typeof thread.agent.model === "string" ? thread.agent.model : thread.agent.model.id);
      const name = isBaba ? "Baba" : thread.agent.type === "advisor" ? "Advisor" : (thread.agent.name ?? "Specialist");
      const spent = cents(thread.usage?.list_cost?.amount);
      const running = thread.status === "running" || thread.status === "rescheduling";
      if (running || thread.usage === null) partial = true;
      listed += spent;
      const agent = agents.get(name) ?? { name, models: [], cents: 0, runs: 0, isBaba };
      agent.cents += spent;
      agent.runs += 1;
      if (!agent.models.includes(model)) agent.models.push(model);
      agents.set(name, agent);
      if (!isBaba) steps.push({ threadId: thread.id, agent: name, model, cents: spent, task: taskLine(firstMessage.get(thread.id)), startedAt: thread.created_at, running });
    }
  }
  return {
    totalCents: input.totalCents,
    agents: [...agents.values()].sort((a, b) => b.cents - a.cents),
    steps: steps.sort((a, b) => b.cents - a.cents || b.startedAt.localeCompare(a.startedAt)).slice(0, 30),
    otherCents: Math.max(0, input.totalCents - listed),
    sessions: input.sessions.length,
    partial,
  };
}

const cache = new Map<string, { at: number; breakdown: CostBreakdown }>();
const CACHE_MS = 30_000;

/** The breakdown of a chat whose Claude session is `sessionId` and whose total is `totalCents`. */
export async function costBreakdown(sessionId: string, totalCents: number): Promise<CostBreakdown> {
  const key = `${sessionId}:${totalCents}`;
  const known = cache.get(key);
  if (known && Date.now() - known.at < CACHE_MS) return known.breakdown;

  const claude = getClaude();
  const ids = [...(await sessionCarry(sessionId)).earlierSessions, sessionId];
  const sessions = await Promise.all(
    ids.map(async (id) => {
      const threads: ThreadLike[] = [];
      const sent: SentLike[] = [];
      try {
        for await (const thread of claude.beta.sessions.threads.list(id)) {
          threads.push(thread as unknown as ThreadLike);
          if (threads.length >= 500) break;
        }
        for await (const event of claude.beta.sessions.events.list(id, { types: ["agent.thread_message_sent"], order: "asc" })) {
          sent.push(event as unknown as SentLike);
          if (sent.length >= 500) break;
        }
      } catch (error) {
        // An old session Claude no longer has: its cost stays in "Running time and rounding"
        console.error("[cost-breakdown]", id, error instanceof Error ? error.message : error);
      }
      return { threads, sent };
    }),
  );
  const breakdown = summarise({ totalCents, sessions });
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: Date.now(), breakdown });
  return breakdown;
}
