import type { ChatItem } from "@/types/chat";

/** What the "working" line at the bottom of the chat says: a verb ("Writing") and what it's on ("post.txt"). */
export type Activity = { verb: string; rest: string };

const THINKING: Activity = { verb: "Thinking", rest: "" };

/**
 * The step Baba is on right now, from the latest task's live steps.
 * Only the current turn counts (everything after the person's last message), so an older
 * task's leftover "running" step can't show up here. With no running step, Baba is thinking.
 */
export function currentActivity(items: readonly ChatItem[]): Activity {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "user") break;
    if (item.type !== "progress") continue;
    if (item.title === "Waiting for your OK") return { verb: "Waiting", rest: "for your OK" };
    const step = item.steps.findLast((s) => s.status === "running");
    if (step) return splitLabel(step.label);
    // The latest task block has no running step: Baba is between steps
    return THINKING;
  }
  return THINKING;
}

/** "Writing post.txt" → verb "Writing", rest "post.txt". A one-word label is all verb. */
export function splitLabel(label: string): Activity {
  const text = label.trim().replace(/\s+/g, " ");
  if (!text) return THINKING;
  const space = text.indexOf(" ");
  return space === -1 ? { verb: text, rest: "" } : { verb: text.slice(0, space), rest: text.slice(space + 1) };
}
