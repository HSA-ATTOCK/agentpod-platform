import "server-only";
import { monthlyLimitReached } from "@/lib/baba/conversations";
import { getClaude } from "@/lib/baba/server";
import { canManage, type AppContext } from "@/lib/data/context";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { draftCostCents, isReplyTone, mailtoLink, pageText, parseDraft, REPLY_SYSTEM, replyRequest, replyToAddress, type ReplyTone } from "./reply-draft-core";

/**
 * "Draft a reply" on a website's form messages: Claude Haiku (the cheapest model, low effort)
 * reads the message and the website's own words and writes a reply for the owner to check,
 * edit and send from their own email. Nothing is sent by Baba. The cost counts towards the
 * workspace's spending like any other task.
 */

export const DRAFT_MODEL = "claude-haiku-5-5";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pages whose words help answer questions (opening hours, prices, contact details). */
const USEFUL_PAGE = /(^|\/)(index|contact|about|prices?|pricing|menu|services?|faq|opening|hours|booking)[^/]*\.html?$/i;
const MAX_SITE_TEXT = 8_000;

export class DraftError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type ReplyDraft = { subject: string; body: string; to: string | null; mailto: string | null; costCents: number };

/** The website's own words from its current version (home page first, then contact, prices…). */
async function siteWords(siteId: string, version: number | null) {
  if (!version) return "";
  const db = getSupabaseAdmin();
  const { data } = await db.from("site_versions").select("files").eq("site_id", siteId).eq("version", version).maybeSingle();
  const pages = ((data?.files as string[] | null) ?? []).filter((p) => USEFUL_PAGE.test(p)).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.length - b.length));
  const parts: string[] = [];
  let room = MAX_SITE_TEXT;
  for (const path of pages.slice(0, 4)) {
    if (room < 200) break;
    const { data: file } = await db.storage.from("sites").download(`${siteId}/v${version}/${path}`);
    if (!file) continue;
    const text = pageText(await file.text(), room);
    if (text) {
      parts.push(`[${path}] ${text}`);
      room -= text.length;
    }
  }
  return parts.join("\n");
}

export async function draftReply(ctx: AppContext, siteId: string, submissionId: unknown, toneRaw: unknown): Promise<ReplyDraft> {
  if (!canManage(ctx.workspace.role)) throw new DraftError("Only workspace owners and admins can draft replies.", 403);
  if (!UUID.test(siteId) || typeof submissionId !== "string" || !UUID.test(submissionId)) throw new DraftError("Message not found.", 404);
  const tone: ReplyTone = isReplyTone(toneRaw) ? toneRaw : "friendly";
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id, name, current_version").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new DraftError("Website not found.", 404);
  const { data: message } = await db.from("site_form_submissions").select("id, form_name, data").eq("id", submissionId).eq("site_id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!message) throw new DraftError("Message not found.", 404);

  // Same spending checks as a chat (daily and monthly limits, the spending guard)
  const blocked = await monthlyLimitReached(ctx);
  if (blocked) {
    const body = (await blocked.json().catch(() => ({}))) as { error?: string };
    throw new DraftError(body.error ?? "The workspace's spending limit has been reached.", 402);
  }

  const fields = (message.data as Record<string, string> | null) ?? {};
  const response = await getClaude().messages.create({
    model: DRAFT_MODEL,
    max_tokens: 900,
    output_config: { effort: "low" },
    system: REPLY_SYSTEM,
    messages: [{ role: "user", content: replyRequest({ siteName: site.name, siteText: await siteWords(site.id, site.current_version), fields, tone, form: message.form_name ?? "" }) }],
  });
  const usage = response.usage;
  const costCents = draftCostCents((usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), usage.output_tokens ?? 0);
  if (costCents > 0) {
    // Written by the server (people can't set a task's cost themselves)
    const now = new Date().toISOString();
    const { error } = await db.from("tasks").insert({ workspace_id: ctx.workspace.id, created_by: ctx.user.id, request: `Reply draft for a message on ${site.name}`.slice(0, 200), status: "succeeded", cost_cents: costCents, finished_at: now, agents: ["Baba"] });
    if (error) console.error("[reply draft] cost", error.message);
  }
  const draft = parseDraft(response.content.map((block) => (block.type === "text" ? block.text : "")).join(""));
  if (!draft) throw new DraftError("Claude didn't write a reply this time. Please try again.", 502);
  const to = replyToAddress(fields);
  return { ...draft, to, mailto: to ? mailtoLink(to, draft.subject, draft.body) : null, costCents };
}
