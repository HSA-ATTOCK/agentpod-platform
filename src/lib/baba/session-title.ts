/**
 * A title for a Claude session. The API rejects titles with control or format characters
 * (line breaks, tabs, zero-width spaces, direction marks), so those become spaces, runs of
 * whitespace are collapsed, and the result is cut to `max` characters without splitting an emoji.
 */
export function sessionTitle(text: string, max = 80, fallback = "Task") {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(clean).slice(0, max).join("").trim();
  return cut || fallback;
}
