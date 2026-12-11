import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { routes } from "@/config/routes";
import { sendEmail, type Email } from "@/lib/email/mailer";
import { babaNoticeEmail, bookingCancelledEmail, bookingConfirmationEmail } from "@/lib/email/templates";
import { googleAccessToken } from "@/lib/integrations/google/oauth";
import { oauthAccessToken } from "@/lib/integrations/oauth-apps";
import { serverOrigin } from "@/lib/origin";
import { audit, notifyInApp } from "@/lib/platform/account";
import { BOOKING_URL_TOKEN } from "@/lib/sites/placeholders";
import { newReference } from "@/lib/sites/submission-format";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { createCalendarApi, type CalendarApi } from "./calendar-api";
import { describeBookingSettings, parseBookingSetup, serviceLine, type BookingService, type BookingSettings } from "./rules";
import { addDays, dayLabel, daySlots, findSlot, localDate, timeLabel, type Span } from "./slots";

/**
 * Online booking for websites Baba builds. Customers book on Baba's own address (/book/<site slug>, see
 * src/app/book); the website's "Book" buttons link there (__BABA_BOOKING_URL__). This file:
 * - loads a site's booking page and works out the free times (opening hours, minus the business calendar's
 *   busy times and other bookings);
 * - books a time: everything is checked again at that moment, then the database's book_slot makes the booking
 *   (it refuses when there's no room left, even if two people press "Book" together); the booking is added to
 *   the calendar, the customer gets a confirmation email with a cancel link, owners and admins are told;
 * - cancels (by the customer from the email link, or by the business through Baba);
 * - runs Baba's booking tools.
 * A calendar that can't be read stops online booking (rather than risk clashes) and tells the managers.
 */

const MIN = 60_000;
const DAY = 86_400_000;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const PHONE = /^[+\d][\d ()-.]{5,39}$/;
/** Bookings one email address can make on one page in 24 hours. */
/** A second press of Confirm within this long gets the first booking back. */
const REPEAT_WINDOW = 10 * 60_000;
const PER_EMAIL_PER_DAY = 3;
/** Emails to the managers about new bookings per website per hour (the rest still notify in Baba). */
const MANAGER_EMAILS_PER_HOUR = 20;
const CALENDAR_WARNING_EVERY = 6 * 3_600_000;

export type BookingDeps = {
  now?: () => number;
  sendEmail?: (email: Email) => Promise<boolean>;
  /** The business calendar (Google or Microsoft account), or null when it isn't connected. */
  calendar?: (provider: "google" | "microsoft", account: string | null, workspaceId: string) => Promise<CalendarApi | null>;
};

type PageRow = {
  id: string;
  workspace_id: string;
  site_id: string;
  enabled: boolean;
  time_zone: string;
  services: Json;
  hours: Json;
  closed_dates: Json;
  min_notice_minutes: number;
  max_days_ahead: number;
  buffer_minutes: number;
  step_minutes: number;
  capacity: number;
  clock: string;
  calendar_provider: string | null;
  calendar_account: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  confirmation_note: string | null;
  calendar_warned_at: string | null;
};

export type BookingRow = {
  id: string;
  workspace_id: string;
  site_id: string;
  page_id: string;
  reference: string;
  service_name: string;
  service_minutes: number;
  starts_at: string;
  ends_at: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  note: string | null;
  status: "confirmed" | "cancelled";
  cancelled_by: "customer" | "business" | null;
  calendar_event_id: string | null;
  calendar_provider: string | null;
  calendar_account: string | null;
  calendar_error: string | null;
  created_at: string;
};

type Site = { id: string; workspace_id: string; name: string; slug: string; status: string };
export type LoadedPage = { site: Site; pageId: string; settings: BookingSettings; warnedAt: string | null };

const db = () => getSupabaseAdmin();
const table = <T extends "booking_pages" | "bookings">(name: T) => db().from(name);

/** The address customers book at. */
export const bookingUrl = (slug: string) => `${serverOrigin()}/book/${slug}`;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function settingsOf(row: PageRow): BookingSettings {
  return {
    enabled: row.enabled,
    timeZone: row.time_zone,
    services: (Array.isArray(row.services) ? row.services : []) as unknown as BookingService[],
    hours: (row.hours && typeof row.hours === "object" && !Array.isArray(row.hours) ? row.hours : {}) as BookingSettings["hours"],
    closedDates: (Array.isArray(row.closed_dates) ? row.closed_dates : []) as string[],
    minNoticeMinutes: row.min_notice_minutes,
    maxDaysAhead: row.max_days_ahead,
    bufferMinutes: row.buffer_minutes,
    stepMinutes: row.step_minutes,
    capacity: row.capacity,
    clock: row.clock === "12h" ? "12h" : "24h",
    calendarProvider: row.calendar_provider === "google" || row.calendar_provider === "microsoft" ? row.calendar_provider : null,
    calendarAccount: row.calendar_account,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    confirmationNote: row.confirmation_note,
  };
}

function rowOf(s: BookingSettings) {
  return {
    enabled: s.enabled,
    time_zone: s.timeZone,
    services: s.services as unknown as Json,
    hours: s.hours as unknown as Json,
    closed_dates: s.closedDates as unknown as Json,
    min_notice_minutes: s.minNoticeMinutes,
    max_days_ahead: s.maxDaysAhead,
    buffer_minutes: s.bufferMinutes,
    step_minutes: s.stepMinutes,
    capacity: s.capacity,
    clock: s.clock,
    calendar_provider: s.calendarProvider,
    calendar_account: s.calendarAccount,
    contact_email: s.contactEmail,
    contact_phone: s.contactPhone,
    confirmation_note: s.confirmationNote,
  };
}

/** A website's booking page by the site's public slug (null: no such site, the site is disabled, or no booking page). */
export async function loadBookingPage(slug: string): Promise<LoadedPage | null> {
  if (!/^[a-z0-9]{16,40}$/.test(slug)) return null;
  const { data: site } = await db().from("sites").select("id, workspace_id, name, slug, status").eq("slug", slug).maybeSingle();
  if (!site || site.status === "disabled") return null;
  const { data: page } = (await table("booking_pages").select("*").eq("site_id", site.id).maybeSingle()) as { data: PageRow | null };
  if (!page) return null;
  return { site: site as Site, pageId: page.id, settings: settingsOf(page), warnedAt: page.calendar_warned_at };
}

async function defaultCalendar(provider: "google" | "microsoft", account: string | null, workspaceId: string): Promise<CalendarApi | null> {
  if (provider === "google") {
    const auth = await googleAccessToken(workspaceId, account ?? undefined);
    return auth ? createCalendarApi("google", auth.token) : null;
  }
  const auth = await oauthAccessToken(workspaceId, "microsoft", account ?? undefined);
  return auth ? createCalendarApi("microsoft", auth.token) : null;
}

const providerName = (p: "google" | "microsoft") => (p === "google" ? "Google" : "Microsoft");

/** The calendar's busy times, or a plain-words reason it can't be read. No calendar: nothing busy. */
async function calendarBusy(loaded: LoadedPage, from: number, to: number, deps: BookingDeps): Promise<Span[] | { error: string }> {
  const s = loaded.settings;
  if (!s.calendarProvider) return [];
  try {
    const api = await (deps.calendar ?? defaultCalendar)(s.calendarProvider, s.calendarAccount, loaded.site.workspace_id);
    if (!api) return { error: `${providerName(s.calendarProvider)} isn't connected any more. Reconnect ${providerName(s.calendarProvider)} on Baba's Integrations page.` };
    return await api.busy(from, to, s.timeZone);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The calendar couldn't be read." };
  }
}

/** Confirmed bookings on the page around a time span, and the calendar events Baba made for them. */
async function bookedAround(pageId: string, from: number, to: number) {
  const { data } = (await table("bookings")
    .select("starts_at, ends_at, calendar_event_id")
    .eq("page_id", pageId)
    .eq("status", "confirmed")
    .lt("starts_at", new Date(to).toISOString())
    .gt("ends_at", new Date(from).toISOString())) as { data: { starts_at: string; ends_at: string; calendar_event_id: string | null }[] | null };
  const rows = data ?? [];
  return {
    booked: rows.map((r) => ({ start: Date.parse(r.starts_at), end: Date.parse(r.ends_at) })),
    ownEventIds: rows.map((r) => r.calendar_event_id).filter((id): id is string => Boolean(id)),
  };
}

async function managers(workspaceId: string) {
  const { data } = await db().from("workspace_members").select("user_id").eq("workspace_id", workspaceId).in("role", ["owner", "admin"]);
  return (data ?? []).map((m) => m.user_id);
}

/** Tells owners and admins (bell and phone), and optionally by email. */
async function tellManagers(site: Site, title: string, body: string, email: boolean, deps: BookingDeps) {
  const ids = await managers(site.workspace_id);
  const link = `${routes.sites}/${site.id}`;
  await notifyInApp(ids.map((userId) => ({ userId, workspaceId: site.workspace_id, kind: "info" as const, title, body, link })));
  if (!email || !ids.length) return;
  const { data: people } = await db().from("profiles").select("email").in("id", ids);
  const send = deps.sendEmail ?? sendEmail;
  await Promise.all((people ?? []).filter((p) => p.email).map((p) => send(babaNoticeEmail({ to: p.email!, title, message: body, url: `${serverOrigin()}${link}` }))));
}

/** The calendar couldn't be read: online booking is paused; tell the managers (at most every 6 hours). */
async function warnCalendar(loaded: LoadedPage, error: string, deps: BookingDeps) {
  const now = (deps.now ?? Date.now)();
  if (loaded.warnedAt && now - Date.parse(loaded.warnedAt) < CALENDAR_WARNING_EVERY) return;
  loaded.warnedAt = new Date(now).toISOString();
  await table("booking_pages").update({ calendar_warned_at: loaded.warnedAt }).eq("id", loaded.pageId);
  await tellManagers(
    loaded.site,
    `Online booking paused: the calendar can't be read`,
    `${loaded.site.name}: ${error} Until then, customers can't book online (they're asked to get in touch instead).`,
    true,
    deps,
  );
}

const contactLine = (s: BookingSettings) => (s.contactPhone ? `call ${s.contactPhone}` : s.contactEmail ? `email ${s.contactEmail}` : "get in touch");
/** What customers see when they can't book online right now (switched off, or the calendar can't be read). */
export const unavailable = (loaded: LoadedPage) => `${loaded.site.name} can't take bookings online right now. Please ${contactLine(loaded.settings)} to book.`;

export type DayTimes = { date: string; label: string; slots: { start: number; label: string }[] };

/** Free times for a service over `days` days from `fromDate` (the business's local dates). */
export async function availability(
  loaded: LoadedPage,
  serviceId: string,
  fromDate: string,
  days: number,
  deps: BookingDeps = {},
): Promise<{ ok: true; service: BookingService; days: DayTimes[] } | { ok: false; message: string }> {
  const s = loaded.settings;
  const service = s.services.find((x) => x.id === serviceId);
  if (!service) return { ok: false, message: "That service isn't offered." };
  if (!s.enabled) return { ok: false, message: unavailable(loaded) };
  const now = (deps.now ?? Date.now)();
  const today = localDate(now, s.timeZone);
  const first = /^\d{4}-\d{2}-\d{2}$/.test(fromDate) && fromDate > today ? fromDate : today;
  const dates = Array.from({ length: Math.min(14, Math.max(1, days)) }, (_, i) => addDays(first, i));
  // Wide enough for any time zone and the gap between bookings
  const from = Date.parse(`${dates[0]}T00:00:00Z`) - DAY - s.bufferMinutes * MIN;
  const to = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) + 2 * DAY + s.bufferMinutes * MIN;
  const busy = await calendarBusy(loaded, from, to, deps);
  if (!Array.isArray(busy)) {
    await warnCalendar(loaded, busy.error, deps);
    return { ok: false, message: unavailable(loaded) };
  }
  const { booked, ownEventIds } = await bookedAround(loaded.pageId, from, to);
  return {
    ok: true,
    service,
    days: dates.map((date) => ({
      date,
      label: dayLabel(date),
      slots: daySlots(s, service.minutes, date, { now, busy, booked, ownEventIds }).map((slot) => ({ start: slot.start, label: timeLabel(slot.start, s.timeZone, s.clock) })),
    })),
  };
}

/** "Mon 11 Jan 2027, 09:00" in the business's time zone. */
export function whenLabel(s: BookingSettings, start: number) {
  const date = localDate(start, s.timeZone);
  return `${dayLabel(date)} ${date.slice(0, 4)}, ${timeLabel(start, s.timeZone, s.clock)}`;
}

/** For customers, who may be elsewhere: "Mon 11 Jan 2027, 09:00 (Europe/London time)". */
export function customerWhen(s: BookingSettings, start: number) {
  return `${whenLabel(s, start)} (${s.timeZone.replace(/_/g, " ")} time)`;
}

export type BookingResult =
  | { ok: true; reference: string; service: string; when: string; business: string; note: string | null; email: string }
  | { ok: false; reason: "invalid" | "taken" | "closed" | "limit" | "calendar" | "spam"; message: string };

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Books a time on a website's booking page (from the customer's form). */
export async function createBooking(slug: string, form: Record<string, string | undefined>, deps: BookingDeps = {}): Promise<BookingResult> {
  // Bots fill in the hidden field: nothing is booked
  if (form._gotcha) return { ok: false, reason: "spam", message: "Thanks." };
  const loaded = await loadBookingPage(slug);
  if (!loaded || !loaded.settings.enabled) return { ok: false, reason: "closed", message: "Online booking isn't open on this website." };
  const s = loaded.settings;
  const service = s.services.find((x) => x.id === form.service);
  if (!service) return { ok: false, reason: "invalid", message: "Please pick a service." };
  const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(form.start ?? "") ? Date.parse(form.start!) : Number.NaN;
  if (!Number.isFinite(start)) return { ok: false, reason: "invalid", message: "Please pick a time." };
  const name = clean(form.name, 100);
  if (!name) return { ok: false, reason: "invalid", message: "Please enter your name." };
  const email = clean(form.email, 200).toLowerCase();
  if (!EMAIL.test(email)) return { ok: false, reason: "invalid", message: "Please enter a valid email address." };
  const phone = clean(form.phone, 40);
  if (phone && !PHONE.test(phone)) return { ok: false, reason: "invalid", message: "Please enter a valid phone number, or leave it empty." };
  const note = typeof form.note === "string" ? form.note.trim().slice(0, 1000) : "";

  // Pressed twice, or the page refreshed: the booking just made (only for a few minutes, so this can't be
  // used later to find out who booked when)
  const { data: same } = (await table("bookings")
    .select("reference")
    .eq("page_id", loaded.pageId)
    .eq("customer_email", email)
    .eq("service_name", service.name)
    .eq("starts_at", new Date(start).toISOString())
    .eq("status", "confirmed")
    .gte("created_at", new Date(Date.now() - REPEAT_WINDOW).toISOString())
    .limit(1)) as { data: { reference: string }[] | null };
  if (same?.length) return { ok: true, reference: same[0].reference, service: service.name, when: customerWhen(s, start), business: loaded.site.name, note: s.confirmationNote, email };

  // Bookings are timed by the real clock (created_at is set by the database)
  const { count } = await table("bookings")
    .select("id", { count: "exact", head: true })
    .eq("page_id", loaded.pageId)
    .eq("customer_email", email)
    .gte("created_at", new Date(Date.now() - DAY).toISOString());
  if ((count ?? 0) >= PER_EMAIL_PER_DAY) {
    return { ok: false, reason: "limit", message: `You've already made ${PER_EMAIL_PER_DAY} bookings today. To book more, please ${contactLine(s)}.` };
  }

  // Checked again now: the time must still be one the page offers, free in the calendar, with room left
  const now = (deps.now ?? Date.now)();
  const end = start + service.minutes * MIN;
  const gap = s.bufferMinutes * MIN;
  const busy = await calendarBusy(loaded, start - gap - DAY, end + gap + DAY, deps);
  if (!Array.isArray(busy)) {
    await warnCalendar(loaded, busy.error, deps);
    return { ok: false, reason: "calendar", message: unavailable(loaded) };
  }
  const { booked, ownEventIds } = await bookedAround(loaded.pageId, start - gap - DAY, end + gap + DAY);
  const taken = { ok: false as const, reason: "taken" as const, message: "Sorry, that time isn't available any more. Please pick another." };
  if (!findSlot(s, service.minutes, start, { now, busy, booked, ownEventIds })) return taken;

  const token = randomBytes(24).toString("base64url");
  const reference = newReference();
  const { data: bookingId, error } = await db().rpc("book_slot", {
    p_page_id: loaded.pageId,
    p_starts_at: new Date(start).toISOString(),
    p_ends_at: new Date(end).toISOString(),
    p_details: { reference, service_name: service.name, service_minutes: service.minutes, customer_name: name, customer_email: email, customer_phone: phone || null, note: note || null, cancel_token_hash: hashToken(token) },
  });
  if (error) {
    console.error("[bookings] couldn't save a booking:", error.message);
    return { ok: false, reason: "calendar", message: "Sorry, the booking couldn't be saved. Please try again in a moment." };
  }
  if (!bookingId) return taken;
  const id = String(bookingId);
  const when = whenLabel(s, start);

  // Into the business's calendar (the booking stands even if this fails)
  const contact = [email, phone].filter(Boolean).join(" · ");
  if (s.calendarProvider) {
    try {
      const api = await (deps.calendar ?? defaultCalendar)(s.calendarProvider, s.calendarAccount, loaded.site.workspace_id);
      if (!api) throw new Error(`${providerName(s.calendarProvider)} isn't connected any more.`);
      const eventId = await api.create({
        title: `${service.name}: ${name}`,
        details: [`Booked online on ${loaded.site.name} (reference ${reference}).`, `Email: ${email}`, ...(phone ? [`Phone: ${phone}`] : []), ...(note ? ["", `Note from the customer: ${note}`] : [])].join("\n"),
        start,
        end,
        timeZone: s.timeZone,
      });
      await table("bookings").update({ calendar_provider: s.calendarProvider, calendar_account: s.calendarAccount, calendar_event_id: eventId }).eq("id", id);
    } catch (e) {
      const why = (e instanceof Error ? e.message : "The calendar didn't answer.").slice(0, 300);
      await table("bookings").update({ calendar_provider: s.calendarProvider, calendar_error: why }).eq("id", id);
      await tellManagers(loaded.site, "A booking wasn't added to your calendar", `${service.name}, ${when}: ${name} (${contact}), ref ${reference}. The booking is confirmed, but ${why} Please add it to your calendar yourself.`, false, deps);
    }
  }

  const send = deps.sendEmail ?? sendEmail;
  const mail = bookingConfirmationEmail({
    to: email,
    business: loaded.site.name,
    service: service.name,
    when: customerWhen(s, start),
    reference,
    note: s.confirmationNote,
    cancelUrl: `${bookingUrl(slug)}/cancel?token=${token}`,
    contactPhone: s.contactPhone,
  });
  await send(s.contactEmail ? { ...mail, replyTo: s.contactEmail } : mail);

  const { count: lastHour } = await table("bookings").select("id", { count: "exact", head: true }).eq("site_id", loaded.site.id).gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
  await tellManagers(
    loaded.site,
    `New booking: ${service.name}, ${when} (ref ${reference})`,
    `${name} · ${contact}${note ? `\nNote: ${note}` : ""}`,
    (lastHour ?? 0) <= MANAGER_EMAILS_PER_HOUR,
    deps,
  );
  return { ok: true, reference, service: service.name, when: customerWhen(s, start), business: loaded.site.name, note: s.confirmationNote, email };
}

async function pageForBooking(pageId: string) {
  const { data: page } = (await table("booking_pages").select("*").eq("id", pageId).maybeSingle()) as { data: PageRow | null };
  if (!page) return null;
  const { data: site } = await db().from("sites").select("id, workspace_id, name, slug, status").eq("id", page.site_id).maybeSingle();
  if (!site) return null;
  return { site: site as Site, pageId: page.id, settings: settingsOf(page), warnedAt: page.calendar_warned_at } satisfies LoadedPage;
}

/** The booking a customer's cancel link points at, on its own website only. */
export async function bookingByToken(slug: string, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const { data: booking } = (await table("bookings").select("*").eq("cancel_token_hash", hashToken(token)).maybeSingle()) as { data: BookingRow | null };
  if (!booking) return null;
  const loaded = await pageForBooking(booking.page_id);
  if (!loaded || loaded.site.slug !== slug) return null;
  return { booking, loaded, when: customerWhen(loaded.settings, Date.parse(booking.starts_at)) };
}

/** Cancels a confirmed booking: frees the time, removes the calendar event, emails the customer, tells the managers. */
async function cancelBooking(booking: BookingRow, loaded: LoadedPage, by: "customer" | "business", reason: string | null, deps: BookingDeps) {
  const { data: changed } = (await table("bookings")
    .update({ status: "cancelled", cancelled_by: by, cancelled_at: new Date().toISOString() })
    .eq("id", booking.id)
    .eq("status", "confirmed")
    .select("id")) as { data: { id: string }[] | null };
  if (!changed?.length) return false;
  const s = loaded.settings;
  const provider = booking.calendar_provider;
  if (booking.calendar_event_id && (provider === "google" || provider === "microsoft")) {
    // From the calendar the event went into, even if the page now uses another one
    let problem: string | null = null;
    try {
      const api = await (deps.calendar ?? defaultCalendar)(provider, booking.calendar_account, loaded.site.workspace_id);
      if (api) await api.remove(booking.calendar_event_id);
      else problem = `${providerName(provider)} isn't connected any more.`;
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    if (problem) {
      // Left in the calendar, the event would keep the time busy for new customers
      console.error("[bookings] couldn't remove a calendar event:", problem);
      const at = whenLabel(s, Date.parse(booking.starts_at));
      await tellManagers(
        loaded.site,
        "Remove a cancelled booking from your calendar",
        `${booking.service_name}: ${booking.customer_name}, ${at} (ref ${booking.reference}) is cancelled, but Baba couldn't remove it from your ${providerName(provider)} calendar: ${problem.slice(0, 200)} Please delete the event yourself, or that time stays busy for new bookings.`,
        false,
        deps,
      );
    }
  }
  const when = whenLabel(s, Date.parse(booking.starts_at));
  const send = deps.sendEmail ?? sendEmail;
  const mail = bookingCancelledEmail({
    to: booking.customer_email,
    business: loaded.site.name,
    service: booking.service_name,
    when: customerWhen(s, Date.parse(booking.starts_at)),
    reference: booking.reference,
    byBusiness: by === "business",
    reason,
    bookUrl: bookingUrl(loaded.site.slug),
    contactPhone: s.contactPhone,
  });
  await send(s.contactEmail ? { ...mail, replyTo: s.contactEmail } : mail);
  if (by === "customer") {
    await tellManagers(loaded.site, `Booking cancelled by the customer: ${booking.service_name}, ${when}`, `${booking.customer_name} · ${booking.customer_email} (ref ${booking.reference}). The time is free again.`, true, deps);
  }
  return true;
}

/** A booking that has started can't be cancelled from the link. */
export const startedMessage = (loaded: LoadedPage) => `This booking has already started, so it can't be cancelled online. Please ${contactLine(loaded.settings)}.`;

/** The customer cancels from the link in their email. */
export async function cancelByToken(slug: string, token: string, deps: BookingDeps = {}): Promise<{ ok: true; when: string; service: string; business: string } | { ok: false; reason: "missing" | "already" | "past"; message: string }> {
  const found = await bookingByToken(slug, token);
  if (!found) return { ok: false, reason: "missing", message: "This cancel link isn't valid." };
  const { booking, loaded, when } = found;
  if (booking.status !== "confirmed") return { ok: false, reason: "already", message: "This booking is already cancelled." };
  if ((deps.now ?? Date.now)() >= Date.parse(booking.starts_at)) {
    return { ok: false, reason: "past", message: startedMessage(loaded) };
  }
  if (!(await cancelBooking(booking, loaded, "customer", null, deps))) return { ok: false, reason: "already", message: "This booking is already cancelled." };
  return { ok: true, when, service: booking.service_name, business: loaded.site.name };
}

// ---- The website's page in the app (owners and admins) ----

export type SiteBooking = {
  id: string;
  reference: string;
  startsAt: string;
  when: string;
  service: string;
  name: string;
  email: string;
  phone: string | null;
  note: string | null;
  calendarError: string | null;
};
export type SiteBookingsView = {
  url: string;
  enabled: boolean;
  timeZone: string;
  services: string[];
  calendar: string | null;
  calendarWarnedAt: string | null;
  upcoming: SiteBooking[];
};

/** A website's booking page and its upcoming bookings (null: no booking page, or not this workspace's website). */
export async function siteBookingsView(workspaceId: string, siteId: string, deps: BookingDeps = {}): Promise<SiteBookingsView | null> {
  const { data: page } = (await table("booking_pages").select("*").eq("site_id", siteId).eq("workspace_id", workspaceId).maybeSingle()) as { data: PageRow | null };
  if (!page) return null;
  const { data: site } = await db().from("sites").select("slug").eq("id", siteId).eq("workspace_id", workspaceId).maybeSingle();
  if (!site) return null;
  const s = settingsOf(page);
  const now = (deps.now ?? Date.now)();
  const { data } = (await table("bookings")
    .select("*")
    .eq("page_id", page.id)
    .eq("workspace_id", workspaceId)
    .eq("status", "confirmed")
    .gt("ends_at", new Date(now).toISOString())
    .order("starts_at", { ascending: true })
    .limit(200)) as { data: BookingRow[] | null };
  return {
    url: bookingUrl(site.slug),
    enabled: s.enabled,
    timeZone: s.timeZone,
    services: s.services.map(serviceLine),
    calendar: s.calendarProvider ? `${providerName(s.calendarProvider)} calendar${s.calendarAccount ? ` (${s.calendarAccount})` : ""}` : null,
    calendarWarnedAt: page.calendar_warned_at,
    upcoming: (data ?? []).map((b) => ({
      id: b.id,
      reference: b.reference,
      startsAt: b.starts_at,
      when: whenLabel(s, Date.parse(b.starts_at)),
      service: b.service_name,
      name: b.customer_name,
      email: b.customer_email,
      phone: b.customer_phone,
      note: b.note,
      calendarError: b.calendar_error,
    })),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The business cancels a booking from the website's page: the customer is emailed and the time is free again. */
export async function cancelSiteBooking(
  scope: { workspaceId: string; userId: string },
  siteId: string,
  bookingId: string,
  reason: string | null,
  deps: BookingDeps = {},
): Promise<{ ok: boolean; message: string }> {
  const missing = { ok: false, message: "That booking wasn't found on this website." };
  if (!UUID.test(bookingId) || !UUID.test(siteId)) return missing;
  const { data: booking } = (await table("bookings").select("*").eq("id", bookingId).eq("site_id", siteId).eq("workspace_id", scope.workspaceId).maybeSingle()) as { data: BookingRow | null };
  if (!booking) return missing;
  const loaded = await pageForBooking(booking.page_id);
  if (!loaded || loaded.site.workspace_id !== scope.workspaceId) return missing;
  if (booking.status !== "confirmed") return { ok: false, message: "This booking is already cancelled." };
  const why = (reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
  if (!(await cancelBooking(booking, loaded, "business", why, deps))) return { ok: false, message: "This booking is already cancelled." };
  await audit({ actorId: scope.userId, workspaceId: scope.workspaceId, action: "bookings.cancelled", targetType: "booking", targetId: booking.id, details: { reference: booking.reference } });
  const when = whenLabel(loaded.settings, Date.parse(booking.starts_at));
  return { ok: true, message: `Cancelled ${booking.customer_name}'s booking (${booking.service_name}, ${when}). They've been emailed and the time is free again.` };
}

/** Pauses or resumes online booking on a website (while paused, customers are asked to get in touch instead). */
export async function setBookingPageEnabled(scope: { workspaceId: string; userId: string }, siteId: string, enabled: boolean): Promise<{ ok: boolean; message: string }> {
  if (!UUID.test(siteId)) return { ok: false, message: "This website has no booking page." };
  const { data } = (await table("booking_pages").update({ enabled, calendar_warned_at: null }).eq("site_id", siteId).eq("workspace_id", scope.workspaceId).select("id")) as { data: { id: string }[] | null };
  if (!data?.length) return { ok: false, message: "This website has no booking page. Ask Baba in a chat to set up online booking." };
  await audit({ actorId: scope.userId, workspaceId: scope.workspaceId, action: enabled ? "bookings.resumed" : "bookings.paused", targetType: "site", targetId: siteId, details: {} });
  return { ok: true, message: enabled ? "Online booking is on again." : "Online booking is paused: customers are asked to get in touch instead." };
}

// ---- Baba's tools ----

type Input = Record<string, unknown>;
export type BookingScope = { workspaceId: string; userId: string; role: string; deps?: BookingDeps };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** The workspace's website named (or with this id); with no name, the only one with a booking page, or the only website. */
async function findSite(workspaceId: string, ref: string): Promise<Site | string> {
  const { data } = await db().from("sites").select("id, workspace_id, name, slug, status").eq("workspace_id", workspaceId).neq("status", "disabled").order("created_at", { ascending: false }).limit(200);
  const sites = (data ?? []) as Site[];
  if (!sites.length) return "This workspace has no websites yet. Build one first (the Website Builder), then set up online booking on it.";
  const wanted = ref.toLowerCase();
  if (wanted) {
    const hit = sites.find((s) => s.id === ref) ?? sites.find((s) => s.name.toLowerCase() === wanted) ?? sites.find((s) => s.name.toLowerCase().includes(wanted));
    if (hit) return hit;
    return `There's no website called "${ref}" in this workspace. Websites: ${sites.slice(0, 20).map((s) => s.name).join(", ")}.`;
  }
  if (sites.length === 1) return sites[0];
  const { data: pages } = (await table("booking_pages").select("site_id").eq("workspace_id", workspaceId)) as { data: { site_id: string }[] | null };
  const withPages = sites.filter((s) => (pages ?? []).some((p) => p.site_id === s.id));
  if (withPages.length === 1) return withPages[0];
  return `Which website? Give site as one of: ${sites.slice(0, 20).map((s) => s.name).join(", ")}.`;
}

async function currentSettings(siteId: string) {
  const { data } = (await table("booking_pages").select("*").eq("site_id", siteId).maybeSingle()) as { data: PageRow | null };
  return data ? settingsOf(data) : null;
}

const viewerRefusal = { text: "Viewers can't change bookings. Ask an owner, admin or member.", isError: true };

async function setupTool(input: Input, scope: BookingScope) {
  const site = await findSite(scope.workspaceId, str(input, "site"));
  if (typeof site === "string") return { text: site, isError: true };
  const current = await currentSettings(site.id);
  const parsed = parseBookingSetup(input, current);
  if ("error" in parsed) return { text: parsed.error, isError: true };
  const s = parsed.settings;
  // A calendar chosen now must be readable now (otherwise online booking would stay paused)
  if (s.calendarProvider && (s.calendarProvider !== current?.calendarProvider || s.calendarAccount !== current?.calendarAccount || !current?.enabled)) {
    const check = await calendarBusy({ site, pageId: "", settings: s, warnedAt: null }, Date.now(), Date.now() + DAY, scope.deps ?? {});
    if (!Array.isArray(check)) {
      return { text: `The ${providerName(s.calendarProvider)} calendar can't be used: ${check.error} If it isn't connected, call request_connection with service "${s.calendarProvider}" first, or set calendar to "none".`, isError: true };
    }
  }
  const { error } = await table("booking_pages").upsert({ workspace_id: scope.workspaceId, site_id: site.id, created_by: scope.userId, calendar_warned_at: null, ...rowOf(s) }, { onConflict: "site_id" });
  if (error) return { text: `The booking page couldn't be saved: ${error.message}.`, isError: true };
  await audit({ actorId: scope.userId, workspaceId: scope.workspaceId, action: current ? "bookings.updated" : "bookings.created", targetType: "site", targetId: site.id, details: { enabled: s.enabled, services: s.services.length } });
  return {
    text: `${describeBookingSettings(s, { siteName: site.name, url: bookingUrl(site.slug) })}\n\nSaved. On the website, every "Book" button links to ${BOOKING_URL_TOKEN} (Baba fills in this booking page's address when the site is published). A button for one service links straight to it: ${s.services.map((x) => `${x.name}: ${BOOKING_URL_TOKEN}?service=${x.id}`).join("; ")}. If the site was built with a booking request form, ask the Website Builder to change its "Book" buttons to that link and publish again.`,
    isError: false,
  };
}

async function listTool(input: Input, scope: BookingScope) {
  const { data: pages } = (await table("booking_pages").select("*").eq("workspace_id", scope.workspaceId)) as { data: PageRow[] | null };
  if (!pages?.length) return { text: "This workspace has no booking page yet. Use bookings_setup to open online booking on one of its websites.", isError: false };
  const siteRef = str(input, "site");
  let pageIds = pages.map((p) => p.id);
  if (siteRef) {
    const site = await findSite(scope.workspaceId, siteRef);
    if (typeof site === "string") return { text: site, isError: true };
    pageIds = pages.filter((p) => p.site_id === site.id).map((p) => p.id);
  }
  const now = (scope.deps?.now ?? Date.now)();
  const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  const fromDate = isDate(str(input, "from")) ? str(input, "from") : "";
  const toDate = isDate(str(input, "to")) ? str(input, "to") : "";
  // Wide enough for every time zone (UTC-12 to UTC+14); each booking's own date is checked below
  const HOUR = 3_600_000;
  const from = fromDate ? Date.parse(`${fromDate}T00:00:00Z`) - 15 * HOUR : now - 2 * HOUR;
  const to = toDate ? Date.parse(`${toDate}T00:00:00Z`) + DAY + 15 * HOUR : now + 366 * DAY;
  let query = table("bookings")
    .select("*")
    .eq("workspace_id", scope.workspaceId)
    .in("page_id", pageIds)
    .gte("starts_at", new Date(from).toISOString())
    .lt("starts_at", new Date(to).toISOString())
    .order("starts_at", { ascending: true })
    .limit(100);
  if (input.include_cancelled !== true) query = query.eq("status", "confirmed");
  const { data } = (await query) as { data: BookingRow[] | null };
  const byId = new Map(pages.map((p) => [p.id, settingsOf(p)]));
  // The dates asked for are the business's own dates, in each page's time zone
  const rows = (data ?? []).filter((b) => {
    const date = localDate(Date.parse(b.starts_at), byId.get(b.page_id)!.timeZone);
    return (!fromDate || date >= fromDate) && (!toDate || date <= toDate);
  });
  if (!rows.length) return { text: "No bookings in that time.", isError: false };
  const sites = new Map<string, string>();
  if (pages.length > 1) {
    const { data: siteRows } = await db().from("sites").select("id, name").in("id", pages.map((p) => p.site_id));
    for (const s of siteRows ?? []) sites.set(s.id, s.name);
  }
  const lines = rows.map((b) => {
    const s = byId.get(b.page_id)!;
    const start = Date.parse(b.starts_at);
    const date = localDate(start, s.timeZone);
    return [
      `- ${dayLabel(date)} ${timeLabel(start, s.timeZone, s.clock)} · ${b.service_name} · ${b.customer_name} · ${b.customer_email}${b.customer_phone ? ` · ${b.customer_phone}` : ""} · ref ${b.reference}`,
      sites.size ? ` · ${sites.get(b.site_id) ?? "website"}` : "",
      b.status === "cancelled" ? ` · cancelled${b.cancelled_by ? ` by the ${b.cancelled_by}` : ""}` : "",
      b.note ? `\n  Customer's note: ${b.note.replace(/\s+/g, " ").slice(0, 300)}` : "",
    ].join("");
  });
  const zones = [...new Set(pages.filter((p) => pageIds.includes(p.id)).map((p) => p.time_zone))].join(", ");
  return { text: `${rows.length} booking(s), times in ${zones}:\n${lines.join("\n")}`, isError: false };
}

async function freeTimesTool(input: Input, scope: BookingScope) {
  const site = await findSite(scope.workspaceId, str(input, "site"));
  if (typeof site === "string") return { text: site, isError: true };
  const { data: page } = (await table("booking_pages").select("*").eq("site_id", site.id).maybeSingle()) as { data: PageRow | null };
  if (!page) return { text: `${site.name} has no booking page yet. Use bookings_setup first.`, isError: true };
  const loaded: LoadedPage = { site, pageId: page.id, settings: settingsOf(page), warnedAt: page.calendar_warned_at };
  const wanted = str(input, "service").toLowerCase();
  const service = loaded.settings.services.find((s) => s.id === wanted || s.name.toLowerCase() === wanted) ?? (loaded.settings.services.length === 1 ? loaded.settings.services[0] : undefined);
  if (!service) return { text: `Which service? ${loaded.settings.services.map((s) => serviceLine(s)).join("; ")}.`, isError: true };
  const days = Math.min(7, Math.max(1, Number(input.days) || 1));
  const result = await availability(loaded, service.id, str(input, "date"), days, scope.deps ?? {});
  if (!result.ok) return { text: result.message, isError: true };
  const lines = result.days.map((d) => `- ${d.label}: ${d.slots.length ? d.slots.map((x) => x.label).join(", ") : "nothing free"}`);
  return { text: `Free times for ${service.name} (${service.minutes} min) at ${site.name}, in ${loaded.settings.timeZone}:\n${lines.join("\n")}\nCustomers book at ${bookingUrl(site.slug)}`, isError: false };
}

async function findBooking(workspaceId: string, reference: string) {
  const ref = reference.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(ref)) return null;
  const { data } = (await table("bookings").select("*").eq("workspace_id", workspaceId).eq("reference", ref).order("created_at", { ascending: false }).limit(1)) as { data: BookingRow[] | null };
  const booking = data?.[0];
  if (!booking) return null;
  const loaded = await pageForBooking(booking.page_id);
  return loaded && loaded.site.workspace_id === workspaceId ? { booking, loaded } : null;
}

async function cancelTool(input: Input, scope: BookingScope) {
  const found = await findBooking(scope.workspaceId, str(input, "reference"));
  if (!found) return { text: `No booking with reference "${str(input, "reference")}" in this workspace. Use bookings_list to find it.`, isError: true };
  const { booking, loaded } = found;
  const when = whenLabel(loaded.settings, Date.parse(booking.starts_at));
  if (booking.status !== "confirmed") return { text: `Booking ${booking.reference} (${booking.service_name}, ${when}) is already cancelled.`, isError: true };
  const reason = str(input, "reason").slice(0, 300) || null;
  if (!(await cancelBooking(booking, loaded, "business", reason, scope.deps ?? {}))) return { text: `Booking ${booking.reference} is already cancelled.`, isError: true };
  await audit({ actorId: scope.userId, workspaceId: scope.workspaceId, action: "bookings.cancelled", targetType: "booking", targetId: booking.id, details: { reference: booking.reference } });
  return { text: `Cancelled booking ${booking.reference}: ${booking.service_name}, ${when}, for ${booking.customer_name}. They were emailed${reason ? " with your reason" : ""} and a link to book again; the time is free again.`, isError: false };
}

/** Runs one of Baba's booking tools. */
export async function runBookingTool(name: string, input: Input, scope: BookingScope): Promise<{ text: string; isError: boolean }> {
  try {
    if ((name === "bookings_setup" || name === "bookings_cancel") && scope.role === "viewer") return viewerRefusal;
    switch (name) {
      case "bookings_setup":
        return await setupTool(input, scope);
      case "bookings_list":
        return await listTool(input, scope);
      case "bookings_free_times":
        return await freeTimesTool(input, scope);
      case "bookings_cancel":
        return await cancelTool(input, scope);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    return { text: error instanceof Error ? error.message : "That didn't work.", isError: true };
  }
}

/** What the approval card shows: exactly what customers will be offered, or exactly which booking is cancelled. */
export async function bookingApprovalText(name: string, input: Input, workspaceId: string) {
  if (name === "bookings_setup") {
    const site = await findSite(workspaceId, str(input, "site"));
    if (typeof site === "string") return `Set up online booking. (Can't be done as asked: ${site})`;
    const parsed = parseBookingSetup(input, await currentSettings(site.id));
    if ("error" in parsed) return `Set up online booking on ${site.name}. (Can't be done as asked: ${parsed.error})`;
    return `Customers will see this when they book:\n\n${describeBookingSettings(parsed.settings, { siteName: site.name, url: bookingUrl(site.slug) })}`;
  }
  if (name === "bookings_cancel") {
    const found = await findBooking(workspaceId, str(input, "reference"));
    if (!found) return `Cancel booking ${str(input, "reference")} (not found in this workspace).`;
    const { booking, loaded } = found;
    const reason = str(input, "reason");
    return `Cancel booking ${booking.reference}: ${booking.service_name}, ${whenLabel(loaded.settings, Date.parse(booking.starts_at))}, for ${booking.customer_name}.\n${booking.customer_name} (${booking.customer_email}) gets an email saying ${loaded.site.name} cancelled it${reason ? `, with the reason: "${reason}"` : ""}, and a link to book again. It's removed from the calendar and the time is free again.`;
  }
  return name;
}
