import "server-only";
import { cache } from "react";
import type { AppContext } from "@/lib/data/context";
import { serverOrigin } from "@/lib/origin";
import { audit, notifyInApp } from "@/lib/platform/account";
import { isMissingTable } from "@/lib/platform/db-updates";
import { rateLimitedShared } from "@/lib/rate-limit";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { cleanReviewComment, newReviewToken, REVIEW_TOKEN, reviewCommentsText, reviewNoticeText, type ReviewComment } from "./review";
import { previewUrl } from "./sites";

/**
 * Client review links (see review.ts): the team side (make, stop, list, tick off) checks the
 * person's workspace; the public side (the /review/<token> page) only ever sees one site through
 * its token. Both read and write with Baba's server key: the tables have no access for visitors.
 */

export const REVIEW_NOT_SET_UP = "Client review links need a database update first: run supabase/migrations/20270119090000_automation_extras.sql in the Supabase SQL editor.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ReviewError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const reviewUrl = (token: string) => `${serverOrigin()}/review/${token}`;
type CommentRow = { id: string; author_name: string; body: string; page: string; version: number | null; created_at: string; resolved_at: string | null };
const toComment = (r: CommentRow): ReviewComment => ({ id: r.id, name: r.author_name, body: r.body, page: r.page, version: r.version, createdAt: r.created_at, resolvedAt: r.resolved_at ?? null });
const COMMENT_COLUMNS = "id, author_name, body, page, version, created_at, resolved_at";

function admin() {
  if (!isAdminConfigured()) throw new ReviewError("Client review links aren't set up on this server yet (the server's SUPABASE_SECRET_KEY is missing).", 503);
  return getSupabaseAdmin();
}

/** This workspace's site, or an error. */
async function ownSite(ctx: AppContext, siteId: string) {
  if (!UUID.test(siteId)) throw new ReviewError("Website not found.", 404);
  const { data } = await admin().from("sites").select("id, name, slug, status").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!data) throw new ReviewError("Website not found.", 404);
  return data;
}

function writer(ctx: AppContext) {
  if (ctx.workspace.role === "viewer") throw new ReviewError("Viewers can't share review links or tick off comments.", 403);
}

function rethrowMissing(error: { code?: string; message?: string } | null) {
  if (!error) return;
  if (isMissingTable(error)) throw new ReviewError(REVIEW_NOT_SET_UP, 503);
  throw new ReviewError("That didn't work. Please try again.", 500);
}

export type ReviewState = { link: { url: string; createdAt: string; views: number } | null; comments: ReviewComment[]; canShare: boolean; notice?: string };

/** The site's working link (if any) and every client comment on it, newest first. */
export async function reviewState(ctx: AppContext, siteId: string): Promise<ReviewState> {
  await ownSite(ctx, siteId);
  const db = admin();
  const [link, comments] = await Promise.all([
    db.from("site_review_links").select("token, created_at, views").eq("site_id", siteId).eq("workspace_id", ctx.workspace.id).is("revoked_at", null).maybeSingle(),
    db.from("site_review_comments").select(COMMENT_COLUMNS).eq("site_id", siteId).eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: false }).limit(300),
  ]);
  const canShare = ctx.workspace.role !== "viewer";
  if (isMissingTable(link.error) || isMissingTable(comments.error)) return { link: null, comments: [], canShare, notice: REVIEW_NOT_SET_UP };
  return {
    link: link.data ? { url: reviewUrl(link.data.token), createdAt: link.data.created_at, views: link.data.views ?? 0 } : null,
    comments: ((comments.data ?? []) as CommentRow[]).map(toComment),
    canShare,
  };
}

/** A new review link for the site (the old one stops working). */
export async function createReviewLink(ctx: AppContext, siteId: string) {
  writer(ctx);
  const site = await ownSite(ctx, siteId);
  if (site.status === "disabled") throw new ReviewError("This website is switched off. Switch it back on first.", 409);
  const db = admin();
  const now = new Date().toISOString();
  rethrowMissing((await db.from("site_review_links").update({ revoked_at: now }).eq("site_id", siteId).is("revoked_at", null)).error);
  const token = newReviewToken();
  rethrowMissing((await db.from("site_review_links").insert({ token, workspace_id: ctx.workspace.id, site_id: siteId, created_by: ctx.user.id })).error);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "site.review_shared", targetType: "site", targetId: siteId }).catch(() => {});
  return { url: reviewUrl(token), createdAt: now, views: 0 };
}

export async function stopReviewLink(ctx: AppContext, siteId: string) {
  writer(ctx);
  await ownSite(ctx, siteId);
  rethrowMissing((await admin().from("site_review_links").update({ revoked_at: new Date().toISOString() }).eq("site_id", siteId).is("revoked_at", null)).error);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "site.review_stopped", targetType: "site", targetId: siteId }).catch(() => {});
}

/** Ticks a comment off (or back on). */
export async function setReviewCommentDone(ctx: AppContext, commentId: string, done: boolean) {
  writer(ctx);
  if (!UUID.test(commentId)) throw new ReviewError("Comment not found.", 404);
  const { data, error } = await admin()
    .from("site_review_comments")
    .update(done ? { resolved_at: new Date().toISOString(), resolved_by: ctx.user.id } : { resolved_at: null, resolved_by: null })
    .eq("id", commentId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id");
  rethrowMissing(error);
  if (!data?.length) throw new ReviewError("Comment not found.", 404);
}

/** The site_review_comments tool: open client comments on one website, or on all of them. */
export async function reviewCommentsForBaba(ctx: AppContext, siteId: string) {
  if (siteId) {
    const site = await ownSite(ctx, siteId);
    const state = await reviewState(ctx, siteId);
    if (state.notice) return state.notice;
    return `${reviewCommentsText(site.name, state.comments)}${state.link ? `\nReview link: ${state.link.url}` : "\nNo review link is shared right now."}`;
  }
  const db = admin();
  const { data, error } = await db.from("site_review_comments").select(`site_id, ${COMMENT_COLUMNS}`).eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: false }).limit(500);
  if (isMissingTable(error)) return REVIEW_NOT_SET_UP;
  const rows = (data ?? []) as (CommentRow & { site_id: string })[];
  // Only websites with something still open
  const ids = [...new Set(rows.filter((r) => !r.resolved_at).map((r) => r.site_id))];
  if (!ids.length) return "No open client comments on any website.";
  const { data: sites } = await db.from("sites").select("id, name").eq("workspace_id", ctx.workspace.id).in("id", ids);
  return ids
    .map((id) => `${reviewCommentsText(sites?.find((s) => s.id === id)?.name ?? "a website", rows.filter((r) => r.site_id === id).map(toComment))}\n(site_id ${id})`)
    .join("\n\n");
}

// ---- The public review page ----

export type PublicReview = { siteName: string; previewUrl: string; version: number | null; comments: ReviewComment[] };

async function linkFor(token: string) {
  if (!REVIEW_TOKEN.test(token) || !isAdminConfigured()) return null;
  const db = getSupabaseAdmin();
  const { data: link } = await db.from("site_review_links").select("id, site_id, workspace_id, created_by").eq("token", token).is("revoked_at", null).maybeSingle();
  if (!link) return null;
  const { data: site } = await db.from("sites").select("id, name, slug, status, current_version, expires_at").eq("id", link.site_id).eq("workspace_id", link.workspace_id).maybeSingle();
  // A switched-off or expired preview has nothing to show
  if (!site || site.status === "disabled" || !site.current_version || site.expires_at < new Date().toISOString()) return null;
  return { link, site };
}

/** What the client sees: the preview and the comments made through this link (not other links'). */
export const loadReview = cache(async (token: string): Promise<PublicReview | null> => {
  const found = await linkFor(token);
  if (!found) return null;
  const { data } = await getSupabaseAdmin().from("site_review_comments").select(COMMENT_COLUMNS).eq("link_id", found.link.id).order("created_at", { ascending: true }).limit(300);
  return { siteName: found.site.name, previewUrl: previewUrl(found.site.slug), version: found.site.current_version, comments: ((data ?? []) as CommentRow[]).map(toComment) };
});

export async function countReviewView(token: string) {
  if (!REVIEW_TOKEN.test(token) || !isAdminConfigured()) return;
  const db = getSupabaseAdmin();
  const { data } = await db.from("site_review_links").select("id, views").eq("token", token).is("revoked_at", null).maybeSingle();
  if (data) await db.from("site_review_links").update({ views: (data.views ?? 0) + 1, last_viewed_at: new Date().toISOString() }).eq("id", data.id);
}

/**
 * Saves a client's comment and tells the workspace's owners and admins (and whoever shared the
 * link) in the bell. Limits: 10 comments per sender per link in 10 minutes, 200 per link a day.
 */
export async function addReviewComment(token: string, input: Record<string, unknown>, ip: string): Promise<{ ok: true; comment: ReviewComment } | { ok: false; error: string; status: number }> {
  const found = await linkFor(token);
  if (!found) return { ok: false, error: "This review link doesn't work any more. Ask for a new one.", status: 404 };
  if ((await rateLimitedShared(`review:${token}:${ip}`, 10, 10 * 60_000)) || (await rateLimitedShared(`review:${token}`, 200, 24 * 60 * 60_000))) {
    return { ok: false, error: "Too many comments were sent. Please try again later.", status: 429 };
  }
  const clean = cleanReviewComment(input);
  // Robots get a quiet "thanks" and nothing is saved
  if (!clean.ok && clean.error === "spam") return { ok: true, comment: { id: "", name: "", body: "", page: "", version: null, createdAt: new Date().toISOString(), resolvedAt: null } };
  if (!clean.ok) return { ok: false, error: clean.error, status: 400 };
  const { link, site } = found;
  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from("site_review_comments")
    .insert({ link_id: link.id, workspace_id: link.workspace_id, site_id: site.id, author_name: clean.value.name, body: clean.value.body, page: clean.value.page, version: site.current_version })
    .select(COMMENT_COLUMNS)
    .single();
  if (error || !data) return { ok: false, error: "Your comment couldn't be saved. Please try again.", status: 500 };
  // Owners and admins, and whoever shared the link while they're still in the workspace
  const { data: members } = await db.from("workspace_members").select("user_id, role").eq("workspace_id", link.workspace_id);
  const people = new Set((members ?? []).filter((m) => m.role === "owner" || m.role === "admin" || m.user_id === link.created_by).map((m) => m.user_id));
  const note = reviewNoticeText(site.name, clean.value.name, clean.value.body);
  await notifyInApp([...people].map((userId) => ({ userId, workspaceId: link.workspace_id, kind: "info" as const, title: note.title, body: note.body, link: `/sites/${site.id}#client-review` }))).catch(() => {});
  return { ok: true, comment: toComment(data as CommentRow) };
}
