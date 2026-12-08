import type { ChatItem } from "@/types/chat";

/**
 * The "Paused at the spending cap" card that's still waiting for Continue (after the latest
 * message), if there is one.
 */
export function openPausedCard(items: ChatItem[]) {
  const at = items.findLastIndex((i) => i.type === "user");
  return items.slice(at + 1).findLast((i) => i.type === "budget_paused" && i.status === "paused");
}
