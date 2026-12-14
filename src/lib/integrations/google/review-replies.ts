import "server-only";
import { monthlyLimitReached } from "@/lib/baba/conversations";
import { getClaude } from "@/lib/baba/server";
import { canManage, type AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { draftCostCents, isReplyTone, type ReplyTone } from "@/lib/sites/reply-draft-core";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { hasAccess } from "./access";
import { BusinessError, createBusinessProfileApi, type BusinessProfileApi, type BusinessReview } from "./business-api";
import { cleanReviewReply, MAX_REVIEW_REPLY, REVIEW_REPLY_SYSTEM, reviewReplyRequest, sortReviews } from "./review-reply-core";

/**
 * The Reviews page: the Google reviews on the workspace's Business Profiles, a reply drafted by
 * Claude Haiku (the cheapest model, low effort) for the owner to check and edit, and Post reply,
 * which puts it on Google. Pressing Post reply is the person's own approval, so it is for owners
 * and admins only and goes in the audit log. The cost of each draft counts like any other task.
 */

export const REVIEW_DRAFT_MODEL = "claude-haiku-5-5";
const LOCATION = /^accounts\/\d{1,30}\/locations\/\d{1,30}$/;
const REVIEW_ID = /^[A-Za-z0-9_-]{1,300}$/;
const MAX_PROFILES = 5;

export class ReviewError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** The Business Profile API for the workspace's Google account with Business Profile access. Tests pass a stand-in. */
export type ReviewDeps = { api: (workspaceId: string) => Promise<BusinessProfileApi | null> };

const realDeps: ReviewDeps = {
  api: async (workspaceId) => {
    const { googleAccessToken, listGoogleAccounts } = await import("./oauth");
    const account = (await listGoogleAccounts(workspaceId)).find((a) => hasAccess(a.scopes, "business"));
    if (!account) return null;
    const google = await googleAccessToken(workspaceId, account.email);
    return google ? createBusinessProfileApi(google.token) : null;
  },
};

async function apiFor(ctx: AppContext, deps: ReviewDeps) {
  let api: BusinessProfileApi | null;
  try {
    api = await deps.api(ctx.workspace.id);
  } catch (error) {
    throw new ReviewError(error instanceof Error ? error.message : "Google couldn't be reached.", 502);
  }
  if (!api) throw new ReviewError("Connect Google with Business Profile access in Integrations → Google first.", 409);
  return api;
}

/** Google's own problems (API switched off, not approved, no access) as a message to show. */
function fromGoogle(error: unknown): never {
  if (error instanceof ReviewError) throw error;
  if (error instanceof BusinessError) throw new ReviewError(error.message.replace(/ ?List (the ones|reviews again).*$/, "").trim() || error.message, 502);
  throw error;
}

export type ReviewProfile = { location: string; title: string; average: number | null; total: number; waiting: number; reviews: BusinessReview[] };

/** Every Business Profile the account manages (up to 5) with its latest 50 reviews, unanswered first. */
export async function listReviews(ctx: AppContext, deps: ReviewDeps = realDeps): Promise<{ connected: boolean; profiles: ReviewProfile[]; canManage: boolean }> {
  let api: BusinessProfileApi;
  try {
    api = await apiFor(ctx, deps);
  } catch (error) {
    if (error instanceof ReviewError && error.status === 409) return { connected: false, profiles: [], canManage: canManage(ctx.workspace.role) };
    throw error;
  }
  try {
    const profiles: ReviewProfile[] = [];
    for (const account of await api.accounts()) {
      for (const location of await api.locations(account.name)) {
        if (profiles.length >= MAX_PROFILES) break;
        const page = await api.reviews(location.name);
        const reviews = sortReviews(page.reviews);
        profiles.push({ location: location.name, title: location.title, average: page.average, total: page.total, waiting: reviews.filter((r) => r.reply === null).length, reviews });
      }
    }
    return { connected: true, profiles, canManage: canManage(ctx.workspace.role) };
  } catch (error) {
    fromGoogle(error);
  }
}

function checkIds(location: unknown, reviewId: unknown): { location: string; reviewId: string } {
  if (typeof location !== "string" || !LOCATION.test(location) || typeof reviewId !== "string" || !REVIEW_ID.test(reviewId)) throw new ReviewError("Review not found.", 404);
  return { location, reviewId };
}

/** The review as Google has it now (never the text the browser sent), with the profile's name. */
async function findReview(api: BusinessProfileApi, location: string, reviewId: string) {
  const account = location.replace(/\/locations\/.*$/, "");
  // The profile first: one this account doesn't manage is "not found", not a Google error
  const place = (await api.locations(account)).find((p) => p.name === location);
  if (!place) throw new ReviewError("That Business Profile isn't one this Google account manages.", 404);
  const page = await api.reviews(location);
  let review = page.reviews.find((r) => r.id === reviewId);
  let next = page.next;
  // Older reviews are on later pages (a few at most)
  for (let i = 0; !review && next && i < 4; i++) {
    const more = await api.reviews(location, next);
    review = more.reviews.find((r) => r.id === reviewId);
    next = more.next;
  }
  if (!review) throw new ReviewError("Review not found (it may have been removed).", 404);
  return { place, review };
}

export async function draftReviewReply(ctx: AppContext, input: { location?: unknown; reviewId?: unknown; tone?: unknown }, deps: ReviewDeps = realDeps) {
  if (!canManage(ctx.workspace.role)) throw new ReviewError("Only workspace owners and admins can reply to reviews.", 403);
  const { location, reviewId } = checkIds(input.location, input.reviewId);
  const tone: ReplyTone = isReplyTone(input.tone) ? input.tone : "friendly";
  const api = await apiFor(ctx, deps);
  const { place, review } = await findReview(api, location, reviewId).catch(fromGoogle);

  // Same spending checks as a chat (daily and monthly limits, the spending guard)
  const blocked = await monthlyLimitReached(ctx);
  if (blocked) {
    const body = (await blocked.json().catch(() => ({}))) as { error?: string };
    throw new ReviewError(body.error ?? "The workspace's spending limit has been reached.", 402);
  }

  const response = await getClaude().messages.create({
    model: REVIEW_DRAFT_MODEL,
    max_tokens: 700,
    output_config: { effort: "low" },
    system: REVIEW_REPLY_SYSTEM,
    messages: [{ role: "user", content: reviewReplyRequest({ business: place.title, stars: review.stars, author: review.author, text: review.text, tone }) }],
  });
  const usage = response.usage;
  const costCents = draftCostCents((usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), usage.output_tokens ?? 0);
  if (costCents > 0) {
    // Written by the server (people can't set a task's cost themselves)
    const { error } = await getSupabaseAdmin()
      .from("tasks")
      .insert({ workspace_id: ctx.workspace.id, created_by: ctx.user.id, request: `Reply draft for a Google review of ${place.title}`.slice(0, 200), status: "succeeded", cost_cents: costCents, finished_at: new Date().toISOString(), agents: ["Baba"] });
    if (error) console.error("[review draft] cost", error.message);
  }
  const reply = cleanReviewReply(response.content.map((block) => (block.type === "text" ? block.text : "")).join(""));
  if (!reply) throw new ReviewError("Claude didn't write a reply this time. Please try again.", 502);
  return { reply, costCents };
}

/** Puts the reply on Google (replacing an earlier one). The person pressing Post reply is the approval. */
export async function postReviewReply(ctx: AppContext, input: { location?: unknown; reviewId?: unknown; comment?: unknown }, deps: ReviewDeps = realDeps) {
  if (!canManage(ctx.workspace.role)) throw new ReviewError("Only workspace owners and admins can reply to reviews.", 403);
  const { location, reviewId } = checkIds(input.location, input.reviewId);
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (!comment) throw new ReviewError("Write a reply first.");
  if (comment.length > MAX_REVIEW_REPLY) throw new ReviewError(`Google allows at most ${MAX_REVIEW_REPLY} characters; this is ${comment.length}.`);
  if (/\[[^\]\n]{1,80}\]/.test(comment)) throw new ReviewError("Fill in or remove the parts in [square brackets] first.");
  const api = await apiFor(ctx, deps);
  const { place, review } = await findReview(api, location, reviewId).catch(fromGoogle);
  await api.reply(location, reviewId, comment).catch(fromGoogle);
  await audit({
    workspaceId: ctx.workspace.id,
    actorId: ctx.user.id,
    action: review.reply === null ? "google.review_replied" : "google.review_reply_changed",
    targetType: "google_review",
    targetId: reviewId,
    details: { profile: place.title, stars: review.stars, characters: comment.length },
  });
  return { posted: true, replaced: review.reply !== null };
}
