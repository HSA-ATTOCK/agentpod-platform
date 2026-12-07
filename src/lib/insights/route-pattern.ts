/**
 * The pattern of a page address, for usage counts: ids and other one-off parts become [id] and
 * the query string is dropped, so no chat, workflow or person can be told apart from it.
 *   /workflows/3f2a…-…/runs?x=1  →  /workflows/[id]/runs
 */

const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+|[A-Za-z0-9_-]{20,})$/i;
const SEGMENT = /^[a-z0-9-]{1,40}$/;

export function routePattern(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? "/";
  const parts = clean
    .split("/")
    .filter(Boolean)
    .slice(0, 6)
    .map((part) => {
      let decoded = part;
      try {
        decoded = decodeURIComponent(part);
      } catch {
        // keep the raw text
      }
      if (ID_LIKE.test(decoded)) return "[id]";
      return SEGMENT.test(decoded) ? decoded : "[x]";
    });
  return `/${parts.join("/")}`.slice(0, 200);
}

/** App events the browser may send (everything else is recorded by the server itself). */
export const CLIENT_EVENTS = ["page_view", "app_installed", "app_opened"] as const;
export type ClientEvent = (typeof CLIENT_EVENTS)[number];

export function isClientEvent(name: unknown): name is ClientEvent {
  return typeof name === "string" && (CLIENT_EVENTS as readonly string[]).includes(name);
}

/** Only true/false flags travel with an event (no text, so nothing personal can be sent). */
export function cleanProps(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of ["standalone", "mobile"] as const) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}
