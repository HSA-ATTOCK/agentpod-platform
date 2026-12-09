/**
 * Talk mode: a hands-free conversation with Baba (src/components/ask/talk-mode.tsx).
 * The browser listens (speech recognition) and reads Baba's replies out loud (speech synthesis);
 * no audio is sent to Baba. These are the pure parts, so they can be tested without a browser.
 */
import type { ChatItem } from "@/types/chat";

/** Added to a message said in talk mode (only Baba sees it, not the chat). */
export const VOICE_NOTE =
  "\n\n[I'm talking to you out loud in talk mode, and your reply will be read to me. Answer in two or three short, plain spoken sentences: no tables, code, lists or links unless I ask. Offer to go into more detail, or to read the rest, instead of saying everything at once.]";

/** About how much is read out before "The rest is in the chat." */
export const SPOKEN_MAX = 420;

/** Turns a reply (markdown) into a few sentences that sound right read out loud. */
export function spokenText(markdown: string, max = SPOKEN_MAX): string {
  let hadCode = false;
  let text = markdown
    .replace(/```[\s\S]*?(```|$)/g, () => {
      hadCode = true;
      return " ";
    })
    // Tables: not worth reading cell by cell
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, "$1.")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/^>\s?/gm, "")
    .replace(/[•·]/g, ",");
  // Lines become sentences
  text = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`))
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();

  let spoken = text;
  if (text.length > max) {
    // Whole sentences, as many as fit
    const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text];
    spoken = "";
    for (const sentence of sentences) {
      if (spoken && spoken.length + sentence.length > max) break;
      spoken += sentence;
    }
    if (spoken.length > max) spoken = `${spoken.slice(0, max).replace(/\s+\S*$/, "")}…`;
    spoken = `${spoken.trim()} The rest is in the chat.`;
  } else if (hadCode && spoken) {
    spoken = `${spoken} I've put the code in the chat.`;
  }
  return spoken || (hadCode ? "I've put it in the chat." : "");
}

/** Baba's reply to the person's latest message: its messages after their last one, as text to read. */
export function replyToRead(items: readonly ChatItem[]): string {
  const lastUser = items.findLastIndex((i) => i.type === "user");
  const parts: string[] = [];
  for (const item of items.slice(lastUser + 1)) {
    if (item.type === "markdown" || item.type === "text") parts.push(item.text);
    else if (item.type === "answer") {
      parts.push(item.blocks.map((b) => (b.type === "paragraph" || b.type === "heading" ? b.text : b.type === "list" ? b.items.map((i) => i.text).join(". ") : "")).join("\n"));
    } else if (item.type === "error") parts.push(item.text);
  }
  return parts.join("\n\n");
}

/** A step in this task is waiting for the person's OK (in talk mode it's said, and approved on screen). */
export function waitingForOk(items: readonly ChatItem[]): boolean {
  const lastUser = items.findLastIndex((i) => i.type === "user");
  return items.slice(lastUser + 1).some((i) => (i.type === "tool_approval" || i.type === "approval") && i.status === "pending");
}

const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

export type VoiceCommand = "end" | "quiet" | "stop_task" | null;

/** Short phrases that control talk mode instead of being sent to Baba. */
export function voiceCommand(said: string): VoiceCommand {
  const t = norm(said);
  if (/^(stop|end|exit|close|leave|quit) (talk mode|talking mode|the conversation|conversation|listening)$|^(goodbye|bye bye|bye|that's all|that is all|thanks that's all)( baba)?$/.test(t)) return "end";
  if (/^(stop|stop talking|be quiet|quiet|shush|shh|hush|enough|ok stop|okay stop|pause)( please)?$/.test(t)) return "quiet";
  if (/^(stop|cancel) (the|this) (task|job|work)( please)?$/.test(t)) return "stop_task";
  return null;
}

/**
 * Is what the microphone heard just Baba's own voice coming out of the speaker? It is when most of
 * its words are in what Baba is saying. Used to let the person interrupt Baba by talking, without
 * Baba interrupting itself.
 */
export function isEcho(heard: string, speaking: string): boolean {
  const words = norm(heard).split(" ").filter((w) => w.length > 2);
  if (words.length === 0) return true;
  const said = new Set(norm(speaking).split(" "));
  const matched = words.filter((w) => said.has(w)).length;
  return matched / words.length >= 0.6;
}
