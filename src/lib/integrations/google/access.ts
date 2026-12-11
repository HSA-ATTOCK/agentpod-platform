import { BUSINESS_TOOL_NAMES } from "./business-api";
import { SEO_TOOL_NAMES } from "./seo-api";

/**
 * What a connected Google account lets Baba do. Everyone connecting Google gives the base
 * permissions (Gmail, Drive, Calendar). The extra ones are asked for only when wanted, with a
 * second Google sign-in that adds to what the account already allowed ("incremental" sign-in).
 * No database or server code here, so it can be tested on its own.
 */

export const BASE_GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/calendar.events",
];

export const GOOGLE_ACCESS = {
  /** Read-only: Baba can't change Search Console or Analytics settings. */
  seo: {
    label: "Search Console and Analytics",
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/analytics.readonly"],
    tools: SEO_TOOL_NAMES,
  },
  /** Google Business Profile: reviews, replies, opening hours and posts (changes need approval). */
  business: {
    label: "Business Profile",
    scopes: ["https://www.googleapis.com/auth/business.manage"],
    tools: BUSINESS_TOOL_NAMES,
  },
} as const;

export type GoogleAccess = keyof typeof GOOGLE_ACCESS;

const isAccess = (value: string): value is GoogleAccess => Object.prototype.hasOwnProperty.call(GOOGLE_ACCESS, value);

/** "seo,business" (from a link or a tool call) → the known extras, each once. */
export function parseAccess(value: string | string[] | null | undefined): GoogleAccess[] {
  const parts = Array.isArray(value) ? value : (value ?? "").split(",");
  return [...new Set(parts.map((p) => String(p).trim()).filter(isAccess))];
}

/** The scopes to ask Google for: the base ones plus the extras. */
export function scopesFor(access: GoogleAccess[]) {
  return [...new Set([...BASE_GOOGLE_SCOPES, ...access.flatMap((a) => GOOGLE_ACCESS[a].scopes)])];
}

/** Which extra permission a tool needs, if any. */
export function accessForTool(name: string): GoogleAccess | null {
  for (const key of Object.keys(GOOGLE_ACCESS) as GoogleAccess[]) if (GOOGLE_ACCESS[key].tools.has(name)) return key;
  return null;
}

/** Whether an account's granted scopes cover an extra permission. */
export function hasAccess(scopes: readonly string[] | null | undefined, access: GoogleAccess) {
  return Boolean(scopes) && GOOGLE_ACCESS[access].scopes.every((s) => scopes!.includes(s));
}
