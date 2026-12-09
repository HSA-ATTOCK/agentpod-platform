import type { BabaStreamEvent } from "./protocol";

/**
 * Website files for the live preview beside the chat (src/components/ask/live-preview.tsx).
 * When Baba or a specialist writes or edits a web file, its content goes to the browser as a
 * `site_file` event. Nothing is stored: it only lives in the open page (and the follower's
 * short replay buffer, so a reopened chat sees the build so far).
 */

/** Files the preview can show (pages, styles, scripts, vector images). */
export const LIVE_FILE = /\.(html?|css|m?js|svg)$/i;
/** Bigger files aren't sent (a page that size isn't worth re-rendering on every change). */
export const LIVE_FILE_MAX = 512 * 1024;
const EDIT_MAX = 64 * 1024;

type ToolCall = { name: string; input: unknown };

const text = (input: Record<string, unknown>, key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");

/** The live-preview event for a write or edit of a web file, or null for anything else. */
export function siteFileEvent(call: ToolCall, agent?: string): Extract<BabaStreamEvent, { type: "site_file" }> | null {
  if (!call.input || typeof call.input !== "object") return null;
  const input = call.input as Record<string, unknown>;
  const path = text(input, "file_path");
  if (!path || path.length > 500 || !LIVE_FILE.test(path)) return null;
  // Files the agent keeps for itself, not the website
  if (/(^|\/)(node_modules|\.git|\.next|dist\/assets)\//.test(path)) return null;
  const who = agent ? { agent } : {};
  if (call.name === "write") {
    const content = text(input, "content");
    if (content.length > LIVE_FILE_MAX) return null;
    return { type: "site_file", path, content, ...who };
  }
  if (call.name === "edit") {
    const old = text(input, "old_string");
    const replacement = text(input, "new_string");
    if (!old || old.length > EDIT_MAX || replacement.length > EDIT_MAX) return null;
    return { type: "site_file", path, edit: { old, new: replacement, all: input.replace_all === true }, ...who };
  }
  return null;
}

type ThreadEvent = { type: string; name?: string; input?: unknown; stop_reason?: { type?: string } };

/**
 * Follows one specialist's thread (e.g. the Website Builder) while it works: sends its website files
 * to the live preview and, with `describe` and `thread`, what it's doing to the team board. Its tool
 * calls don't appear in Baba's own stream. Stops when the thread is done or `signal` aborts (the task
 * ended). Never throws: both are nice-to-haves.
 */
export async function followThreadFiles(input: {
  open: (signal: AbortSignal) => Promise<AsyncIterable<ThreadEvent>>;
  agent: string;
  emit: (event: BabaStreamEvent) => void;
  signal: AbortSignal;
  /** The thread's id and a short label for a tool call ("Writing index.html"), for the team board. */
  thread?: string;
  describe?: (name: string, input: Record<string, unknown>) => string;
}) {
  try {
    const events = await input.open(input.signal);
    for await (const event of events) {
      if (input.signal.aborted) break;
      if ((event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use" || event.type === "agent.custom_tool_use") && event.name) {
        if (event.type === "agent.tool_use") {
          const file = siteFileEvent({ name: event.name, input: event.input }, input.agent);
          if (file) input.emit(file);
        }
        if (input.describe && input.thread) {
          const args = event.input && typeof event.input === "object" ? (event.input as Record<string, unknown>) : {};
          const label = input.describe(event.name, args).replace(/\s+/g, " ").trim().slice(0, 120);
          if (label) input.emit({ type: "team_activity", thread: input.thread, agent: input.agent, label });
        }
      }
      const waiting = event.type === "session.thread_status_idle" && ["requires_action", "budget_reached"].includes(event.stop_reason?.type ?? "");
      if (event.type === "session.thread_status_terminated" || (event.type === "session.thread_status_idle" && !waiting)) break;
    }
  } catch (error) {
    if (!input.signal.aborted) console.warn(`[live-site] couldn't follow ${input.agent}'s files:`, error instanceof Error ? error.message : error);
  }
}
