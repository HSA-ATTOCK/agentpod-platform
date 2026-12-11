import { routes } from "@/config/routes";
import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { appOrigin, sendEmail } from "@/lib/email/mailer";
import { inviteEmail } from "@/lib/email/templates";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";
import { isValidEmail } from "@/lib/validation";

const ROLES = ["admin", "member", "viewer"] as const;
type InviteRole = (typeof ROLES)[number];
const VALID_DAYS = 14;
/** Open invites one workspace can have at a time. */
const MAX_PENDING = 50;
const newExpiry = () => new Date(Date.now() + VALID_DAYS * 86_400_000).toISOString();

/**
 * POST /api/team/invites — body: { email, role }       → create an invite and email it
 * POST /api/team/invites — body: { resendId }           → email an existing pending invite again
 * Owners and admins only (the database's RLS rules check this too).
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (!canManage(ctx.workspace.role)) {
    return Response.json({ error: "Only owners and admins can invite people." }, { status: 403 });
  }

  // Invites send emails: a limit per person stops a runaway script or spam
  const wait = await rateLimitedShared(`invites:${ctx.user.id}`, 20, 60 * 60_000);
  if (wait) return tooManyRequests(wait);

  const body = (await request.json().catch(() => ({}))) as { email?: unknown; role?: unknown; resendId?: unknown };
  let email: string;
  let role: InviteRole;

  if (typeof body.resendId === "string") {
    const { data: invite } = await ctx.supabase
      .from("workspace_invites")
      .select("email, role")
      .eq("id", body.resendId)
      .eq("workspace_id", ctx.workspace.id)
      .eq("status", "pending")
      .maybeSingle();
    if (!invite) return Response.json({ error: "That invite no longer exists." }, { status: 404 });
    // Sending it again gives the person another 14 days (also brings back an expired one)
    const { error } = await ctx.supabase.from("workspace_invites").update({ expires_at: newExpiry() }).eq("id", body.resendId).eq("workspace_id", ctx.workspace.id);
    if (error) return Response.json({ error: "Couldn't send the invite again." }, { status: 500 });
    email = invite.email;
    role = invite.role as InviteRole;
  } else {
    email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    role = ROLES.includes(body.role as InviteRole) ? (body.role as InviteRole) : "member";
    if (!isValidEmail(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });

    const now = new Date().toISOString();
    const { count: open } = await ctx.supabase
      .from("workspace_invites")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ctx.workspace.id)
      .eq("status", "pending")
      .gt("expires_at", now);
    if ((open ?? 0) >= MAX_PENDING) {
      return Response.json({ error: `This workspace already has ${MAX_PENDING} open invites. Cancel some before inviting more.` }, { status: 429 });
    }
    // An expired invite for the same email would block a new one: close it first
    await ctx.supabase
      .from("workspace_invites")
      .update({ status: "revoked" })
      .eq("workspace_id", ctx.workspace.id)
      .eq("status", "pending")
      .ilike("email", email.replace(/[\\%_]/g, "\\$&"))
      .lte("expires_at", now);

    const { error } = await ctx.supabase
      .from("workspace_invites")
      .insert({ workspace_id: ctx.workspace.id, email, role, invited_by: ctx.user.id, expires_at: newExpiry() });
    if (error) {
      const duplicate = error.code === "23505";
      return Response.json(
        { error: duplicate ? "There's already a pending invite for that email." : "Couldn't create the invite." },
        { status: duplicate ? 409 : 500 },
      );
    }
  }

  const url = `${appOrigin(request)}${routes.signUp}?email=${encodeURIComponent(email)}`;
  const emailSent = await sendEmail(
    inviteEmail({ to: email, workspaceName: ctx.workspace.name, inviterName: ctx.user.fullName, role, url }),
  );
  return Response.json({ ok: true, emailSent, url });
}
