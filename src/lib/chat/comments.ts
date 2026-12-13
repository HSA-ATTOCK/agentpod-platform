/**
 * Comments on chat messages: teammates leave a note on one of Baba's replies (or a file it made), and
 * the notes nobody has sent yet go to Baba with the next message in that chat. Used on the browser and
 * the server; no "server-only".
 */

export const COMMENT_MAX = 2000;
const EXCERPT_MAX = 80;

export type MessageComment = {
  id: string;
  itemId: string;
  body: string;
  author: string | null;
  mine: boolean;
  createdAt: string;
  /** When it went to Baba with a message (null: it goes with the next one). */
  sentAt: string | null;
};

/** A short, one-line quote of what a comment is about. */
export function excerptOf(text: string) {
  const line = text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  return line.length <= EXCERPT_MAX ? line : `${line.slice(0, EXCERPT_MAX).trimEnd()}…`;
}

export function checkComment(body: unknown): { ok: true; body: string } | { ok: false; error: string } {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return { ok: false, error: "Write a comment first." };
  if (text.length > COMMENT_MAX) return { ok: false, error: `Keep comments under ${COMMENT_MAX.toLocaleString("en-GB")} characters.` };
  return { ok: true, body: text };
}

/** Square brackets and line breaks inside a note would break its frame, so they're made plain. */
const flat = (text: string) => text.replace(/[[\]]/g, (c) => (c === "[" ? "(" : ")")).replace(/\s+/g, " ").trim();

/** What's added after the person's message so Baba takes the team's comments into account. */
export function commentsNote(comments: { excerpt: string; body: string; author: string | null }[]) {
  if (!comments.length) return "";
  const lines = comments.map((c) => `- On "${flat(c.excerpt)}": ${flat(c.body)} (${c.author ? flat(c.author) : "a teammate"})`);
  return `\n\n[Notes my team left on your earlier replies; take them into account where they apply:
${lines.join("\n")}]`;
}
