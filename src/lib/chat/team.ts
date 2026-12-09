/**
 * The team board: the specialists working on the current task and what each is doing.
 * Pure, so it can be tested without a browser.
 */
import type { ChatItem } from "@/types/chat";

/** What one specialist is doing now (from its own thread), keyed by thread id. */
export type TeamLive = Readonly<Record<string, { agent: string; label: string }>>;

export type TeamMember = {
  /** The specialist's thread (or the step for a custom agent). */
  id: string;
  agent: string;
  status: "working" | "done" | "failed";
  /** "Writing index.html", "Getting started", "Finished". */
  doing: string;
};

const SUB_TASK = /^(.+?) (?:is working on a sub-task|finished its sub-task)/;

/** The specialists on the task since the person's last message, in the order they joined. */
export function teamOnTask(items: readonly ChatItem[], live: TeamLive = {}): TeamMember[] {
  const lastUser = items.findLastIndex((i) => i.type === "user");
  const members = new Map<string, TeamMember>();
  for (const item of items.slice(lastUser + 1)) {
    if (item.type !== "progress") continue;
    for (const step of item.steps) {
      const name = step.agent ?? step.label.match(SUB_TASK)?.[1];
      if (!name || !SUB_TASK.test(step.label)) continue;
      const status = step.status === "done" ? "done" : step.status === "failed" ? "failed" : "working";
      const now = live[step.id]?.label;
      members.set(step.id, {
        id: step.id,
        agent: name,
        status,
        doing: status === "done" ? "Finished" : status === "failed" ? "Stopped" : (now ?? "Getting started"),
      });
    }
  }
  return [...members.values()];
}

/** "2 of 3 working", or "All 3 finished". */
export function teamSummary(members: readonly TeamMember[]) {
  const working = members.filter((m) => m.status === "working").length;
  if (working === 0) return members.length === 1 ? "Finished" : `All ${members.length} finished`;
  return members.length === 1 ? "Working" : `${working} of ${members.length} working`;
}

/** Initials for an avatar: "UI/UX Designer" → "UD", "Writer" → "Wr". */
export function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N}\s&]/gu, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2);
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}
