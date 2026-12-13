/**
 * Is a chat stuck? Compares what Baba's database says about a chat (paused, its latest task's status,
 * whether a server follows it) with what Claude says about its session. Used by Admin → System health
 * → Stuck chats and the admin chat view's "Check with Claude". No "server-only": unit tests use it.
 */

export type TaskStatus = "running" | "succeeded" | "failed" | "paused" | "needs_approval";

export type SessionFacts = {
  status: "idle" | "running" | "rescheduling" | "terminated";
  /** The session's cap is above what it has spent (or it has no cap). */
  capLifted: boolean;
};

export type ChatFacts = {
  /** conversations.paused */
  paused: boolean;
  /** The chat's latest task (null: none). */
  taskStatus: TaskStatus | null;
  /** How long since the chat last changed. */
  idleMs: number;
  /** A Baba server holds the chat's follower lease. */
  followed: boolean;
  /** What Claude says ("missing": Claude doesn't know the session; null: the chat has none). */
  session: SessionFacts | "missing" | null;
};

/** follow: catch up from Claude's history and carry on (sets paused / done / failed correctly). fail: mark the task failed. */
export type ChatFix = "follow" | "fail";

export type Diagnosis = { stuck: boolean; summary: string; fix: ChatFix | null };

/** A task marked running while Claude is idle is normal for a moment (the follower is finishing it). */
export const IDLE_GRACE_MS = 3 * 60_000;

const ACTIVE: (TaskStatus | null)[] = ["running", "needs_approval", "paused"];

export function diagnoseChat({ paused, taskStatus, idleMs, followed, session }: ChatFacts): Diagnosis {
  if (session === null) return { stuck: false, summary: "No Claude session yet.", fix: null };
  const looksActive = paused || ACTIVE.includes(taskStatus);

  if (session === "missing" || session.status === "terminated") {
    if (!looksActive) return { stuck: false, summary: "Finished. Claude's session has ended.", fix: null };
    return {
      stuck: true,
      summary: `Shown as ${paused ? "paused" : (taskStatus ?? "active").replace("_", " ")}, but Claude's session ${session === "missing" ? "no longer exists" : "has ended"}. It can't continue.`,
      fix: "fail",
    };
  }

  const working = session.status === "running" || session.status === "rescheduling";
  if (paused || taskStatus === "paused") {
    if (working) return { stuck: true, summary: "Shown as paused at the cap, but Claude is working on it.", fix: "follow" };
    if (session.capLifted) return { stuck: true, summary: "Shown as paused at the cap, but Claude's cap is already above what it has spent.", fix: "follow" };
    return { stuck: false, summary: "Paused at the spending cap, waiting for Continue.", fix: null };
  }
  if (taskStatus === "running") {
    if (working) {
      return followed
        ? { stuck: false, summary: "Working, and a Baba server is following it.", fix: null }
        : { stuck: true, summary: "Claude is working, but no Baba server is following it (its tools won't run and nobody gets told when it ends).", fix: "follow" };
    }
    if (followed && idleMs < IDLE_GRACE_MS) return { stuck: false, summary: "Just finished; Baba is wrapping it up.", fix: null };
    return { stuck: true, summary: "Shown as working, but Claude stopped a while ago.", fix: "follow" };
  }
  if (taskStatus === "needs_approval") {
    if (working && !followed) return { stuck: true, summary: "Waiting for an OK, but Claude is working and no Baba server is following it.", fix: "follow" };
    return { stuck: false, summary: "Waiting for someone's OK.", fix: null };
  }
  if (working && !followed) return { stuck: true, summary: "Shown as finished, but Claude is working and no Baba server is following it.", fix: "follow" };
  return { stuck: false, summary: working ? "Working." : "Finished.", fix: null };
}
