/**
 * Claude session titles must not contain Unicode control or format characters
 * (newlines, tabs, zero-width spaces, BOMs, direction marks…). Turn any free
 * text into a safe one-line title of at most `max` characters.
 */
export function sessionTitle(text: string, max = 80, fallback = "New chat"): string {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ") // controls, format chars, line breaks → one space
    .replace(/\p{Cs}/gu, "") // lone surrogates
    .trim();
  // Cut by code points so an emoji is never split in half
  const title = Array.from(clean).slice(0, max).join("").trim();
  return title || fallback;
}
