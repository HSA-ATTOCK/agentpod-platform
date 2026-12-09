import type { ChatItem } from "@/types/chat";

/**
 * The kind of work Baba is doing, which picks the animation on the "working" line:
 * - thinking: between steps (bouncing dots)
 * - making: writing, editing, building, preparing (turning star)
 * - looking: searching, reading, checking, testing (magnifying glass circling)
 * - running: running code, installing, using a connected app, sending (braille spinner)
 * - team: a specialist is on a sub-task (spinning orbit)
 * - waiting: an approval card is waiting for the person (pulsing dot)
 */
export type ActivityKind = "thinking" | "making" | "looking" | "running" | "team" | "waiting";

/** What the "working" line says: a verb ("Writing"), what it's on ("post.txt"), and the kind of work. */
export type Activity = { verb: string; rest: string; kind: ActivityKind };

const THINKING: Activity = { verb: "Thinking", rest: "", kind: "thinking" };
const WAITING: Activity = { verb: "Waiting", rest: "for your OK", kind: "waiting" };

const MAKING = new Set(["writing", "editing", "building", "preparing", "packing", "unpacking", "organising", "organizing", "saving", "creating", "making", "drafting", "designing", "generating", "updating", "adding", "fixing", "getting"]);
const LOOKING = new Set(["searching", "reading", "looking", "checking", "finding", "testing", "reviewing", "comparing", "analysing", "analyzing", "researching", "browsing", "fetching", "loading", "opening"]);

/**
 * The step Baba is on right now, from the latest task's live steps.
 * Only the current turn counts (everything after the person's last message), so an older
 * task's leftover "running" step can't show up here. With no running step, Baba is thinking.
 */
export function currentActivity(items: readonly ChatItem[]): Activity {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "user") break;
    // An approval card waiting for an answer (the task block is only renamed once the stream ends)
    if (item.type === "tool_approval" && item.status === "pending") return WAITING;
    if (item.type !== "progress") continue;
    if (item.title === "Waiting for your OK") return WAITING;
    const step = item.steps.findLast((s) => s.status === "running");
    if (step) return splitLabel(step.label);
    // The latest task block has no running step: Baba is between steps
    return THINKING;
  }
  return THINKING;
}

/** "Writing post.txt" → verb "Writing", rest "post.txt", kind "making". A one-word label is all verb. */
export function splitLabel(label: string): Activity {
  const text = label.trim().replace(/\s+/g, " ");
  if (!text) return THINKING;
  // "Website Builder is working on a sub-task": the specialist's name leads, not its first word
  const team = text.match(/^(.+?) is working on (.+)$/);
  if (team) return { verb: team[1], rest: `is on ${team[2]}`, kind: "team" };
  const space = text.indexOf(" ");
  const verb = space === -1 ? text : text.slice(0, space);
  const rest = space === -1 ? "" : text.slice(space + 1);
  return { verb, rest, kind: kindOf(verb) };
}

/** The kind of work a verb is; anything not known as making or looking counts as running. */
export function kindOf(verb: string): ActivityKind {
  const v = verb.toLowerCase();
  if (v === "thinking") return "thinking";
  if (v === "waiting") return "waiting";
  if (MAKING.has(v)) return "making";
  if (LOOKING.has(v)) return "looking";
  return "running";
}
