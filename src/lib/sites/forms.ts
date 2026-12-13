import "server-only";

const MAX_FIELDS = 30;
const MAX_VALUE = 2000;
/** All fields together (repeated fields like checkboxes are joined into one). */
const MAX_TOTAL = 20_000;
const SECRET_FIELD = /pass_?word|passwd|^pwd$|^pin$|card.?(num|no)|cardnumber|^cc-|^cc_|cvc|cvv|security.?code|^otp$/i;

/** Keeps only plain text fields (no files), with size limits. Fields starting with "_" are controls, not data. */
export function cleanFormFields(entries: Iterable<[string, unknown]>) {
  const data: Record<string, string> = {};
  const controls: Record<string, string> = {};
  let count = 0;
  let total = 0;
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawValue !== "string") continue;
    const key = rawKey.trim().slice(0, 60);
    if (!key) continue;
    const value = rawValue.trim().slice(0, MAX_VALUE);
    if (key.startsWith("_")) {
      controls[key] = value;
      continue;
    }
    // Never store passwords or card details, whatever a website sends (copied sign-in or payment forms included)
    if (SECRET_FIELD.test(key)) continue;
    if (count >= MAX_FIELDS || total + key.length + value.length > MAX_TOTAL) break;
    data[key] = data[key] ? `${data[key]}, ${value}` : value;
    total += key.length + value.length;
    count++;
  }
  return { data, controls };
}

/** A relative page inside the site to go to after sending (e.g. "thank-you.html"), or null. */
export function safeNextPage(value: string | undefined) {
  if (!value) return null;
  const v = value.trim().replace(/^\.?\//, "");
  return /^[A-Za-z0-9_\-/.]{1,120}$/.test(v) && !v.includes("..") ? v : null;
}
