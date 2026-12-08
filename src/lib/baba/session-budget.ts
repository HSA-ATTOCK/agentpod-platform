/**
 * A chat's spending cap lives on its Claude session (set when the chat started). When the
 * workspace's cap per conversation goes UP later (Settings → AI & spending, or the platform
 * admin raising this workspace's limit), older chats should get it too, or they keep pausing
 * at the old amount. This raises the session's budget to the new cap on the chat's next message.
 *
 * It never lowers a budget: a chat may already have spent more than a lower cap, or have been
 * given more with Continue, and lowering it would stop work that was already allowed.
 */

type SessionsApi = {
  retrieve: (id: string) => Promise<{ budget?: { max_list_cost: { amount: string } } | null }>;
  update: (id: string, body: { budget: { type: "limit"; max_list_cost: { amount: string; currency: "USD" } } }) => Promise<unknown>;
};

/**
 * Raises the session's budget to capCents when it's lower. knownCapCents is the cap saved with the
 * conversation (skips asking Claude when it's already high enough). Returns the new cap in cents,
 * or null when nothing changed.
 */
export async function raiseSessionBudget(
  sessions: SessionsApi,
  sessionId: string,
  capCents: number,
  knownCapCents: number | null,
): Promise<number | null> {
  if (knownCapCents !== null && knownCapCents >= capCents) return null;
  const session = await sessions.retrieve(sessionId);
  const current = Number(session.budget?.max_list_cost.amount ?? NaN);
  // No budget on the session means no cap at all: nothing to raise
  if (!session.budget || !Number.isFinite(current) || current >= capCents) return null;
  await sessions.update(sessionId, { budget: { type: "limit", max_list_cost: { amount: String(capCents), currency: "USD" } } });
  return capCents;
}

/**
 * The most one custom-agent run may spend, in cents. A custom agent runs in its own session, so its
 * cost doesn't count against Baba's session budget: without this, every run could spend its full
 * limit even when the conversation had almost nothing left. The run gets the smallest of:
 * - the agent's own limit per run,
 * - the workspace's cap per conversation,
 * - what is left of this conversation's budget: the cap on Baba's session (or the workspace's cap
 *   when the session has none), minus what Baba's session spent, minus earlier custom-agent runs.
 * Returns 0 when nothing is left.
 */
export function customRunCapCents(input: {
  agentMaxCents: number;
  conversationCapCents: number;
  sessionCapCents: number | null;
  sessionSpentCents: number;
  earlierRunsCents: number;
}): number {
  const cap = input.sessionCapCents ?? input.conversationCapCents;
  const left = Math.floor(cap - Math.max(0, input.sessionSpentCents) - Math.max(0, input.earlierRunsCents));
  return Math.max(0, Math.min(Math.round(input.agentMaxCents), input.conversationCapCents, left));
}
