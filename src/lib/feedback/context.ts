import { itemToPlainText } from "@/lib/chat/plain-text";
import type { ChatItem } from "@/types/chat";

export type Rating = "up" | "down";

/** Item types that get the like / dislike buttons (and can be rated). */
export const RATEABLE = new Set<ChatItem["type"]>(["progress", "answer", "text", "markdown"]);

export const NOTE_MAX = 2000;
const MESSAGE_MAX = 4000;
const REQUEST_MAX = 2000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * What a like or dislike was about, kept with it for Admin → Feedback:
 * - message: the rated message as plain text. A "Done / Working on it" block on its own says little,
 *   so for one of those the reply that follows it in the same turn is added under its steps.
 * - request: what the person had asked (their last message before it).
 * Null when the item isn't in the chat or can't be rated.
 */
export function feedbackContext(items: readonly ChatItem[], itemId: string): { message: string; request: string } | null {
  const index = items.findIndex((i) => i.id === itemId);
  if (index === -1 || !RATEABLE.has(items[index].type)) return null;
  const rated = items[index];

  let request = "";
  for (let i = index - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "user") {
      request = item.text;
      break;
    }
  }

  let message = itemToPlainText(rated).trim();
  if (rated.type === "progress") {
    const replies: string[] = [];
    for (let i = index + 1; i < items.length && items[i].type !== "user"; i++) {
      const item = items[i];
      if (item.type === "answer" || item.type === "text" || item.type === "markdown") replies.push(itemToPlainText(item).trim());
    }
    if (replies.length) message = `${message}\n\nReply:\n${replies.join("\n\n")}`;
  }
  return { message: clip(message, MESSAGE_MAX), request: clip(request.trim(), REQUEST_MAX) };
}

/** A note as stored: trimmed, at most NOTE_MAX characters. */
export function cleanNote(note: unknown): string {
  return typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "";
}
