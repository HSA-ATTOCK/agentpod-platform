import "server-only";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { AdminContext } from "./admin";
import { audit } from "./account";
import { isMissingTable, warnMissingUpdateOnce } from "./db-updates";
import { aiState, dayBars, isNoticeLevel, overallStatus, uptimePercent, type ComponentState, type NoticeLevel, type StatusDay } from "./status-core";

/**
 * The public status page (/status) and its JSON (/api/status): how the database and AI work are
 * doing now, notices from platform administrators, planned maintenance and 30 days of history.
 * The server checks itself every 5 minutes (the built-in timer, or /api/cron/briefings) and keeps
 * one row a day per part. Nothing private is shown: no workspace names, errors or numbers of users.
 */

const CHECK_EVERY_MS = 5 * 60_000;
const SLOW_DATABASE_MS = 3_000;
const AI_WINDOW_MS = 30 * 60_000;
const HISTORY_DAYS = 30;
const CACHE_MS = 30_000;
const MIGRATION = "20270123090000_status_page.sql";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StatusError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type LiveComponent = { key: "app" | "database" | "ai"; name: string; state: ComponentState; note: string };

async function databaseState(): Promise<{ state: ComponentState; note: string }> {
  const started = Date.now();
  try {
    const { error } = await getSupabaseAdmin().from("platform_settings").select("id").eq("id", 1).maybeSingle();
    if (error) return { state: "outage", note: "The database isn't answering" };
  } catch {
    return { state: "outage", note: "The database isn't answering" };
  }
  return Date.now() - started > SLOW_DATABASE_MS ? { state: "degraded", note: "The database is answering slowly" } : { state: "operational", note: "Working normally" };
}

async function aiWork(now: number) {
  const { data, error } = await getSupabaseAdmin()
    .from("tasks")
    .select("status")
    .gte("started_at", new Date(now - AI_WINDOW_MS).toISOString())
    .in("status", ["succeeded", "failed"])
    .order("started_at", { ascending: false })
    .limit(200);
  if (error) return { state: "operational" as const, note: "Working normally" };
  return aiState((data ?? []).map((t) => t.status));
}

/** Each part of Baba now. The app itself is working if this runs at all. */
export async function liveComponents(now = Date.now()): Promise<LiveComponent[]> {
  const [database, ai] = await Promise.all([databaseState(), aiWork(now).catch(() => ({ state: "operational" as const, note: "Working normally" }))]);
  return [
    { key: "app", name: "Baba app and website", state: "operational", note: "Working normally" },
    { key: "database", name: "Saving and loading your work", ...database },
    { key: "ai", name: "AI work (chats, agents, workflows)", ...ai },
  ];
}

let lastCheck = 0;

/** Every 5 minutes: adds one check to today's row for the database and AI work. */
export async function recordStatusCheck(now = Date.now(), force = false) {
  if (!isAdminConfigured() || (!force && now - lastCheck < CHECK_EVERY_MS)) return { recorded: false };
  lastCheck = now;
  const day = new Date(now).toISOString().slice(0, 10);
  const parts = (await liveComponents(now)).filter((c) => c.key !== "app");
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("status_days").select("component, checks, failures").eq("day", day);
  if (error) {
    if (isMissingTable(error)) {
      warnMissingUpdateOnce("Status page history checks", "status_days");
      return { recorded: false };
    }
    throw new Error(error.message);
  }
  const today = new Map((data ?? []).map((r) => [r.component, r]));
  const rows = parts.map((p) => {
    const row = today.get(p.key);
    return { day, component: p.key, checks: (row?.checks ?? 0) + 1, failures: (row?.failures ?? 0) + (p.state === "operational" ? 0 : 1), updated_at: new Date(now).toISOString() };
  });
  const { error: saveError } = await db.from("status_days").upsert(rows, { onConflict: "day,component" });
  if (saveError) throw new Error(saveError.message);
  return { recorded: true };
}

export type Notice = { id: string; title: string; body: string; level: NoticeLevel; startedAt: string; resolvedAt: string | null };
export type PublicStatus = {
  overall: { state: ComponentState | "maintenance"; label: string };
  maintenance: string | null;
  components: (LiveComponent & { uptime: number | null; days: ReturnType<typeof dayBars> })[];
  open: Notice[];
  past: Notice[];
  checkedAt: string;
};

const toNotice = (n: { id: string; title: string; body: string; level: string; started_at: string; resolved_at: string | null }): Notice => ({
  id: n.id,
  title: n.title,
  body: n.body,
  level: isNoticeLevel(n.level) ? n.level : "info",
  startedAt: n.started_at,
  resolvedAt: n.resolved_at,
});

async function notices(since: string) {
  const db = getSupabaseAdmin();
  const [open, past] = await Promise.all([
    db.from("status_notices").select("id, title, body, level, started_at, resolved_at").is("resolved_at", null).order("started_at", { ascending: false }).limit(20),
    db.from("status_notices").select("id, title, body, level, started_at, resolved_at").not("resolved_at", "is", null).gte("resolved_at", since).order("started_at", { ascending: false }).limit(20),
  ]);
  if (open.error || past.error) {
    if (isMissingTable(open.error ?? past.error)) return { open: [], past: [] };
    throw new Error((open.error ?? past.error)!.message);
  }
  // Checked here too, not only in the query
  return { open: (open.data ?? []).filter((n) => !n.resolved_at).map(toNotice), past: (past.data ?? []).filter((n) => n.resolved_at && n.resolved_at >= since).map(toNotice) };
}

async function history(from: string) {
  const { data, error } = await getSupabaseAdmin().from("status_days").select("day, component, checks, failures").gte("day", from).order("day");
  if (error) {
    if (isMissingTable(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []).filter((d) => d.day >= from);
}

/**
 * One cache for the whole server process: the page, /api/status and the admin routes are bundled
 * separately, so a module variable would let a new notice wait 30 seconds to show on the page.
 */
const shared = globalThis as typeof globalThis & { __babaStatus?: { at: number; value: PublicStatus } | null };
const cache = {
  get: () => shared.__babaStatus ?? null,
  set: (value: { at: number; value: PublicStatus } | null) => {
    shared.__babaStatus = value;
  },
};

/** Everything the status page shows (cached for 30 seconds: the page is public). */
export async function publicStatus(now = Date.now(), fresh = false): Promise<PublicStatus> {
  const cached = cache.get();
  if (!fresh && cached && now - cached.at < CACHE_MS) return cached.value;
  const today = new Date(now).toISOString().slice(0, 10);
  const from = new Date(now - (HISTORY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  if (!isAdminConfigured()) {
    const components = (await liveComponents(now).catch(() => [])).map((c) => ({ ...c, uptime: null, days: dayBars([], today, HISTORY_DAYS) }));
    return { overall: overallStatus(components, [], null), maintenance: null, components, open: [], past: [], checkedAt: new Date(now).toISOString() };
  }
  const db = getSupabaseAdmin();
  const [components, settings, { open, past }, days] = await Promise.all([
    liveComponents(now),
    db.from("platform_settings").select("maintenance_mode, maintenance_message").eq("id", 1).maybeSingle(),
    notices(new Date(now - 14 * 86_400_000).toISOString()),
    history(from),
  ]);
  const maintenance = settings.data?.maintenance_mode ? settings.data.maintenance_message || "Baba is down for planned maintenance. Please try again soon." : null;
  const withHistory = components.map((c) => {
    const mine: StatusDay[] = c.key === "app" ? [] : days.filter((d) => d.component === c.key);
    return { ...c, uptime: uptimePercent(mine), days: dayBars(mine, today, HISTORY_DAYS) };
  });
  const value: PublicStatus = { overall: overallStatus(components, open, maintenance), maintenance, components: withHistory, open, past, checkedAt: new Date(now).toISOString() };
  cache.set({ at: now, value });
  return value;
}

// ---------------------------------------------------------------------------
// Notices (Admin → System health → Status page)
// ---------------------------------------------------------------------------

function noticeInput(input: { title?: unknown; body?: unknown; level?: unknown }, partial: boolean) {
  const out: { title?: string; body?: string; level?: NoticeLevel } = {};
  if (input.title !== undefined || !partial) {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title || title.length > 120) throw new StatusError("Give the notice a title (at most 120 characters).");
    out.title = title;
  }
  if (input.body !== undefined) {
    if (typeof input.body !== "string" || input.body.length > 2000) throw new StatusError("The details can be at most 2,000 characters.");
    out.body = input.body.trim();
  }
  if (input.level !== undefined || !partial) {
    if (!isNoticeLevel(input.level)) throw new StatusError("Choose a level: info, degraded, outage or maintenance.");
    out.level = input.level;
  }
  return out;
}

function saveError(error: { message: string } | null) {
  if (!error) return;
  if (isMissingTable(error)) throw new StatusError(`Run the database update ${MIGRATION} first (Admin → System health lists it).`, 409);
  throw new Error(error.message);
}

export async function listNotices(ctx: AdminContext) {
  const { data, error } = await ctx.db.from("status_notices").select("id, title, body, level, started_at, resolved_at").order("started_at", { ascending: false }).limit(30);
  if (error) {
    if (isMissingTable(error)) return { ready: false, notices: [] as Notice[] };
    throw new Error(error.message);
  }
  return { ready: true, notices: (data ?? []).map(toNotice) };
}

export async function createNotice(ctx: AdminContext, input: { title?: unknown; body?: unknown; level?: unknown }) {
  const fields = noticeInput(input, false);
  const { data, error } = await ctx.db
    .from("status_notices")
    .insert({ title: fields.title!, body: fields.body ?? "", level: fields.level!, created_by: ctx.user.id, started_at: new Date().toISOString() })
    .select("id")
    .single();
  saveError(error);
  cache.set(null);
  await audit({ actorId: ctx.user.id, action: "status.notice_posted", targetType: "status_notice", targetId: data!.id, details: { title: fields.title, level: fields.level } });
  return listNotices(ctx);
}

export async function updateNotice(ctx: AdminContext, id: unknown, input: { title?: unknown; body?: unknown; level?: unknown; resolved?: unknown }) {
  if (typeof id !== "string" || !UUID.test(id)) throw new StatusError("Notice not found.", 404);
  const fields = noticeInput(input, true);
  const change: { title?: string; body?: string; level?: string; resolved_at?: string | null; updated_at: string } = { ...fields, updated_at: new Date().toISOString() };
  if (typeof input.resolved === "boolean") change.resolved_at = input.resolved ? new Date().toISOString() : null;
  const { data, error } = await ctx.db.from("status_notices").update(change).eq("id", id).select("id");
  saveError(error);
  if (!data?.length) throw new StatusError("Notice not found.", 404);
  cache.set(null);
  await audit({ actorId: ctx.user.id, action: input.resolved === true ? "status.notice_resolved" : "status.notice_changed", targetType: "status_notice", targetId: id });
  return listNotices(ctx);
}

export async function deleteNotice(ctx: AdminContext, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) throw new StatusError("Notice not found.", 404);
  const { error } = await ctx.db.from("status_notices").delete().eq("id", id);
  saveError(error);
  cache.set(null);
  await audit({ actorId: ctx.user.id, action: "status.notice_deleted", targetType: "status_notice", targetId: id });
  return listNotices(ctx);
}
