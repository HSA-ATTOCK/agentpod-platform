import type { ChatAttachment } from "@/types/chat";

/** Long enough for a whole first line or sentence; anything longer is a paragraph, not a name. */
export const TITLE_MAX = 120;

/**
 * A chat's name, from the first message: its first line (markdown marks removed), whole when it
 * fits, otherwise cut at a word with "…". The sidebar wraps it over two lines and shows the rest
 * on hover; Rename can change it to anything.
 */
export function titleFrom(text: string, attachments: Pick<ChatAttachment, "name">[] = []): string {
  const firstLine =
    text
      .split("\n")
      .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)*/, "").replace(/\*\*|__|`/g, "").trim())
      .find(Boolean) ?? "";
  const source = (firstLine || attachments[0]?.name || "New chat").replace(/\s+/g, " ").trim();
  if (source.length <= TITLE_MAX) return source;
  const cut = source.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—(]+$/, "")}…`;
}
