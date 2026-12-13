import type { ChatItem } from "@/types/chat";

/**
 * The "Paused at the spending cap" card that's still waiting for Continue (after the latest
 * message), if there is one.
 */
export function openPausedCard(items: ChatItem[]) {
  const at = items.findLastIndex((i) => i.type === "user");
  return items.slice(at + 1).findLast((i) => i.type === "budget_paused" && i.status === "paused");
}

/**
 * The task ended without being at the cap (e.g. Continue found its work already finished): its
 * Continue card, if still open, is shown as continued. Same list back when there's nothing to change.
 */
export function settlePausedCard(items: ChatItem[]) {
  const open = openPausedCard(items);
  if (!open) return items;
  return items.map((i): ChatItem => (i === open && i.type === "budget_paused" ? { ...i, status: "resumed" } : i));
}
