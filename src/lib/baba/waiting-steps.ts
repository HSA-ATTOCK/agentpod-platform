/**
 * A new message while an approval card is still waiting: Claude's session accepts nothing but an
 * answer to that step until it gets one (sending the message fails with "waiting on responses to
 * events …"). So the steps it waits on are answered first, as "skipped: the person sent a new
 * message instead", and then the message goes in and Baba works on that.
 *
 * Pure apart from the three functions passed in, so it can be tested without Claude or a database.
 */

export const SKIPPED_NOTE =
  "Not done: the user didn't approve this step and sent a new message instead. Treat this step as cancelled and follow their new message (it may ask for something different, e.g. a public repository instead of a private one). Ask for approval again only if their new message still wants it.";

/** The fields of a session event this needs (Claude's events have more). */
export type WaitingEvent = { id: string; type: string; name?: string; stop_reason?: { type?: string; event_ids?: string[] } | null };

/** How a pending approval was settled: declined now, no approval record, or already decided earlier. */
export type DeclineOutcome = "declined" | "not_found" | "approved" | "rejected";

/** How far back to look for the steps Claude waits on (they come just before its "waiting" event). */
const LOOK_BACK = 300;
const STATUS = new Set(["session.status_idle", "session.status_running", "session.status_terminated", "session.status_rescheduled"]);
const NEEDS_CONFIRMATION = new Set(["agent.tool_use", "agent.mcp_tool_use"]);

export async function skipWaitingSteps(deps: {
  /** The session's events, newest first. */
  events: () => AsyncIterable<WaitingEvent>;
  /** Sends events to the session. */
  send: (events: unknown[]) => Promise<void>;
  /** Declines a pending approval card (marks it rejected and answers Claude with SKIPPED_NOTE). */
  decline: (toolUseId: string) => Promise<DeclineOutcome>;
  /** Also answer steps with no approval card (normally Baba's server is running them and answers itself). */
  answerUnknown?: boolean;
}): Promise<{ skipped: string[]; busy: string[]; running: string[]; idleId?: string }> {
  let waitingFor: string[] | null = null;
  let idleId: string | undefined;
  const steps = new Map<string, WaitingEvent>();
  let seen = 0;
  for await (const event of deps.events()) {
    if (++seen > LOOK_BACK) break;
    if (waitingFor === null) {
      if (!STATUS.has(event.type)) continue;
      // The latest status says whether Claude is waiting for answers right now
      if (event.type !== "session.status_idle" || event.stop_reason?.type !== "requires_action") return { skipped: [], busy: [], running: [] };
      waitingFor = event.stop_reason.event_ids ?? [];
      idleId = event.id;
      if (!waitingFor.length) return { skipped: [], busy: [], running: [] };
      continue;
    }
    if (waitingFor.includes(event.id)) steps.set(event.id, event);
    if (steps.size === waitingFor.length) break;
  }
  const skipped: string[] = [];
  const busy: string[] = [];
  const running: string[] = [];
  const confirmations: unknown[] = [];
  for (const id of waitingFor ?? []) {
    const step = steps.get(id);
    if (step && NEEDS_CONFIRMATION.has(step.type)) {
      confirmations.push({ type: "user.tool_confirmation", tool_use_id: id, result: "deny", deny_message: SKIPPED_NOTE });
      skipped.push(id);
    } else if (step?.type === "agent.custom_tool_use") {
      const outcome = await deps.decline(id);
      if (outcome === "declined") skipped.push(id);
      // No approval card: Baba's server is most likely running it (a web search…) and answers by itself
      else if (outcome === "not_found" && !deps.answerUnknown) running.push(id);
      else if (outcome === "not_found" || outcome === "rejected") {
        // Its answer was lost, or a rejection's answer never reached Claude: answer it so Claude isn't stuck
        const answer = deps.send([{ type: "user.custom_tool_result", custom_tool_use_id: id, content: [{ type: "text", text: SKIPPED_NOTE }], is_error: true }]);
        // (A rejection sent just now may already have arrived; then Claude refuses a second answer, which is fine)
        await (outcome === "rejected" ? answer.catch(() => {}) : answer);
        skipped.push(id);
      }
      // Approved and still running (a deploy): its own result is on the way; never answer twice
      else busy.push(id);
    } else busy.push(id);
  }
  if (confirmations.length) await deps.send(confirmations);
  return { skipped, busy, running, idleId };
}

/** Claude's latest status event (running, or idle and why), newest first. */
async function latestStatus(events: () => AsyncIterable<WaitingEvent>) {
  let seen = 0;
  for await (const event of events()) {
    if (STATUS.has(event.type)) return event;
    if (++seen > LOOK_BACK) break;
  }
  return undefined;
}

/**
 * Before a new message goes in: answer every step Claude waits on, then wait until Claude has
 * reacted (it's idle again), so the message starts a fresh turn. Called before the chat starts
 * following Claude's events, so the end of that reaction never looks like the end of the new turn.
 * A reaction that waits for another OK is answered the same way (at most 3 rounds).
 * `busy`: a step already approved and still running (a deploy): the message can't go in yet.
 * `slow`: Claude was still reacting after `timeoutMs`; the message goes in anyway (it's accepted while running).
 */
export async function settleBeforeMessage(
  deps: Parameters<typeof skipWaitingSteps>[0] & { sleep: (ms: number) => Promise<void>; timeoutMs?: number; pollMs?: number },
): Promise<{ skipped: string[]; busy: string[]; slow?: boolean }> {
  const skipped: string[] = [];
  let answerUnknown = false;
  for (let round = 0; round < 4; round++) {
    const out = await skipWaitingSteps({ ...deps, answerUnknown });
    if (out.busy.length) return { skipped, busy: out.busy };
    if (!out.skipped.length && !out.running.length) return { skipped, busy: [] };
    skipped.push(...out.skipped);
    // Wait for Claude to react to the answers (or for the running steps to answer)
    const until = Date.now() + (deps.timeoutMs ?? 60_000);
    while (true) {
      await deps.sleep(deps.pollMs ?? 1000);
      const status = await latestStatus(deps.events);
      if (status?.type === "session.status_idle" && status.id !== out.idleId) break;
      if (status?.type === "session.status_terminated") return { skipped, busy: [] };
      if (Date.now() > until) {
        // Answers were sent but Claude is still at it: the message goes in anyway
        if (out.skipped.length) return { skipped, busy: [], slow: true };
        // Nothing answered the running steps in time: their answers were lost, so answer them
        answerUnknown = true;
        break;
      }
    }
  }
  return { skipped, busy: [] };
}
