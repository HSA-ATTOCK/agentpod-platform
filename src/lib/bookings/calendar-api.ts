/**
 * The business's calendar for bookings: Google Calendar or Microsoft (Outlook) calendar.
 * - busy(): the times the calendar is busy (its events, except ones marked free, cancelled or declined);
 * - create(): adds a booking as an event, without emailing anyone (Baba emails the customer itself);
 * - remove(): deletes a cancelled booking's event (already gone is fine).
 * Pure: the access token and fetch are passed in, so it's tested against fake calendars.
 * Google uses the calendar.events permission Baba already asks for; Microsoft uses Calendars.ReadWrite.
 */

import { zonedToUtc } from "@/lib/schedule";
import type { Span } from "./slots";

export class CalendarError extends Error {}

export type CalendarEvent = { title: string; details: string; start: number; end: number; timeZone: string };
export type CalendarApi = {
  busy(from: number, to: number, timeZone: string): Promise<Span[]>;
  create(event: CalendarEvent): Promise<string>;
  remove(eventId: string): Promise<void>;
};

const GOOGLE = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const GRAPH = "https://graph.microsoft.com/v1.0/me";
/** Pages of events read at most (250 Google / 200 Microsoft events each). */
const MAX_PAGES = 4;

type Fetch = typeof fetch;

export function createCalendarApi(provider: "google" | "microsoft", token: string, deps: { fetch?: Fetch } = {}): CalendarApi {
  const doFetch = deps.fetch ?? fetch;
  const name = provider === "google" ? "Google" : "Microsoft";

  async function call(url: string, init: RequestInit = {}, okMissing = false) {
    let res: Response;
    try {
      res = await doFetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers as Record<string, string>) },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new CalendarError(`${name} Calendar didn't answer. Try again in a minute.`);
    }
    if (okMissing && (res.status === 404 || res.status === 410)) return null;
    if (res.status === 204) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } | string };
    if (!res.ok) {
      const message = typeof body.error === "string" ? body.error : (body.error?.message ?? `error ${res.status}`);
      if (res.status === 401) throw new CalendarError(`The ${name} sign-in has expired. Reconnect ${name} on Baba's Integrations page.`);
      if (res.status === 403 && /scope|permission|insufficient|denied/i.test(message)) {
        throw new CalendarError(`Baba doesn't have permission to use this ${name} calendar. Reconnect ${name} on Baba's Integrations page and allow calendar access.`);
      }
      throw new CalendarError(`${name} Calendar said: ${message.slice(0, 200)}`);
    }
    return body as Record<string, unknown>;
  }

  if (provider === "google") {
    type GoogleTime = { dateTime?: string; date?: string };
    type GoogleEvent = { id: string; status?: string; transparency?: string; attendees?: { self?: boolean; responseStatus?: string }[]; start: GoogleTime; end: GoogleTime };
    const when = (t: GoogleTime, timeZone: string) => {
      if (t.dateTime) return Date.parse(t.dateTime);
      const [y, m, d] = (t.date ?? "").split("-").map(Number);
      return zonedToUtc(y, m, d, 0, 0, timeZone);
    };
    return {
      async busy(from, to, timeZone) {
        const out: Span[] = [];
        let pageToken = "";
        for (let page = 0; page < MAX_PAGES; page++) {
          const params = new URLSearchParams({
            timeMin: new Date(from).toISOString(),
            timeMax: new Date(to).toISOString(),
            singleEvents: "true",
            orderBy: "startTime",
            maxResults: "250",
          });
          if (pageToken) params.set("pageToken", pageToken);
          const data = (await call(`${GOOGLE}?${params}`)) as { items?: GoogleEvent[]; nextPageToken?: string };
          for (const e of data.items ?? []) {
            if (e.status === "cancelled" || e.transparency === "transparent") continue;
            if (e.attendees?.some((a) => a.self && a.responseStatus === "declined")) continue;
            const start = when(e.start, timeZone);
            const end = when(e.end, timeZone);
            if (Number.isFinite(start) && Number.isFinite(end)) out.push({ id: e.id, start, end });
          }
          if (!data.nextPageToken) break;
          pageToken = data.nextPageToken;
        }
        return out;
      },
      async create(event) {
        const data = (await call(`${GOOGLE}?sendUpdates=none`, {
          method: "POST",
          body: JSON.stringify({
            summary: event.title,
            description: event.details,
            start: { dateTime: new Date(event.start).toISOString(), timeZone: event.timeZone },
            end: { dateTime: new Date(event.end).toISOString(), timeZone: event.timeZone },
          }),
        })) as { id: string };
        return data.id;
      },
      async remove(eventId) {
        await call(`${GOOGLE}/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: "DELETE" }, true);
      },
    };
  }

  type GraphEvent = { id: string; showAs?: string; isCancelled?: boolean; start: { dateTime: string }; end: { dateTime: string } };
  // Graph returns UTC times without a "Z" when asked for UTC
  const utc = (dateTime: string) => Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(dateTime) ? dateTime : `${dateTime}Z`);
  const graphTime = (ms: number) => new Date(ms).toISOString().replace("Z", "");
  return {
    async busy(from, to) {
      const out: Span[] = [];
      const params = new URLSearchParams({
        startDateTime: new Date(from).toISOString(),
        endDateTime: new Date(to).toISOString(),
        $top: "200",
        $select: "showAs,start,end,isCancelled",
      });
      let url = `${GRAPH}/calendarView?${params}`;
      for (let page = 0; page < MAX_PAGES && url; page++) {
        const data = (await call(url, { headers: { Prefer: 'outlook.timezone="UTC"' } })) as { value?: GraphEvent[]; "@odata.nextLink"?: string };
        for (const e of data.value ?? []) {
          if (e.isCancelled || !["busy", "oof", "tentative"].includes(e.showAs ?? "busy")) continue;
          out.push({ id: e.id, start: utc(e.start.dateTime), end: utc(e.end.dateTime) });
        }
        url = data["@odata.nextLink"]?.startsWith(`${GRAPH}/`) ? data["@odata.nextLink"] : "";
      }
      return out;
    },
    async create(event) {
      const data = (await call(`${GRAPH}/events`, {
        method: "POST",
        body: JSON.stringify({
          subject: event.title,
          body: { contentType: "Text", content: event.details },
          start: { dateTime: graphTime(event.start), timeZone: "UTC" },
          end: { dateTime: graphTime(event.end), timeZone: "UTC" },
          showAs: "busy",
        }),
      })) as { id: string };
      return data.id;
    },
    async remove(eventId) {
      await call(`${GRAPH}/events/${encodeURIComponent(eventId)}`, { method: "DELETE" }, true);
    },
  };
}
