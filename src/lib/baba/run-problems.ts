/**
 * Finds the things that went wrong inside a Baba task even when the task carried on: a tool that
 * failed (a website the agent couldn't open, a command that errored, a connected app that refused),
 * an error Claude reported (and maybe retried by itself), in Baba's own thread or a specialist's.
 * Without this they'd only be visible to someone reading the chat. Each one is reported to Admin →
 * Errors and emailed (src/lib/baba/conversations.ts → trackTurn → problem).
 *
 * No "server-only" import: the unit tests use this file.
 */

/** Just the fields of Claude's session events that are read here. */
export type RunEvent = {
  id?: string;
  type: string;
  processed_at?: string | null;
  name?: string;
  input?: unknown;
  mcp_server_name?: string;
  tool_use_id?: string;
  mcp_tool_use_id?: string;
  custom_tool_use_id?: string;
  is_error?: boolean | null;
  content?: unknown;
  session_thread_id?: string | null;
  agent_name?: string;
  stop_reason?: { type?: string };
  error?: { type?: string; message?: string; retry_status?: { type?: string } };
};

export type RunProblem = {
  /** Claude's id for the event (used so one problem is reported once). */
  id: string;
  /** When Claude recorded it (ms), if known. */
  at?: number;
  /** "Baba", or the specialist it happened to. */
  agent: string;
  /** Short and stable, so repeats are grouped: "A tool failed: web_fetch". */
  name: string;
  /** What went wrong (web addresses are moved to `extra`, so one kind of error is one group). */
  message: string;
  extra: Record<string, string>;
};

const MAX_TEXT = 600;

function clip(text: string, max = MAX_TEXT) {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function text(content: unknown) {
  if (!Array.isArray(content)) return "";
  return content
    .map((block: { type?: string; text?: string }) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join(" ")
    .trim();
}

// A web address, without punctuation that ends the sentence around it ("…/menu: 403")
const URL_PATTERN = /https?:\/\/[^\s"'<>)\]]*[^\s"'<>)\].,:;!?]/g;

/** The message with web addresses taken out (they're listed separately), and the addresses. */
function splitUrls(message: string) {
  const urls = [...new Set(message.match(URL_PATTERN) ?? [])];
  return { message: message.replace(URL_PATTERN, "(web address)"), urls };
}

function inputValue(input: unknown, key: string) {
  const value = input && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" ? value : undefined;
}

/** The useful part of what the tool was asked to do (which web page, which command), for the report. */
function toolTarget(name: string, input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const url = inputValue(input, "url");
  if (url) out["Web address"] = clip(url, 500);
  const query = inputValue(input, "query");
  if (query) out["Search"] = clip(query, 300);
  const command = inputValue(input, "command");
  if (command) out["Command"] = clip(command, 300);
  const file = inputValue(input, "file_path") ?? inputValue(input, "path");
  if (file) out["File"] = clip(file, 300);
  // Other tools: what they were given, shortened (custom tools' inputs can hold business data, so not those)
  if (!Object.keys(out).length && name && input && typeof input === "object") out["Tool input"] = clip(JSON.stringify(input), 300);
  return out;
}

/** Results that aren't problems: a person said no, or the task was stopped on purpose. */
function isExpected(message: string) {
  return /^The user declined this action|^Stopped by the user|interrupted by the user/i.test(message);
}

// Commands that only look around (list, test, read, search). When one of these "fails", the agent
// was checking whether something exists yet and the answer was no: that's information, not a fault.
const LOOK_COMMANDS = new Set(["ls", "test", "[", "cat", "head", "tail", "wc", "grep", "find", "stat", "file", "which", "type", "pwd", "echo", "du", "tree", "readlink", "realpath"]);

/** True when a shell command only looks at what's there, e.g. `ls dir 2>&1 | head; grep -c x file`. */
export function isLookOnlyCommand(command: string) {
  // No command substitution, no writing to files, no find -exec/-delete
  if (!command.trim() || /[`$]\(|`|>\s*[^&\s/]|>\s*\/(?!dev\/null)|\s-(exec|execdir|delete|ok|fprint)\b/.test(command)) return false;
  const parts = command.split(/\|\||&&|[;|\n]/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => {
    const word = part.replace(/^(\w+=\S*\s+)+/, "").split(/\s+/)[0];
    return LOOK_COMMANDS.has(word);
  });
}

const RETRY: Record<string, string> = {
  retrying: "Claude is retrying it by itself",
  exhausted: "Claude retried it and gave up",
  terminal: "Claude couldn't retry it",
};

type ToolCall = { name: string; input: unknown; agent: string; custom: boolean; server?: string };

/**
 * Feed it every event of a session (or of one specialist's thread), in order; it returns the
 * problems each one shows. `agent` names whose events these are; `otherThreads` names the agent
 * of a thread it hasn't seen start (for one specialist's own thread, that specialist).
 */
export function createProblemFinder(agent = "Baba", otherThreads = "A specialist") {
  const calls = new Map<string, ToolCall>();
  const threadAgents = new Map<string, string>();
  const at = (event: RunEvent) => {
    const ms = event.processed_at ? Date.parse(event.processed_at) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  };
  const who = (event: RunEvent) => (event.session_thread_id ? (threadAgents.get(event.session_thread_id) ?? otherThreads) : agent);

  return function find(event: RunEvent): RunProblem[] {
    switch (event.type) {
      case "session.thread_created":
        if (event.session_thread_id && event.agent_name) threadAgents.set(event.session_thread_id, event.agent_name);
        return [];

      case "agent.tool_use":
      case "agent.mcp_tool_use":
      case "agent.custom_tool_use":
        if (event.id) {
          calls.set(event.id, {
            name: event.name ?? "a tool",
            input: event.input,
            agent: who(event),
            custom: event.type === "agent.custom_tool_use",
            server: event.mcp_server_name,
          });
        }
        return [];

      case "agent.tool_result":
      case "agent.mcp_tool_result":
      case "user.custom_tool_result": {
        if (!event.is_error || !event.id) return [];
        const callId = event.tool_use_id ?? event.mcp_tool_use_id ?? event.custom_tool_use_id ?? "";
        const call = calls.get(callId);
        const said = text(event.content) || "The tool reported an error without saying why.";
        if (isExpected(said)) return [];
        const command = call && !call.custom ? inputValue(call.input, "command") : undefined;
        if (call?.name === "bash" && command && isLookOnlyCommand(command)) return [];
        const { message, urls } = splitUrls(clip(said));
        const toolName = call?.name ?? "a tool";
        const extra: Record<string, string> = {
          Agent: call?.agent ?? agent,
          Tool: call?.server ? `${toolName} (from ${call.server})` : toolName,
          ...(call && !call.custom ? toolTarget(toolName, call.input) : {}),
        };
        if (urls.length && !extra["Web address"]) extra["Web address"] = urls.join(" ").slice(0, 500);
        extra["What happened next"] = "The agent was told the step failed and decided what to do (often it carries on another way), so the task may still have finished.";
        return [{ id: event.id, at: at(event), agent: extra.Agent, name: `A tool failed: ${toolName}`, message, extra }];
      }

      case "session.error": {
        if (!event.id) return [];
        const type = event.error?.type ?? "unknown_error";
        const { message, urls } = splitUrls(clip(event.error?.message ?? "Claude reported an error without details."));
        const retry = event.error?.retry_status?.type;
        const extra: Record<string, string> = { Agent: who(event), "Claude error type": type };
        if (retry) extra["Retry"] = RETRY[retry] ?? retry;
        if (urls.length) extra["Web address"] = urls.join(" ").slice(0, 500);
        return [{ id: event.id, at: at(event), agent: extra.Agent, name: `Claude error: ${type}`, message, extra }];
      }

      default:
        return [];
    }
  };
}

/** A specialist's thread that has just finished its part (its own events are then checked for problems). */
export function finishedThread(event: RunEvent): { threadId: string; agent: string } | null {
  if (event.type !== "session.thread_status_idle" && event.type !== "session.thread_status_terminated") return null;
  if (!event.session_thread_id) return null;
  // Waiting for an approval, or paused at the spending cap: not finished yet
  const reason = event.stop_reason?.type;
  if (event.type === "session.thread_status_idle" && (reason === "requires_action" || reason === "budget_reached")) return null;
  return { threadId: event.session_thread_id, agent: event.agent_name ?? "A specialist" };
}

/**
 * Remembers which problems were reported, so a reconnect or a second follower replaying the same
 * events doesn't report them again, and an old chat being opened doesn't report its old problems.
 */
export function createProblemLog({ maxAgeMs = 30 * 60_000, maxSize = 5000, now = () => Date.now() } = {}) {
  const reported = new Set<string>();
  return {
    /** True the first time a recent problem is seen. */
    take(problem: Pick<RunProblem, "id" | "at">) {
      if (problem.at !== undefined && now() - problem.at > maxAgeMs) return false;
      if (reported.has(problem.id)) return false;
      reported.add(problem.id);
      // Oldest first in a Set: forget the oldest once it's full
      if (reported.size > maxSize) reported.delete(reported.values().next().value as string);
      return true;
    },
  };
}
