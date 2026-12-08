import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { waitlistAdminEmail, waitlistInviteEmail, waitlistJoinedEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { audit, notifyInApp, platformAdmins } from "./account";
import { AdminError, type AdminContext } from "./admin";

/**
 * The waitlist on the public home page (supabase/migrations/20261211090000_websites_and_waitlist.sql).
 * People join with their email (and optionally what they'd like Baba to do). Platform admins see
 * them in Admin → Registrations and invite them when there's room: the invite emails a sign-up
 * link, and the account is approved as soon as that email address is confirmed.
 */

export type WaitlistInput = { email: string; name: string; company: string; useCase: string; planKey: string | null; source: string };

export type WaitlistEntry = {
  id: string;
  email: string;
  name: string;
  company: string;
  useCase: string;
  planKey: string | null;
  source: string;
  status: "waiting" | "invited" | "declined" | "joined";
  createdAt: string;
  invitedAt: string | null;
  joinedAt: string | null;
};

const isMissingTable = (message: string) => /does not exist|schema cache/i.test(message);

export class WaitlistUnavailable extends Error {}

/**
 * Adds someone to the waitlist (or updates what they told us, if they're on it already). Says the
 * same either way, so the form never reveals who's on the list. Emails them once, and the admins.
 */
export async function joinWaitlist(input: WaitlistInput): Promise<void> {
  if (!isAdminConfigured()) throw new WaitlistUnavailable("The waitlist isn't set up on this server yet.");
  const db = getSupabaseAdmin();
  const { data: existing, error: readError } = await db.from("waitlist_entries").select("id, status").eq("email", input.email).maybeSingle();
  if (readError) {
    if (isMissingTable(readError.message)) throw new WaitlistUnavailable("The waitlist isn't set up on this server yet.");
    throw new Error(readError.message);
  }
  const fields = {
    name: input.name,
    company: input.company,
    use_case: input.useCase,
    plan_key: input.planKey,
    source: input.source,
  };
  if (existing) {
    // Joining again only adds what they told us (never changes a decision)
    const { error } = await db.from("waitlist_entries").update(fields).eq("id", existing.id);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await db.from("waitlist_entries").insert({ email: input.email, ...fields });
  if (error) {
    if (error.code === "23505") return; // joined twice at the same moment
    throw new Error(error.message);
  }

  const origin = serverOrigin();
  await sendEmail(waitlistJoinedEmail({ to: input.email, name: input.name, url: `${origin}${routes.examples}` })).catch(() => false);
  const admins = await platformAdmins();
  const url = `${origin}${routes.admin}/registrations#waitlist`;
  await Promise.all([
    notifyInApp(admins.map((a) => ({ userId: a.id, workspaceId: null, kind: "info" as const, title: "New on the waitlist", body: `${input.name || input.email}${input.company ? ` (${input.company})` : ""}`, link: `${routes.admin}/registrations#waitlist` }))).catch(() => {}),
    ...admins.map((a) =>
      sendEmail(waitlistAdminEmail({ to: a.email, name: input.name, email: input.email, company: input.company, useCase: input.useCase, source: input.source, url })).catch(() => false),
    ),
  ]);
}

/** The waitlist for Admin → Registrations: waiting first (oldest first), then the rest (newest first). */
export async function listWaitlist(ctx: AdminContext): Promise<{ available: boolean; entries: WaitlistEntry[] }> {
  const { data, error } = await ctx.db.from("waitlist_entries").select("*").order("created_at", { ascending: true }).limit(1000);
  if (error) {
    if (!isMissingTable(error.message)) console.error("[waitlist] list", error.message);
    return { available: false, entries: [] };
  }
  const entries: WaitlistEntry[] = (data ?? []).map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    company: r.company,
    useCase: r.use_case,
    planKey: r.plan_key,
    source: r.source,
    status: r.status,
    createdAt: r.created_at,
    invitedAt: r.invited_at,
    joinedAt: r.joined_at,
  }));
  const waiting = entries.filter((e) => e.status === "waiting");
  const rest = entries.filter((e) => e.status !== "waiting").reverse();
  return { available: true, entries: [...waiting, ...rest] };
}

/**
 * Invite: emails a sign-up link (again, if asked twice); the account is approved once the email
 * is confirmed. Decline: marks it, without an email. Both are in the audit log.
 */
export async function decideWaitlist(ctx: AdminContext, id: string, decision: "invite" | "decline") {
  const { data: entry, error } = await ctx.db.from("waitlist_entries").select("id, email, name, status").eq("id", id).maybeSingle();
  if (error) throw new AdminError(isMissingTable(error.message) ? "The waitlist isn't set up yet (run the 20261211090000 migration)." : error.message);
  if (!entry) throw new AdminError("That waitlist entry no longer exists.");
  if (entry.status === "joined") throw new AdminError(`${entry.email} already has an account. Approve it above if it's waiting.`);
  const now = new Date().toISOString();
  if (decision === "invite") {
    const { error: updateError } = await ctx.db.from("waitlist_entries").update({ status: "invited", invited_at: now, reviewed_at: now, reviewed_by: ctx.user.id }).eq("id", id);
    if (updateError) throw new AdminError(updateError.message);
    // Someone who already signed up with this email (and is waiting): approve them now
    const { data: profile } = await ctx.db.from("profiles").select("id").eq("email", entry.email).maybeSingle();
    if (profile) {
      await ctx.db.from("platform_accounts").update({ status: "approved", reviewed_at: now, reviewed_by: ctx.user.id, status_reason: "Invited from the waitlist" }).eq("user_id", profile.id).eq("status", "pending_approval");
      await ctx.db.from("waitlist_entries").update({ status: "joined", joined_at: now, user_id: profile.id }).eq("id", id);
    }
    const url = `${serverOrigin()}${profile ? routes.signIn : `${routes.signUp}?email=${encodeURIComponent(entry.email)}`}`;
    const sent = await sendEmail(waitlistInviteEmail({ to: entry.email, name: entry.name, url }));
    await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: null, action: "waitlist.invited", targetType: "waitlist", targetId: id, details: { email: entry.email, emailed: sent, alreadySignedUp: Boolean(profile) } });
    return { emailed: sent, url };
  }
  const { error: updateError } = await ctx.db.from("waitlist_entries").update({ status: "declined", reviewed_at: now, reviewed_by: ctx.user.id }).eq("id", id);
  if (updateError) throw new AdminError(updateError.message);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: null, action: "waitlist.declined", targetType: "waitlist", targetId: id, details: { email: entry.email } });
  return { emailed: false, url: null };
}
