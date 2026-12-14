import "server-only";
import type { AppContext } from "@/lib/data/context";
import { serverOrigin } from "@/lib/origin";
import { blockedAgentNames } from "@/lib/platform/limits";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { trackTurn, type ConversationRow } from "./conversations";
import { automaticTopup } from "./workspace-controls";
import { createCustomToolHandler } from "./custom-tools";
import { memberContext } from "./member-context";
import type { BabaStreamEvent } from "./protocol";
import { sessionCarry } from "./model-switch";
import { babaUnavailable } from "./server";
import { runTurn } from "./stream-turn";

/**
 * Baba's server follows every running task itself, whether or not anyone has the chat open.
 *
 * A task runs on Claude's side; something has to listen to it to run the connected tools Baba asks
 * for, record the cost and outcome, and send the email / phone notifications (approval needed,
 * paused at the cap, done, failed). That used to be the browser's request, so closing the app
 * meant nothing happened until the chat was opened again. Now:
 *
 * - one "follower" per conversation runs on the server (started by the message, Continue, an
 *   approval, or the check below), independent of any browser;
 * - browsers only subscribe to it: opening the chat replays what happened so far, then live;
 * - every minute the server looks for running tasks nobody follows (e.g. after a restart or a
 *   deploy) and picks them up, catching up on what happened meanwhile;
 * - with more than one server, a lease in the database (baba_followers) makes sure only one
 *   follows each conversation, so a tool never runs twice and nobody gets the same alert twice.
 */

type Listener = { event: (event: BabaStreamEvent) => void; end: () => void };

export type Follower = {
  conversationId: string;
  /** What happened in this task so far, for a browser that subscribes later. */
  buffer: BabaStreamEvent[];
  listeners: Set<Listener>;
  ended: boolean;
  controller: AbortController;
  done: Promise<void>;
};

const PROCESS_ID = crypto.randomUUID().slice(0, 8);
const LEASE_SECONDS = 90;
const RENEW_MS = 30_000;
const MAX_BUFFER = 4000;

const state = globalThis as unknown as {
  __babaFollowers?: Map<string, Follower>;
  __babaFollowStarts?: Map<string, Promise<Follower | null>>;
};
const followers = (state.__babaFollowers ??= new Map());
const starting = (state.__babaFollowStarts ??= new Map());

/** The follower this server runs for a conversation, if it's still going. */
export function liveFollower(conversationId: string) {
  const follower = followers.get(conversationId);
  return follower && !follower.ended ? follower : undefined;
}

// ---- The lease (one follower per conversation across servers) ----

type LeaseDb = {
  rpc: (
    fn: "claim_baba_follower" | "release_baba_follower",
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};
let leaseWarned = 0;

async function claimLease(conversationId: string, holder: string, force: boolean) {
  if (!isAdminConfigured()) return true;
  const { data, error } = await (getSupabaseAdmin() as unknown as LeaseDb).rpc("claim_baba_follower", {
    p_conversation: conversationId,
    p_holder: holder,
    p_seconds: LEASE_SECONDS,
    p_force: force,
  });
  if (error) {
    // The migration hasn't been run yet: fine with one server (followers are still one per conversation here)
    if (Date.now() - leaseWarned > 10 * 60_000) {
      leaseWarned = Date.now();
      console.warn("[baba/follow] lease table unavailable (run the latest Supabase migration):", error.message);
    }
    return true;
  }
  return data === true;
}

async function releaseLease(conversationId: string, holder: string) {
  if (!isAdminConfigured()) return;
  await (getSupabaseAdmin() as unknown as LeaseDb).rpc("release_baba_follower", { p_conversation: conversationId, p_holder: holder });
}

// ---- Following ----

export type FollowSpec = {
  conversation: ConversationRow;
  /** Whose task it is: tools run with their permissions and the notifications go to them. */
  ctx: AppContext;
  /** The app's address, for links in notifications. */
  origin: string;
  logName: string;
  taskId?: string;
  /** Start by replaying what already happened in the current task (picking a task up). */
  catchUp?: boolean;
  /** Creates the Claude session if needed (a new conversation). Default: the conversation's session. */
  prepare?: (emit: (event: BabaStreamEvent) => void) => Promise<string>;
  /** Starts the work once the event stream is open (sends the message, raises the cap…). */
  kickoff?: (sessionId: string) => Promise<void>;
  /** Scheduled runs: stop at the first approval. */
  headless?: boolean;
};

/** Keeps the replay short: later updates of the same step or the spend replace the earlier ones. */
function remember(buffer: BabaStreamEvent[], event: BabaStreamEvent) {
  if (event.type === "step") {
    const at = buffer.findIndex((e) => e.type === "step" && e.id === event.id);
    if (at >= 0) {
      buffer[at] = event;
      return;
    }
  }
  if (event.type === "deploy_progress" || event.type === "copy_progress") {
    const at = buffer.findIndex((e) => e.type === event.type && e.id === event.id);
    if (at >= 0) {
      buffer[at] = event;
      return;
    }
  }
  // A whole website file replaces everything sent earlier for it (the content, then edits)
  if (event.type === "site_file" && event.content !== undefined) {
    for (let at = buffer.length - 1; at >= 0; at--) {
      const old = buffer[at];
      if (old.type === "site_file" && old.path === event.path) buffer.splice(at, 1);
    }
  }
  // The team board only needs what each specialist is doing now
  if (event.type === "team_activity") {
    const at = buffer.findIndex((e) => e.type === "team_activity" && e.thread === event.thread);
    if (at >= 0) buffer.splice(at, 1);
  }
  if (event.type === "usage") {
    const at = buffer.findLastIndex((e) => e.type === "usage");
    if (at >= 0) buffer.splice(at, 1);
  }
  buffer.push(event);
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
}

/**
 * Starts following a conversation's task on this server (or returns the follower already doing it).
 * `takeOver`: a new message or Continue was sent through this server, so it follows from now on even
 * if another server was following the previous step. Null when another server is following it.
 */
export async function follow(spec: FollowSpec, { takeOver = false } = {}): Promise<Follower | null> {
  const id = spec.conversation.id;
  const existing = liveFollower(id);
  if (existing && !takeOver) return existing;
  const pending = starting.get(id);
  if (pending && !takeOver) return pending;

  const start = (async () => {
    if (pending) await pending.catch(() => null);
    const holder = `${PROCESS_ID}:${crypto.randomUUID().slice(0, 8)}`;
    if (!(await claimLease(id, holder, takeOver).catch(() => true))) return null;
    // The previous task's follower on this server: stop listening (the work itself carries on)
    const previous = liveFollower(id);
    if (previous) stopFollower(previous);
    const blockedAgents = await blockedAgentNames(spec.ctx.supabase, spec.ctx.workspace.limits).catch(() => []);
    return startFollower(spec, holder, blockedAgents);
  })();
  starting.set(id, start);
  try {
    return await start;
  } finally {
    if (starting.get(id) === start) starting.delete(id);
  }
}

function startFollower(spec: FollowSpec, holder: string, blockedAgents: string[]): Follower {
  const id = spec.conversation.id;
  const sessionId = spec.conversation.claude_session_id;
  const controller = new AbortController();
  const follower: Follower = { conversationId: id, buffer: [], listeners: new Set(), ended: false, controller, done: Promise.resolve() };
  followers.set(id, follower);

  const emit = (raw: BabaStreamEvent) => {
    if (raw.type === "ping") return;
    // The session reports its own spend; the chat's includes its earlier sessions (after a model switch)
    const earlier = spec.conversation.earlier_cents ?? 0;
    const event: BabaStreamEvent =
      raw.type === "usage" && earlier > 0 ? { ...raw, costCents: raw.costCents + earlier, capCents: raw.capCents === null ? null : raw.capCents + earlier } : raw;
    remember(follower.buffer, event);
    follower.listeners.forEach((listener) => {
      try {
        listener.event(event);
      } catch {
        // one browser's problem never stops the task
      }
    });
  };

  // Keep the lease while following; if another server took over, stop here
  const renew = setInterval(() => {
    void claimLease(id, holder, false)
      .then((held) => {
        if (!held) stopFollower(follower);
      })
      .catch(() => {});
  }, RENEW_MS);

  follower.done = (async () => {
    try {
      // What the chat's earlier sessions spent, if it ever changed model (none for a new chat)
      if (spec.conversation.earlier_cents === undefined && sessionId) spec.conversation.earlier_cents = (await sessionCarry(sessionId)).earlierCents;
      await runTurn({
        logName: spec.logName,
        blockedAgents,
        catchUp: spec.catchUp,
        headless: spec.headless,
        track: trackTurn(spec.ctx, spec.conversation, spec.taskId, spec.origin),
        customTools: createCustomToolHandler({ workspaceId: spec.conversation.workspace_id, conversationId: id, ctx: spec.ctx }),
        prepare:
          spec.prepare ??
          (async () => {
            if (!sessionId) throw new Error("This conversation isn't connected to Baba.");
            return sessionId;
          }),
        kickoff: spec.kickoff,
        onBudgetReached: () => automaticTopup({ ctx: spec.ctx, conversation: spec.conversation, taskId: spec.taskId }),
        emit,
        signal: controller.signal,
      });
    } catch (error) {
      console.error(`[${spec.logName}] follower`, error);
    } finally {
      clearInterval(renew);
      follower.ended = true;
      if (followers.get(id) === follower) followers.delete(id);
      follower.listeners.forEach((listener) => listener.end());
      follower.listeners.clear();
      await releaseLease(id, holder).catch(() => {});
    }
  })();
  return follower;
}

/** Stops listening to a task (Claude keeps working on it). */
function stopFollower(follower: Follower) {
  if (follower.ended) return;
  follower.controller.abort();
  follower.ended = true;
  if (followers.get(follower.conversationId) === follower) followers.delete(follower.conversationId);
  follower.listeners.forEach((listener) => listener.end());
  follower.listeners.clear();
}

/** How often to send a keep-alive line, so proxies (CloudFront, load balancers) don't drop a quiet connection. */
const HEARTBEAT_MS = 15_000;

/**
 * A browser's view of a follower, as newline-delimited JSON: what happened so far, then live
 * events until the task ends. The browser leaving changes nothing for the task.
 */
export function followerResponse(follower: Follower): Response {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: BabaStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
          cleanup();
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const listener: Listener = { event: send, end: close };
      const heartbeat = setInterval(() => send({ type: "ping" }), HEARTBEAT_MS);
      cleanup = () => {
        clearInterval(heartbeat);
        follower.listeners.delete(listener);
      };
      for (const event of follower.buffer) send(event);
      if (follower.ended) close();
      else follower.listeners.add(listener);
    },
    cancel() {
      cleanup();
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

// ---- Picking tasks up ----

type Latest = { id: string; status: string; created_by: string | null };

/** The conversation's latest task (whose owner gets the notifications). */
async function latestTask(conversationId: string, workspaceId: string): Promise<Latest | null> {
  const { data } = await getSupabaseAdmin()
    .from("tasks")
    .select("id, status, created_by")
    .eq("conversation_id", conversationId)
    // Only tasks of the chat's own workspace count
    .eq("workspace_id", workspaceId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

/**
 * Follows a conversation's current task on this server, catching up on what happened so far,
 * as the person who started it (falling back to `fallback`, e.g. whoever opened the chat).
 * Null when another server is already following it, or nobody may act on it.
 */
export async function followConversation(conversation: ConversationRow, fallback?: AppContext, origin = serverOrigin()) {
  const live = liveFollower(conversation.id);
  if (live) return live;
  if (!conversation.claude_session_id) return null;
  const task = isAdminConfigured() ? await latestTask(conversation.id, conversation.workspace_id) : null;
  const ctx = (await memberContext(conversation.workspace_id, task?.created_by)) ?? (fallback?.workspace.role !== "viewer" ? fallback : undefined);
  if (!ctx) return null;
  return follow({ conversation, ctx, origin, logName: "baba/follow", taskId: task?.id, catchUp: true });
}

const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_PICKUPS_PER_CHECK = 20;

/**
 * Finds running tasks no server is following (the server restarted, a deploy, a crash) and
 * follows them here. Runs every minute with the workflow scheduler.
 */
export async function followRunningTasks() {
  if (!isAdminConfigured() || babaUnavailable()) return;
  const admin = getSupabaseAdmin();
  const { data: tasks, error } = await admin
    .from("tasks")
    .select("id, conversation_id, started_at")
    .eq("status", "running")
    .not("conversation_id", "is", null)
    .gte("started_at", new Date(Date.now() - STALE_AFTER_MS).toISOString())
    .order("started_at", { ascending: false })
    .limit(200);
  if (error) {
    console.error("[baba/follow] couldn't list running tasks:", error.message);
    return;
  }
  const checked = new Set<string>();
  let picked = 0;
  for (const task of tasks ?? []) {
    const conversationId = task.conversation_id!;
    if (checked.has(conversationId) || liveFollower(conversationId)) continue;
    checked.add(conversationId);
    if (picked >= MAX_PICKUPS_PER_CHECK) break;
    const { data: conversation } = await admin
      .from("conversations")
      .select("id, workspace_id, claude_session_id, cost_cents, cap_cents, paused")
      .eq("id", conversationId)
      .maybeSingle();
    if (!conversation?.claude_session_id || conversation.paused) continue;
    const latest = await latestTask(conversationId, conversation.workspace_id);
    if (latest?.id !== task.id) continue; // an older task's row; the conversation has moved on
    const follower = await followConversation(conversation).catch((e: unknown) => {
      console.error("[baba/follow] couldn't pick up a task:", e);
      return null;
    });
    if (follower) picked++;
  }
  if (picked) console.log(`[baba/follow] picked up ${picked} running task(s) nobody was following`);
}
