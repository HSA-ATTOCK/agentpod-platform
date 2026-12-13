import "server-only";
import type {
  BetaManagedAgentsSessionEvent,
  BetaManagedAgentsStreamSessionEvents,
} from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BabaStreamEvent } from "./protocol";
import type { CustomToolHandler } from "./custom-tools";
import { canDownload, type FileInfo } from "./files";
import { createOutputTracker, outputTimings, pollOutputs } from "./output-files";
import { followThreadFiles } from "./live-site";
import { createProblemFinder, createProblemLog, finishedThread, type RunEvent, type RunProblem } from "./run-problems";
import { errorMessage, getClaude, listSessionFiles } from "./server";
import { createTranslator, describeTool } from "./translate";

/** How often to send a keep-alive line, so proxies (Codespaces, Vercel) don't drop a quiet connection. */
const HEARTBEAT_MS = 15_000;

type TurnOptions = {
  request: Request;
  /** Label for server logs. */
  logName: string;
  /**
   * Runs first. Returns the Claude session ID to listen to (creating the
   * session if needed). May emit events, e.g. the new session ID.
   */
  prepare: (emit: (event: BabaStreamEvent) => void) => Promise<string>;
  /** Runs right after the event stream is open: send the message, raise the budget, etc. */
  kickoff?: (sessionId: string) => Promise<void>;
  /**
   * Reconnecting after a dropped connection: first replay what already happened
   * in the current turn (since the last user message), then continue live.
   */
  catchUp?: boolean;
  /** Records the turn in the database (cost, agents, files, how it ended). */
  track?: {
    event: (event: BabaStreamEvent) => void;
    /** `endedAt`: when Claude says the task ended (an ending found long after the fact sends no notifications). */
    finish: (reason: Finished["reason"], endedAt?: number) => Promise<void>;
    /** Something went wrong inside the task (a failed tool, a Claude error), even if it carried on. */
    problem?: (problem: RunProblem) => void;
  };
  /** Runs the custom tools Baba calls (Google…). */
  customTools?: CustomToolHandler;
  /**
   * Nobody is watching (scheduled runs): when a tool call needs a person's approval,
   * stop here and record the task as waiting, instead of waiting on the stream.
   */
  headless?: boolean;
  /** Specialists this workspace may not use: if Baba starts one, the turn is stopped. */
  blockedAgents?: string[];
  /**
   * The task just reached its spending cap: raise it automatically if the workspace allows
   * (Settings → AI & spending). Returns the cents added (0: pause and ask the person, as before).
   */
  onBudgetReached?: () => Promise<number>;
};

type Finished = BabaStreamEvent & { type: "done" };

type RunOptions = Omit<TurnOptions, "request"> & {
  /** Receives every translated event (progress, messages, files, usage, done…). */
  emit: (event: BabaStreamEvent) => void;
  /** Stops listening (the work continues on Claude's side). */
  signal?: AbortSignal;
};

/**
 * Starts the messages Baba's server sends by itself to carry on after an error, so they are
 * never mistaken for the person's own message (a task's start is the person's last message).
 */
export const AUTO_CONTINUE_TAG = "[Sent automatically by Baba's server]";
/** How many times one task is carried on automatically after an error before it's left for a person. */
export const MAX_AUTO_CONTINUES = 2;
/** Errors worth carrying on after: temporary problems on Claude's side, or a limit a fresh turn resets. */
const RECOVERABLE_ERRORS = new Set([
  "model_overloaded_error",
  "model_rate_limited_error",
  "model_request_failed_error",
  "unknown_error",
  "timeout_error",
  "tool_use_limit_reached_error",
  "compaction_limit_reached_error",
  "mcp_connection_failed_error",
]);
/** Waits, in ms (tests shorten them). */
export const turnTimings = {
  /** Before each automatic carry-on: an overloaded or rate-limited model often recovers within a minute. */
  autoContinueDelaysMs: [20_000, 90_000],
  reconnectBaseMs: 1000,
  reconnectMaxMs: 15_000,
  /**
   * Claude's stream quiet this long: ask Claude whether the task is still going (idle at two checks
   * in a row = it's over). Raising the cap on a task whose work had already finished resumes nothing,
   * and Claude sends no further event, so without this the turn would wait forever.
   */
  quietCheckMs: 30_000,
  /** A pause at the cap that was lifted while the session sits idle: look once more after this, then it's over. */
  liftedRecheckMs: 3000,
};
const backoff = (attempt: number) => Math.min(turnTimings.reconnectMaxMs, turnTimings.reconnectBaseMs * 2 ** attempt);

/** A failure older than this (found when catching up on an old chat) isn't carried on automatically. */
const AUTO_CONTINUE_WITHIN_MS = 30 * 60_000;
/** Keep trying to reach Claude this long after the connection keeps failing, before giving up. */
const RECONNECT_GIVE_UP_MS = 30 * 60_000;

type HistoryEvent = BetaManagedAgentsSessionEvent & { processed_at?: string | null };

/** Problems already reported by this server (shared by every task it follows). */
const problemStore = globalThis as unknown as { __babaRunProblems?: ReturnType<typeof createProblemLog> };
const problemLog = (problemStore.__babaRunProblems ??= createProblemLog());
/** Problems older than this, seen when catching up on an old chat, were reported back then (or are too old to matter). */
const PROBLEM_MAX_AGE_MS = 30 * 60_000;

export function isAutoContinue(event: { type: string; content?: unknown }) {
  if (event.type !== "user.message" || !Array.isArray(event.content)) return false;
  return (event.content as { type: string; text?: string }[]).some((block) => block.type === "text" && block.text?.startsWith(AUTO_CONTINUE_TAG));
}

/** The message that carries a task on after an error. */
export function autoContinueMessage(reason: string) {
  return `${AUTO_CONTINUE_TAG} Your work was interrupted by an error (${reason.slice(0, 300)}). Carry on with the same task from where you stopped: check your notes and the files you've already made, don't redo finished steps, and don't start again from the beginning. Don't mention this message to the user.`;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Runs one "turn" of a Baba session: opens Claude's event stream, starts the work,
 * passes translated events to `emit` until the turn ends, then reports output files.
 * Used by the server's own follower (src/lib/baba/follower.ts) and by scheduled workflow runs.
 *
 * It doesn't depend on anyone watching: if Claude's stream closes or the network drops, it
 * reconnects and catches up on what it missed; after a temporary error on Claude's side it tells
 * Baba to carry on from where it stopped (at most MAX_AUTO_CONTINUES times per task).
 */
export async function runTurn({ logName, prepare, kickoff, catchUp, track, customTools, headless, blockedAgents, onBudgetReached, emit: rawEmit, signal }: RunOptions) {
  const claude = getClaude();
  // Baba's replies in this task: a file it names there is offered even if it was made earlier
  let replies = "";
  // A tool call is waiting for a person's OK
  let awaitingApproval = false;
  /** The steps in this turn a person was asked to OK. */
  const askedOk = new Set<string>();
  const emit = (event: BabaStreamEvent) => {
    if (event.type === "message") replies += `\n${event.text}`;
    if (event.type === "approval") {
      awaitingApproval = true;
      askedOk.add(event.toolUseId);
    }
    if (event.type !== "ping") track?.event(event);
    rawEmit(event);
  };

  // Following specialists' files for the live preview ends with this turn (or when it's stopped)
  const liveFiles = new AbortController();
  const stopLiveFiles = () => liveFiles.abort();
  signal?.addEventListener("abort", stopLiveFiles, { once: true });
  try {
    // When this task started (before any setup): its time line starts here, and only files saved
    // since then are offered at the end (earlier ones are already in the chat)
    let turnStartedAt = Date.now();
    const sessionId = await prepare(emit);
    const translate = createTranslator();
    const findProblems = createProblemFinder();
    let finished: Finished | undefined;
    /** Claude events already handled (a reconnect replays the turn and skips these). */
    const seen = new Set<string>();
    /** Files Baba's own steps saved for download in this task (waited for at the end). */
    const outputs = createOutputTracker();
    /** The latest error Claude reported in this turn (decides whether to carry on automatically). */
    let lastError: { type: string; message: string } | undefined;
    let autoContinues = 0;

    /** Custom tool calls answered in this turn (their result was sent to Claude). */
    const resolved = new Set<string>();
    // A custom tool call (Google…): run it, or note that it waits for approval
    const onCustomTool = async (event: BetaManagedAgentsStreamSessionEvents) => {
      if (event.type !== "agent.custom_tool_use" || !customTools) return;
      const outcome = await customTools(event, sessionId, emit);
      if (outcome === "awaiting_approval") awaitingApproval = true;
      else resolved.add(event.id);
    };
    /**
     * Claude's "waiting for you" names the steps it's blocked on: when each is one a person was asked
     * to OK (or one already answered), the task is waiting for that OK. This is decided from the event
     * itself: asked straight after it, Claude can still say "running" (seen live), and nothing else
     * comes until someone answers, so the chat would show Baba working forever.
     */
    const onlyWaitingForOk = (event: BetaManagedAgentsStreamSessionEvents) => {
      if (event.type !== "session.status_idle" || event.stop_reason.type !== "requires_action") return false;
      const ids = event.stop_reason.event_ids ?? [];
      return ids.some((id) => askedOk.has(id)) && ids.every((id) => askedOk.has(id) || resolved.has(id));
    };

    // Things that went wrong inside the task, even if it carried on: reported once each (Admin → Errors and email)
    const reportProblems = (problems: RunProblem[]) => {
      for (const problem of problems) {
        if (!problemLog.take(problem)) continue;
        try {
          track?.problem?.(problem);
        } catch (error) {
          console.error(`[${logName}] problem report`, error);
        }
      }
    };
    /**
     * A specialist started (e.g. the Website Builder): follow its thread live, so the website files
     * it writes reach the live preview beside the chat. Not for scheduled runs (nobody watches) or
     * old threads seen while catching up. Stops when the thread ends or this turn does.
     */
    const followed = new Set<string>();
    const followSpecialistFiles = (threadId: string, agent: string, processedAt?: string | null) => {
      if (headless || followed.has(threadId)) return;
      const at = processedAt ? Date.parse(processedAt) : Date.now();
      if (Date.now() - at > 30 * 60_000) return;
      followed.add(threadId);
      void followThreadFiles({
        open: (abort) => claude.beta.sessions.threads.events.stream(threadId, { session_id: sessionId }, { signal: abort }),
        agent,
        emit,
        signal: liveFiles.signal,
        thread: threadId,
        describe: describeTool,
      });
    };

    /** A specialist finished its part: check its own thread for failed steps (they don't show in Baba's). */
    const checkThread = async (thread: { threadId: string; agent: string }) => {
      const events: RunEvent[] = [];
      for await (const event of claude.beta.sessions.threads.events.list(thread.threadId, { session_id: sessionId })) events.push(event as RunEvent);
      const time = (e: RunEvent) => (e.processed_at ? Date.parse(e.processed_at) || 0 : 0);
      const find = createProblemFinder(thread.agent, thread.agent);
      for (const event of events.sort((a, b) => time(a) - time(b))) reportProblems(find(event));
    };

    const handle = async (event: BetaManagedAgentsStreamSessionEvents, isNew: boolean, runTools: boolean) => {
      if (event.type === "session.error") lastError = { type: event.error.type, message: event.error.message };
      outputs.note(event as { type: string; name?: string; input?: unknown });
      if (isNew && event.type === "session.thread_created") followSpecialistFiles(event.session_thread_id, event.agent_name, event.processed_at);
      // Running again: any approval it waited for has been answered
      if (event.type === "session.status_running") awaitingApproval = false;
      const result = translate(event);
      const problems = findProblems(event as RunEvent);
      if (isNew) {
        result.out.forEach(emit);
        if (track?.problem) {
          reportProblems(problems);
          const thread = finishedThread(event as RunEvent);
          const at = "processed_at" in event && event.processed_at ? Date.parse(event.processed_at) : NaN;
          // Not for an old chat being opened again (its problems were reported when it ran)
          if (thread && !(Date.now() - at > PROBLEM_MAX_AGE_MS)) {
            void checkThread(thread).catch((error) => console.warn(`[${logName}] couldn't check ${thread.agent}'s steps:`, errorMessage(error)));
          }
        }
        if (runTools) await onCustomTool(event);
      }
      return result;
    };

    /**
     * Replays the current task's events from Claude's record: everything on the first connection
     * when catching up, and whatever was missed after a reconnect. Tools that already have an answer
     * aren't run again; the task's end is worked out from the whole record.
     */
    const catchUpOnTurn = async (first: boolean) => {
      const history: HistoryEvent[] = [];
      for await (const event of claude.beta.sessions.events.list(sessionId, { order: "asc" })) {
        history.push(event as HistoryEvent);
      }
      // The task starts at the person's last message (not one sent automatically to carry on)
      const turnStart = history.findLastIndex((event) => event.type === "user.message" && !isAutoContinue(event as { type: string; content?: unknown }));
      const turn = history.slice(turnStart + 1);
      const sentAt = turnStart >= 0 ? history[turnStart].processed_at : null;
      if (first && sentAt && Number.isFinite(Date.parse(sentAt))) turnStartedAt = Date.parse(sentAt);
      autoContinues = turn.filter((event) => isAutoContinue(event as { type: string; content?: unknown })).length;
      const answered = new Set(turn.flatMap((event) => (event.type === "user.custom_tool_result" ? [event.custom_tool_use_id] : [])));
      let ended: Finished | undefined;
      for (const event of turn) {
        const isNew = !seen.has(event.id);
        seen.add(event.id);
        const result = await handle(event as BetaManagedAgentsStreamSessionEvents, isNew, !answered.has(event.id));
        // An earlier pause (e.g. at the budget) that was later resumed doesn't end the turn. Raising the
        // cap lifts a pause at the cap even when Claude had nothing left to run (no "running" follows)
        if (result.finished) ended = result.finished;
        else if (event.type === "session.status_running" || isAutoContinue(event as { type: string; content?: unknown })) ended = undefined;
        else if (ended?.reason === "budget_reached" && event.type === "session.updated" && event.budget !== undefined) ended = undefined;
      }
      answered.forEach((id) => resolved.add(id));
      finished = ended;
      // The record ends at the cap, but the cap may have been raised since (Continue): Claude's history
      // doesn't always show that, so the session's own cap and spend decide. Without this, reopening
      // the chat paused it again after every Continue.
      if (finished?.reason === "budget_reached") {
        const session = await claude.beta.sessions.retrieve(sessionId);
        if (capLifted(session)) {
          finished = undefined;
          if (session.status === "idle" && !awaitingApproval) {
            // Nothing left to run (the work had finished as the cap was reached): it's over, unless it starts again now
            await sleep(turnTimings.liftedRecheckMs, signal);
            if ((await claude.beta.sessions.retrieve(sessionId)).status === "idle") finished = { type: "done", reason: "end_turn" };
          }
        }
      }
      // The record ends on Claude waiting for a person's OK on this turn's steps (see onlyWaitingForOk)
      const last = turn.at(-1) as BetaManagedAgentsStreamSessionEvents | undefined;
      if (!finished && awaitingApproval && last && onlyWaitingForOk(last)) finished = { type: "done", reason: "needs_approval" };
    };

    /** Checks Claude's own record of the session: has the task ended while nobody was listening? */
    let idleChecks = 0;
    const checkSession = async () => {
      if (finished) return;
      const session = await claude.beta.sessions.retrieve(sessionId);
      if (session.status === "terminated") finished = { type: "done", reason: "terminated" };
      // Waiting for a person (an approval, or a tool only a signed-in member may run)
      else if (session.status === "idle" && (awaitingApproval || !customTools)) finished = { type: "done", reason: "needs_approval" };
      // Idle twice in a row with nothing left to do: the task is over
      else if (session.status === "idle" && ++idleChecks >= 2) finished = { type: "done", reason: "end_turn" };
      else if (session.status !== "idle") idleChecks = 0;
    };

    /** After a temporary error: tell Baba to carry on where it stopped. True when it was sent. */
    const tryAutoContinue = async (reason: string, endedAt?: number) => {
      if (autoContinues >= MAX_AUTO_CONTINUES || signal?.aborted) return false;
      if (lastError && !RECOVERABLE_ERRORS.has(lastError.type)) return false;
      // Only a task that has just stopped: opening an old chat never restarts work by itself
      if (endedAt !== undefined && Date.now() - endedAt > AUTO_CONTINUE_WITHIN_MS) return false;
      autoContinues++;
      const stepId = `auto-continue-${autoContinues}-${Date.now()}`;
      const label = "Hit a temporary error, carrying on from where it stopped";
      emit({ type: "step", id: stepId, label, detail: reason.slice(0, 200), status: "running" });
      await sleep(turnTimings.autoContinueDelaysMs[Math.min(autoContinues, turnTimings.autoContinueDelaysMs.length) - 1], signal);
      if (signal?.aborted) return false;
      await claude.beta.sessions.events.send(sessionId, {
        events: [{ type: "user.message", content: [{ type: "text", text: autoContinueMessage(reason) }] }],
      });
      emit({ type: "step", id: stepId, label, detail: reason.slice(0, 200), status: "done" });
      lastError = undefined;
      return true;
    };

    let connected = false;
    let failingSince: number | undefined;
    let attempt = 0;
    while (!signal?.aborted) {
      let events: Awaited<ReturnType<typeof claude.beta.sessions.events.stream>>;
      // Open the event stream BEFORE anything else, so no events are missed
      try {
        events = await claude.beta.sessions.events.stream(sessionId, {}, { signal });
        if (connected) {
          await catchUpOnTurn(false);
          await checkSession();
        }
      } catch (error) {
        if (signal?.aborted) return;
        if (!connected) throw error;
        failingSince ??= Date.now();
        if (Date.now() - failingSince > RECONNECT_GIVE_UP_MS) throw error;
        console.warn(`[${logName}] reconnecting to Claude:`, errorMessage(error));
        await sleep(backoff(attempt++), signal);
        continue;
      }
      if (!connected) {
        connected = true;
        if (catchUp) {
          await catchUpOnTurn(true);
          if (!finished && awaitingApproval) await checkSession();
        }
        if (kickoff) await kickoff(sessionId);
      }
      failingSince = undefined;

      // Live events until the turn is over (skipped if the catch-up already reached the end)
      if (!finished) {
        try {
          const iterator = events[Symbol.asyncIterator]();
          let next: ReturnType<typeof iterator.next> | undefined;
          while (true) {
            next ??= iterator.next();
            const step = await quietOr(next, turnTimings.quietCheckMs);
            if (step === QUIET) {
              // Nothing from Claude for a while: has the task ended without saying so?
              if (signal?.aborted) break;
              await checkSession();
              if (finished) {
                next.catch(() => {});
                events.controller.abort();
                break;
              }
              continue;
            }
            next = undefined;
            if (step.done) break;
            const event = step.value;
            attempt = 0;
            if ("id" in event && typeof event.id === "string") {
              if (seen.has(event.id)) continue;
              seen.add(event.id);
            }
            // Enforced here, not left to the AI: a specialist that's off for this workspace stops the task
            if (event.type === "session.thread_created" && blockedAgents?.includes(event.agent_name)) {
              await claude.beta.sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] }).catch(() => {});
              emit({ type: "error", message: `${event.agent_name} isn't available on this workspace's plan, so the task was stopped. Ask an administrator to enable it.` });
              continue;
            }
            const result = await handle(event, true, true);
            if (result.finished) {
              finished = result.finished;
              break;
            }
            if (awaitingApproval && (headless || (event.type === "session.status_idle" && event.stop_reason.type === "requires_action"))) {
              // Everything else in this step has been answered: only a person's OK is missing.
              // Stop following here (nothing happens until then); approving starts it again.
              if (headless || onlyWaitingForOk(event)) {
                finished = { type: "done", reason: "needs_approval" };
                break;
              }
              await checkSession();
              if (finished) break;
            }
          }
        } catch (error) {
          if (signal?.aborted) return;
          console.warn(`[${logName}] Claude's event stream dropped:`, errorMessage(error));
        }
      }

      if (finished?.reason === "failed" && (await tryAutoContinue(lastError?.message ?? "Claude couldn't finish after several retries", finished.at))) {
        finished = undefined;
        continue;
      }
      if (finished?.reason === "failed") emit({ type: "error", message: failureMessage(lastError) });
      // At the cap: top up automatically when allowed (only a cap reached just now, never an old chat's)
      if (finished?.reason === "budget_reached" && onBudgetReached && !signal?.aborted && !(finished.at !== undefined && Date.now() - finished.at > AUTO_CONTINUE_WITHIN_MS)) {
        const added = await onBudgetReached().catch((error) => {
          console.error(`[${logName}] automatic top-up`, error);
          return 0;
        });
        if (added > 0) {
          const id = `auto-topup-${Date.now()}`;
          emit({
            type: "step",
            id,
            label: `Raised the spending cap by $${(added / 100).toFixed(2)} automatically`,
            detail: "Allowed by the automatic top-up in Settings → AI & spending.",
            status: "done",
          });
          finished = undefined;
          continue;
        }
      }
      if (finished) break;
      // The stream ended but the task hasn't: reconnect and catch up
      if (signal?.aborted) return;
      await sleep(backoff(attempt++), signal);
    }
    if (!finished || signal?.aborted) return;

    // Files the agents saved to /mnt/session/outputs/ during this task. Claude lists them a few seconds
    // after the task ends: three quick looks, and when Baba saved files itself, until they're all
    // listed (up to outputTimings.waitMs). A paused task isn't waited on: its files come when it ends.
    const paused = finished.reason === "budget_reached" || finished.reason === "needs_approval";
    const { files } = await pollOutputs(
      async () => {
        const all = await listSessionFiles(sessionId);
        const made = new Set(newFilesSince(all.filter((f) => canDownload(f)), turnStartedAt).map((f) => f.filename));
        return { files: filesToOffer(all, turnStartedAt, replies), made };
      },
      ({ files, made }) => paused || (files.length > 0 && outputs.complete(made)),
      { tries: 3, waitMs: outputs.expecting ? outputTimings.waitMs : 0, signal },
    );
    if (signal?.aborted) return;
    if (files.length > 0) emit({ type: "files", files: files.map((f) => ({ id: f.id, name: f.filename, sizeBytes: f.size_bytes })) });
    await track?.finish(finished.reason, finished.at).catch((error) => console.error(`[${logName}] track`, error));
    emit({ ...finished, startedAt: turnStartedAt });
  } catch (error) {
    if (!signal?.aborted) {
      console.error(`[${logName}]`, error);
      emit({ type: "error", message: errorMessage(error) });
      await track?.finish("failed").catch((e) => console.error(`[${logName}] track`, e));
      emit({ type: "done", reason: "failed" });
    }
  } finally {
    signal?.removeEventListener("abort", stopLiveFiles);
    liveFiles.abort();
  }
}

/**
 * True when a session is no longer held at its cap: the cap was removed, or raised above what it has spent
 * (by at least a cent: Claude rounds the reported spend, and a paused session sits at or just over its cap).
 */
export function capLifted(session: { budget?: { max_list_cost: { amount: string } } | null; usage?: { list_cost?: { amount: string } | null } | null }) {
  if (session.budget === null) return true;
  const cap = Number(session.budget?.max_list_cost.amount);
  const spent = Number(session.usage?.list_cost?.amount);
  return Number.isFinite(cap) && Number.isFinite(spent) && cap - spent >= 1;
}

const QUIET = Symbol("quiet");
/** The next stream event, or QUIET if none comes within `ms`. */
async function quietOr<T>(next: Promise<T>, ms: number): Promise<T | typeof QUIET> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([next, new Promise<typeof QUIET>((resolve) => (timer = setTimeout(() => resolve(QUIET), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the chat says when a task stops on an error Baba couldn't get past by itself. */
export function failureMessage(error?: { type: string; message: string }) {
  if (error?.type === "billing_error") {
    return "Baba's AI account has run out of credit, so the task stopped. Once the platform owner tops it up, press Continue and Baba carries on from where it stopped.";
  }
  const detail = error?.message ? ` (${error.message.slice(0, 200)})` : "";
  return `Baba hit an error it couldn't get past by itself${detail}. Press Continue and it carries on from where it stopped.`;
}

/**
 * Streams one turn to the browser as newline-delimited JSON (see runTurn).
 */
export function streamTurn(turn: TurnOptions): Response {
  // The browser's request isn't used to stop the turn (see below)
  const { request: _browserRequest, ...options } = turn;
  void _browserRequest;
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const emit = (event: BabaStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true; // the browser went away; Baba keeps working on Claude's side
        }
      };
      const heartbeat = setInterval(() => emit({ type: "ping" }), HEARTBEAT_MS);
      try {
        // Not tied to the browser's connection: if the person switches chat or page, the server keeps
        // following the turn to the end (running connected tools, recording cost, files and outcome).
        // The Stop button is what stops a task (it sends an interrupt to Claude).
        await runTurn({ ...options, emit });
      } finally {
        clearInterval(heartbeat);
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed because the browser disconnected
        }
      }
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

/**
 * The files saved during this task, newest version of each name, oldest first (the order they were made).
 * A minute of slack covers small clock differences; a file shown earlier is skipped by the chat anyway.
 */
export function newFilesSince<F extends { filename: string; created_at: string }>(newestFirst: F[], since: number) {
  const seen = new Set<string>();
  const out: F[] = [];
  for (const file of newestFirst) {
    if (Date.parse(file.created_at) < since - 60_000 || seen.has(file.filename)) continue;
    seen.add(file.filename);
    out.push(file);
  }
  return out.reverse();
}

/**
 * What a task offers for download: the files it made, plus earlier files Baba names in its reply
 * (e.g. "here's bean-and-brew-home.png" for a screenshot taken in an earlier message).
 * The chat skips files it already shows, so a named file appears only once.
 */
export function filesToOffer<F extends { filename: string; created_at: string } & FileInfo>(all: F[], since: number, replies: string) {
  // Files uploaded into the chat (your attachments, a specialist's hand-over) can't be downloaded
  // back, so they're never offered, even when Baba names them
  const newestFirst = all.filter((f) => canDownload(f));
  const made = newFilesSince(newestFirst, since);
  const names = new Set(made.map((f) => f.filename));
  const named: F[] = [];
  for (const file of newestFirst) {
    if (names.has(file.filename) || !mentions(replies, file.filename)) continue;
    names.add(file.filename);
    named.push(file);
  }
  return [...named, ...made];
}

/** True if the text names the file on its own (not as part of a longer name). */
function mentions(text: string, fileName: string) {
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w.-])${escaped}(?![\\w-]|\\.\\w)`, "i").test(text);
}
