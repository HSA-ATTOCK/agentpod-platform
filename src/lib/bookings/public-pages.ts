import "server-only";
import { bodyTooLarge, clientIp, rateLimitedShared, readBodyForm } from "@/lib/rate-limit";
import { availability, bookingByToken, cancelByToken, createBooking, loadBookingPage, startedMessage, unavailable, whenLabel, type BookingDeps, type LoadedPage } from "./bookings";
import { bookingDocument, cancelConfirmHtml, detailsHtml, doneHtml, htmlResponse, messageHtml, servicesHtml, timesHtml, type DetailValues } from "./page-html";
import type { BookingService } from "./rules";
import { addDays, localDate } from "./slots";

/**
 * The pages behind /book/<slug> (src/app/book/[slug]/route.ts) and /book/<slug>/cancel: what a customer sees
 * after pressing "Book" on a website Baba built. Kept here, apart from the route files, so tests can run them
 * with a fake calendar and email (tests/unit/bookings-server.test.ts).
 *
 * Like website forms, these keep working while Baba is in maintenance mode: they're the businesses' own
 * websites. Limits per visitor's address stop anyone flooding a page or the business's calendar.
 */

const WEEK = 7;
const VIEWS_PER_ADDRESS = 60; // page views per address per 10 minutes
const VIEWS_PER_PAGE = 600; // page views per booking page per 10 minutes (each can read the calendar)
const SENDS_PER_ADDRESS = 8; // booking forms sent per address per 10 minutes
const SENDS_PER_PAGE = 100; // booking forms sent per booking page per hour
const CANCELS_PER_ADDRESS = 20; // cancel pages opened or sent per address per 10 minutes
const TEN_MINUTES = 10 * 60_000;
const BOOKING_BODY = 20_000; // bytes in a booking form at most
const CANCEL_BODY = 4_000; // bytes in the cancel button's form at most

type Context = { business: string; base: string };

const show = (ctx: Context, title: string, body: string, status = 200, extra: Record<string, string> = {}) =>
  htmlResponse(bookingDocument({ business: ctx.business, title, body }), status, extra);

const notFound = (base: string, message = "This booking page isn't available.") =>
  show({ business: "Online booking", base }, "Not available", messageHtml({ title: "Not available", message }), 404);

async function tooMany(keys: [string, number, number][], ctx: Context) {
  for (const [key, max, windowMs] of keys) {
    const wait = await rateLimitedShared(key, max, windowMs);
    if (wait) {
      return show(ctx, "Please wait", messageHtml({ title: "Too many tries", message: "Too many requests came from your connection. Please try again in a few minutes." }), 429, {
        "Retry-After": String(wait),
      });
    }
  }
  return null;
}

const contextOf = (loaded: LoadedPage, slug: string): Context => ({ business: loaded.site.name, base: `/book/${slug}` });

const validStart = (value: string | null | undefined) => (value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value)) ? value : null);

/** The week of free times starting on `from` (a local date), or a message if none can be shown. */
async function weekPage(loaded: LoadedPage, ctx: Context, service: BookingService, from: string | null, deps: BookingDeps, error?: string, status = 200) {
  const s = loaded.settings;
  const today = localDate((deps.now ?? Date.now)(), s.timeZone);
  const last = addDays(today, s.maxDaysAhead);
  const first = from && /^\d{4}-\d{2}-\d{2}$/.test(from) && from > today && from <= last ? from : today;
  const result = await availability(loaded, service.id, first, WEEK, deps);
  if (!result.ok) return show(ctx, "Book online", messageHtml({ title: "Can't book online right now", message: result.message }));
  const earlier = addDays(first, -WEEK);
  const later = addDays(first, WEEK);
  return show(
    ctx,
    "Pick a time",
    timesHtml({
      base: ctx.base,
      service,
      days: result.days,
      timeZone: s.timeZone,
      prevFrom: first > today ? (earlier > today ? earlier : today) : null,
      nextFrom: later <= last ? later : null,
      otherServices: s.services.length > 1,
      error,
    }),
    status,
  );
}

function detailsPage(loaded: LoadedPage, ctx: Context, service: BookingService, start: string, values?: DetailValues, error?: string, status = 200) {
  const s = loaded.settings;
  return show(ctx, "Your details", detailsHtml({ base: ctx.base, service, when: whenLabel(s, Date.parse(start)), start, timeZone: s.timeZone, values, error }), status);
}

const servicesPage = (loaded: LoadedPage, ctx: Context, notice?: string, status = 200) =>
  show(ctx, "Book online", servicesHtml({ base: ctx.base, services: loaded.settings.services, notice }), status);

/** GET /book/<slug>: the services, then a week of times (?service=), then the details form (?service=&start=). */
export async function bookingPageGet(request: Request, slug: string, deps: BookingDeps = {}): Promise<Response> {
  const base = `/book/${slug}`;
  const ip = clientIp(request);
  const limited = await tooMany(
    [
      [`book-view:${ip}`, VIEWS_PER_ADDRESS, TEN_MINUTES],
      [`book-view:${slug.slice(0, 60)}`, VIEWS_PER_PAGE, TEN_MINUTES],
    ],
    { business: "Online booking", base },
  );
  if (limited) return limited;
  const loaded = await loadBookingPage(slug);
  if (!loaded) return notFound(base);
  const ctx = contextOf(loaded, slug);
  const s = loaded.settings;
  if (!s.enabled || !s.services.length) return show(ctx, "Book online", messageHtml({ title: "Can't book online right now", message: unavailable(loaded) }));

  const url = new URL(request.url);
  const serviceId = url.searchParams.get("service") ?? (s.services.length === 1 ? s.services[0].id : null);
  if (!serviceId) return servicesPage(loaded, ctx);
  const service = s.services.find((x) => x.id === serviceId);
  if (!service) return servicesPage(loaded, ctx, "That service isn't offered. Please pick one below.", 404);
  const start = validStart(url.searchParams.get("start"));
  if (start) return detailsPage(loaded, ctx, service, start);
  return weekPage(loaded, ctx, service, url.searchParams.get("from"), deps);
}

/** The form's text fields: "too large" over `max` bytes (counted while reading, chunked or not); null when it isn't a form. */
async function formFields(request: Request, max: number): Promise<Record<string, string> | "too large" | null> {
  try {
    const form = await readBodyForm(request, max);
    if (!form) return "too large";
    const fields: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string" && key.length <= 40) fields[key] = value.slice(0, 2000);
    }
    return fields;
  } catch {
    return null;
  }
}

/** POST /book/<slug>: books the time from the details form. */
export async function bookingPagePost(request: Request, slug: string, deps: BookingDeps = {}): Promise<Response> {
  const base = `/book/${slug}`;
  if (!/^[a-z0-9]{16,40}$/.test(slug)) return notFound(base);
  const plain = { business: "Online booking", base };
  const tooLarge = () => show(plain, "Too large", messageHtml({ title: "Too large", message: "That was too much to send. Please shorten your note." }), 413);
  if (bodyTooLarge(request, BOOKING_BODY)) return tooLarge();
  const ip = clientIp(request);
  const limited = await tooMany(
    [
      [`book:${slug}:${ip}`, SENDS_PER_ADDRESS, TEN_MINUTES],
      [`book:${slug}`, SENDS_PER_PAGE, 60 * 60_000],
    ],
    plain,
  );
  if (limited) return limited;
  const form = await formFields(request, BOOKING_BODY);
  if (form === "too large") return tooLarge();
  if (!form) return show(plain, "Something went wrong", messageHtml({ title: "Something went wrong", message: "That didn't work. Please go back and try again." }), 400);

  const result = await createBooking(slug, form, deps);
  if (result.ok) {
    return show({ business: result.business, base }, "You're booked", doneHtml({ reference: result.reference, service: result.service, when: result.when, email: result.email, note: result.note }));
  }
  // Bots that filled in the hidden field are thanked and nothing is booked
  if (result.reason === "spam") return show(plain, "Thank you", messageHtml({ title: "Thank you", message: "Thank you." }));
  const loaded = await loadBookingPage(slug);
  if (!loaded) return notFound(base);
  const ctx = contextOf(loaded, slug);
  if (result.reason === "closed") return show(ctx, "Book online", messageHtml({ title: "Can't book online right now", message: result.message }), 404);
  if (result.reason === "limit") return show(ctx, "Book online", messageHtml({ title: "Too many bookings", message: result.message }), 429);
  if (result.reason === "calendar") return show(ctx, "Book online", messageHtml({ title: "Can't book online right now", message: result.message }), 503);

  const service = loaded.settings.services.find((x) => x.id === form.service);
  const start = validStart(form.start);
  if (!service) return servicesPage(loaded, ctx, result.message, 400);
  if (result.reason === "taken" || !start) {
    const day = start ? localDate(Date.parse(start), loaded.settings.timeZone) : null;
    return weekPage(loaded, ctx, service, day, deps, result.message, result.reason === "taken" ? 409 : 400);
  }
  return detailsPage(loaded, ctx, service, start, { name: form.name, email: form.email, phone: form.phone, note: form.note }, result.message, 400);
}

/** GET /book/<slug>/cancel?token=: asks whether to cancel (opening the link never cancels anything). */
export async function cancelPageGet(request: Request, slug: string, deps: BookingDeps = {}): Promise<Response> {
  const base = `/book/${slug}`;
  const limited = await tooMany([[`book-cancel:${clientIp(request)}`, CANCELS_PER_ADDRESS, TEN_MINUTES]], { business: "Online booking", base });
  if (limited) return limited;
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const found = await bookingByToken(slug, token);
  if (!found) return notFound(base, "This cancel link isn't valid. Please check it's the whole link from your email.");
  const { booking, loaded, when } = found;
  const ctx = contextOf(loaded, slug);
  if (booking.status !== "confirmed") {
    return show(ctx, "Cancel a booking", messageHtml({ title: "Already cancelled", message: "This booking is already cancelled.", link: { href: base, text: "Book another time" } }));
  }
  if ((deps.now ?? Date.now)() >= Date.parse(booking.starts_at)) {
    return show(ctx, "Cancel a booking", messageHtml({ title: "Can't cancel online", message: startedMessage(loaded) }), 409);
  }
  return show(ctx, "Cancel a booking", cancelConfirmHtml({ action: `${base}/cancel`, token, service: booking.service_name, when, reference: booking.reference }));
}

/** POST /book/<slug>/cancel: the customer pressed "Yes, cancel it". */
export async function cancelPagePost(request: Request, slug: string, deps: BookingDeps = {}): Promise<Response> {
  const base = `/book/${slug}`;
  const plain = { business: "Online booking", base };
  if (bodyTooLarge(request, CANCEL_BODY)) return notFound(base);
  const limited = await tooMany([[`book-cancel:${clientIp(request)}`, CANCELS_PER_ADDRESS, TEN_MINUTES]], plain);
  if (limited) return limited;
  const form = await formFields(request, CANCEL_BODY);
  if (form === "too large") return notFound(base);
  const result = await cancelByToken(slug, form?.token ?? "", deps);
  if (result.ok) {
    return show({ business: result.business, base }, "Booking cancelled", messageHtml({
      title: "Booking cancelled",
      message: `Your ${result.service} booking on ${result.when} is cancelled. We've emailed you to confirm.`,
      link: { href: base, text: "Book another time" },
    }));
  }
  if (result.reason === "missing") return notFound(base, result.message);
  const loaded = await loadBookingPage(slug);
  const ctx = loaded ? contextOf(loaded, slug) : plain;
  return show(ctx, "Cancel a booking", messageHtml({ title: result.reason === "already" ? "Already cancelled" : "Can't cancel online", message: result.message }), result.reason === "past" ? 409 : 200);
}
