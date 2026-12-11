/**
 * Files an agent saves for download. Claude lists a file saved in /mnt/session/outputs/ only a few
 * seconds after the agent stops: its docs say 1-3 s, and the live test on 11 December saw 4.3 s,
 * so a quick look at the end of a task could miss a file it had just saved. The app notes what the
 * agent's own steps saved (createOutputTracker) and keeps looking until those files are listed
 * (pollOutputs). Specialists save in their own threads and finish well before Baba's last reply.
 * No "server-only" import: unit tests use this file directly.
 */

const OUTPUTS = "/mnt/session/outputs/";

/** Waits, in ms (tests shorten them). */
export const outputTimings = {
  /** Between looks at the session's files. */
  checkMs: 1500,
  /** How long to keep looking for files the agent is known to have saved. */
  waitMs: 20_000,
};

/** A plain file name with an extension, as the file is then listed (not a folder, glob or $VARIABLE). */
const PLAIN_NAME = /^[\w.,@+-]+\.[A-Za-z0-9]{1,10}$/;
/** Commands that only look at files. */
const LOOKS_ONLY = new Set(["ls", "cat", "head", "tail", "wc", "file", "stat", "du", "find", "grep", "egrep", "fgrep", "md5sum", "sha256sum", "test", "[", "unzip", "readlink", "realpath", "echo", "printf"]);
/** The outputs folder as a redirect's target (`> /mnt/session/outputs/x`, `| tee /mnt/session/outputs/x`). */
const REDIRECT_INTO = /(?:>>?|\btee(?:\s+-a)?)\s*["']?\/mnt\/session\/outputs\//;

function nameIn(path: string): string | true {
  const rest = path.slice(OUTPUTS.length);
  return PLAIN_NAME.test(rest) ? rest : true;
}

/**
 * What one of the agent's own steps saved for download: the file's name, `true` when it saved
 * something there under a name that isn't certain (a folder, a glob, a $VARIABLE), or null.
 */
export function savedOutput(tool: string, input: unknown): string | true | null {
  const field = (key: string) => {
    const value = input && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? value : "";
  };
  if (tool === "write" || tool === "edit") {
    const path = field("file_path");
    return path.startsWith(OUTPUTS) && path.length > OUTPUTS.length ? nameIn(path) : null;
  }
  if (tool !== "bash") return null;
  let saved: string | true | null = null;
  for (const part of field("command").split(/&&|\|\||;|\n/)) {
    if (!part.includes(OUTPUTS)) continue;
    const word = part.trim().split(/\s+/)[0]?.replace(/^.*\//, "") ?? "";
    if (LOOKS_ONLY.has(word) && !REDIRECT_INTO.test(part)) continue;
    const paths = part.match(/\/mnt\/session\/outputs\/[^\s"'`;|&<>()]*/g) ?? [];
    for (const path of paths) {
      const name = nameIn(path);
      // A plain name wins over "something": the app can then wait for that exact file
      if (typeof name === "string") saved = name;
      else saved ??= true;
    }
  }
  return saved;
}

/** Notes what an agent saved for download during a run, from its own steps (agent.tool_use events). */
export function createOutputTracker() {
  const names = new Set<string>();
  let unnamed = false;
  return {
    note(event: { type: string; name?: string; input?: unknown }) {
      if (event.type !== "agent.tool_use" || !event.name) return;
      const saved = savedOutput(event.name, event.input);
      if (typeof saved === "string") names.add(saved);
      else if (saved) unnamed = true;
    },
    /** True when the agent saved something for download. */
    get expecting() {
      return names.size > 0 || unnamed;
    },
    /** True when every file it named is in `listed`, and something is when it saved files it didn't name. */
    complete(listed: Set<string>) {
      return [...names].every((name) => listed.has(name)) && (!unnamed || listed.size > 0);
    },
  };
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
 * Looks (with `read`) until `done` says the list is complete: at least `tries` times, and for up to
 * `waitMs` when files are expected. Returns the last look.
 */
export async function pollOutputs<T>(read: () => Promise<T>, done: (value: T) => boolean, opts: { tries: number; waitMs: number; signal?: AbortSignal }): Promise<T> {
  const giveUpAt = Date.now() + opts.waitMs;
  for (let look = 1; ; look++) {
    const value = await read();
    if (done(value) || opts.signal?.aborted || (look >= opts.tries && Date.now() >= giveUpAt)) return value;
    await sleep(outputTimings.checkMs, opts.signal);
  }
}
