import "server-only";
import { readBodyForm, readBodyText } from "@/lib/rate-limit";

const MAX_FIELDS = 30;
const MAX_VALUE = 2000;
/** All fields together (repeated fields like checkboxes are joined into one). */
const MAX_TOTAL = 20_000;

/**
 * What a website's form sent (/api/forms/<slug>): JSON, or a urlencoded or multipart form, read with a cap
 * of `max` bytes. "too large" when it's over the cap; null when it can't be read.
 */
export async function readFormEntries(request: Request, max: number): Promise<[string, unknown][] | "too large" | null> {
  try {
    if ((request.headers.get("content-type") ?? "").includes("application/json")) {
      const text = await readBodyText(request, max);
      return text === null ? "too large" : Object.entries(JSON.parse(text) as Record<string, unknown>);
    }
    const form = await readBodyForm(request, max);
    return form === null ? "too large" : [...form.entries()];
  } catch {
    return null;
  }
}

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
